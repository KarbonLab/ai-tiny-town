import { describe, expect, it, vi } from 'vitest';
import type { DecisionProvider, ProviderDecisionResult } from '../../src/agent/DecisionProvider';
import { SaveStorageError, type SavedCheckpoint, type SaveSlot, type SaveSlotSnapshot } from '../../src/game/persistence/IndexedDbSaveSlot';
import { PersistenceControls, type PersistenceView, type RestorePresentation } from '../../src/game/persistence/PersistenceControls';
import { VillageSession } from '../../src/game/VillageSession';
import { CHECKPOINT_VERSION, decodeWorldCheckpoint, encodeWorldCheckpoint, type WorldCheckpoint } from '../../src/simulation/checkpointSchema';
import type { WorldOptions } from '../../src/simulation/World';

const savedAt = 1_800_000_000_000;
const meeting: WorldOptions = {
    markers: [
        { locationId: 'inn', x: 48, y: 32 },
        { locationId: 'spawn_farmer', x: 48, y: 32, category: 'spawn' },
        { locationId: 'spawn_merchant', x: 52, y: 32, category: 'spawn' },
        { locationId: 'spawn_blacksmith', x: 56, y: 32, category: 'spawn' }
    ],
    walk: { width: 16, height: 6, tileWidth: 16, tileHeight: 16, blocked: Array<boolean>(96).fill(false) }
};

function deferred() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => { release = resolve; });
    return { promise, release };
}

class SlotDouble implements SaveSlot {
    snapshot: SaveSlotSnapshot = { revision: 0, saved: null };
    nextRead?: Promise<void>;
    nextWrite?: Promise<void>;
    error?: SaveStorageError;
    writes = 0;
    removes = 0;

    async read(): Promise<SaveSlotSnapshot> {
        const read = this.nextRead;
        this.nextRead = undefined;
        await read;
        if (this.error) throw this.error;
        return structuredClone(this.snapshot);
    }

    write(revision: number, saved: SavedCheckpoint): Promise<SaveSlotSnapshot> {
        this.writes += 1;
        return this.replace(revision, saved);
    }

    remove(revision: number): Promise<SaveSlotSnapshot> {
        this.removes += 1;
        return this.replace(revision, null);
    }

    private async replace(revision: number, saved: SavedCheckpoint | null): Promise<SaveSlotSnapshot> {
        const write = this.nextWrite;
        this.nextWrite = undefined;
        await write;
        if (this.error) throw this.error;
        if (revision !== this.snapshot.revision) throw new SaveStorageError('conflict');
        this.snapshot = { revision: revision + 1, saved };
        return structuredClone(this.snapshot);
    }
}

let nextRun = 1;

function makeSession(options?: WorldOptions): VillageSession {
    return new VillageSession(options, () => `run-${nextRun++}`);
}

function setup(session = makeSession(), slot = new SlotDouble(), presentation: RestorePresentation = 'restored') {
    const views: PersistenceView[] = [];
    const confirm = vi.fn((_prompt: string) => true);
    const restore = vi.fn((save: WorldCheckpoint) => {
        session.restoreCheckpoint(save);
        return presentation;
    });
    const control = new PersistenceControls(slot, {
        exportCheckpoint: () => session.exportCheckpoint(),
        restoreCheckpoint: restore
    }, confirm, (view) => views.push(view), () => savedAt);
    return { control, session, slot, confirm, restore, view: () => views[views.length - 1] };
}

function storedCheckpoint(slot: SlotDouble): WorldCheckpoint {
    const save = decodeWorldCheckpoint((slot.snapshot.saved as SavedCheckpoint).checkpoint);
    if (save.schemaVersion !== CHECKPOINT_VERSION) throw new Error('Expected a current save');
    return save;
}

