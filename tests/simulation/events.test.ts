import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { INITIAL_CHARACTERS, type CharacterDefinition } from '../../src/simulation/characters';
import {
    DEFAULT_EVENT_HISTORY_LIMIT,
    EventHistory,
    type SimulationEvent
} from '../../src/simulation/events';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import {
    MINUTES_PER_DAY,
    MINUTES_PER_HOUR,
    TICKS_PER_DAY,
    TICKS_PER_MINUTE
} from '../../src/simulation/SimulationClock';
import { type DailySchedule, type ScheduleActivityType, type ScheduleEntry } from '../../src/simulation/schedules';
import { World, type WorldSnapshot } from '../../src/simulation/World';

const villageSources = import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw',
    import: 'default',
    eager: true
});

function grid(width: number, height: number, blocked: number[] = []): WalkMap {
    return buildWalkMap({
        width,
        height,
        tileWidth: 16,
        tileHeight: 16,
        water: Array.from({ length: width * height }, () => 0),
        collision: blocked.map((index) => ({
            x: (index % width) * 16,
            y: Math.floor(index / width) * 16,
            width: 16,
            height: 16
        }))
    });
}

function resident(overrides: Partial<CharacterDefinition> = {}): CharacterDefinition {
    return {
        id: 'farmer',
        name: 'Oliver',
        occupation: 'Farmer',
        homeId: 'home',
        workplaceId: 'work',
        spawnId: 'spawn_farmer',
        artwork: 'farmer',
        facing: 'down',
        activity: 'idle',
        ...overrides
    };
}

function entry(
    id: string,
    startMinute: number,
    endMinute: number,
    activity: ScheduleActivityType,
    locationId: string
): ScheduleEntry {
    return { id, startMinute, endMinute, activity, locationId };
}

function homeSchedule(): DailySchedule {
    return {
        characterId: 'farmer',
        entries: [
            entry('night', 0, 8 * MINUTES_PER_HOUR, 'sleeping', 'home'),
            entry('routine', 8 * MINUTES_PER_HOUR, 8 * MINUTES_PER_HOUR + 2, 'home_routine', 'home'),
            entry('nap', 8 * MINUTES_PER_HOUR + 2, MINUTES_PER_DAY, 'sleeping', 'home')
        ]
    };
}

