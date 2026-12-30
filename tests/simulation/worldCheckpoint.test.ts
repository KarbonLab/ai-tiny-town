// @ts-expect-error The browser-focused project omits Node's built-in module types.
import { createHash } from 'node:crypto';
import type { ReplyTone } from '../../src/shared/decisions';
import { INITIAL_CHARACTERS } from '../../src/simulation/characters';
import type { ReplyRequest } from '../../src/simulation/conversations';
import { IndividualMemories } from '../../src/simulation/individualMemories';
import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { walkMapFromVillage } from '../../src/game/map/villageWalk';
import {
    decodeWorldCheckpoint, encodeWorldCheckpoint, MAX_CHECKPOINT_BYTES, type WorldCheckpoint
} from '../../src/simulation/checkpointSchema';
import { TICKS_PER_DAY } from '../../src/simulation/SimulationClock';
import { World, type WorldOptions } from '../../src/simulation/World';

const [mapText] = Object.values(import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw', import: 'default', eager: true
}));
const source: unknown = JSON.parse(mapText);
const parsed = parseVillageMap(source);
const village: WorldOptions = {
    markers: parsed.markers,
    collision: parsed.collision,
    walk: walkMapFromVillage(source, parsed)
};
const meeting: WorldOptions = {
    markers: [
        { locationId: 'inn', x: 48, y: 32 },
        { locationId: 'gate', x: 200, y: 32 },
        { locationId: 'spawn_farmer', x: 48, y: 32, category: 'spawn' },
        { locationId: 'spawn_merchant', x: 52, y: 32, category: 'spawn' },
        { locationId: 'spawn_blacksmith', x: 56, y: 32, category: 'spawn' }
    ],
    walk: { width: 16, height: 6, tileWidth: 16, tileHeight: 16, blocked: Array<boolean>(96).fill(false) },
    greetingMode: 'external'
};
const runId = 'test-village-run';
// Exported by the schema-v1 World at the M012 merge, with no conversion.
const legacyFixtures = import.meta.glob<string>('./fixtures/m012-*.json', {
    query: '?raw', import: 'default', eager: true
});

// Exported by the corrective main World with shipping schema v2, before M014.2.
const relationshipFixtures = import.meta.glob<string>('./fixtures/m013-*.json', {
    query: '?raw', import: 'default', eager: true
});

function roundTrip(world: World, options?: WorldOptions): World {
    const checkpoint = world.exportCheckpoint(runId);
    const encoded = encodeWorldCheckpoint(checkpoint);
    const candidate = World.restoreCheckpoint(encoded, options);
    expect(candidate.runId).toBe(runId);
    expect(candidate.world.exportCheckpoint(runId)).toEqual(checkpoint);
    expect(candidate.world.events()).toEqual(world.events());
    expect(candidate.world.conversations()).toEqual(world.conversations());
    return candidate.world;
}

function advanceBoth(original: World, candidate: World, ticks: number): void {
    let previousEventId = original.eventSequence();
    for (let index = 0; index < ticks; index += 1) {
        original.step();
        candidate.step();
        const tick = original.snapshot().tick;
        expect(candidate.snapshot(), `snapshot at tick ${tick}`).toEqual(original.snapshot());
        expect(candidate.eventSequence(), `next event ID at tick ${tick}`).toBe(original.eventSequence());
        expect(candidate.conversations(), `conversation views at tick ${tick}`).toEqual(original.conversations());
        expect(candidate.decisionRequests(), `decision requests at tick ${tick}`).toEqual(original.decisionRequests());
        if (original.eventSequence() !== previousEventId) {
            expect(candidate.events(), `ordered journal at tick ${tick}`).toEqual(original.events());
            previousEventId = original.eventSequence();
        }
    }
    expect(candidate.exportCheckpoint(runId)).toEqual(original.exportCheckpoint(runId));
}

function until(world: World, reached: () => boolean, limit = 800): void {
    for (let index = 0; index < limit && !reached(); index += 1) {
        world.step();
    }
    expect(reached()).toBe(true);
}

function openGreeting(options = meeting): World {
    const world = new World(options);
    world.reset();
    expect(world.goTo('farmer', 'inn').ok).toBe(true);
    expect(world.goTo('merchant', 'inn').ok).toBe(true);
    until(world, () => world.greetingRequests().length > 0);
    return world;
}

function greet(world: World): void {
    const { requestId, sessionId, encounterId, actorId, targetId } = world.greetingRequests()[0];
    expect(world.submitGreeting({
        requestId, sessionId, encounterId, actorId, targetId, action: 'greet',
        providerId: 'fixture', model: 'offline', text: 'Good to see you, Clara.'
    })).toEqual({ ok: true });
}

function proposeReply(request: ReplyRequest, tone: ReplyTone, text: string) {
    const { requestId, sessionId, conversationId, encounterId, turn, actorId, targetId } = request;
    return {
        requestId, sessionId, conversationId, encounterId, turn, actorId, targetId, action: 'reply' as const, tone,
        providerId: 'fixture', model: 'offline', text
    };
}

function reply(world: World, tone: ReplyTone = 'neutral', text = 'Good to see you too.'): void {
    expect(world.submitReply(proposeReply(world.replyRequests()[0], tone, text))).toEqual({ ok: true });
}

