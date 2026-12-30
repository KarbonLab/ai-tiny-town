import {
    GREETING_TEXT_MAX, parseConversationReply, recallFitsByteLimit, REPLY_MEMORY_LIMITS,
    type RecalledMemory, type ReplyTone
} from '../shared/decisions';
import type { SimulationEvent } from './events';
import { MAX_REPRESENTABLE_TICK, TICKS_PER_DAY } from './SimulationClock';

/** Simulation-owned bounds for stored memories and a single reply's recall. */
export const MEMORY_LIMITS = Object.freeze({
    perResident: 24,
    perCounterpart: 4,
    perReply: REPLY_MEMORY_LIMITS.count,
    quoteLength: GREETING_TEXT_MAX,
    recallBytes: REPLY_MEMORY_LIMITS.serializedBytes
});

/** World supplies these fields only after a reply is committed to speech. */
export type CommittedMemoryReply = Pick<
    Extract<SimulationEvent, { type: 'conversation_reply_spoken' }>,
    'type' | 'id' | 'conversationId' | 'turn' | 'tick' | 'actorId' | 'targetId' | 'text' | 'source' | 'tone'
>;

type MemorySource = RecalledMemory['source'];

interface MemoryEvidence {
    readonly eventId: number;
    readonly conversationId: number;
    readonly turn: CommittedMemoryReply['turn'];
    readonly tick: number;
}

/** A listener's experience of hearing a reply. The quote is attributed dialogue. */
export interface IndividualMemory {
    readonly id: number;
    readonly ownerId: string;
    readonly counterpartId: string;
    readonly text: string;
    readonly source: MemorySource;
    readonly tone: ReplyTone;
    readonly importance: number;
    readonly first: MemoryEvidence;
    readonly latestReinforcement: MemoryEvidence | null;
}

export const MEMORY_BASE_IMPORTANCE = Object.freeze({ rules: 2, model: 4 });
export const MAX_MEMORY_IMPORTANCE = 5;
const RECENT_MEMORY_VIEW_LIMIT = 3;

function lastObservation(memory: IndividualMemory): MemoryEvidence {
    return memory.latestReinforcement ?? memory.first;
}

function effectiveImportance(memory: IndividualMemory, tick: number): number {
    const elapsedDays = Math.floor((tick - lastObservation(memory).tick) / TICKS_PER_DAY);
    return Math.max(0, memory.importance - elapsedDays);
}

/** Highest priority first, including a stable tie-break for simultaneous speech. */
function compareRetention(a: IndividualMemory, b: IndividualMemory, tick: number): number {
    return effectiveImportance(b, tick) - effectiveImportance(a, tick)
        || lastObservation(b).tick - lastObservation(a).tick
        || b.first.tick - a.first.tick
        || a.id - b.id;
}

function isSerial(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0;
}

export class IndividualMemories {
    private readonly rosterOrder = new Map<string, number>();
    private readonly byOwner = new Map<string, Map<string, IndividualMemory[]>>();
    private lastReplyId = 0;
    private lastReplyTick = 0;

    constructor(residentIds: readonly string[]) {
        for (const id of residentIds) {
            if (typeof id !== 'string' || !id.trim() || this.rosterOrder.has(id)) {
                throw new RangeError('Expected unique, nonempty resident IDs.');
            }
            this.rosterOrder.set(id, this.rosterOrder.size);
        }
    }

    /**
     * Consume committed speech in journal order. World owns conversation eligibility
     * and the one legal reply per listener in the current three-turn sequence.
     */
    applySpokenReply(reply: CommittedMemoryReply): void {
        const { id, type, actorId: counterpartId, targetId: ownerId, tick, source, text, conversationId, turn } = reply;
        if (type !== 'conversation_reply_spoken' || !isSerial(id) || !isSerial(conversationId)
            || (turn !== 2 && turn !== 3)) {
            throw new RangeError('Expected a committed reply with valid event and conversation provenance.');
        }
        this.validatePair(ownerId, counterpartId);
        if (source !== 'rules' && source !== 'model' && source !== 'fallback') {
            throw new RangeError('Expected a supported spoken reply source.');
        }
        const parsed = parseConversationReply({ action: 'reply', text, tone: reply.tone });
        if (!parsed.ok || parsed.text !== text) {
            throw new RangeError('Expected an exact, valid spoken quote and reply tone.');
        }
        if (id <= this.lastReplyId) {
            return;
        }
        this.validateTick(tick);
        this.lastReplyId = id;
        this.lastReplyTick = tick;
        if (source === 'fallback') {
            return;
        }

        const evidence = Object.freeze({ eventId: id, conversationId, turn, tick });
        const baseImportance = MEMORY_BASE_IMPORTANCE[source];
        const buckets = this.byOwner.get(ownerId) ?? new Map<string, IndividualMemory[]>();
        let count = 0;
        for (const [counterpart, memories] of buckets) {
            const live = memories.filter(memory => effectiveImportance(memory, tick) > 0);
            if (live.length === 0) {
                buckets.delete(counterpart);
            } else {
                buckets.set(counterpart, live);
                count += live.length;
            }
        }

        const bucket = buckets.get(counterpartId) ?? [];
        const matchIndex = bucket.findIndex(memory => memory.source === source && memory.tone === parsed.tone && memory.text === text);
        if (matchIndex !== -1) {
            const match = bucket[matchIndex];
            bucket[matchIndex] = Object.freeze({
                ...match,
                importance: Math.min(MAX_MEMORY_IMPORTANCE, Math.max(baseImportance, effectiveImportance(match, tick) + 1)),
                latestReinforcement: evidence
            });
            return;
        }

        bucket.push(Object.freeze({
            id, ownerId, counterpartId, text, source, tone: parsed.tone,
            importance: baseImportance, first: evidence, latestReinforcement: null
        }));
        if (bucket.length > MEMORY_LIMITS.perCounterpart) {
            bucket.sort((a, b) => compareRetention(a, b, tick));
            bucket.pop();
        } else {
            count += 1;
        }
        buckets.set(counterpartId, bucket);
        if (count > MEMORY_LIMITS.perResident) {
            this.evictWeakest(buckets, bucket[0], tick);
        }
        this.byOwner.set(ownerId, buckets);
    }

