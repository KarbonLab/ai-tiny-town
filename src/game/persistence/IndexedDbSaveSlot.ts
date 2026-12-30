const DATABASE = 'ai-tiny-town-saves';
const DATABASE_VERSION = 1;
const STORE = 'slots';
const KEY = 'village';

export interface SavedCheckpoint {
    readonly checkpoint: string;
    readonly savedAt: number;
}

export interface SaveSlotSnapshot {
    readonly revision: number;
    /** The caller validates the stored payload. Null represents an empty slot. */
    readonly saved: unknown;
}

export interface SaveSlot {
    read(): Promise<SaveSlotSnapshot>;
    write(expectedRevision: number, saved: SavedCheckpoint): Promise<SaveSlotSnapshot>;
    remove(expectedRevision: number): Promise<SaveSlotSnapshot>;
}

type StorageProblem = 'conflict' | 'denied' | 'quota' | 'unavailable' | 'blocked' | 'invalid-record' | 'transaction';

export class SaveStorageError extends Error {
    constructor(readonly problem: StorageProblem) {
        super(problem);
        this.name = 'SaveStorageError';
    }
}

function storageError(error: unknown): SaveStorageError {
    if (error instanceof SaveStorageError) {
        return error;
    }
    const name = error instanceof Error ? error.name : '';
    switch (name) {
        case 'SecurityError':
        case 'NotAllowedError':
            return new SaveStorageError('denied');
        case 'QuotaExceededError':
            return new SaveStorageError('quota');
        case 'VersionError':
            return new SaveStorageError('unavailable');
        default:
            return new SaveStorageError('transaction');
    }
}

function readRecord(value: unknown): SaveSlotSnapshot {
    if (value === undefined) {
        return { revision: 0, saved: null };
    }
    if (value === null || typeof value !== 'object' || !('revision' in value)
        || typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 1) {
        throw new SaveStorageError('invalid-record');
    }
    return { revision: value.revision, saved: 'saved' in value ? value.saved : undefined };
}

/** One origin-local slot. Payload interpretation belongs to the application. */
export class IndexedDbSaveSlot implements SaveSlot {
    constructor(private readonly getFactory: () => IDBFactory | undefined = () => globalThis.indexedDB) {}

    read(): Promise<SaveSlotSnapshot> {
        return this.transact('readonly', (current) => current);
    }

    write(expectedRevision: number, saved: SavedCheckpoint): Promise<SaveSlotSnapshot> {
        return this.replace(expectedRevision, saved);
    }

    remove(expectedRevision: number): Promise<SaveSlotSnapshot> {
        // Keep the revision after purging the payload so old empty-slot observations are stale too.
        return this.replace(expectedRevision, null);
    }

    private replace(expectedRevision: number, saved: SavedCheckpoint | null): Promise<SaveSlotSnapshot> {
        return this.transact('readwrite', (current, store) => {
            if (current.revision !== expectedRevision) {
                throw new SaveStorageError('conflict');
            }
            if (current.revision === Number.MAX_SAFE_INTEGER) {
                throw new SaveStorageError('invalid-record');
            }
            const updated = { revision: current.revision + 1, saved };
            store.put(updated, KEY);
            return updated;
        });
    }

    private open(): Promise<IDBDatabase> {
        return new Promise((resolve, reject) => {
            const factory = this.getFactory();
            if (!factory) {
                reject(new SaveStorageError('unavailable'));
                return;
            }
            const request = factory.open(DATABASE, DATABASE_VERSION);
            let blocked = false;
            request.onblocked = () => {
                blocked = true;
                reject(new SaveStorageError('blocked'));
            };
            request.onupgradeneeded = () => {
                const transaction = request.transaction;
                if (blocked) {
                    transaction?.abort();
                    return;
                }
                try {
                    request.result.createObjectStore(STORE);
                } catch (error) {
                    reject(error);
                    transaction?.abort();
                }
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const database = request.result;
                database.onversionchange = () => database.close();
                if (blocked) {
                    database.close();
                    return;
                }
                resolve(database);
            };
        });
    }

    private async transact(
        mode: IDBTransactionMode,
        apply: (record: SaveSlotSnapshot, store: IDBObjectStore) => SaveSlotSnapshot
    ): Promise<SaveSlotSnapshot> {
        let database: IDBDatabase | undefined;
        try {
            database = await this.open();
            const transaction = database.transaction(STORE, mode);
            return await new Promise((resolve, reject) => {
                let outcome: SaveSlotSnapshot;
                let failure: unknown;
                transaction.oncomplete = () => resolve(outcome);
                transaction.onerror = (event) => {
                    failure ??= (event.target as IDBRequest | null)?.error;
                };
                transaction.onabort = () => reject(failure ?? transaction.error);
                const store = transaction.objectStore(STORE);
                const get = store.get(KEY);
                get.onsuccess = () => {
                    try {
                        outcome = apply(readRecord(get.result), store);
                    } catch (error) {
                        failure = error;
                        transaction.abort();
                    }
                };
            });
        } catch (error) {
            throw storageError(error);
        } finally {
            database?.close();
        }
    }
}