describe('headless world checkpoint', () => {
    it('restores a fresh empty World and a configured fresh village', () => {
        const empty = new World();
        advanceBoth(empty, roundTrip(empty), 10);
        const original = new World(village);
        advanceBoth(original, roundTrip(original, village), 12);
    });

    it('preserves manual routes and partial movement without planning a replacement route', () => {
        const original = new World(village);
        expect(original.goTo('farmer', 'inn').ok).toBe(true);
        const atDeparture = roundTrip(original, village);
        advanceBoth(original, atDeparture, 12);
        const moving = original.snapshot().characters[0];
        expect(moving.movement).toBe('walking');
        expect(moving.waypointIndex).toBeGreaterThan(0);
        const routeTrace = { plans: 0 };
        const candidate = roundTrip(original, { ...village, routeTrace });
        expect(routeTrace.plans).toBe(0);
        advanceBoth(original, candidate, 180);
        expect(routeTrace.plans).toBe(0);
    });

    it('resumes demo movement and a mid-wait checkpoint', () => {
        const original = new World(village);
        expect(original.setDemo(true).ok).toBe(true);
        expect(original.snapshot().characters.some((resident) => resident.movement === 'walking')).toBe(true);
        advanceBoth(original, roundTrip(original, village), 4);
        until(original, () => original.snapshot().characters.some((resident) => resident.movement === 'waiting' && resident.waitTicks < 10));
        advanceBoth(original, roundTrip(original, village), 140);
    });

    it('continues for a full scheduled day from a walking checkpoint', () => {
        const original = new World(village);
        expect(original.setSchedule(true).ok).toBe(true);
        original.advance(10);
        expect(original.snapshot().characters.some((resident) => resident.movement === 'walking')).toBe(true);
        const candidate = roundTrip(original, village);
        advanceBoth(original, candidate, TICKS_PER_DAY);
        expect(candidate.snapshot().tick).toBe(10 + TICKS_PER_DAY);
        expect(candidate.events().some((event) => event.type === 'activity_started' && event.activity === 'working')).toBe(true);
        roundTrip(candidate, village);
    });

    it('restores scheduled work, position, reservations, and edited mood and opinion', () => {
        const original = new World(village);
        original.setSchedule(true);
        until(original, () => original.snapshot().characters.every((resident) => resident.activity === 'working'));
        expect(original.setEmotionalState('farmer', { mood: 'happy', intensity: 82, opinion: 'A good harvest.' }).ok).toBe(true);
        const candidate = roundTrip(original, village);
        expect(candidate.emotionalState('farmer')).toEqual(original.emotionalState('farmer'));
        expect(candidate.snapshot().characters.every((resident) => resident.slotIndex !== null)).toBe(true);
        advanceBoth(original, candidate, 80);
    });

    it('preserves forming and confirmed encounters and subsequently allocated IDs', () => {
        const original = new World(meeting);
        original.step();
        expect(original.encounters()).toHaveLength(0);
        expect(original.exportCheckpoint(runId).world.contacts.map(({ phase }) => phase)).toContain('pending');
        advanceBoth(original, roundTrip(original, meeting), 4);
        expect(original.encounters().length).toBeGreaterThan(0);
        const candidate = roundTrip(original, meeting);
        for (const world of [original, candidate]) {
            expect(world.goTo('merchant', 'gate').ok).toBe(true);
        }
        advanceBoth(original, candidate, 60);
        for (const world of [original, candidate]) {
            expect(world.goTo('merchant', 'inn').ok).toBe(true);
            expect(world.goTo('farmer', 'inn').ok).toBe(true);
        }
        advanceBoth(original, candidate, 64);
        expect(candidate.decisionBookkeeping().consumedEncounters).toBeGreaterThan(0);
    });

    it('preserves externally pending greetings, replies, unspoken drafts and closing dialogue', () => {
        const original = openGreeting();
        const opening = roundTrip(original, meeting);
        for (const world of [original, opening]) {
            greet(world);
            expect(world.replyRequests()).toHaveLength(1);
        }
        expect(opening.exportCheckpoint(runId)).toEqual(original.exportCheckpoint(runId));
        const between = roundTrip(original, meeting);
        for (const world of [original, between]) {
            reply(world);
            expect(world.acceptedReplyDrafts()).toHaveLength(1);
            expect(world.events().filter((event) => event.type === 'conversation_reply_spoken')).toHaveLength(0);
        }
        expect(between.exportCheckpoint(runId)).toEqual(original.exportCheckpoint(runId));
        const withDraft = roundTrip(original, meeting);
        advanceBoth(original, withDraft, 17);
        expect(withDraft.events().find((event) => event.type === 'conversation_reply_spoken')).toMatchObject({
            source: 'model', model: 'offline', text: 'Good to see you too.'
        });
        advanceBoth(original, withDraft, 17);
        expect(original.conversations()[0].phase).toBe('closing');
        advanceBoth(original, roundTrip(original, meeting), 20);
        expect(original.conversations()).toHaveLength(0);
        expect(original.events().slice(-1)[0]?.type).toBe('conversation_completed');
    });

    it('interrupts restored drafts without producing speech and preserves the interrupted journal', () => {
        const original = openGreeting();
        greet(original);
        reply(original);
        const candidate = roundTrip(original, meeting);
        for (const world of [original, candidate]) {
            expect(world.goTo('merchant', 'gate').ok).toBe(true);
            expect(world.events().slice(-1)[0]?.type).toBe('conversation_interrupted');
            expect(world.acceptedReplyDrafts()).toHaveLength(0);
        }
        advanceBoth(original, candidate, 60);
        expect(candidate.events().some((event) => event.type === 'conversation_reply_spoken')).toBe(false);
        expect(candidate.relationshipSnapshot()).toEqual([]);
        roundTrip(candidate, meeting);
    });

    it('preserves deadlines and rejection of duplicate proposals from the saved decision session', () => {
        const original = openGreeting();
        const { requestId, sessionId, encounterId, actorId, targetId, deadlineTick } = original.greetingRequests()[0];
        const candidate = roundTrip(original, meeting);
        advanceBoth(original, candidate, deadlineTick - original.snapshot().tick);
        const restoredAfterFallback = roundTrip(candidate, meeting);
        expect(candidate.events().find((event) => event.type === 'greeting_spoken')).toMatchObject({
            source: 'fallback', appliedTick: deadlineTick
        });
        const proposal = { requestId, sessionId, encounterId, actorId, targetId, action: 'greet' as const, providerId: 'fixture', model: null, text: 'Late greeting.' };
        expect(restoredAfterFallback.submitGreeting(proposal)).toEqual({ ok: false, reason: 'deadline' });
        expect(restoredAfterFallback.submitGreeting(proposal)).toEqual(original.submitGreeting(proposal));
    });

    it('restores schedule faults for a configured but missing destination', () => {
        const options: WorldOptions = {
            ...meeting,
            schedules: [{
                characterId: 'farmer',
                entries: [{ id: 'bad-work', startMinute: 0, endMinute: 1440, activity: 'working', locationId: 'missing-workplace' }]
            }]
        };
        const world = new World(options);
        expect(world.setSchedule(true).ok).toBe(true);
        expect(world.snapshot().characters[0].scheduleFault).toContain('No location missing-workplace');
        advanceBoth(world, roundTrip(world, options), 3);
    });

    it('preserves the existing shared-marker fallback when there is only one usable slot', () => {
        const cramped: WorldOptions = {
            ...meeting,
            markers: meeting.markers.filter(({ locationId }) => locationId !== 'gate')
                .map((marker) => ({ ...marker, x: 6, y: 8 })),
            walk: { width: 1, height: 1, tileWidth: 12, tileHeight: 9, blocked: [false] }
        };
        const world = openGreeting(cramped);
        expect(world.snapshot().characters.slice(0, 2).map((resident) => resident.slotIndex)).toEqual([0, 0]);
        advanceBoth(world, roundTrip(world, cramped), 90);
    });

    it('keeps the retained journal suffix and appends with the saved event counter', () => {
        const options = { ...meeting, eventHistoryLimit: 2 };
        const original = openGreeting(options);
        greet(original);
        reply(original);
        expect(original.events()).toHaveLength(2);
        expect(original.events()[0].id).toBeGreaterThan(1);
        advanceBoth(original, roundTrip(original, options), 55);
        expect(original.events().slice(-1)[0]?.id).toBe(original.eventSequence() - 1);
    });

    it('detaches mutable exports and consumes object inputs without aliasing', () => {
        const original = openGreeting();
        greet(original);
        reply(original);
        const input = original.exportCheckpoint(runId);
        const before = encodeWorldCheckpoint(input);
        const { world: candidate } = World.restoreCheckpoint(input, meeting);
        input.world.residents[0].x += 1;
        input.world.emotions[0].state.opinion = 'changed';
        input.world.replies[0].request.context.actor.personality.traits.push('changed');
        input.world.replies[0].draft!.text = 'changed';
        input.world.journal.events.pop();
        expect(encodeWorldCheckpoint(original.exportCheckpoint(runId))).toBe(before);
        expect(encodeWorldCheckpoint(candidate.exportCheckpoint(runId))).toBe(before);
        candidate.advance(20);
        expect(input.world.replies[0].draft!.text).toBe('changed');
        expect(encodeWorldCheckpoint(original.exportCheckpoint(runId))).toBe(before);
    });

    it.each<[string, (save: WorldCheckpoint) => void, RegExp]>([
        ['format', (save) => Object.assign(save, { format: 'other' }), /format/],
        ['version', (save) => Object.assign(save, { schemaVersion: 4 }), /unsupported save version/],
        ['run identity', (save) => { save.runId = ''; }, /runId/],
        ['unknown field', (save) => Object.assign(save.world, { extra: true }), /unknown field/],
        ['missing field', (save) => Reflect.deleteProperty(save.world, 'tick'), /missing field/],
        ['duplicate residents', (save) => { save.world.residents[1].id = save.world.residents[0].id; }, /residents.*id/],
        ['duplicate emotion IDs', (save) => { save.world.emotions[1].residentId = save.world.emotions[0].residentId; }, /duplicate/],
        ['bad route progress', (save) => { save.world.residents[0].waypointIndex = 10000; }, /waypointIndex/],
        ['unknown destination', (save) => { save.world.residents[0].destinationId = 'missing'; }, /destinationId/],
        ['unknown slot', (save) => { save.world.residents[0].slotIndex = 500; }, /slotIndex/],
        ['duplicate reserved slot', (save) => {
            const [first, second] = save.world.residents;
            Object.assign(first, { x: second.x, y: second.y, slotIndex: second.slotIndex, path: [], waypointIndex: 0 });
        }, /duplicate.*reservation/],
        ['non-finite position', (save) => { save.world.residents[0].x = Infinity; }, /finite/],
        ['duplicate contact', (save) => { save.world.contacts.push(save.world.contacts[0]); }, /unique roster-pair order/],
        ['unknown conversation encounter', (save) => { save.world.conversations[0].encounterId = 1000; }, /no eligible matching encounter/],
        ['invalid phase', (save) => { save.world.conversations[0].phase = 'closing'; }, /closing phase/],
        ['orphaned reply', (save) => { save.world.replies.pop(); }, /missing pending reply/],
        ['invalid draft', (save) => { save.world.replies[0].draft!.acceptedTick = save.world.tick + 1; }, /draft/],
        ['false request context', (save) => { save.world.replies[0].request.context.actor.id = 'unknown'; }, /context/],
        ['duplicate event IDs', (save) => { Object.assign(save.world.journal.events[1], { id: save.world.journal.events[0].id }); }, /event IDs/],
        ['future event tick', (save) => { Object.assign(save.world.journal.events[0], { tick: save.world.tick + 1 }); }, /event ticks/],
        ['bad reply counter', (save) => { save.world.nextReplySerial = 1; }, /reply ID or serial/],
        ['bad encounter counter', (save) => { save.world.nextEncounterId = 1; }, /encounter ID/],
        ['skipped conversation IDs', (save) => { save.world.nextConversationId += 10; }, /last conversation allocation/],
        ['bad event counter', (save) => { save.world.journal.nextEventId += 1; }, /journal/]
    ])('rejects %s without changing the input or live world', (_label, corrupt, message) => {
        const original = openGreeting();
        greet(original);
        reply(original);
        const input = original.exportCheckpoint(runId);
        const originalState = encodeWorldCheckpoint(input);
        corrupt(input);
        const corrupted = structuredClone(input);
        expect(() => World.restoreCheckpoint(input, meeting)).toThrow(message);
        expect(input).toEqual(corrupted);
        expect(encodeWorldCheckpoint(original.exportCheckpoint(runId))).toBe(originalState);
    });

    it('rejects bad JSON, oversize input, and object values that JSON would normalize', () => {
        const input = new World().exportCheckpoint(runId);
        expect(() => decodeWorldCheckpoint('{')).toThrow(/malformed JSON/);
        expect(() => decodeWorldCheckpoint(' '.repeat(MAX_CHECKPOINT_BYTES + 1))).toThrow(/size limit/);
        expect(() => decodeWorldCheckpoint({ ...input, runId: '€'.repeat(MAX_CHECKPOINT_BYTES / 2) })).toThrow(/size limit/);
        expect(() => decodeWorldCheckpoint({ ...input, get runId() { throw new Error('executed getter'); } })).toThrow(/plain JSON fields/);
        expect(() => decodeWorldCheckpoint({ ...input, world: { ...input.world, residents: new Array(2) } })).toThrow(/dense JSON array/);
    });

    it.each([
        ['map geometry', { markers: meeting.markers.map((marker, index) => index === 0 ? { ...marker, x: marker.x + 1 } : marker) }],
        ['walkability', { walk: { ...meeting.walk, blocked: meeting.walk.blocked.map((blocked, index) => index === 0 || blocked) } }],
        ['collision', { collision: [{ x: 0, y: 0, width: 4, height: 4 }] }],
        ['roster', { characters: [] }],
        ['schedule', { schedules: [] }],
        ['encounter rules', { encounterConfirmTicks: 7 }],
        ['greeting deadline', { greetingDeadlineTicks: 7 }],
        ['journal limit', { eventHistoryLimit: 7 }]
    ] as const)('rejects a changed %s revision', (_label, changes) => {
        const input = new World(meeting).exportCheckpoint(runId);
        expect(() => World.restoreCheckpoint(input, { ...meeting, ...changes })).toThrow(/villageRevision/);
    });
});

