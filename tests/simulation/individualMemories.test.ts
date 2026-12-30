import { describe, expect, it, vi } from 'vitest';
import { IndividualMemories, MEMORY_LIMITS, type CommittedMemoryReply } from '../../src/simulation/individualMemories';
import { TICKS_PER_DAY } from '../../src/simulation/SimulationClock';

function reply(id: number, overrides: Partial<CommittedMemoryReply> = {}): CommittedMemoryReply {
    return {
        type: 'conversation_reply_spoken',
        id,
        conversationId: id,
        turn: 2,
        tick: 0,
        actorId: 'speaker',
        targetId: 'listener',
        text: 'The forge is nearly ready.',
        source: 'model',
        tone: 'neutral',
        ...overrides
    };
}

const pair = ['listener', 'speaker'] as const;

describe('individual resident memories', () => {
    it('starts empty with roster IDs copied and distinct pairs absent', () => {
        const ids = [...pair];
        const store = new IndividualMemories(ids);
        ids.reverse();
        expect(new IndividualMemories([]).snapshot()).toEqual([]);
        expect(new IndividualMemories(['solo']).snapshot()).toEqual([]);
        expect(store.snapshot()).toEqual([]);
        expect(store.recall(...pair, 0, 1)).toEqual([]);
        expect(store['byOwner'].size).toBe(0);
    });

    it('attributes exact speech and its provenance to the listener alone', () => {
        const store = new IndividualMemories([...pair, 'other']);
        const quote = 'You said I paid you yesterday.';
        store.applySpokenReply(reply(7, { text: quote, conversationId: 3, tick: 42, tone: 'unpleasant' }));
        store.applySpokenReply(reply(9, {
            actorId: 'listener', targetId: 'speaker', conversationId: 3, turn: 3, tick: 59,
            text: 'I remember that differently.', tone: 'friendly'
        }));
        expect(store.snapshot()).toEqual([
            {
                id: 7, ownerId: 'listener', counterpartId: 'speaker', text: quote,
                source: 'model', tone: 'unpleasant', importance: 4,
                first: { eventId: 7, conversationId: 3, turn: 2, tick: 42 }, latestReinforcement: null
            },
            {
                id: 9, ownerId: 'speaker', counterpartId: 'listener', text: 'I remember that differently.',
                source: 'model', tone: 'friendly', importance: 4,
                first: { eventId: 9, conversationId: 3, turn: 3, tick: 59 }, latestReinforcement: null
            }
        ]);
        expect(store.recall('other', 'speaker', 59, 4)).toEqual([]);
    });

    it('rejects blank and duplicate roster IDs, unknown participants and self-directed replies', () => {
        expect(() => new IndividualMemories(['a', 'a'])).toThrow(RangeError);
        expect(() => new IndividualMemories([' '])).toThrow(RangeError);
        const store = new IndividualMemories(pair);
        for (const [actorId, targetId] of [['speaker', 'speaker'], ['unknown', 'listener'], ['speaker', 'unknown']]) {
            expect(() => store.applySpokenReply(reply(4, { actorId, targetId }))).toThrow(RangeError);
            expect(() => store.recall(targetId, actorId, 0, 5)).toThrow(RangeError);
        }
        store.applySpokenReply(reply(1));
        expect(store.snapshot().map(memory => memory.id)).toEqual([1]);
    });

    it('rejects malformed provenance, time, source, tone and non-exact speech before consuming a reply', () => {
        const store = new IndividualMemories(pair);
        const invalidReplies: CommittedMemoryReply[] = [
            reply(0), reply(1.5), reply(Number.MAX_SAFE_INTEGER + 1), reply(2, { conversationId: 0 }),
            reply(2, { tick: -1 }), reply(2, { tick: 1.5 }), reply(2, { tick: NaN }),
            reply(2, { tick: Number.MAX_SAFE_INTEGER }),
            reply(2, { tone: null }), reply(2, { text: '' }), reply(2, { text: ' padded' }),
            reply(2, { text: 'two\nlines' }), reply(2, { text: 'x'.repeat(61) }),
            // @ts-expect-error Exercise non-reply event rejection at runtime.
            reply(2, { type: 'greeting_spoken' }),
            // @ts-expect-error Exercise the reply-turn boundary at runtime.
            reply(2, { turn: 1 }),
            // @ts-expect-error Exercise the supported source guard at runtime.
            reply(2, { source: 'proposed' }),
            // @ts-expect-error The model cannot supply a numeric tone or weight.
            reply(2, { tone: 5 })
        ];
        for (const invalid of invalidReplies) {
            expect(() => store.applySpokenReply(invalid)).toThrow(RangeError);
        }
        store.applySpokenReply(reply(1, { tick: 10, text: 'x'.repeat(MEMORY_LIMITS.quoteLength) }));
        expect(() => store.applySpokenReply(reply(2, { tick: 9 }))).toThrow(RangeError);
        expect(() => store.recall(...pair, 9, 3)).toThrow(RangeError);
        expect(() => store.recall(...pair, 10, 0)).toThrow(RangeError);
        store.applySpokenReply(reply(2, { tick: 10 }));
        expect(store.snapshot()).toHaveLength(2);
    });

    it('admits authored Rules replies at weight two and retires actual fallbacks without reinforcing', () => {
        const store = new IndividualMemories(pair);
        const text = 'Good to see you.';
        store.applySpokenReply(reply(2, { source: 'rules', text }));
        store.applySpokenReply(reply(4, { source: 'fallback', text }));
        store.applySpokenReply(reply(3, { source: 'rules', text }));
        store.applySpokenReply(reply(4, { source: 'rules', text }));
        expect(store.snapshot()).toMatchObject([{ id: 2, importance: 2, latestReinforcement: null }]);

        store.applySpokenReply(reply(5, { source: 'model', text }));
        expect(store.snapshot()).toMatchObject([
            { id: 2, source: 'rules', importance: 2 },
            { id: 5, source: 'model', importance: 4 }
        ]);
    });

    it('reinforces exact repeats once, with a stable key and both original and latest evidence', () => {
        const store = new IndividualMemories(pair);
        store.applySpokenReply(reply(1));
        const reinforcement = reply(3, { tick: 1, conversationId: 2, turn: 3 });
        store.applySpokenReply(reinforcement);
        store.applySpokenReply(reinforcement);
        store.applySpokenReply(reply(2, { tick: 0 }));
        expect(store.snapshot()).toMatchObject([{
            id: 1, importance: 5,
            first: { eventId: 1, conversationId: 1, tick: 0, turn: 2 },
            latestReinforcement: { eventId: 3, conversationId: 2, tick: 1, turn: 3 }
        }]);
        store.applySpokenReply(reply(4, { tick: 2, conversationId: 3 }));
        expect(store.snapshot()).toMatchObject([{
            id: 1, importance: 5, latestReinforcement: { eventId: 4, conversationId: 3, tick: 2 }
        }]);
    });

    it('keeps exact-repeat keys separate by owner, counterpart, source, tone and text', () => {
        const store = new IndividualMemories([...pair, 'other']);
        store.applySpokenReply(reply(1));
        store.applySpokenReply(reply(2, { targetId: 'other' }));
        store.applySpokenReply(reply(3, { actorId: 'other' }));
        store.applySpokenReply(reply(4, { source: 'rules' }));
        store.applySpokenReply(reply(5, { tone: 'friendly' }));
        store.applySpokenReply(reply(6, { text: 'the forge is nearly ready.' }));
        store.applySpokenReply(reply(7, { tick: 1 }));
        expect(store.snapshot().map(memory => [memory.id, memory.latestReinforcement?.eventId])).toEqual([
            [1, 7], [4, undefined], [5, undefined], [6, undefined], [3, undefined], [2, undefined]
        ]);
    });

    it('uses whole elapsed simulation days and reinforces from the decayed importance or the base', () => {
        const store = new IndividualMemories(pair);
        store.applySpokenReply(reply(1, { source: 'rules' }));
        expect(store.recall(...pair, 2 * TICKS_PER_DAY - 1, 10)).toHaveLength(1);
        expect(store.recall(...pair, 2 * TICKS_PER_DAY, 10)).toEqual([]);
        expect(store.snapshot()).toMatchObject([{ id: 1, importance: 2 }]);

        store.applySpokenReply(reply(2, { source: 'rules', tick: TICKS_PER_DAY - 1 }));
        expect(store.snapshot()).toMatchObject([{ id: 1, importance: 3 }]);
        store.applySpokenReply(reply(3, { source: 'rules', tick: 3 * TICKS_PER_DAY - 1 }));
        expect(store.snapshot()).toMatchObject([{ id: 1, importance: 2, latestReinforcement: { eventId: 3 } }]);
        store.applySpokenReply(reply(4, { source: 'rules', tick: 5 * TICKS_PER_DAY - 1 }));
        expect(store.snapshot()).toMatchObject([{ id: 4, importance: 2, latestReinforcement: null }]);
    });

    it('prunes expired rows only for the owner touched by eligible speech', () => {
        const store = new IndividualMemories([...pair, 'other']);
        store.applySpokenReply(reply(1, { actorId: 'other', source: 'rules' }));
        store.applySpokenReply(reply(2, { actorId: 'other', targetId: 'speaker', source: 'rules' }));
        store.applySpokenReply(reply(3, { tick: 2 * TICKS_PER_DAY, source: 'fallback' }));
        expect(store.snapshot().map(memory => memory.id)).toEqual([1, 2]);
        store.applySpokenReply(reply(4, { tick: 2 * TICKS_PER_DAY }));
        expect(store.snapshot().map(memory => memory.id)).toEqual([4, 2]);
        expect([...store['byOwner'].get('listener')!.keys()]).toEqual(['speaker']);
    });

    it('enforces the counterpart cap, resolves ties by stable ID and protects stronger experiences', () => {
        const store = new IndividualMemories(pair);
        for (let id = 1; id <= 5; id++) {
            store.applySpokenReply(reply(id, { text: 'Reply ' + id }));
        }
        expect(store.snapshot().map(memory => memory.id)).toEqual([1, 2, 3, 4]);
        store.applySpokenReply(reply(5, { text: 'Reply 4', tick: 1 }));
        expect(store.snapshot().find(memory => memory.id === 4)?.latestReinforcement).toBeNull();
        store.applySpokenReply(reply(6, { text: 'Reply 6', tick: 1, source: 'rules' }));
        expect(store.snapshot().map(memory => memory.id)).toEqual([1, 2, 3, 4]);
        store.applySpokenReply(reply(7, { text: 'Reply 7', tick: 1 }));
        expect(store.snapshot().map(memory => memory.id)).toEqual([1, 2, 3, 7]);
    });

    it('applies the counterpart cap before the resident cap and removes an emptied bucket', () => {
        const speakers = Array.from({ length: 25 }, (_, index) => 'speaker-' + index);
        const store = new IndividualMemories(['listener', ...speakers]);
        speakers.slice(0, 24).forEach((actorId, index) => {
            store.applySpokenReply(reply(index + 1, { actorId, source: index === 0 ? 'rules' : 'model' }));
        });
        store.applySpokenReply(reply(25, { actorId: speakers[24], tick: 1 }));
        expect(store.snapshot()).toHaveLength(24);
        expect(store['byOwner'].get('listener')!.has(speakers[0])).toBe(false);
        for (let id = 26; id <= 30; id++) {
            store.applySpokenReply(reply(id, { actorId: speakers[24], text: 'Reply ' + id, tick: 1 }));
        }
        const retained = store.snapshot();
        expect(retained).toHaveLength(24);
        expect(retained.filter(memory => memory.counterpartId === speakers[24]).map(memory => memory.id)).toEqual([25, 26, 27, 28]);
        expect(retained.filter(memory => memory.counterpartId !== speakers[24])).toHaveLength(20);
    });

    it('recalls only the counterpart’s highest-ranked eligible evidence with stable ties', () => {
        const store = new IndividualMemories([...pair, 'other']);
        store.applySpokenReply(reply(1, { text: 'Earlier creation' }));
        store.applySpokenReply(reply(2, { tick: 1, text: 'Newer creation' }));
        store.applySpokenReply(reply(3, { tick: 1, text: 'Same creation' }));
        store.applySpokenReply(reply(4, { tick: 1, text: 'Routine words', source: 'rules' }));
        store.applySpokenReply(reply(5, { tick: 1, actorId: 'other', text: 'Other counterpart' }));
        expect(store.recall(...pair, 1, 20).map(memory => memory.text)).toEqual([
            'Newer creation', 'Same creation', 'Earlier creation'
        ]);
        const tick = TICKS_PER_DAY + 1;
        store.applySpokenReply(reply(6, { tick, text: 'Earlier creation' }));
        store.applySpokenReply(reply(7, { tick, text: 'Newer creation' }));
        store.applySpokenReply(reply(8, { tick, text: 'Same creation' }));
        expect(store.recall(...pair, tick, 20).map(memory => memory.text)).toEqual([
            'Newer creation', 'Same creation', 'Earlier creation'
        ]);
        expect(store.recall(...pair, tick, 7).map(memory => memory.text)).toEqual([
            'Same creation', 'Earlier creation', 'Routine words'
        ]);
        expect(store.recall(...pair, tick, 2)[0].text).toBe('Newer creation');
    });

    it('ranks effective importance before recency and uses the latest reinforcement to break ties', () => {
        const store = new IndividualMemories(pair);
        store.applySpokenReply(reply(1, { text: 'Reinforced model reply' }));
        store.applySpokenReply(reply(2, { tick: 1, source: 'rules', text: 'Recent Rules reply' }));
        expect(store.recall(...pair, 1, 10).map(memory => memory.text)).toEqual([
            'Reinforced model reply', 'Recent Rules reply'
        ]);

        store.applySpokenReply(reply(3, { tick: TICKS_PER_DAY, text: 'New model reply' }));
        expect(store.recall(...pair, TICKS_PER_DAY, 10).map(memory => memory.text)).toEqual([
            'New model reply', 'Reinforced model reply', 'Recent Rules reply'
        ]);
        store.applySpokenReply(reply(4, { tick: TICKS_PER_DAY + 1, text: 'Reinforced model reply' }));
        expect(store.recall(...pair, TICKS_PER_DAY + 1, 10).map(memory => memory.text)).toEqual([
            'Reinforced model reply', 'New model reply', 'Recent Rules reply'
        ]);
    });

    it('uses the UTF-8 size of the escaped recall projection and retains a priority prefix', () => {
        const store = new IndividualMemories(pair);
        store.applySpokenReply(reply(1, { text: '\uD800'.repeat(60) }));
        store.applySpokenReply(reply(2, { text: '\uD801'.repeat(60) }));
        store.applySpokenReply(reply(3, { text: 'Short quote' }));
        const recalled = store.recall(...pair, 0, 4);
        expect(recalled.map(memory => memory.text)).toEqual(['\uD800'.repeat(60)]);
        expect(new TextEncoder().encode(JSON.stringify(recalled)).length).toBeLessThanOrEqual(MEMORY_LIMITS.recallBytes);
    });

    it('returns immutable detached snapshots and recall even after reinforcement or reset', () => {
        const store = new IndividualMemories(pair);
        const rawReply = { ...reply(1) };
        store.applySpokenReply(rawReply);
        const before = store.snapshot();
        const recalled = store.recall(...pair, 0, 2);
        rawReply.text = 'Changed input';
        store.applySpokenReply(reply(2, { tick: 1 }));
        const after = store.snapshot();
        for (const value of [before, after, recalled, before[0], before[0].first, after[0].latestReinforcement, recalled[0]]) {
            expect(Object.isFrozen(value)).toBe(true);
        }
        expect(before[0].latestReinforcement).toBeNull();
        expect(after[0].latestReinforcement?.tick).toBe(1);
        store.reset();
        expect(store.snapshot()).toEqual([]);
        expect(store.recall(...pair, 0, 2)).toEqual([]);
        expect(recalled).toEqual([{ text: 'The forge is nearly ready.', source: 'model', tone: 'neutral' }]);
        store.applySpokenReply(reply(1));
        expect(store.snapshot()).toEqual(before);
    });

    it('installs validated rows directly and retires all saved event IDs even if they had no memory', () => {
        const original = new IndividualMemories(pair);
        original.applySpokenReply(reply(2));
        original.applySpokenReply(reply(7, { source: 'fallback', tick: 10 }));
        const rows = structuredClone(original.snapshot());
        const loaded = new IndividualMemories(pair);
        loaded.restore(rows, 9, 12);
        for (const id of [2, 7, 8]) {
            loaded.applySpokenReply(reply(id, { tick: 10 }));
        }
        expect(loaded.snapshot()).toEqual(original.snapshot());
        expect(Object.isFrozen(loaded.snapshot()[0].first)).toBe(true);
        expect(loaded.snapshot()[0].first).not.toBe(rows[0].first);
        loaded.applySpokenReply(reply(9, { tick: 12 }));
        expect(loaded.snapshot()).toMatchObject([{ id: 2, importance: 5, latestReinforcement: { eventId: 9 } }]);
    });

    it('qualifies 100 synthetic residents with sparse buckets and bounded counterpart reads', () => {
        const roster = Array.from({ length: 100 }, (_, index) => 'test-resident-' + index);
        const store = new IndividualMemories(roster);
        expect(store['byOwner'].size).toBe(0);

        const fill = () => {
            let id = 0;
            for (const [index, targetId] of roster.entries()) {
                for (let offset = 1; offset <= 8; offset++) {
                    const actorId = roster[(index + offset) % roster.length];
                    for (let quote = 0; quote < 6; quote++) {
                        store.applySpokenReply(reply(++id, { actorId, targetId, text: 'Experience ' + quote }));
                    }
                }
            }
        };
        fill();
        const before = store.snapshot();
        expect(before).toHaveLength(2400);
        expect(store['byOwner'].size).toBe(100);
        for (const [index, ownerId] of roster.entries()) {
            const buckets = store['byOwner'].get(ownerId)!;
            expect(buckets.size).toBe(6);
            for (let offset = 1; offset <= 8; offset++) {
                const counterpartId = roster[(index + offset) % roster.length];
                const expected = offset <= 6 ? ['Experience 0', 'Experience 1', 'Experience 2'] : [];
                expect(store.recall(ownerId, counterpartId, 0, 5000).map(memory => memory.text)).toEqual(expected);
                expect(buckets.get(counterpartId)?.length ?? 0).toBe(offset <= 6 ? 4 : 0);
            }
        }

        const buckets = store['byOwner'].get(roster[0])!;
        const bucket = buckets.get(roster[1])!;
        const getBucket = vi.spyOn(buckets, 'get');
        const iterateBuckets = vi.spyOn(buckets, Symbol.iterator);
        const listBuckets = vi.spyOn(buckets, 'values');
        const readCandidates = vi.spyOn(bucket, 'filter');
        expect(store.recall(roster[0], roster[1], 0, 5000)).toHaveLength(3);
        expect(getBucket.mock.calls).toEqual([[roster[1]]]);
        expect(iterateBuckets).not.toHaveBeenCalled();
        expect(listBuckets).not.toHaveBeenCalled();
        expect(readCandidates).toHaveBeenCalledTimes(1);
        expect(bucket).toHaveLength(4);

        store.reset();
        fill();
        expect(store.snapshot()).toEqual(before);
    });
});
