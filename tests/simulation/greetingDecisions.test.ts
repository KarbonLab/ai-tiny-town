import { describe, expect, it } from 'vitest';
import type { CharacterDefinition } from '../../src/simulation/characters';
import type { GreetingProposal } from '../../src/shared/decisions';
import { DEFAULT_GREETING_DEADLINE_TICKS } from '../../src/simulation/greetings';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import { formatTime, MINUTES_PER_DAY, MINUTES_PER_HOUR } from '../../src/simulation/SimulationClock';
import type { DailySchedule, ScheduleActivityType } from '../../src/simulation/schedules';
import type { SimulationEvent } from '../../src/simulation/events';
import { World } from '../../src/simulation/World';
import { DEFAULT_EMOTIONAL_STATE } from '../../src/shared/emotions';
import { personalitySnapshotFor } from '../../src/shared/personalities';

function grid(width: number, height: number): WalkMap {
    return buildWalkMap({
        width,
        height,
        tileWidth: 16,
        tileHeight: 16,
        water: Array.from({ length: width * height }, () => 0),
        collision: []
    });
}

function resident(id: string, name: string): CharacterDefinition {
    return {
        id,
        name,
        occupation: 'Resident',
        homeId: 'home',
        workplaceId: 'work',
        spawnId: `spawn_${id}`,
        artwork: 'farmer',
        facing: 'down',
        activity: 'idle'
    };
}

function schedule(characterId: string, activity: ScheduleActivityType, locationId: string, endMinute = MINUTES_PER_DAY): DailySchedule {
    return {
        characterId,
        entries: [{
            id: `${characterId}-day`,
            startMinute: 0,
            endMinute,
            activity,
            locationId
        }, ...(endMinute < MINUTES_PER_DAY ? [{
            id: `${characterId}-sleep`,
            startMinute: endMinute,
            endMinute: MINUTES_PER_DAY,
            activity: 'sleeping' as const,
            locationId
        }] : [])]
    };
}

function meeting(options?: { greetingMode?: 'deterministic' | 'external'; greetingDeadlineTicks?: number; schedules?: readonly DailySchedule[] }): World {
    const world = new World({
        markers: [
            { locationId: 'inn', x: 8, y: 8, category: 'social' },
            { locationId: 'gate', x: 200, y: 8, category: 'social' },
            { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
            { locationId: 'spawn_blacksmith', x: 8, y: 8, category: 'spawn' }
        ],
        walk: grid(16, 2),
        characters: [resident('farmer', 'Oliver'), resident('blacksmith', 'Arthur')],
        schedules: options?.schedules ?? [],
        greetingMode: options?.greetingMode,
        greetingDeadlineTicks: options?.greetingDeadlineTicks
    });
    if (!options?.schedules) {
        occupyInn(world);
        waitOpportunity(world);
    }
    return world;
}

function occupyInn(world: World): void {
    for (const id of ['farmer', 'blacksmith']) {
        const result = world.goTo(id, 'inn');
        if (!result.ok) {
            throw new Error(result.message);
        }
    }
    for (let guard = 0; guard < 400; guard += 1) {
        const ready = world.snapshot().characters.every((character) =>
            character.locationId === 'inn' && character.movement !== 'walking'
        );
        if (ready) {
            return;
        }
        world.step();
    }
    throw new Error('Residents did not become present at the inn.');
}

function waitOpportunity(world: World): void {
    for (let guard = 0; guard < 20; guard += 1) {
        if (world.greetingRequests().length > 0 || spoken(world.events()).length > 0) {
            return;
        }
        world.step();
    }
    throw new Error('The inn meeting did not open a greeting opportunity.');
}

function spoken(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'greeting_spoken');
}

function confirmMeeting(world: World): number {
    waitOpportunity(world);
    const spokenEvent = spoken(world.events())[0];
    if (spokenEvent && 'tick' in spokenEvent) {
        return spokenEvent.tick;
    }
    return world.greetingRequests()[0]?.openingTick ?? world.snapshot().tick;
}

function occupyAfterReset(world: World): void {
    occupyInn(world);
}

function proposalFrom(world: World, text = 'Hello, Arthur.'): GreetingProposal {
    const request = world.greetingRequests()[0];
    if (!request) {
        throw new Error('No pending greeting request.');
    }
    return {
        requestId: request.requestId,
        sessionId: request.sessionId,
        encounterId: request.encounterId,
        actorId: request.actorId,
        targetId: request.targetId,
        action: 'greet',
        text,
        providerId: 'fake',
        model: 'fake-model'
    };
}

