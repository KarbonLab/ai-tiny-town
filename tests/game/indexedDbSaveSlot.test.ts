import { describe, expect, it, vi } from 'vitest';
import { IndexedDbSaveSlot } from '../../src/game/persistence/IndexedDbSaveSlot';

interface RequestEvents {
    result?: unknown;
    error?: Error;
    onsuccess?(): void;
    onerror?(): void;
    onupgradeneeded?(): void;
    onblocked?(): void;
    transaction?: { abort(): void };
}

/** Event-driven IndexedDB double. A write is staged until transaction completion. */
class DatabaseDouble {
    record?: unknown;
    openError?: Error;
    upgradeError?: Error;
    nextWriteError?: Error;
    failCommit = false;
    blockOpen = false;
    holdCommit = false;
    releaseCommit?: () => void;
    connectionsClosed = 0;
    private created = false;
    private active = false;
    private readonly pending: Array<() => void> = [];

    readonly factory = {
        open: (): RequestEvents => {
            const open: RequestEvents = {};
            queueMicrotask(() => {
                if (this.openError) {
                    open.error = this.openError;
                    open.onerror?.();
                    return;
                }
                if (this.blockOpen) {
                    open.onblocked?.();
                    return;
                }
                open.result = {
                    createObjectStore: () => {
                        if (this.upgradeError) throw this.upgradeError;
                        this.created = true;
                    },
                    transaction: () => this.transaction(),
                    close: () => { this.connectionsClosed += 1; }
                };
                let aborted = false;
                open.transaction = { abort: () => { aborted = true; } };
                if (!this.created) open.onupgradeneeded?.();
                if (!aborted) open.onsuccess?.();
            });
            return open;
        }
    } as unknown as IDBFactory;

    private transaction() {
        const get: RequestEvents = {};
        let pendingValue: unknown;
        let aborted = false;
        const handlers: { onabort?(): void; oncomplete?(): void; onerror?(event: unknown): void; error?: Error } = {};
        const abort = () => {
            aborted = true;
            queueMicrotask(() => {
                handlers.onabort?.();
                this.finish();
            });
        };
        this.pending.push(() => {
            get.result = structuredClone(this.record);
            get.onsuccess?.();
            if (aborted) return;
            const finish = () => {
                if (pendingValue !== undefined && this.nextWriteError) {
                    handlers.onerror?.({ target: { error: this.nextWriteError } });
                    this.nextWriteError = undefined;
                    abort();
                    return;
                }
                if (pendingValue !== undefined && this.failCommit) {
                    this.failCommit = false;
                    handlers.error = new DOMException('interrupted', 'AbortError');
                    abort();
                    return;
                }
                if (pendingValue !== undefined) this.record = pendingValue;
                handlers.oncomplete?.();
                this.finish();
            };
            if (pendingValue !== undefined && this.holdCommit) {
                this.holdCommit = false;
                this.releaseCommit = finish;
            } else {
                queueMicrotask(finish);
            }
        });
        queueMicrotask(() => this.startNext());
        return Object.assign(handlers, {
            abort,
            objectStore: () => ({
                get: () => get,
                put: (value: unknown) => { pendingValue = structuredClone(value); }
            })
        });
    }

    private startNext(): void {
        if (!this.active) {
            const next = this.pending.shift();
            if (next) {
                this.active = true;
                next();
            }
        }
    }

    private finish(): void {
        this.active = false;
        queueMicrotask(() => this.startNext());
    }
}

const first = { checkpoint: '{"fixture":"first"}', savedAt: 1 };
const replacement = { checkpoint: '{"fixture":"replacement"}', savedAt: 2 };