describe('persistence controls with a storage double and a live village session', () => {
    it('discovers an empty slot and saves running and paused ticks without changing the world', async () => {
        const { control, session, slot, confirm, view } = setup();
        await control.initialize();
        expect(view()).toMatchObject({ summary: 'No saved village.', canSave: true, canLoad: false, canDelete: false });
        session.frame(100, 100);
        const running = session.exportCheckpoint();
        await control.save();
        expect(confirm).not.toHaveBeenCalled();
        expect(session.running).toBe(true);
        expect(session.exportCheckpoint()).toEqual(running);
        expect(storedCheckpoint(slot)).toEqual(running);
        expect(view().summary).toContain('Saved Day 1 08:00:15 · Tick 1');
        expect(view().summary).toContain(new Date(savedAt).toLocaleString());
        expect(view()).toMatchObject({ message: 'Village saved.', canLoad: true, canDelete: true });

        session.togglePlay();
        session.stepOnce();
        const paused = session.exportCheckpoint();
        confirm.mockReturnValueOnce(false);
        await control.save();
        expect(confirm).toHaveBeenLastCalledWith('Overwrite the existing village save?');
        expect(storedCheckpoint(slot)).toEqual(running);
        expect(view().message).toBe('Save cancelled.');
        await control.save();
        expect(storedCheckpoint(slot)).toEqual(paused);
        expect(session.exportCheckpoint()).toEqual(paused);
        expect(session.running).toBe(false);
    });

    it('confirms Load, handles cancellation, and restores paused at the exact saved tick', async () => {
        const { control, session, confirm, view, restore } = setup();
        await control.initialize();
        session.world.advance(24);
        await control.save();
        session.world.advance(40);
        const abandoned = session.world;
        confirm.mockReturnValueOnce(false);
        await control.load();
        expect(restore).not.toHaveBeenCalled();
        expect(session.world).toBe(abandoned);
        expect(session.world.snapshot().tick).toBe(64);
        expect(view().message).toBe('Load cancelled.');
        await control.load();
        expect(restore).toHaveBeenCalledOnce();
        expect(session.world.snapshot().tick).toBe(24);
        expect(session.running).toBe(false);
        expect(view().message).toBe('Village loaded and paused.');
        session.frame(1_000, 100);
        expect(session.world.snapshot().tick).toBe(24);
        session.stepOnce();
        expect(session.world.snapshot().tick).toBe(25);
        session.togglePlay();
        expect(session.running).toBe(true);
        expect(session.world.snapshot().tick).toBe(25);
        session.frame(100, 100);
        expect(session.world.snapshot().tick).toBe(26);
    });

    it('preserves a save through reset and refresh, and deletes only the saved payload', async () => {
        const first = setup();
        await first.control.initialize();
        first.session.world.advance(8);
        await first.control.save();
        const saved = storedCheckpoint(first.slot);
        first.session.reset();
        expect(storedCheckpoint(first.slot)).toEqual(saved);
        const refreshed = setup(makeSession(), first.slot);
        await refreshed.control.initialize();
        expect(refreshed.session.world.snapshot().tick).toBe(0);
        expect(refreshed.session.runId).not.toBe(saved.runId);
        expect(refreshed.view().canLoad).toBe(true);
        await refreshed.control.load();
        expect(refreshed.session.runId).toBe(saved.runId);
        expect(refreshed.session.world.snapshot().tick).toBe(8);
        const live = refreshed.session.exportCheckpoint();
        refreshed.confirm.mockReturnValueOnce(false);
        await refreshed.control.remove();
        expect(refreshed.slot.snapshot.saved).not.toBeNull();
        expect(refreshed.view().message).toBe('Delete cancelled.');
        await refreshed.control.remove();
        expect(refreshed.slot.snapshot.saved).toBeNull();
        expect(refreshed.session.exportCheckpoint()).toEqual(live);
        expect(refreshed.view()).toMatchObject({ summary: 'No saved village.', message: 'Save deleted.', canLoad: false });
    });

    it('uses the confirmed revision and refreshes the status after a stale-tab conflict', async () => {
        const a = setup();
        const b = setup(makeSession(), a.slot);
        await a.control.initialize();
        await b.control.initialize();
        a.session.world.advance(6);
        await a.control.save();
        await b.control.save();
        expect(b.confirm).not.toHaveBeenCalled();
        expect(b.view()).toMatchObject({ tone: 'error', message: expect.stringContaining('Another tab changed the save') });
        expect(b.view().summary).toContain('Tick 6');
        expect(storedCheckpoint(a.slot).runId).toBe(a.session.runId);
        await b.control.save();
        expect(b.confirm).toHaveBeenLastCalledWith('Overwrite the existing village save?');
        expect(storedCheckpoint(a.slot).runId).toBe(b.session.runId);
        await a.control.remove();
        expect(a.view().message).toContain('Another tab changed the save');
        expect(storedCheckpoint(a.slot).runId).toBe(b.session.runId);
    });

    it('shows progress, rejects overlapping actions, and waits for commit to report success', async () => {
        const { control, session, slot, view } = setup();
        await control.initialize();
        const first = deferred();
        slot.nextWrite = first.promise;
        session.world.advance(2);
        const writing = control.save();
        expect(view()).toMatchObject({ busy: true, canSave: false, canLoad: false, canDelete: false, message: 'Saving village…' });
        expect(slot.snapshot.saved).toBeNull();
        session.world.advance(4);
        await Promise.all([control.save(), control.load(), control.remove()]);
        expect(slot.writes).toBe(1);
        expect(slot.removes).toBe(0);
        first.release();
        await writing;
        expect(storedCheckpoint(slot).world.tick).toBe(2);
        expect(session.world.snapshot().tick).toBe(6);
        expect(view().message).toBe('Village saved.');

        const deletion = deferred();
        slot.nextWrite = deletion.promise;
        const deleting = control.remove();
        expect(view().message).toBe('Deleting save…');
        expect(slot.snapshot.saved).not.toBeNull();
        deletion.release();
        await deleting;
        expect(view().message).toBe('Save deleted.');
    });

    it('reports storage denial, quota and a failed deletion with the last save intact', async () => {
        const { control, slot, view } = setup();
        slot.error = new SaveStorageError('denied');
        await control.initialize();
        expect(view()).toMatchObject({ canSave: false, tone: 'error', message: expect.stringContaining('storage is blocked') });
        slot.error = undefined;
        await control.initialize();
        await control.save();
        const previous = structuredClone(slot.snapshot);
        slot.error = new SaveStorageError('quota');
        await control.save();
        expect(slot.snapshot).toEqual(previous);
        expect(view()).toMatchObject({ tone: 'error', message: expect.stringContaining('storage is full') });
        slot.error = new SaveStorageError('transaction');
        await control.remove();
        expect(slot.snapshot).toEqual(previous);
        expect(view()).toMatchObject({ canLoad: true, tone: 'error', message: 'Delete could not finish. Try again.' });
    });

    it('reports a missing save if another tab deleted it after discovery', async () => {
        const { control, slot, view, session, confirm } = setup();
        await control.initialize();
        await control.save();
        slot.snapshot = { revision: 2, saved: null };
        const world = session.world;
        await control.load();
        expect(confirm).not.toHaveBeenCalled();
        expect(session.world).toBe(world);
        expect(view()).toMatchObject({ summary: 'No saved village.', message: 'The current village is still active.', canLoad: false });
    });

    it.each([
        ['malformed JSON', () => '{', 'checkpoint is invalid', false],
        ['unsupported version', (save: WorldCheckpoint) => JSON.stringify({ ...save, schemaVersion: 4 }), 'incompatible', false],
        ['incompatible village', (save: WorldCheckpoint) => JSON.stringify({ ...save, villageRevision: 'another-village' }), 'incompatible', true],
        ['invalid simulation data', (save: WorldCheckpoint) => {
            save.world.journal.nextEventId += 10;
            return encodeWorldCheckpoint(save);
        }, 'checkpoint is invalid', true]
    ] as const)('reports %s and keeps the live village', async (_label, encode, message, preparesCandidate) => {
        const { session, slot, control, restore, view } = setup();
        session.world.advance(5);
        const live = session.world;
        const checkpoint = session.exportCheckpoint();
        slot.snapshot = { revision: 1, saved: { checkpoint: encode(structuredClone(checkpoint)), savedAt } };
        await control.initialize();
        await control.load();
        expect(session.world).toBe(live);
        expect(session.exportCheckpoint()).toEqual(checkpoint);
        expect(restore).toHaveBeenCalledTimes(preparesCandidate ? 1 : 0);
        expect(view()).toMatchObject({ tone: 'error', canDelete: true });
        expect(`${view().summary} ${view().message}`).toContain(message);
    });

    it('distinguishes a display failure after adoption from a failed load', async () => {
        const { control, session, view } = setup(makeSession(), new SlotDouble(), 'presentation-failed');
        await control.initialize();
        await control.save();
        const old = session.world;
        old.advance(5);
        await control.load();
        expect(session.world).not.toBe(old);
        expect(session.world.snapshot().tick).toBe(0);
        expect(session.running).toBe(false);
        expect(view()).toMatchObject({
            tone: 'error',
            message: 'The village was restored and paused, but its display could not be refreshed.'
        });
    });

    it('does not adopt a load when the scene was disposed while reading storage', async () => {
        const { control, slot, restore, confirm } = setup();
        await control.initialize();
        await control.save();
        const read = deferred();
        slot.nextRead = read.promise;
        const loading = control.load();
        control.dispose();
        read.release();
        await loading;
        expect(restore).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
    });

    it('does not flush a buffered proposal on Save and rejects its old identity after Load', async () => {
        const { session, control, slot } = setup(makeSession(meeting));
        const callbacks: Array<{ signal: AbortSignal; resolve(result: ProviderDecisionResult): void }> = [];
        const requestDecision: DecisionProvider['requestDecision'] = (_request, signal) => new Promise((resolve) => {
            callbacks.push({ signal, resolve });
        });
        session.decisions.useProvider({ id: 'double', model: null, requestDecision, requestGreeting: requestDecision });
        expect(session.world.goTo('farmer', 'inn').ok).toBe(true);
        expect(session.world.goTo('merchant', 'inn').ok).toBe(true);
        while (session.world.greetingRequests().length === 0 && session.world.snapshot().tick < 60) session.world.step();
        const original = session.world.greetingRequests()[0];
        session.frame(0, 100);
        callbacks[0].resolve({ status: 'success', reply: { action: 'greet', text: 'Old buffered greeting.' } });
        await Promise.resolve();
        expect(session.decisions.diagnostics().buffered).toBe(1);
        await control.initialize();
        await control.save();
        expect(session.world.snapshot().tick).toBe(original.openingTick);
        expect(session.world.events().some((event) => event.type === 'greeting_spoken')).toBe(false);
        expect(storedCheckpoint(slot).world.greetingRequests).toEqual([original]);
        await control.load();
        expect(session.world.submitGreeting({
            ...original, action: 'greet', text: 'Old buffered greeting.', providerId: 'double', model: null
        })).toEqual({ ok: false, reason: 'stale_session' });
        expect(session.decisions.diagnostics().buffered).toBe(0);
        session.frame(500, 100);
        expect(callbacks).toHaveLength(1);
        session.togglePlay();
        expect(callbacks).toHaveLength(2);
        callbacks[1].resolve({ status: 'success', reply: { action: 'greet', text: 'New greeting.' } });
        await Promise.resolve();
        session.frame(0, 100);
        expect(session.world.events().filter((event) => event.type === 'greeting_spoken')).toEqual([
            expect.objectContaining({ text: 'New greeting.', appliedTick: original.openingTick })
        ]);
    });

    it('saves an accepted draft, then loads it and speaks it exactly once on the saved due tick', async () => {
        const { control, session } = setup(makeSession({ ...meeting, greetingMode: 'external' }));
        session.world.goTo('farmer', 'inn');
        session.world.goTo('merchant', 'inn');
        while (session.world.greetingRequests().length === 0 && session.world.snapshot().tick < 60) session.world.step();
        const request = session.world.greetingRequests()[0];
        expect(session.world.submitGreeting({ ...request, action: 'greet', text: 'Hello.', providerId: 'fixture', model: null }).ok).toBe(true);
        const reply = session.world.replyRequests()[0];
        const { requestId, sessionId, conversationId, encounterId, turn, actorId, targetId } = reply;
        expect(session.world.submitReply({ requestId, sessionId, conversationId, encounterId, turn, actorId, targetId, action: 'reply', tone: 'neutral', text: 'Saved draft.', providerId: 'fixture', model: null }).ok).toBe(true);
        await control.initialize();
        await control.save();
        session.reset();
        await control.load();
        expect(session.world.acceptedReplyDrafts()[0]).toMatchObject({ requestId: reply.requestId, text: 'Saved draft.' });
        expect(session.world.events().some((event) => event.type === 'conversation_reply_spoken')).toBe(false);
        while (session.world.snapshot().tick < reply.earliestSpeechTick) session.stepOnce();
        expect(session.world.events().filter((event) => event.type === 'conversation_reply_spoken')).toEqual([
            expect.objectContaining({ requestId: reply.requestId, text: 'Saved draft.', appliedTick: reply.earliestSpeechTick })
        ]);
    });
});

