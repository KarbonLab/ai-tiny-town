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

function reply(world: World): void {
    const { requestId, sessionId, conversationId, encounterId, turn, actorId, targetId } = world.replyRequests()[0];
    expect(world.submitReply({
        requestId, sessionId, conversationId, encounterId, turn, actorId, targetId, action: 'reply',
        providerId: 'fixture', model: 'offline', text: 'Good to see you too.'
    })).toEqual({ ok: true });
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
        ['version', (save) => Object.assign(save, { schemaVersion: 2 }), /unsupported save version/],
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