describe('IndexedDbSaveSlot with a transaction double', () => {
    it('reads an empty slot, persists the first save, then atomically overwrites it', async () => {
        const db = new DatabaseDouble();
        const slot = new IndexedDbSaveSlot(() => db.factory);
        expect(await slot.read()).toEqual({ revision: 0, saved: null });
        expect(await slot.write(0, first)).toEqual({ revision: 1, saved: first });
        expect(await slot.write(1, replacement)).toEqual({ revision: 2, saved: replacement });
        expect(await new IndexedDbSaveSlot(() => db.factory).read()).toEqual({ revision: 2, saved: replacement });
        expect(db.connectionsClosed).toBe(4);
    });

    it('resolves writes only after transaction completion and preserves the last committed row on interruption', async () => {
        const db = new DatabaseDouble();
        const slot = new IndexedDbSaveSlot(() => db.factory);
        await slot.write(0, first);
        db.holdCommit = true;
        const done = vi.fn();
        const write = slot.write(1, replacement);
        void write.then(done, () => {});
        await vi.waitFor(() => expect(db.releaseCommit).toBeTypeOf('function'));
        expect(done).not.toHaveBeenCalled();
        expect(db.record).toEqual({ revision: 1, saved: first });
        db.failCommit = true;
        db.releaseCommit!();
        await expect(write).rejects.toMatchObject({ problem: 'transaction' });
        expect(await slot.read()).toEqual({ revision: 1, saved: first });
    });

    it('serializes simultaneous tab writes and rejects a stale overwrite or delete', async () => {
        const db = new DatabaseDouble();
        const a = new IndexedDbSaveSlot(() => db.factory);
        const b = new IndexedDbSaveSlot(() => db.factory);
        const [initialA, initialB] = await Promise.all([a.read(), b.read()]);
        const results = await Promise.allSettled([a.write(initialA.revision, first), b.write(initialB.revision, replacement)]);
        expect(results).toEqual([
            { status: 'fulfilled', value: { revision: 1, saved: first } },
            { status: 'rejected', reason: expect.objectContaining({ problem: 'conflict' }) }
        ]);
        await expect(b.remove(0)).rejects.toMatchObject({ problem: 'conflict' });
        expect(await b.read()).toEqual({ revision: 1, saved: first });
    });

    it('keeps a revision after deletion so an old empty observation cannot create a new save', async () => {
        const db = new DatabaseDouble();
        const slot = new IndexedDbSaveSlot(() => db.factory);
        await slot.write(0, first);
        expect(await slot.remove(1)).toEqual({ revision: 2, saved: null });
        expect(await slot.read()).toEqual({ revision: 2, saved: null });
        await expect(slot.write(0, replacement)).rejects.toMatchObject({ problem: 'conflict' });
        expect(await slot.write(2, replacement)).toEqual({ revision: 3, saved: replacement });
        await expect(slot.remove(1)).rejects.toMatchObject({ problem: 'conflict' });
    });

    it('reports quota errors and keeps the payload on a failed delete', async () => {
        const db = new DatabaseDouble();
        const slot = new IndexedDbSaveSlot(() => db.factory);
        await slot.write(0, first);
        db.nextWriteError = new DOMException('quota', 'QuotaExceededError');
        await expect(slot.write(1, replacement)).rejects.toMatchObject({ problem: 'quota' });
        db.failCommit = true;
        await expect(slot.remove(1)).rejects.toMatchObject({ problem: 'transaction' });
        expect(await slot.read()).toEqual({ revision: 1, saved: first });
    });

    it('reports denied, unavailable, blocked and failed upgrades', async () => {
        const db = new DatabaseDouble();
        const slot = new IndexedDbSaveSlot(() => db.factory);
        db.openError = new DOMException('forbidden', 'SecurityError');
        await expect(slot.read()).rejects.toMatchObject({ problem: 'denied' });
        db.openError = new DOMException('newer schema', 'VersionError');
        await expect(slot.read()).rejects.toMatchObject({ problem: 'unavailable' });
        await expect(new IndexedDbSaveSlot(() => undefined).read()).rejects.toMatchObject({ problem: 'unavailable' });
        db.openError = undefined;
        db.blockOpen = true;
        await expect(slot.read()).rejects.toMatchObject({ problem: 'blocked' });
        db.blockOpen = false;
        db.upgradeError = new DOMException('upgrade', 'AbortError');
        await expect(slot.read()).rejects.toMatchObject({ problem: 'transaction' });
    });

    it('passes opaque checkpoint data to the caller and rejects a damaged revision', async () => {
        const db = new DatabaseDouble();
        const slot = new IndexedDbSaveSlot(() => db.factory);
        db.record = { revision: 3, saved: { checkpoint: 'not JSON' } };
        expect(await slot.read()).toEqual(db.record);
        db.record = { revision: -3, saved: null };
        await expect(slot.read()).rejects.toMatchObject({ problem: 'invalid-record' });
    });
});
