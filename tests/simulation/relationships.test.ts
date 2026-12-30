import { describe, expect, it } from 'vitest';
import { INITIAL_CHARACTERS } from '../../src/simulation/characters';
import type { ReplyTone } from '../../src/shared/decisions';
import { relationshipBand, Relationships } from '../../src/simulation/relationships';

function spoken(id: number, tone: ReplyTone, actorId = 'a', targetId = 'b') {
    return { type: 'conversation_reply_spoken', id, tone, actorId, targetId } as const;
}

describe('directed relationships', () => {
    it('starts every distinct village pair at zero without materializing rows', () => {
        const ids = INITIAL_CHARACTERS.map(({ id }) => id);
        const relationships = new Relationships(ids);
        for (const from of ids) {
            for (const to of ids) {
                if (from !== to) {
                    expect(relationships.score(from, to)).toBe(0);
                }
            }
        }
        expect(relationships.snapshot()).toEqual([]);
        expect(new Relationships([]).snapshot()).toEqual([]);
        expect(new Relationships(['only']).snapshot()).toEqual([]);
    });

    it('uses stable IDs independently of roster array mutation or delimiter collisions', () => {
        const ids = ['a:b', 'c', 'a', 'b:c'];
        const relationships = new Relationships(ids);
        ids.length = 0;
        relationships.applySpokenReply(spoken(1, 'friendly', 'c', 'a:b'));
        expect(relationships.score('a:b', 'c')).toBe(1);
        expect(relationships.score('a', 'b:c')).toBe(0);
    });

    it('rejects blank or duplicate IDs, strangers and self edges without consuming a reply', () => {
        expect(() => new Relationships(['a', 'a'])).toThrow(RangeError);
        expect(() => new Relationships([' '])).toThrow(RangeError);
        const relationships = new Relationships(['a', 'b']);
        for (const [speaker, listener] of [['a', 'a'], ['missing', 'b'], ['a', 'missing']]) {
            expect(() => relationships.score(listener, speaker)).toThrow(RangeError);
            expect(() => relationships.applySpokenReply(spoken(1, 'friendly', speaker, listener))).toThrow(RangeError);
        }
        relationships.applySpokenReply(spoken(1, 'friendly'));
        expect(relationships.score('b', 'a')).toBe(1);
    });

    it('changes only the listener toward the speaker once per committed event', () => {
        const relationships = new Relationships(['a', 'b', 'c']);
        const first = spoken(4, 'friendly');
        relationships.applySpokenReply(first);
        relationships.applySpokenReply({ ...first });
        expect(relationships.score('b', 'a')).toBe(1);
        expect(relationships.score('a', 'b')).toBe(0);
        relationships.applySpokenReply(spoken(7, 'unpleasant', 'b', 'a'));
        relationships.applySpokenReply(first);
        relationships.applySpokenReply(spoken(8, 'neutral'));
        relationships.applySpokenReply(spoken(8, 'friendly'));
        expect(relationships.snapshot()).toEqual([
            { fromId: 'a', toId: 'b', score: -1 },
            { fromId: 'b', toId: 'a', score: 1 }
        ]);
    });

    it('rejects malformed input before advancing event order', () => {
        const relationships = new Relationships(['a', 'b']);
        for (const id of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
            expect(() => relationships.applySpokenReply(spoken(id, 'friendly'))).toThrow(RangeError);
        }
        // @ts-expect-error Exercise the runtime event guard.
        expect(() => relationships.applySpokenReply({ ...spoken(1, 'friendly'), type: 'greeting_spoken' })).toThrow();
        // @ts-expect-error A reply tone cannot specify a numeric weight.
        expect(() => relationships.applySpokenReply(spoken(1, 10))).toThrow();
        relationships.applySpokenReply(spoken(1, 'unpleasant'));
        expect(relationships.score('b', 'a')).toBe(-1);
    });

    it('clamps at both bounds, consumes saturated events and allows reversal', () => {
        const relationships = new Relationships(['a', 'b']);
        for (let id = 1; id <= 35; id++) {
            relationships.applySpokenReply(spoken(id, id <= 12 ? 'friendly' : 'unpleasant'));
            expect(relationships.score('b', 'a')).toBe(id <= 12 ? Math.min(id, 10) : Math.max(22 - id, -10));
        }
        relationships.applySpokenReply(spoken(35, 'friendly'));
        expect(relationships.score('b', 'a')).toBe(-10);
        relationships.applySpokenReply(spoken(36, 'friendly'));
        expect(relationships.score('b', 'a')).toBe(-9);
    });

    it('classifies every integer score and rejects invalid scores', () => {
        for (let score = -10; score <= 10; score++) {
            expect(relationshipBand(score)).toBe(Math.abs(score) < 3 ? 'neutral' : score < 0 ? 'wary' : 'warm');
        }
        for (const invalid of [-11, 11, 0.1, Infinity, NaN]) {
            expect(() => relationshipBand(invalid)).toThrow(RangeError);
        }
    });

    it('exports frozen detached rows and removes only exact zeros', () => {
        const relationships = new Relationships(['a', 'b', 'c']);
        relationships.applySpokenReply(spoken(1, 'friendly', 'c', 'b'));
        relationships.applySpokenReply(spoken(2, 'friendly'));
        const rows = relationships.snapshot();
        expect(Object.isFrozen(rows)).toBe(true);
        expect(rows.every(Object.isFrozen)).toBe(true);
        expect(rows.map(row => row.toId)).toEqual(['a', 'c']);
        relationships.applySpokenReply(spoken(3, 'unpleasant'));
        expect(relationships.snapshot()).toEqual([{ fromId: 'b', toId: 'c', score: 1 }]);
        relationships.applySpokenReply(spoken(4, 'unpleasant', 'c', 'b'));
        expect(relationships.snapshot()).toEqual([]);
        expect(rows.map(row => row.score)).toEqual([1, 1]);
    });

    it('repeats the same sequence deterministically after resetting the run', () => {
        const relationships = new Relationships(['a', 'b']);
        const run = () => [spoken(1, 'friendly'), spoken(3, 'neutral'), spoken(5, 'unpleasant', 'b', 'a')]
            .map(reply => {
                relationships.applySpokenReply(reply);
                return relationships.snapshot();
            });
        const first = run();
        relationships.reset();
        expect(relationships.score('b', 'a')).toBe(0);
        expect(relationships.snapshot()).toEqual([]);
        expect(run()).toEqual(first);
    });

    it('supports 100 synthetic residents with sparse updates and neutral unseen pairs', () => {
        const ids = Array.from({ length: 100 }, (_, i) => 'resident-' + i);
        const relationships = new Relationships(ids);
        expect(relationships.snapshot()).toEqual([]);
        relationships.applySpokenReply(spoken(1, 'friendly', ids[0], ids[99]));
        relationships.applySpokenReply(spoken(2, 'unpleasant', ids[50], ids[11]));
        expect(relationships.snapshot()).toHaveLength(2);
        for (const from of ids) {
            for (const to of ids) {
                if (from === to) {
                    continue;
                }
                const expected = from === ids[99] && to === ids[0] ? 1 : from === ids[11] && to === ids[50] ? -1 : 0;
                expect(relationships.score(from, to)).toBe(expected);
            }
        }
        expect(relationships.snapshot()).toHaveLength(2);
    });
});
