import type { SimulationEvent } from './events';

export type RelationshipBand = 'wary' | 'neutral' | 'warm';
export type ReplyTone = 'friendly' | 'neutral' | 'unpleasant';

export interface Relationship {
    readonly fromId: string;
    readonly toId: string;
    readonly score: number;
}

type SpokenReply = Pick<Extract<SimulationEvent, { type: 'conversation_reply_spoken' }>,
    'type' | 'id' | 'actorId' | 'targetId'> & { readonly tone: ReplyTone };

export function relationshipBand(score: number): RelationshipBand {
    if (!Number.isInteger(score) || score < -10 || score > 10) {
        throw new RangeError('Expected an integer relationship score from -10 to 10.');
    }
    return score <= -3 ? 'wary' : score >= 3 ? 'warm' : 'neutral';
}

function nextScore(score: number, tone: ReplyTone): number {
    switch (tone) {
        case 'friendly': return Math.min(10, score + 1);
        case 'neutral': return score;
        case 'unpleasant': return Math.max(-10, score - 1);
        default: throw new RangeError('Invalid spoken reply tone.');
    }
}

/** One roster per village run. A missing edge between distinct residents means zero. */
export class Relationships {
    private readonly order = new Map<string, number>();
    private readonly scores = new Map<string, Map<string, number>>();
    private lastReplyId = 0;

    constructor(residentIds: readonly string[]) {
        for (const id of residentIds) {
            if (typeof id !== 'string' || !id.trim() || this.order.has(id)) {
                throw new RangeError('Expected unique, nonempty resident IDs.');
            }
            this.order.set(id, this.order.size);
        }
    }

    score(fromId: string, toId: string): number {
        if (fromId === toId || !this.order.has(fromId) || !this.order.has(toId)) {
            throw new RangeError('Expected two distinct residents in the roster.');
        }
        return this.scores.get(fromId)?.get(toId) ?? 0;
    }

    /** Consume committed replies synchronously in journal order. Other events may leave gaps in IDs. */
    applySpokenReply(reply: SpokenReply): { previousScore: number; score: number } | undefined {
        if (reply.type !== 'conversation_reply_spoken' || !Number.isSafeInteger(reply.id) || reply.id < 1) {
            throw new RangeError('Expected a committed reply with a positive event ID.');
        }
        const { targetId: listener, actorId: speaker } = reply;
        const score = this.score(listener, speaker);
        const next = nextScore(score, reply.tone);
        if (reply.id <= this.lastReplyId) {
            return;
        }
        // Neutral and saturated turns also consume their event ID.
        this.lastReplyId = reply.id;
        if (score === next) {
            return;
        }
        const outgoing = this.scores.get(listener) ?? new Map<string, number>();
        if (next === 0) {
            outgoing.delete(speaker);
            if (outgoing.size === 0) {
                this.scores.delete(listener);
            }
        } else {
            outgoing.set(speaker, next);
            this.scores.set(listener, outgoing);
        }
        return { previousScore: score, score: next };
    }

    /** Install validated rows and retire event IDs already allocated in this continuation. */
    restore(rows: readonly Relationship[], nextEventId: number): void {
        this.reset();
        for (const { fromId, toId, score } of rows) {
            const outgoing = this.scores.get(fromId) ?? new Map<string, number>();
            outgoing.set(toId, score);
            this.scores.set(fromId, outgoing);
        }
        this.lastReplyId = nextEventId - 1;
    }

    /** Detached, nonzero edges in roster order. Scores within the neutral band can be nonzero. */
    snapshot(): readonly Relationship[] {
        const rows: Relationship[] = [];
        for (const [fromId, targets] of this.scores) {
            for (const [toId, score] of targets) {
                rows.push(Object.freeze({ fromId, toId, score }));
            }
        }
        const compare = (a: string, b: string) => this.order.get(a)! - this.order.get(b)!;
        return Object.freeze(rows.sort((a, b) => compare(a.fromId, b.fromId) || compare(a.toId, b.toId)));
    }

    reset(): void {
        this.scores.clear();
        this.lastReplyId = 0;
    }
}