describe('authoritative relationship checkpoints', () => {
    const rules = { ...meeting, greetingMode: 'deterministic' } satisfies WorldOptions;

    function firstReply(options = rules): World {
        const world = new World(options);
        expect(world.goTo('farmer', 'inn').ok).toBe(true);
        expect(world.goTo('merchant', 'inn').ok).toBe(true);
        until(world, () => world.conversations()[0]?.transcript.length === 1);
        expect(world.relationshipSnapshot()).toEqual([]);
        return world;
    }

    it('scores each spoken Rules reply once and discards effects from the abandoned continuation', () => {
        const world = firstReply();
        const before = world.exportCheckpoint(runId);
        world.advance(17);
        const change = world.events().find(event => event.type === 'relationship_changed');
        if (!change) throw new Error('Expected a relationship change');
        const speech = world.events().find(event => event.id === change.spokenEventId);
        expect(speech).toMatchObject({
            type: 'conversation_reply_spoken', source: 'rules', id: change.id - 1,
            actorId: change.toId, targetId: change.fromId, tick: change.tick
        });
        expect(world.relationshipScore(change.fromId, change.toId)).toBe(1);
        expect(world.relationshipScore(change.toId, change.fromId)).toBe(0);
        const after = world.exportCheckpoint(runId);
        const detached = world.relationshipSnapshot();
        expect(Object.isFrozen(detached[0])).toBe(true);

        for (let iteration = 0; iteration < 2; iteration++) {
            const restored = World.restoreCheckpoint(after, rules).world;
            expect(restored.relationshipSnapshot()).toEqual(detached);
            expect(restored.events()).toEqual(world.events());
            restored.advance(17);
            expect(restored.relationshipScore(change.toId, change.fromId)).toBe(1);
            expect(restored.relationshipScore(change.fromId, change.toId)).toBe(1);
        }
        const older = World.restoreCheckpoint(before, rules).world;
        expect(older.relationshipSnapshot()).toEqual([]);
        older.advance(17);
        expect(older.exportCheckpoint(runId)).toEqual(after);

        expect(world.goTo('merchant', 'gate').ok).toBe(true);
        world.advance(20);
        expect(world.relationshipSnapshot()).toEqual(detached);
        expect(world.events().some(event => event.type === 'conversation_interrupted')).toBe(true);
        world.reset();
        expect(world.relationshipSnapshot()).toEqual([]);
        expect(detached[0].score).toBe(1);
    });

    it('restores from an evicted source event and later from an entirely evicted effect', () => {
        const options = { ...rules, eventHistoryLimit: 1 };
        const world = firstReply(options);
        world.advance(17);
        expect(world.events().map(event => event.type)).toEqual(['relationship_changed']);
        const active = roundTrip(world, options);
        advanceBoth(world, active, 32);
        expect(world.events().map(event => event.type)).toEqual(['conversation_completed']);
        expect(roundTrip(world, options).relationshipSnapshot()).toHaveLength(2);
    });

    it('rejects forged edges and journal provenance without mutating the source World', () => {
        const world = firstReply();
        world.advance(17);
        const good = world.exportCheckpoint(runId);
        const [row] = good.world.relationships;
        for (const invalid of [
            { ...row, fromId: 'unknown' }, { ...row, toId: row.fromId },
            { ...row, score: 0 }, { ...row, score: 11 }, { ...row, score: 1.5 }
        ]) {
            const save = structuredClone(good);
            save.world.relationships = [invalid];
            expect(() => World.restoreCheckpoint(save, rules)).toThrow(/relationship/);
        }
        const duplicate = structuredClone(good);
        duplicate.world.relationships.push(row);
        expect(() => World.restoreCheckpoint(duplicate, rules)).toThrow(/unique/);
        const broken = structuredClone(good);
        const event = broken.world.journal.events.find(event => event.type === 'relationship_changed');
        Object.assign(event!, { spokenEventId: 1 });
        expect(() => World.restoreCheckpoint(broken, rules)).toThrow(/speech reference/);
        const counter = structuredClone(good);
        counter.world.journal.nextEventId++;
        expect(() => World.restoreCheckpoint(counter, rules)).toThrow(/journal|event IDs/);
        expect(world.exportCheckpoint(runId)).toEqual(good);
    });

    it('saturates repeated scheduled meetings without emitting unchanged scores', () => {
        const world = new World(village);
        world.setSchedule(true);
        let changes = 0;
        let replies = 0;
        let previousId = 0;
        for (let day = 0; day < 12; day++) {
            world.advance(TICKS_PER_DAY);
            const recent = world.events().filter(event => event.id > previousId);
            changes += recent.filter(event => event.type === 'relationship_changed').length;
            replies += recent.filter(event => event.type === 'conversation_reply_spoken').length;
            previousId = world.eventSequence() - 1;
        }
        expect(world.relationshipSnapshot().some(row => row.score === 10)).toBe(true);
        expect(replies).toBeGreaterThan(changes);
        expect(world.relationshipSnapshot().reduce((sum, row) => sum + row.score, 0)).toBe(changes);
    });

    it('uses the configured World roster, including residents absent from the shipped village', () => {
        const characters = INITIAL_CHARACTERS.map((character, index) => ({ ...character, id: 'test-' + index }));
        const options = { ...rules, characters };
        const world = new World(options);
        expect(world.relationshipScore('test-0', 'test-1')).toBe(0);
        expect(() => world.relationshipScore('farmer', 'test-1')).toThrow(RangeError);
        expect(world.goTo('test-0', 'inn').ok).toBe(true);
        expect(world.goTo('test-1', 'inn').ok).toBe(true);
        until(world, () => world.relationshipSnapshot().length > 0);
        expect(world.relationshipSnapshot()[0]).toMatchObject({ fromId: 'test-0', toId: 'test-1', score: 1 });
        roundTrip(world, options);
    });

    it.each(['pending', 'accepted'])('migrates a genuine v1 %s reply without historical effects', (kind) => {
        const fixture = legacyFixtures['./fixtures/m012-' + kind + '-reply.json'];
        const legacy = decodeWorldCheckpoint(fixture);
        expect(legacy.schemaVersion).toBe(1);
        const { world, runId: savedRun } = World.restoreCheckpoint(fixture, meeting);
        const upgraded = world.exportCheckpoint(savedRun);
        const { relationships, memories, ...preserved } = upgraded.world;
        expect(memories).toEqual([]);
        expect(upgraded.world.replies[0].request.context.memories).toEqual([]);
        expect(savedRun).toBe(legacy.runId);
        expect(JSON.parse(JSON.stringify(preserved, (key, value) =>
            key === 'tone' || key === 'actorAffinity' || key === 'memories' ? undefined : value))).toEqual(legacy.world);
        expect(upgraded.world.replies[0].request.context.actorAffinity).toBe('neutral');
        expect(upgraded.world.replies[0].draft?.tone).toBe(kind === 'accepted' ? 'neutral' : undefined);
        expect(relationships).toEqual([]);
        expect(world.acceptedReplyDrafts()).toHaveLength(kind === 'accepted' ? 1 : 0);
        expect(world.replyRequests()).toHaveLength(1);
        const restored = roundTrip(world, meeting);
        advanceBoth(world, restored, 34);
        expect(restored.events().find(event => event.type === 'conversation_reply_spoken')).toMatchObject({
            source: kind === 'accepted' ? 'model' : 'fallback'
        });
        expect(restored.relationshipSnapshot()).toEqual([]);
        expect(restored.memorySnapshot()).toHaveLength(kind === 'accepted' ? 1 : 0);
        expect(restored.events().some(event => event.type === 'relationship_changed')).toBe(false);
        expect(() => World.restoreCheckpoint({ ...legacy, villageRevision: upgraded.villageRevision }, meeting))
            .toThrow(/incompatible/);
        expect(() => World.restoreCheckpoint({ ...legacy, world: { ...legacy.world, relationships: [] } }, meeting))
            .toThrow(/unknown field/);
        const invalid = JSON.parse(fixture);
        invalid.world.journal.nextEventId++;
        expect(() => World.restoreCheckpoint(invalid, meeting)).toThrow(/journal|event IDs/);
    });

    it('preserves historical Rules speech without scoring it, then scores the next committed turn', () => {
        const fixture = legacyFixtures['./fixtures/m012-rules-spoken.json'];
        const saved = decodeWorldCheckpoint(fixture);
        const restored = World.restoreCheckpoint(fixture, rules).world;
        expect(restored.events()).toEqual(saved.world.journal.events.map(event => event.type === 'conversation_reply_spoken'
            ? { ...event, tone: null } : event));
        const speech = restored.events().find(event => event.type === 'conversation_reply_spoken');
        if (!speech) throw new Error('Expected historical Rules speech');
        expect(speech.source).toBe('rules');
        expect(restored.relationshipSnapshot()).toEqual([]);
        expect(restored.memorySnapshot()).toEqual([]);
        const migrated = roundTrip(restored, rules);
        migrated.advance(17);
        expect(migrated.relationshipScore(speech.actorId, speech.targetId)).toBe(1);
        expect(migrated.relationshipScore(speech.targetId, speech.actorId)).toBe(0);
        expect(migrated.memorySnapshot()).toMatchObject([{ first: { turn: 3 }, source: 'rules' }]);
        roundTrip(migrated, rules);
    });

    it.each([
        ['friendly', 1], ['neutral', 0], ['unpleasant', -1]
    ] as const)('applies a restored %s draft once and only when spoken', (tone, delta) => {
        const world = openGreeting();
        const opening = world.greetingRequests()[0];
        world.setEmotionalState(opening.targetId, { mood: 'angry', intensity: 90, opinion: '' });
        greet(world);
        const request = world.replyRequests()[0];
        expect(request.context.actor.emotionalState.mood).toBe('angry');
        reply(world, tone);
        expect(world.relationshipSnapshot()).toEqual([]);
        const save = world.exportCheckpoint(runId);
        const invalid = structuredClone(save);
        Object.assign(invalid.world.replies[0].draft!, { tone: 'grateful' });
        expect(() => World.restoreCheckpoint(invalid, meeting)).toThrow(/tone/);
        for (let load = 0; load < 2; load++) {
            const restored = World.restoreCheckpoint(save, meeting).world;
            expect(restored.acceptedReplyDrafts()[0].tone).toBe(tone);
            restored.advance(17);
            expect(restored.relationshipScore(request.targetId, request.actorId)).toBe(delta);
            expect(restored.relationshipScore(request.actorId, request.targetId)).toBe(0);
            expect(restored.events().find(event => event.type === 'conversation_reply_spoken')).toMatchObject({ tone });
            expect(restored.events().filter(event => event.type === 'relationship_changed')).toHaveLength(delta === 0 ? 0 : 1);
            const after = roundTrip(restored, meeting);
            after.advance(34);
            expect(after.relationshipScore(request.targetId, request.actorId)).toBe(delta);
        }
    });

    it('restores an unpleasant effect after its spoken event was evicted', () => {
        const options = { ...meeting, eventHistoryLimit: 1 };
        const world = openGreeting(options);
        greet(world);
        const request = world.replyRequests()[0];
        reply(world, 'unpleasant');
        world.advance(17);
        expect(world.events().map(event => event.type)).toEqual(['relationship_changed']);
        const restored = roundTrip(world, options);
        restored.advance(34);
        expect(restored.relationshipScore(request.targetId, request.actorId)).toBe(-1);
        expect(roundTrip(restored, options).relationshipSnapshot()).toEqual(world.relationshipSnapshot());
    });

    it('freezes only actor-to-target affinity and refreshes it after committed effects', () => {
        const world = openGreeting();
        for (let encounter = 0; encounter < 3; encounter++) {
            greet(world);
            const previous = world.replyRequests()[0].context;
            expect(previous.actorAffinity).toBe('neutral');
            expect(Object.isFrozen(previous)).toBe(true);
            reply(world, 'unpleasant');
            world.advance(17);
            const next = world.replyRequests()[0].context;
            expect(next.actor.id).toBe(previous.target.id);
            expect(next.target.id).toBe(previous.actor.id);
            expect(next.actorAffinity).toBe(encounter === 2 ? 'wary' : 'neutral');
            expect(previous.actorAffinity).toBe('neutral');
            expect(Object.keys(next).sort()).toEqual(
                ['actor', 'actorAffinity', 'day', 'locationId', 'locationName', 'memories', 'target', 'time', 'transcript']
            );
            reply(world, 'friendly');
            world.advance(32);
            expect(world.goTo('merchant', 'gate').ok).toBe(true);
            world.advance(80);
            expect(world.goTo('merchant', 'inn').ok).toBe(true);
            until(world, () => world.greetingRequests().length === 1);
        }
        const opening = world.greetingRequests()[0];
        expect(opening.context.actorAffinity).toBe('wary');
        greet(world);
        expect(world.replyRequests()[0].context.actorAffinity).toBe('warm');
    });

    it('rejects the intermediate development checkpoint revision explicitly', () => {
        const save = openGreeting().exportCheckpoint(runId);
        save.villageRevision = save.villageRevision.replace('rules-4-', 'rules-2-');
        expect(() => World.restoreCheckpoint(save, meeting)).toThrow(/unpublished M013.2 development format/);
    });

    it('matches M012 snapshots and original journal events over a full scheduled Rules day', () => {
        const world = new World(village);
        world.setSchedule(true);
        const snapshots = createHash('sha256');
        const events = createHash('sha256');
        let last = 0;
        let originalId = 0;
        for (let tick = 0; tick <= TICKS_PER_DAY; tick++) {
            snapshots.update(JSON.stringify(world.snapshot()));
            for (const event of world.events().filter(event => event.id > last)) {
                last = event.id;
                if (event.type !== 'relationship_changed') {
                    events.update(JSON.stringify({ ...event, id: ++originalId }, (key, value) => key === 'tone' ? undefined : value));
                }
            }
            if (tick < TICKS_PER_DAY) world.step();
        }
        expect(originalId).toBe(104);
        expect(snapshots.digest('hex')).toBe('2f5ea8ae190eb92a96897797b5b98eb2592d4c612cbf73f86dd8088cc202c29f');
        expect(events.digest('hex')).toBe('03e57a015384dc535961a1c2a6180a4cc341e121e28e9aace0649e2c838471c5');
    });
});