    /** Freeze a bounded recall of this counterpart's earlier replies at the supplied simulation tick. */
    recall(ownerId: string, counterpartId: string, tick: number, currentConversationId: number): readonly RecalledMemory[] {
        this.validatePair(ownerId, counterpartId);
        this.validateTick(tick);
        if (!isSerial(currentConversationId)) {
            throw new RangeError('Expected a positive current conversation ID.');
        }

        const bucket = this.byOwner.get(ownerId)?.get(counterpartId) ?? [];
        const candidates = bucket
            .filter(memory => lastObservation(memory).conversationId !== currentConversationId && effectiveImportance(memory, tick) > 0)
            .sort((a, b) => compareRetention(a, b, tick))
            .slice(0, MEMORY_LIMITS.perReply);

        const selected: RecalledMemory[] = [];
        for (const { source, tone, text } of candidates) {
            selected.push(Object.freeze({ source, tone, text }));
            if (!recallFitsByteLimit(selected)) {
                selected.pop();
                break;
            }
        }
        return Object.freeze(selected);
    }

    /** The latest live observations for one resident, independent of inference recall. */
    recent(ownerId: string, tick: number): readonly IndividualMemory[] {
        this.validateTick(tick);
        const buckets = this.byOwner.get(ownerId);
        const rows = buckets ? [...buckets.values()].flat() : [];
        return Object.freeze(rows.filter(memory => effectiveImportance(memory, tick) > 0)
            .sort((a, b) => lastObservation(b).eventId - lastObservation(a).eventId)
            .slice(0, RECENT_MEMORY_VIEW_LIMIT));
    }

    /** A detached immutable snapshot of stored rows, including rows awaiting lazy expiry. */
    snapshot(): readonly IndividualMemory[] {
        const rows = [...this.byOwner.values()].flatMap(buckets => [...buckets.values()].flat());
        const order = this.rosterOrder;
        rows.sort((a, b) => order.get(a.ownerId)! - order.get(b.ownerId)!
            || order.get(a.counterpartId)! - order.get(b.counterpartId)!
            || a.id - b.id);
        return Object.freeze(rows);
    }

    /** Install semantically validated rows and retire the entire saved journal sequence. */
    restore(rows: readonly IndividualMemory[], nextEventId: number, tick: number): void {
        this.reset();
        for (const row of rows) {
            const buckets = this.byOwner.get(row.ownerId) ?? new Map<string, IndividualMemory[]>();
            const bucket = buckets.get(row.counterpartId) ?? [];
            bucket.push(Object.freeze({
                ...row,
                first: Object.freeze({ ...row.first }),
                latestReinforcement: row.latestReinforcement && Object.freeze({ ...row.latestReinforcement })
            }));
            buckets.set(row.counterpartId, bucket);
            this.byOwner.set(row.ownerId, buckets);
        }
        this.lastReplyId = nextEventId - 1;
        this.lastReplyTick = tick;
    }

    reset(): void {
        this.byOwner.clear();
        this.lastReplyId = 0;
        this.lastReplyTick = 0;
    }

    private evictWeakest(buckets: Map<string, IndividualMemory[]>, weakest: IndividualMemory, tick: number): void {
        for (const memories of buckets.values()) {
            for (const memory of memories) {
                if (compareRetention(memory, weakest, tick) > 0) {
                    weakest = memory;
                }
            }
        }
        const bucket = buckets.get(weakest.counterpartId)!;
        bucket.splice(bucket.indexOf(weakest), 1);
        if (bucket.length === 0) {
            buckets.delete(weakest.counterpartId);
        }
    }

    private validatePair(ownerId: string, counterpartId: string): void {
        if (ownerId === counterpartId || !this.rosterOrder.has(ownerId) || !this.rosterOrder.has(counterpartId)) {
            throw new RangeError('Expected two distinct residents in the roster.');
        }
    }

    private validateTick(tick: number): void {
        if (!Number.isSafeInteger(tick) || tick < this.lastReplyTick || tick > MAX_REPRESENTABLE_TICK) {
            throw new RangeError('Expected a simulation tick at or after the latest committed reply.');
        }
    }
}
