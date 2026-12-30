import {
    CHECKPOINT_VERSION, decodeWorldCheckpoint, encodeWorldCheckpoint, IncompatibleCheckpointError, InvalidCheckpointError,
    type ReadableWorldCheckpoint, type WorldCheckpoint
} from '../../simulation/checkpointSchema';
import { formatTime, timeAtTick } from '../../simulation/SimulationClock';
import { SaveStorageError, type SaveSlot, type SaveSlotSnapshot } from './IndexedDbSaveSlot';

export type RestorePresentation = 'restored' | 'presentation-failed';

interface PersistenceHost {
    exportCheckpoint(): WorldCheckpoint;
    restoreCheckpoint(checkpoint: ReadableWorldCheckpoint): RestorePresentation;
}

export interface PersistenceView {
    readonly summary: string;
    readonly message: string;
    readonly tone: 'status' | 'error';
    readonly busy: boolean;
    readonly canSave: boolean;
    readonly canLoad: boolean;
    readonly canDelete: boolean;
}

const incompatible = 'This save is incompatible with the current village or game version.';
const invalid = 'The saved checkpoint is invalid. Overwrite or delete it to start a new save.';

function storageMessage(error: SaveStorageError, action: string): string {
    switch (error.problem) {
        case 'conflict': return 'Another tab changed the save. Review the slot and try again.';
        case 'denied': return 'Browser storage is blocked. Allow site storage and reload.';
        case 'quota': return 'Browser storage is full. Free space and try again.';
        case 'unavailable': return 'Browser save storage is unavailable. Try a supported browser or reload the current game.';
        case 'blocked': return 'Another tab is blocking the storage upgrade. Close other game tabs and reload.';
        case 'invalid-record': return 'The local save record is damaged. Clear this site’s storage to create a new save.';
        case 'transaction': return `${action} could not finish. Try again.`;
    }
}

/** Coordinates one active HUD operation. The storage adapter owns the cross-tab transaction. */
export class PersistenceControls {
    private observed?: SaveSlotSnapshot;
    private legacySlot = false;
    private summary = 'Checking for a saved village…';
    private message = '';
    private tone: PersistenceView['tone'] = 'status';
    private busy = false;
    private disposed = false;

    constructor(
        private readonly slot: SaveSlot,
        private readonly host: PersistenceHost,
        private readonly confirm: (message: string) => boolean,
        private readonly render: (view: PersistenceView) => void,
        private readonly now: () => number = Date.now
    ) {}

    initialize(): Promise<void> {
        return this.run('Save lookup', 'Checking browser storage…', async () => {
            this.observe(await this.slot.read());
            this.feedback('');
        });
    }

    save(): Promise<void> {
        return this.run('Save', 'Saving village…', async () => {
            const current = this.observed;
            if (!current) {
                return;
            }
            const overwriteMessage = this.legacySlot
                ? 'Upgrade the existing village save? Older builds cannot load the upgraded save.'
                : 'Overwrite the existing village save?';
            if (current.saved !== null && !this.confirm(overwriteMessage)) {
                this.feedback('Save cancelled.');
                return;
            }
            // Capture synchronously at the current simulation boundary, before the storage await.
            const checkpoint = this.host.exportCheckpoint();
            const savedAt = this.now();
            this.observed = await this.slot.write(current.revision, { checkpoint: encodeWorldCheckpoint(checkpoint), savedAt });
            this.legacySlot = false;
            this.summary = savedSummary(checkpoint, savedAt);
            this.feedback('Village saved.');
        });
    }