function homeWorld(eventHistoryLimit?: number): World {
    return new World({
        markers: [
            { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
            { locationId: 'home', x: 8, y: 8, category: 'residential' }
        ],
        walk: grid(3, 1),
        characters: [resident({ homeId: 'home', workplaceId: 'home' })],
        schedules: [homeSchedule()],
        eventHistoryLimit
    });
}

function laneWorld(): World {
    return new World({
        markers: [
            { locationId: 'home', x: 8, y: 8, category: 'residential' },
            { locationId: 'work', x: 8 + 16 * 5, y: 8, category: 'workplace' },
            { locationId: 'spawn_farmer', x: 8, y: 24, category: 'spawn' }
        ],
        walk: grid(8, 3),
        characters: [resident()],
        schedules: [{
            characterId: 'farmer',
            entries: [
                entry('job', 8 * MINUTES_PER_HOUR, 8 * MINUTES_PER_HOUR + 40, 'working', 'work'),
                entry('rest', 8 * MINUTES_PER_HOUR + 40, MINUTES_PER_DAY, 'sleeping', 'home')
            ]
        }]
    });
}

function blockedWorld(): World {
    return new World({
        markers: [
            { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
            { locationId: 'void', x: 40, y: 8, category: 'workplace' }
        ],
        walk: grid(4, 1, [2]),
        characters: [resident()],
        schedules: [{
            characterId: 'farmer',
            entries: [entry('stuck', 0, MINUTES_PER_DAY, 'working', 'void')]
        }],
        routeTrace: { plans: 0 }
    });
}

function villageWorld(): World {
    const source = Object.values(villageSources)[0];
    const parsed = parseVillageMap(JSON.parse(source));
    const raw = JSON.parse(source) as {
        width: number;
        height: number;
        tilewidth: number;
        tileheight: number;
        layers: { name: string; data?: number[] }[];
    };
    const water = raw.layers.find((layer) => layer.name === 'water')?.data ?? [];
    return new World({
        markers: parsed.markers.map((marker) => ({
            locationId: marker.locationId,
            x: marker.x,
            y: marker.y,
            category: marker.category
        })),
        walk: buildWalkMap({
            width: raw.width,
            height: raw.height,
            tileWidth: raw.tilewidth,
            tileHeight: raw.tileheight,
            water,
            collision: parsed.collision
        }),
        collision: parsed.collision,
        characters: INITIAL_CHARACTERS
    });
}

function character(snapshot: WorldSnapshot, id = 'farmer') {
    const found = snapshot.characters.find((entry) => entry.id === id);
    if (!found) {
        throw new Error(`Missing ${id}.`);
    }
    return found;
}

function types(events: readonly SimulationEvent[]): string[] {
    return events.map((event) => event.type);
}

describe('event history', () => {
    it('records typed payloads with deterministic ids', () => {
        const world = homeWorld();
        world.setSchedule(true);
        const first = world.events();
        expect(first).toEqual([
            { id: 1, tick: 0, type: 'schedule_control', enabled: true, relatedIds: [] },
            {
                id: 2,
                tick: 0,
                type: 'destination_assigned',
                actorId: 'farmer',
                locationId: 'home',
                relatedIds: []
            },
            { id: 3, tick: 0, type: 'arrived', actorId: 'farmer', locationId: 'home', relatedIds: [] },
            {
                id: 4,
                tick: 0,
                type: 'activity_started',
                actorId: 'farmer',
                locationId: 'home',
                activity: 'home_routine',
                scheduleEntryId: 'routine',
                relatedIds: []
            }
        ]);
        expect(world.eventSequence()).toBe(5);
        expect(Object.keys(world.snapshot()).sort()).toEqual([
            'characters',
            'day',
            'demo',
            'hour',
            'minute',
            'mode',
            'second',
            'tick'
        ]);

        const again = homeWorld();
        again.setSchedule(true);
        expect(again.events()).toEqual(first);
        again.setSchedule(true);
        expect(again.events()).toEqual(first);
        expect(new World().events()).toEqual([]);
    });

    it('assigns a destination, then records arrival once the walk finishes', () => {
        const world = laneWorld();
        expect(world.goTo('farmer', 'work').ok).toBe(true);
        expect(types(world.events())).toEqual(['destination_assigned']);
        world.step();
        expect(character(world.snapshot()).movement).toBe('walking');
        expect(world.events()).toHaveLength(1);

        let guard = 0;
        while (!character(world.snapshot()).arrived && guard < 200) {
            world.step();
            guard += 1;
        }
        expect(guard).toBeGreaterThan(0);
        const events = world.events();
        expect(types(events)).toEqual(['destination_assigned', 'arrived']);
        expect(events[1]).toMatchObject({
            id: 2,
            actorId: 'farmer',
            locationId: 'work',
            tick: world.snapshot().tick
        });
        expect(events[1].tick).toBeGreaterThan(0);
        const settled = events.length;
        world.advance(10);
        expect(world.events()).toHaveLength(settled);
        expect(types(world.events())).toEqual(['destination_assigned', 'arrived']);
    });

    it('starts and ends an activity once, including a same-location handoff', () => {
        const world = laneWorld();
        world.setSchedule(true);
        let guard = 0;
        while (character(world.snapshot()).activity !== 'working' && guard < 200) {
            world.step();
            guard += 1;
        }
        expect(character(world.snapshot()).activity).toBe('working');
        const working = world.events().filter((event) => event.type === 'activity_started' && event.activity === 'working');
        expect(working).toHaveLength(1);
        expect(working[0]).toMatchObject({
            actorId: 'farmer',
            locationId: 'work',
            scheduleEntryId: 'job'
        });
        const beforeBoundary = world.events().length;
        world.advance(5);
        expect(character(world.snapshot()).activity).toBe('working');
        expect(world.events()).toHaveLength(beforeBoundary);

        world.advance(40 * TICKS_PER_MINUTE - world.snapshot().tick);
        const handoff = world.events().slice(beforeBoundary);
        expect(types(handoff)).toEqual(['activity_ended', 'destination_assigned']);
        expect(handoff[0]).toMatchObject({
            type: 'activity_ended',
            activity: 'working',
            locationId: 'work',
            scheduleEntryId: 'job',
            tick: 40 * TICKS_PER_MINUTE
        });
        expect(world.events().filter((event) => event.type === 'activity_ended')).toHaveLength(1);

        const home = homeWorld();
        home.setSchedule(true);
        const started = home.events().length;
        home.advance(5);
        expect(home.events()).toHaveLength(started);
        home.advance(2 * TICKS_PER_MINUTE - home.snapshot().tick);
        expect(types(home.events())).toEqual([
            'schedule_control',
            'destination_assigned',
            'arrived',
            'activity_started',
            'activity_ended',
            'activity_started'
        ]);
        expect(home.events().slice(4)).toEqual([
            {
                id: 5,
                tick: 2 * TICKS_PER_MINUTE,
                type: 'activity_ended',
                actorId: 'farmer',
                locationId: 'home',
                activity: 'home_routine',
                scheduleEntryId: 'routine',
                relatedIds: []
            },
            {
                id: 6,
                tick: 2 * TICKS_PER_MINUTE,
                type: 'activity_started',
                actorId: 'farmer',
                locationId: 'home',
                activity: 'sleeping',
                scheduleEntryId: 'nap',
                relatedIds: []
            }
        ]);
        expect(character(home.snapshot())).toMatchObject({
            x: 8,
            y: 8,
            activity: 'sleeping',
            movement: 'idle'
        });
    });

    it('records an interrupted activity when schedule control turns off', () => {
        const world = homeWorld();
        world.setSchedule(true);
        expect(world.setSchedule(false).message).toBe('Schedule off.');
        expect(types(world.events())).toEqual([
            'schedule_control',
            'destination_assigned',
            'arrived',
            'activity_started',
            'activity_interrupted',
            'schedule_control'
        ]);
        expect(world.events()[4]).toMatchObject({
            type: 'activity_interrupted',
            actorId: 'farmer',
            locationId: 'home',
            activity: 'home_routine',
            scheduleEntryId: 'routine',
            tick: 0
        });
        expect(world.events()[5]).toMatchObject({ type: 'schedule_control', enabled: false, tick: 0 });
        expect(character(world.snapshot()).activity).toBe('idle');
        const after = world.events().length;
        expect(world.setSchedule(false).message).toBe('Schedule is already off.');
        expect(world.events()).toHaveLength(after);

        const walking = laneWorld();
        walking.goTo('farmer', 'work');
        walking.step();
        walking.stop('farmer');
        expect(types(walking.events())).toEqual(['destination_assigned', 'destination_cancelled']);
        expect(walking.events().some((event) => event.type === 'activity_interrupted')).toBe(false);
    });

    it('cancels an active route once and leaves idle, arrived, and replaced routes alone', () => {
        const idle = laneWorld();
        expect(idle.stop('farmer').ok).toBe(true);
        expect(idle.events()).toEqual([]);

        const walking = laneWorld();
        walking.goTo('farmer', 'work');
        walking.step();
        const tick = walking.snapshot().tick;
        expect(walking.stop('farmer').message).toBe('Oliver stopped.');
        expect(walking.events()[1]).toEqual({
            id: 2,
            tick,
            type: 'destination_cancelled',
            actorId: 'farmer',
            locationId: 'work',
            reason: 'stopped',
            relatedIds: []
        });
        const afterStop = walking.events().length;
        walking.stop('farmer');
        expect(walking.events()).toHaveLength(afterStop);
        expect(character(walking.snapshot())).toMatchObject({ movement: 'idle', destinationId: null, activity: 'idle' });

        const arrived = laneWorld();
        arrived.goTo('farmer', 'work');
        let guard = 0;
        while (!character(arrived.snapshot()).arrived && guard < 200) {
            arrived.step();
            guard += 1;
        }
        arrived.stop('farmer');
        expect(types(arrived.events())).toEqual(['destination_assigned', 'arrived']);

        const replaced = laneWorld();
        replaced.goTo('farmer', 'work');
        expect(replaced.goTo('farmer', 'home').ok).toBe(true);
        expect(types(replaced.events())).toEqual(['destination_assigned', 'destination_assigned']);

        const scheduled = laneWorld();
        scheduled.setSchedule(true);
        scheduled.step();
        expect(character(scheduled.snapshot()).movement).toBe('walking');
        scheduled.setSchedule(false);
        expect(types(scheduled.events())).toEqual([
            'schedule_control',
            'destination_assigned',
            'destination_cancelled',
            'schedule_control'
        ]);
        expect(scheduled.events()[2]).toMatchObject({
            type: 'destination_cancelled',
            actorId: 'farmer',
            locationId: 'work',
            reason: 'schedule_off',
            tick: scheduled.snapshot().tick
        });
        expect(scheduled.events().some((event) => event.type === 'activity_interrupted')).toBe(false);

        const demo = villageWorld();
        expect(demo.setDemo(true).ok).toBe(true);
        demo.step();
        const routes = demo.snapshot().characters.filter((person) => person.movement === 'walking');
        expect(routes.length).toBeGreaterThan(0);
        demo.setDemo(false);
        const cancelled = demo.events().filter((event) => event.type === 'destination_cancelled');
        expect(cancelled.map((event) => event.actorId)).toEqual(routes.map((person) => person.id));
        for (const event of cancelled) {
            const person = routes.find((candidate) => candidate.id === event.actorId);
            expect(event).toMatchObject({
                reason: 'demo_off',
                locationId: person?.destinationId,
                tick: demo.snapshot().tick
            });
        }
        expect(demo.events().some((event) => event.type === 'activity_interrupted')).toBe(false);
        const afterDemo = demo.events().length;
        demo.setDemo(false);
        expect(demo.events()).toHaveLength(afterDemo);
    });

    it('records one unreachable destination and stays quiet on later ticks', () => {
        const trace = { plans: 0 };
        const world = new World({
            markers: [
                { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
                { locationId: 'void', x: 40, y: 8, category: 'workplace' }
            ],
            walk: grid(4, 1, [2]),
            characters: [resident()],
            schedules: [{
                characterId: 'farmer',
                entries: [entry('stuck', 0, MINUTES_PER_DAY, 'working', 'void')]
            }],
            routeTrace: trace
        });
        expect(world.setSchedule(true).ok).toBe(true);
        expect(types(world.events())).toEqual(['schedule_control', 'destination_unreachable']);
        const failure = world.events()[1];
        expect(failure).toMatchObject({
            id: 2,
            tick: 0,
            actorId: 'farmer',
            locationId: 'void',
            scheduleEntryId: 'stuck'
        });
        expect(failure.type).toBe('destination_unreachable');
        if (failure.type === 'destination_unreachable') {
            expect(failure.reason).toMatch(/blocked/);
        }
        world.advance(30);
        expect(world.events()).toHaveLength(2);
        expect(trace.plans).toBe(1);
        expect(blockedWorld().events()).toEqual([]);
    });

    it('keeps a frozen snapshot and drops the oldest events without reusing ids', () => {
        const history = new EventHistory(3);
        for (let index = 0; index < 5; index += 1) {
            history.record(index, { type: 'schedule_control', enabled: index % 2 === 0 });
        }
        const kept = history.snapshot();
        expect(kept.map((event) => event.id)).toEqual([3, 4, 5]);
        expect(history.sequence).toBe(6);
        expect(Object.isFrozen(kept)).toBe(true);
        expect(Object.isFrozen(kept[0])).toBe(true);
        expect(Object.isFrozen(kept[0].relatedIds)).toBe(true);
        expect(() => {
            (kept[0] as { tick: number }).tick = 9;
        }).toThrow(TypeError);

        const full = new EventHistory();
        expect(DEFAULT_EVENT_HISTORY_LIMIT).toBe(1000);
        for (let index = 0; index < DEFAULT_EVENT_HISTORY_LIMIT + 5; index += 1) {
            full.record(index, { type: 'schedule_control', enabled: true });
        }
        const capped = full.snapshot();
        expect(capped).toHaveLength(DEFAULT_EVENT_HISTORY_LIMIT);
        expect(capped[0].id).toBe(6);
        expect(capped[capped.length - 1].id).toBe(DEFAULT_EVENT_HISTORY_LIMIT + 5);
        full.reset();
        expect(full.snapshot()).toEqual([]);
        expect(full.sequence).toBe(1);
        expect(() => new EventHistory(0)).toThrow(RangeError);

        const world = homeWorld(2);
        world.setSchedule(true);
        expect(world.events().map((event) => event.id)).toEqual([3, 4]);
        expect(world.eventSequence()).toBe(5);
        const frozen = world.events();
        const saved = frozen.map((event) => ({ ...event, relatedIds: [...event.relatedIds] }));
        world.advance(2 * TICKS_PER_MINUTE);
        expect(frozen.map((event) => ({ ...event, relatedIds: [...event.relatedIds] }))).toEqual(saved);
        expect(world.events().length).toBe(2);
        expect(world.events().map((event) => event.id)).toEqual([5, 6]);

        world.reset();
        expect(world.events()).toEqual([]);
        expect(world.eventSequence()).toBe(1);
        expect(world.snapshot()).toMatchObject({ tick: 0, mode: 'manual', hour: 8, minute: 0, second: 0 });
        world.setSchedule(true);
        expect(world.events().map((event) => event.id)).toEqual([3, 4]);
        expect(world.eventSequence()).toBe(5);

        const restarted = homeWorld();
        restarted.setSchedule(true);
        restarted.reset();
        restarted.setSchedule(true);
        expect(restarted.events()[0]).toMatchObject({ id: 1, tick: 0, type: 'schedule_control', enabled: true });
    });

    it('matches repeated steps and repeats a multi-day history', () => {
        const stepped = laneWorld();
        const advanced = laneWorld();
        stepped.setSchedule(true);
        advanced.setSchedule(true);
        for (let index = 0; index < 80; index += 1) {
            stepped.step();
        }
        advanced.advance(80);
        expect(advanced.events()).toEqual(stepped.events());
        expect(advanced.snapshot()).toEqual(stepped.snapshot());

        const idleAdvanced = new World();
        const idleStepped = new World();
        idleAdvanced.advance(5);
        for (let index = 0; index < 5; index += 1) {
            idleStepped.step();
        }
        expect(idleAdvanced.events()).toEqual([]);
        expect(idleAdvanced.events()).toEqual(idleStepped.events());
        expect(idleAdvanced.snapshot()).toEqual(idleStepped.snapshot());

        const run = () => {
            const world = villageWorld();
            world.setSchedule(true);
            world.advance(2 * TICKS_PER_DAY);
            return { events: world.events(), snapshot: world.snapshot() };
        };
        const first = run();
        const second = run();
        expect(second.events).toEqual(first.events);
        expect(second.snapshot).toEqual(first.snapshot);
        expect(first.events.length).toBeGreaterThan(20);
        expect(first.events.length).toBeLessThan(first.snapshot.tick / 10);
        expect(first.events.map((event) => event.id)).toEqual(first.events.map((_event, index) => index + 1));
        for (let index = 1; index < first.events.length; index += 1) {
            expect(first.events[index].tick).toBeGreaterThanOrEqual(first.events[index - 1].tick);
        }
        const opening = first.events.filter((event) => event.tick === 0);
        expect(opening[0]).toMatchObject({ type: 'schedule_control', enabled: true });
        const actors: string[] = [];
        for (const event of opening) {
            if (!('actorId' in event)) {
                continue;
            }
            if (actors[actors.length - 1] !== event.actorId) {
                actors.push(event.actorId);
            }
        }
        expect(actors).toEqual(['farmer', 'merchant', 'blacksmith']);
        expect(first.events.some((event) => event.type === 'activity_started')).toBe(true);
        expect(first.events.some((event) => event.type === 'arrived')).toBe(true);
    });
});