describe('external greeting decisions', () => {
    it('keeps the default mode immediate and leaves no pending request', () => {
        expect(DEFAULT_GREETING_DEADLINE_TICKS).toBe(40);
        const world = meeting();
        expect(world.greetingMode()).toBe('deterministic');
        expect(world.greetingSession()).toBe(1);
        const opened = confirmMeeting(world);
        expect(world.greetingRequests()).toEqual([]);
        expect(spoken(world.events())[0]).toMatchObject({
            source: 'rules',
            providerId: 'rules',
            model: null,
            actorId: 'farmer',
            targetId: 'blacksmith',
            text: 'Good morning, Arthur!',
            requestedTick: opened,
            appliedTick: opened,
            tick: opened
        });
        expect(Object.keys(world.snapshot())).not.toContain('greetingRequests');
    });

    it('opens one immutable request instead of speaking', () => {
        const world = meeting({ greetingMode: 'external' });
        const opened = world.greetingRequests()[0]?.openingTick ?? world.snapshot().tick;
        const [request] = world.greetingRequests();
        expect(request).toMatchObject({
            requestId: 'greeting:1:1',
            sessionId: 1,
            encounterId: 1,
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            openingTick: opened,
            deadlineTick: opened + 40
        });
        expect(request.context).toMatchObject({
            day: world.snapshot().day,
            time: formatTime(world.snapshot()),
            locationId: 'inn',
            actor: {
                id: 'farmer',
                name: 'Oliver',
                activity: 'idle',
                personality: personalitySnapshotFor('farmer'),
                emotionalState: DEFAULT_EMOTIONAL_STATE
            },
            target: {
                id: 'blacksmith',
                name: 'Arthur',
                personality: personalitySnapshotFor('blacksmith'),
                emotionalState: DEFAULT_EMOTIONAL_STATE
            }
        });
        expect(Object.isFrozen(request)).toBe(true);
        expect(Object.isFrozen(request.context)).toBe(true);
        expect(Object.isFrozen(request.context.actor)).toBe(true);
        expect(Object.isFrozen(request.context.actor.personality)).toBe(true);
        expect(Object.isFrozen(request.context.actor.personality.traits)).toBe(true);
        expect(Object.isFrozen(request.context.target.personality.interests)).toBe(true);
        expect(Object.isFrozen(request.context.actor.emotionalState)).toBe(true);
        expect(Object.isFrozen(request.context.target.emotionalState)).toBe(true);
        expect(() => {
            (request.context.actor.personality.traits as string[]).push('rude');
        }).toThrow(TypeError);
        expect(() => {
            (request as { actorId: string }).actorId = 'other';
        }).toThrow(TypeError);
        expect(spoken(world.events())).toEqual([]);
        world.step();
        expect(world.greetingRequests()[0]).toEqual(request);
    });

    it('accepts one model line before the deadline and rejects a duplicate', () => {
        const world = meeting({ greetingMode: 'external' });
        const opened = confirmMeeting(world);
        const proposed = proposalFrom(world, 'Good morning, Arthur.');
        const before = world.events();
        expect(world.submitGreeting({ ...proposed, actorId: 'merchant' })).toEqual({ ok: false, reason: 'bad_actor' });
        expect(world.submitGreeting({ ...proposed, targetId: 'merchant' })).toEqual({ ok: false, reason: 'bad_target' });
        expect(world.submitGreeting({ ...proposed, encounterId: 9 })).toEqual({ ok: false, reason: 'bad_encounter' });
        expect(world.submitGreeting({ ...proposed, action: 'wave' as 'greet' })).toEqual({ ok: false, reason: 'bad_action' });
        expect(world.submitGreeting({ ...proposed, text: 'Hello\nArthur' })).toEqual({ ok: false, reason: 'bad_text' });
        expect(world.submitGreeting({ ...proposed, text: '' })).toEqual({ ok: false, reason: 'bad_text' });
        expect(world.events()).toEqual(before);
        expect(world.greetingRequests()).toHaveLength(1);

        expect(world.submitGreeting(proposed)).toEqual({ ok: true });
        expect(spoken(world.events())).toEqual([expect.objectContaining({
            source: 'model',
            providerId: 'fake',
            model: 'fake-model',
            text: 'Good morning, Arthur.',
            requestedTick: opened,
            appliedTick: opened,
            tick: opened,
            requestId: proposed.requestId
        })]);
        expect(world.greetingRequests()).toEqual([]);
        expect(world.submitGreeting(proposed)).toEqual({ ok: false, reason: 'duplicate' });
        expect(spoken(world.events())).toHaveLength(1);
        world.advance(50);
        expect(spoken(world.events())).toHaveLength(1);
    });

    it('accepts on the last tick before the deadline and rejects at and after it', () => {
        const world = meeting({ greetingMode: 'external' });
        const opened = confirmMeeting(world);
        const proposed = proposalFrom(world);
        world.advance(39);
        expect(world.snapshot().tick).toBe(opened + 39);
        expect(world.submitGreeting(proposed)).toEqual({ ok: true });
        expect(spoken(world.events())[0]).toMatchObject({ source: 'model', appliedTick: opened + 39, requestedTick: opened });

        const late = meeting({ greetingMode: 'external' });
        const lateOpened = confirmMeeting(late);
        const lateProposal = proposalFrom(late);
        late.advance(40);
        expect(late.snapshot().tick).toBe(lateOpened + 40);
        expect(spoken(late.events())[0]).toMatchObject({
            source: 'fallback',
            providerId: 'rules',
            model: null,
            text: 'Good morning, Arthur!',
            requestedTick: lateOpened,
            appliedTick: lateOpened + 40,
            tick: lateOpened + 40
        });
        expect(late.greetingRequests()).toEqual([]);
        expect(late.submitGreeting(lateProposal)).toEqual({ ok: false, reason: 'deadline' });
        late.step();
        expect(late.submitGreeting(lateProposal)).toEqual({ ok: false, reason: 'deadline' });
        expect(spoken(late.events())).toHaveLength(1);
    });

    it('falls back on the opening step when the deadline is that same tick', () => {
        const world = meeting({ greetingMode: 'external', greetingDeadlineTicks: 0 });
        const opened = confirmMeeting(world);
        expect(world.greetingRequests()).toEqual([]);
        expect(spoken(world.events())[0]).toMatchObject({ source: 'fallback', requestedTick: opened, appliedTick: opened });
    });

    it('cancels without a fallback when the residents start travelling or sleeping', () => {
        const travelling = meeting({ greetingMode: 'external' });
        confirmMeeting(travelling);
        expect(travelling.goTo('blacksmith', 'gate').ok).toBe(true);
        let walked = false;
        for (let tick = 0; tick < 20; tick += 1) {
            travelling.step();
            const mover = travelling.snapshot().characters.find((character) => character.id === 'blacksmith');
            if (mover?.movement === 'walking') {
                walked = true;
            }
            expect(spoken(travelling.events())).toEqual([]);
        }
        expect(walked).toBe(true);
        expect(travelling.greetingRequests()).toEqual([]);
        expect(travelling.submitGreeting({
            requestId: 'greeting:1:1',
            sessionId: 1,
            encounterId: 1,
            actorId: 'farmer',
            targetId: 'blacksmith',
            action: 'greet',
            text: 'Hello, Arthur.',
            providerId: 'fake',
            model: null
        })).toEqual({ ok: false, reason: 'not_stationary' });
        travelling.advance(DEFAULT_GREETING_DEADLINE_TICKS);
        expect(spoken(travelling.events())).toEqual([]);

        const asleep = meeting({
            greetingMode: 'external',
            schedules: [
                schedule('farmer', 'eating', 'inn', 8 * MINUTES_PER_HOUR + 10),
                schedule('blacksmith', 'eating', 'inn', 8 * MINUTES_PER_HOUR + 10)
            ]
        });
        expect(asleep.setSchedule(true).ok).toBe(true);
        for (let guard = 0; guard < 400 && asleep.greetingRequests().length === 0; guard += 1) {
            asleep.step();
        }
        expect(asleep.greetingRequests()).toHaveLength(1);
        for (let guard = 0; guard < 400 && asleep.snapshot().characters.some((character) => character.activity !== 'sleeping'); guard += 1) {
            asleep.step();
        }
        expect(asleep.snapshot().characters.map((character) => character.activity)).toEqual(['sleeping', 'sleeping']);
        expect(asleep.encounters()).toEqual([]);
        expect(asleep.greetingRequests()).toEqual([]);
        expect(spoken(asleep.events())).toEqual([]);
    });

    it('rejects a previous session after reset even when the encounter id is reused', () => {
        const world = meeting({ greetingMode: 'external' });
        confirmMeeting(world);
        const stale = proposalFrom(world, 'Old line.');
        world.reset();
        expect(world.greetingSession()).toBe(2);
        expect(world.greetingRequests()).toEqual([]);
        expect(world.greetingMode()).toBe('external');
        occupyAfterReset(world);
        waitOpportunity(world);
        const current = world.greetingRequests()[0];
        expect(current.encounterId).toBe(1);
        expect(current.sessionId).toBe(2);
        expect(current.requestId).not.toBe(stale.requestId);
        expect(world.submitGreeting(stale)).toEqual({ ok: false, reason: 'stale_session' });
        expect(world.submitGreeting({ ...proposalFrom(world), sessionId: 1 })).toEqual({ ok: false, reason: 'stale_session' });
        expect(spoken(world.events())).toEqual([]);
        expect(world.greetingRequests()).toHaveLength(1);
        expect(world.submitGreeting(proposalFrom(world, 'New line.'))).toEqual({ ok: true });
        expect(spoken(world.events())[0]).toMatchObject({ text: 'New line.', source: 'model' });
    });

    it('lets a mode change affect only a future opportunity', () => {
        const world = meeting({ greetingMode: 'external' });
        confirmMeeting(world);
        const pending = world.greetingRequests()[0];
        const count = world.events().length;
        world.setGreetingMode('deterministic');
        expect(world.greetingRequests()).toEqual([pending]);
        expect(world.events()).toHaveLength(count);
        expect(world.submitGreeting(proposalFrom(world, 'Still external.'))).toEqual({ ok: true });

        world.reset();
        expect(world.greetingMode()).toBe('deterministic');
        occupyAfterReset(world);
        waitOpportunity(world);
        expect(world.greetingRequests()).toEqual([]);
        expect(spoken(world.events())[0]).toMatchObject({ source: 'rules', text: 'Good morning, Arthur!' });
    });

    it('cancels a pending request when schedule mode sends the residents away', () => {
        const world = meeting({
            greetingMode: 'external',
            schedules: [schedule('farmer', 'working', 'gate'), schedule('blacksmith', 'working', 'gate')]
        });
        occupyInn(world);
        confirmMeeting(world);
        expect(world.greetingRequests()).toHaveLength(1);
        expect(world.setSchedule(true).ok).toBe(true);
        expect(spoken(world.events())).toEqual([]);
        world.step();
        expect(world.snapshot().characters.every((character) => character.movement === 'walking')).toBe(true);
        expect(world.greetingRequests()).toEqual([]);
        expect(spoken(world.events())).toEqual([]);
        world.advance(DEFAULT_GREETING_DEADLINE_TICKS);
        expect(spoken(world.events())).toEqual([]);
    });

    it('matches advance to repeated steps and replays an accepted proposal at the same boundary', () => {
        const runFallback = () => {
            const world = meeting({ greetingMode: 'external' });
            world.advance(50);
            return world.events();
        };
        const stepped = meeting({ greetingMode: 'external' });
        const opened = stepped.greetingRequests()[0]?.openingTick ?? stepped.snapshot().tick;
        for (let tick = 0; tick < 50; tick += 1) {
            stepped.step();
        }
        expect(runFallback()).toEqual(stepped.events());
        expect(spoken(stepped.events())[0]).toMatchObject({ source: 'fallback', appliedTick: opened + 40 });

        const recorded = meeting({ greetingMode: 'external' });
        recorded.advance(6);
        const boundary = recorded.snapshot().tick;
        const accepted = proposalFrom(recorded, 'Recorded line.');
        expect(recorded.submitGreeting(accepted)).toEqual({ ok: true });
        recorded.advance(10);

        const replay = meeting({ greetingMode: 'external' });
        replay.advance(boundary - replay.snapshot().tick);
        expect(replay.snapshot().tick).toBe(boundary);
        expect(replay.submitGreeting(accepted)).toEqual({ ok: true });
        replay.advance(10);
        expect(replay.events()).toEqual(recorded.events());
    });
});