    load(): Promise<void> {
        return this.run('Load', 'Reading saved village…', async () => {
            const current = await this.slot.read();
            if (this.disposed) {
                return;
            }
            const checkpoint = this.observe(current);
            if (!checkpoint) {
                this.feedback('The current village is still active.', 'error');
                return;
            }
            if (!this.confirm(`Replace the current village with the saved village?\n\n${this.summary}\n\nAny unsaved progress will be lost.`)) {
                this.feedback('Load cancelled.');
                return;
            }
            try {
                if (this.host.restoreCheckpoint(checkpoint) === 'presentation-failed') {
                    this.feedback('The village was restored and paused, but its display could not be refreshed.', 'error');
                    return;
                }
            } catch (error) {
                if (error instanceof InvalidCheckpointError) {
                    const problem = error instanceof IncompatibleCheckpointError ? incompatible : invalid;
                    this.feedback(`${problem} The current village is still active.`, 'error');
                } else {
                    this.feedback('Load could not prepare the saved village. The current village is still active. Try again after refreshing.', 'error');
                }
                return;
            }
            this.feedback('Village loaded and paused.');
        });
    }

    remove(): Promise<void> {
        return this.run('Delete', 'Deleting save…', async () => {
            const current = this.observed;
            if (!current || current.saved === null) {
                return;
            }
            if (!this.confirm('Delete the saved village from this browser?')) {
                this.feedback('Delete cancelled.');
                return;
            }
            this.observe(await this.slot.remove(current.revision));
            this.feedback('Save deleted.');
        });
    }

    dispose(): void {
        this.disposed = true;
    }

    private observe(current: SaveSlotSnapshot): ReadableWorldCheckpoint | undefined {
        this.observed = current;
        this.legacySlot = false;
        if (current.saved === null) {
            this.summary = 'No saved village.';
            return;
        }
        const value = current.saved;
        if (typeof value !== 'object' || value === null || !('checkpoint' in value) || typeof value.checkpoint !== 'string'
            || !('savedAt' in value) || typeof value.savedAt !== 'number' || !Number.isSafeInteger(value.savedAt)
            || value.savedAt < 0 || value.savedAt > 8.64e15) {
            this.summary = invalid;
            return;
        }
        try {
            const checkpoint = decodeWorldCheckpoint(value.checkpoint);
            this.legacySlot = checkpoint.schemaVersion !== CHECKPOINT_VERSION;
            this.summary = savedSummary(checkpoint, value.savedAt);
            return checkpoint;
        } catch (error) {
            this.summary = error instanceof IncompatibleCheckpointError ? incompatible : invalid;
            return;
        }
    }

    private async run(action: string, progress: string, work: () => Promise<void>): Promise<void> {
        if (this.busy || this.disposed) {
            return;
        }
        this.busy = true;
        this.feedback(progress);
        this.publish();
        try {
            await work();
        } catch (error) {
            if (error instanceof SaveStorageError) {
                if (error.problem === 'conflict' && !this.disposed) {
                    try {
                        this.observe(await this.slot.read());
                    } catch {
                        this.observed = undefined;
                    }
                }
                if (!this.observed) {
                    this.summary = 'Save status unavailable.';
                }
                this.feedback(storageMessage(error, action), 'error');
            } else {
                this.feedback(`${action} could not finish. Try again.`, 'error');
            }
        } finally {
            this.busy = false;
            this.publish();
        }
    }

    private feedback(message: string, tone: PersistenceView['tone'] = 'status'): void {
        this.message = message;
        this.tone = tone;
    }

    private publish(): void {
        if (this.disposed) {
            return;
        }
        const usable = !this.busy && this.observed !== undefined;
        const occupied = usable && this.observed?.saved !== null;
        this.render({
            summary: this.summary,
            message: this.message,
            tone: this.tone,
            busy: this.busy,
            canSave: usable,
            canLoad: occupied,
            canDelete: occupied
        });
    }
}

function savedSummary(checkpoint: ReadableWorldCheckpoint, savedAt: number): string {
    const time = timeAtTick(checkpoint.world.tick);
    const localDate = new Date(savedAt).toLocaleString();
    const legacy = checkpoint.schemaVersion === 1 ? ' · Legacy save (relationships start neutral, memories start empty)'
        : checkpoint.schemaVersion === 2 ? ' · Legacy save (memories start empty)' : '';
    return `Saved Day ${time.day} ${formatTime(time)} · Tick ${checkpoint.world.tick} · ${localDate}${legacy}`;
}