const legacySlots = import.meta.glob<string>(
    '../simulation/fixtures/{m012,m013}-accepted-reply.json', { query: '?raw', import: 'default', eager: true }
);

it.each(['m012', 'm013'])('keeps a genuine %s slot intact until a confirmed successful save', async (milestone) => {
    const fixture = legacySlots[`../simulation/fixtures/${milestone}-accepted-reply.json`];
    const legacy = decodeWorldCheckpoint(fixture);
    const options: WorldOptions = {
        ...meeting,
        markers: [...meeting.markers.slice(0, 1), { locationId: 'gate', x: 200, y: 32 }, ...meeting.markers.slice(1)],
        greetingMode: 'external'
    };
    const session = makeSession(options);
    const slot = new SlotDouble();
    slot.snapshot = { revision: 1, saved: { checkpoint: fixture, savedAt } };
    const { control, confirm, view } = setup(session, slot);
    await control.initialize();
    expect(view().summary).toContain('memories start empty');
    await control.load();
    expect(view().message).toBe('Village loaded and paused.');
    expect(session.world.acceptedReplyDrafts()).toHaveLength(1);
    expect(slot.writes).toBe(0);
    expect(slot.snapshot.saved).toEqual({ checkpoint: fixture, savedAt });

    confirm.mockReturnValueOnce(false);
    await control.save();
    expect(confirm).toHaveBeenLastCalledWith('Upgrade the existing village save? Older builds cannot load the upgraded save.');
    expect(slot.writes).toBe(0);
    slot.snapshot = { ...slot.snapshot, revision: 2 };
    await control.save();
    expect(view().message).toContain('Another tab changed the save');
    expect(slot.snapshot.saved).toEqual({ checkpoint: fixture, savedAt });
    slot.error = new SaveStorageError('quota');
    await control.save();
    expect(view().message).toContain('storage is full');
    expect(slot.snapshot.saved).toEqual({ checkpoint: fixture, savedAt });
    slot.error = undefined;
    await control.save();
    expect(storedCheckpoint(slot).world.relationships).toEqual(legacy.schemaVersion === 2 ? legacy.world.relationships : []);
    expect(storedCheckpoint(slot).world.memories).toEqual([]);
    expect(storedCheckpoint(slot).world.replies[0].request.context.memories).toEqual([]);
    expect(slot.snapshot.revision).toBe(3);
});