describe('authoritative memory checkpoints', () => {
    function nextEncounter(world: World): void {
        expect(world.goTo('merchant', 'gate').ok).toBe(true);
        world.advance(80);
        expect(world.goTo('merchant', 'inn').ok).toBe(true);
        until(world, () => world.greetingRequests().length === 1);
    }

    it.each([1, 2])('retains spoken evidence independently of a journal with limit %s', (eventHistoryLimit) => {
        const options = { ...meeting, eventHistoryLimit };
        const world = openGreeting(options);
        const opening = world.exportCheckpoint(runId);
        greet(world);
        const pending = world.replyRequests()[0];
        expect(world.memorySnapshot()).toEqual([]);
        reply(world, 'unpleasant');
        expect(world.memorySnapshot()).toEqual([]);
        expect(world.submitReply(proposeReply(pending, 'friendly', 'Replacement')))
            .toEqual({ ok: false, reason: 'duplicate' });
        const drafted = world.exportCheckpoint(runId);
        world.advance(17);
        const spoken = world.memorySnapshot()[0];
        expect(spoken).toMatchObject({
            ownerId: pending.targetId, counterpartId: pending.actorId, source: 'model',
            tone: 'unpleasant', first: { turn: 2, tick: pending.deadlineTick }
        });
        expect(world.eventSequence()).toBe(spoken.id + 2);
        expect(world.events().slice(-1)[0]).toMatchObject({ type: 'relationship_changed', spokenEventId: spoken.id });
        expect(world.events().some(event => event.id === spoken.id)).toBe(eventHistoryLimit === 2);
        expect(world.replyRequests()[0].context.memories).toEqual([]);

        expect(world.submitReply(proposeReply(pending, 'neutral', 'Late')).ok)
            .toBe(false);
        const spokenSave = world.exportCheckpoint(runId);
        for (const save of [opening, drafted, spokenSave, spokenSave]) {
            const candidate = World.restoreCheckpoint(save, options).world;
            expect(candidate.memorySnapshot()).toEqual(save.world.memories);
            if (save === drafted) {
                candidate.advance(17);
                expect(candidate.exportCheckpoint(runId)).toEqual(spokenSave);
            }
        }
        const current = World.restoreCheckpoint(spokenSave, options).world;
        expect(current.goTo('merchant', 'gate').ok).toBe(true);
        current.advance(18);
        expect(current.events().some(event => event.id === spoken.id)).toBe(false);
        expect(roundTrip(current, options).memorySnapshot()).toEqual([spoken]);
        expect(current.setSchedule(true).ok).toBe(true);
        expect(current.setSchedule(false).ok).toBe(true);
        expect(current.memorySnapshot()).toEqual([spoken]);
        current.reset();
        expect(current.memorySnapshot()).toEqual([]);
        expect(current.eventSequence()).toBe(1);
    });

    it('freezes recall for the speaker and counterpart across reopening, save, re-key and subsequent reinforcement', () => {
        const world = openGreeting();
        greet(world);
        const turnTwoSpeaker = world.replyRequests()[0].actorId;
        reply(world, 'unpleasant', 'The market opens at dawn.');
        world.advance(17);
        reply(world, 'friendly', 'I will think about it.');
        world.advance(32);
        expect(world.memorySnapshot()).toHaveLength(2);
        expect(world.events().slice(-1)[0]?.type).toBe('conversation_completed');
        nextEncounter(world);
        greet(world);
        const old = world.replyRequests()[0];
        const oldQuote = old.actorId === turnTwoSpeaker ? 'I will think about it.' : 'The market opens at dawn.';
        expect(old.context.memories).toEqual([expect.objectContaining({ text: oldQuote })]);
        expect(Object.isFrozen(old.context.memories)).toBe(true);
        expect(Object.isFrozen(old.context.memories[0])).toBe(true);
        world.reopenPendingReplies();
        const reopened = world.replyRequests()[0];
        expect(reopened.requestId).not.toBe(old.requestId);
        expect(reopened.context.memories).toEqual(old.context.memories);

        // The pending projection is its own snapshot and survives a separate live store.
        const saved = world.exportCheckpoint(runId);
        const detached = structuredClone(saved);
        detached.world.memories = [];
        const candidate = World.restoreCheckpoint(detached, meeting).world;
        candidate.rebindDecisionSession(world.greetingSession(), 'external');
        const rekeyed = candidate.replyRequests()[0];
        expect(rekeyed.requestId).not.toBe(reopened.requestId);
        expect(rekeyed.deadlineTick).toBe(reopened.deadlineTick);
        expect(rekeyed.context.memories).toEqual(old.context.memories);
        expect(candidate.memorySnapshot()).toEqual([]);

        const text = old.actorId === turnTwoSpeaker ? 'The market opens at dawn.' : 'I will think about it.';
        const tone = old.actorId === turnTwoSpeaker ? 'unpleasant' : 'friendly';
        reply(world, tone, text);
        world.advance(17);
        const fresh = world.replyRequests()[0];
        expect(fresh.context.memories).toEqual([]);
        expect(world.memorySnapshot().find(row => row.text === text)).toMatchObject({
            importance: 5, latestReinforcement: { conversationId: fresh.conversationId }
        });
        expect(world.memorySnapshot()).toHaveLength(2);
        expect(old.context.memories[0].text).toBe(oldQuote);
        expect(saved.world.replies[0].request.context.memories).toEqual(old.context.memories);
        roundTrip(world, meeting);
        world.setGreetingMode('deterministic');
        world.advance(32);
        world.advance(5 * TICKS_PER_DAY);
        world.setGreetingMode('external');
        nextEncounter(world);
        greet(world);
        expect(world.replyRequests()[0].context.memories).toEqual([]);
        expect(old.context.memories[0].text).toBe(oldQuote);
    });

    it('drops an unspoken draft on interruption and skips both fallback replies', () => {
        const world = openGreeting();
        greet(world);
        reply(world, 'friendly');
        expect(world.goTo('merchant', 'gate').ok).toBe(true);
        world.advance(35);
        expect(world.memorySnapshot()).toEqual([]);
        expect(world.events().some(event => event.type === 'conversation_reply_spoken')).toBe(false);
        expect(world.events().some(event => event.type === 'conversation_interrupted')).toBe(true);
        nextEncounter(world);
        greet(world);
        const pending = world.replyRequests()[0];
        world.advance(49);
        expect(world.submitReply(proposeReply(pending, 'neutral', 'Late fallback replacement')))
            .toEqual({ ok: false, reason: 'deadline' });
        expect(world.events().filter(event => event.type === 'conversation_reply_spoken').map(event => event.source))
            .toEqual(['fallback', 'fallback']);
        expect(world.memorySnapshot()).toEqual([]);
    });

    it('processes simultaneous replies for separate pairs in their allocated journal order', () => {
        const characters = Array.from({ length: 4 }, (_, index) => ({
            ...INITIAL_CHARACTERS[0], id: 'test-' + index, spawnId: 'test-spawn-' + index
        }));
        const options: WorldOptions = {
            ...meeting, characters, greetingMode: 'deterministic',
            markers: [
                { locationId: 'west', x: 48, y: 32 }, { locationId: 'east', x: 176, y: 32 },
                ...characters.map(({ spawnId }, index) => ({
                    locationId: spawnId, category: 'spawn', x: index < 2 ? 48 : 176, y: 32
                }))
            ]
        };
        const world = new World(options);
        for (const [index, character] of characters.entries()) {
            expect(world.goTo(character.id, index < 2 ? 'west' : 'east').ok).toBe(true);
        }
        until(world, () => world.memorySnapshot().length >= 2);
        const rows = world.memorySnapshot();
        expect(rows).toHaveLength(2);
        expect(rows[0].first.tick).toBe(rows[1].first.tick);
        expect(new Set(rows.map(row => row.id)).size).toBe(2);
        for (const row of rows) {
            const event = world.events().find(entry => entry.id === row.id);
            expect(event).toMatchObject({
                type: 'conversation_reply_spoken', actorId: row.counterpartId, targetId: row.ownerId, source: 'rules'
            });
            expect(world.events().find(entry => entry.id === row.id + 1))
                .toMatchObject({ type: 'relationship_changed', spokenEventId: row.id });
        }
        const candidate = roundTrip(world, options);
        advanceBoth(world, candidate, 32);
        expect(candidate.memorySnapshot()).toHaveLength(4);
    });

    it.each(['pending', 'accepted'])('migrates a genuine shipping v2 %s reply with existing social state', (kind) => {
        const fixture = relationshipFixtures['./fixtures/m013-' + kind + '-reply.json'];
        const legacy = decodeWorldCheckpoint(fixture);
        if (legacy.schemaVersion !== 2) throw new Error('Expected genuine v2 checkpoint');
        expect(legacy.villageRevision).toMatch(/^rules-3-/);
        const { world, runId: identity } = World.restoreCheckpoint(fixture, meeting);
        expect(identity).toBe(legacy.runId);
        const upgraded = world.exportCheckpoint(identity);
        expect(upgraded.schemaVersion).toBe(3);
        expect(upgraded.villageRevision).toMatch(/^rules-4-/);
        const { memories, replies, ...oldFields } = upgraded.world;
        expect(memories).toEqual([]);
        const { memories: frozen, ...oldContext } = replies[0].request.context;
        expect(frozen).toEqual([]);
        expect({ ...oldFields, replies: [{ ...replies[0], request: { ...replies[0].request, context: oldContext } }] })
            .toEqual(legacy.world);
        expect(world.relationshipSnapshot()).toEqual([{ fromId: 'farmer', toId: 'merchant', score: -1 }]);
        advanceBoth(world, roundTrip(world, meeting), 32);
        expect(world.memorySnapshot()).toHaveLength(kind === 'accepted' ? 1 : 0);
        if (kind === 'accepted') {
            expect(world.memorySnapshot()[0]).toMatchObject({
                ownerId: 'merchant', counterpartId: 'farmer', source: 'model', tone: 'friendly', first: { turn: 3 }
            });
        }
        const corrupt = structuredClone(legacy);
        corrupt.world.relationships[0].score = 6;
        expect(() => World.restoreCheckpoint(corrupt, meeting)).toThrow(/relationship/);
        expect(() => World.restoreCheckpoint({ ...legacy, villageRevision: upgraded.villageRevision }, meeting)).toThrow(/incompatible/);
    });

    it('rejects invalid records, evidence and recall without rewriting the source checkpoint', () => {
        const world = openGreeting();
        greet(world);
        reply(world, 'friendly', 'A real committed reply.');
        world.advance(17);
        const saved = world.exportCheckpoint(runId);
        const original = structuredClone(saved);
        const [row] = saved.world.memories;
        const [request] = saved.world.replies.map(({ request }) => request);
        for (const [patch, reason] of [
            [{ id: row.id + 1 }, /first spoken event/],
            [{ ownerId: 'unknown' }, /distinct owner/],
            [{ counterpartId: row.ownerId }, /distinct owner/],
            [{ importance: 6 }, /importance/],
            [{ importance: 3 }, /importance/],
            [{ tone: 'grateful' }, /tone/],
            [{ source: 'fallback' }, /source/],
            [{ text: ' leading' }, /spoken text/],
            [{ text: 'Different quote' }, /retained spoken event/],
            [{ first: { ...row.first, tick: saved.world.tick + 1 } }, /saved progress/],
            [{ first: { ...row.first, conversationId: saved.world.nextConversationId } }, /saved progress/],
            [{ first: { ...row.first, turn: 3 } }, /retained spoken event/],
            [{ latestReinforcement: row.first }, /newer conversation/]
        ] as const) {
            expect(() => World.restoreCheckpoint({ ...saved, world: { ...saved.world, memories: [{ ...row, ...patch }] } }, meeting))
                .toThrow(reason);
        }

        for (const [projection, reason] of [
            [Array.from({ length: 4 }, (_, index) => ({ source: 'model', tone: 'friendly', text: 'Quote ' + index })), /too many/],
            [[{ source: 'model', tone: 'friendly', text: 'A quote', counterpartId: 'unknown' }], /unknown field/],
            [[{ source: 'model', tone: 'friendly', text: 'two\nlines' }], /spoken text/],
            [[{ source: 'fallback', tone: 'neutral', text: 'A quote' }], /source/],
            [Array(2).fill({ source: 'model', tone: 'friendly', text: 'Duplicate' }), /duplicate recalled/],
            [['\uD800', '\uD801', '\uD802'].map(unit => ({ source: 'model', tone: 'neutral', text: unit.repeat(60) })), /byte limit/]
        ] as const) {
            const input = structuredClone(saved);
            Object.assign(input.world.replies[0].request.context, { memories: projection });
            expect(() => World.restoreCheckpoint(input, meeting)).toThrow(reason);
        }
        const unicode = structuredClone(saved);
        unicode.world.replies[0].request.context.memories = [1, 2, 3].map(index => ({
            source: 'model', tone: 'neutral', text: '漢'.repeat(59) + index
        }));
        expect(World.restoreCheckpoint(encodeWorldCheckpoint(unicode), meeting).world.replyRequests()[0].context.memories)
            .toEqual(unicode.world.replies[0].request.context.memories);
        expect(request.context.memories).toEqual([]);
        expect(world.exportCheckpoint(runId)).toEqual(original);
    });

    it('checks the exact v3 4 MiB UTF-8 boundary', () => {
        const candidate = new World().exportCheckpoint(runId);
        const size = new TextEncoder().encode(encodeWorldCheckpoint(candidate)).length;
        candidate.runId += 'x'.repeat(MAX_CHECKPOINT_BYTES - size);
        const exact = encodeWorldCheckpoint(candidate);
        expect(new TextEncoder().encode(exact).length).toBe(MAX_CHECKPOINT_BYTES);
        expect(decodeWorldCheckpoint(exact)).toEqual(candidate);
        expect(() => decodeWorldCheckpoint(exact + ' ')).toThrow(/size limit/);
        expect(() => encodeWorldCheckpoint({ ...candidate, runId: candidate.runId + '€' })).toThrow(/size limit/);
    });

    it('encodes and validates an archived synthetic 100-resident world with 2,400 retained memories', () => {
        const characters = Array.from({ length: 100 }, (_, index) => ({
            ...INITIAL_CHARACTERS[0], id: 'test-resident-' + index, spawnId: 'test-spawn-' + index
        }));
        const ids = characters.map(({ id }) => id);
        const options: WorldOptions = {
            characters, eventHistoryLimit: 1,
            markers: characters.map(({ spawnId }, index) => ({
                locationId: spawnId, category: 'spawn', x: 8 + index % 10 * 16, y: 8 + Math.floor(index / 10) * 16
            })),
            walk: { width: 10, height: 10, tileWidth: 16, tileHeight: 16, blocked: Array<boolean>(100).fill(false) }
        };
        const store = new IndividualMemories(ids);
        let id = 100_000;
        for (const [index, targetId] of ids.entries()) {
            for (let offset = 1; offset <= 8; offset++) {
                const actorId = ids[(index + offset) % ids.length];
                for (let quote = 0; quote < 6; quote++) {
                    id += 1;
                    store.applySpokenReply({
                        type: 'conversation_reply_spoken', id, conversationId: id, turn: 2, tick: 0,
                        actorId, targetId, text: '漢'.repeat(59) + quote, source: 'model', tone: 'neutral'
                    });
                }
            }
        }
        const world = new World(options);
        expect(world.setEmotionalState(ids[0], { mood: 'happy', intensity: 70, opinion: 'Synthetic archive' }).ok).toBe(true);
        const synthetic = world.exportCheckpoint(runId);
        // Scripted archived prefix, with a genuine retained event marking the sequence boundary.
        synthetic.world.memories = store.snapshot().map(row => ({ ...row }));
        synthetic.world.journal.events[0] = { ...synthetic.world.journal.events[0], id: id + 1 };
        synthetic.world.journal.nextEventId = id + 2;
        synthetic.world.nextConversationId = id + 1;
        expect(synthetic.world.memories).toHaveLength(2400);
        const encoded = encodeWorldCheckpoint(synthetic);
        const bytes = new TextEncoder().encode(encoded).length;
        expect(bytes).toBeLessThan(MAX_CHECKPOINT_BYTES);
        const restored = World.restoreCheckpoint(encoded, options).world;
        expect(restored.exportCheckpoint(runId)).toEqual(synthetic);

        const [first] = synthetic.world.memories;
        const overPair = structuredClone(synthetic);
        overPair.world.memories.splice(4, 0, {
            ...first, id: 100_005, text: 'Extra pair quote',
            first: { ...first.first, eventId: 100_005, conversationId: 100_005 }
        });
        expect(() => World.restoreCheckpoint(overPair, options)).toThrow(/capacity/);
        const overOwner = structuredClone(synthetic);
        overOwner.world.memories.splice(24, 0, {
            ...first, id: 100_037, counterpartId: ids[7], text: 'Extra owner quote',
            first: { ...first.first, eventId: 100_037, conversationId: 100_037 }
        });
        expect(() => World.restoreCheckpoint(overOwner, options)).toThrow(/capacity/);
        const invalid = structuredClone(synthetic);
        const [a, b] = invalid.world.memories;
        [a.id, b.id] = [b.id, a.id];
        expect(() => World.restoreCheckpoint(invalid, options)).toThrow(/memory ID|canonical/);
        const duplicate = structuredClone(synthetic);
        duplicate.world.memories[1].text = first.text;
        expect(() => World.restoreCheckpoint(duplicate, options)).toThrow(/duplicate/);
    });

    it('matches the approved main Rules-day trace and resumes from 105 sampled checkpoints', () => {
        const world = new World(village);
        world.setSchedule(true);
        const views = createHash('sha256');
        const journal = createHash('sha256');
        const checkpoints = createHash('sha256');
        let last = 0;
        let continuation: World | undefined;
        let sampleCount = 0;
        for (let tick = 0; tick <= TICKS_PER_DAY; tick++) {
            views.update(JSON.stringify([world.snapshot(), world.conversations(), world.encounters(), world.relationshipSnapshot(), world.eventSequence()]));
            for (const event of world.events().filter(event => event.id > last)) {
                last = event.id;
                journal.update(JSON.stringify(event));
            }
            if (continuation) {
                continuation.step();
                expect(JSON.stringify(continuation.exportCheckpoint(runId))).toBe(JSON.stringify(world.exportCheckpoint(runId)));
                continuation = undefined;
            }
            if (tick % 55 === 0) {
                const saved = world.exportCheckpoint(runId);
                const { memories, replies, relationships, journal: savedJournal, ...worldFields } = saved.world;
                expect(replies).toEqual([]);
                checkpoints.update(JSON.stringify({ ...worldFields, replies, relationships, journal: savedJournal }));
                continuation = World.restoreCheckpoint(saved, village).world;
                expect(continuation.memorySnapshot()).toEqual(memories);
                sampleCount++;
            }
            if (tick < TICKS_PER_DAY) world.step();
        }
        expect(sampleCount).toBe(105);
        expect(last).toBe(106);
        expect(views.digest('hex')).toBe('b6985aa4b9b17c3d38969dcdb76c8aab1476017a51765d308259a882a571ea5d');
        expect(journal.digest('hex')).toBe('0c9f4507514cc234feb88dd022892f2b7a12513a7331750fc25609ffdec382d0');
        expect(checkpoints.digest('hex')).toBe('623bb7d7cb15791be012b9a3bc82b8f2cd3a9218dbb2793a85336638de8c1f9c');
    }, 20_000);
});
