import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { INITIAL_CHARACTERS, type CharacterDefinition } from '../../src/simulation/characters';
import { greetingText } from '../../src/simulation/greetings';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import { MINUTES_PER_DAY, TICKS_PER_DAY, timeAtTick } from '../../src/simulation/SimulationClock';
import type { DailySchedule, ScheduleActivityType } from '../../src/simulation/schedules';
import type { SimulationEvent } from '../../src/simulation/events';
import { World } from '../../src/simulation/World';

const villageSources = import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw',
    import: 'default',
    eager: true
});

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

function greetings(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'greeting_spoken');
}

function character(world: World, id: string) {
    const found = world.snapshot().characters.find((entry) => entry.id === id);
    if (!found) {
        throw new Error(`Missing ${id}.`);
    }
    return found;
}

function occupyInn(world: World, ids: readonly string[]): void {
    for (const id of ids) {
        const here = character(world, id);
        if (here.locationId === 'inn' && here.movement !== 'walking') {
            continue;
        }
        const result = world.goTo(id, 'inn');
        if (!result.ok) {
            throw new Error(result.message);
        }
    }
    for (let guard = 0; guard < 400; guard += 1) {
        if (ids.every((id) => character(world, id).locationId === 'inn' && character(world, id).movement !== 'walking')) {
            return;
        }
        world.step();
    }
    throw new Error('Residents did not become present at the inn.');
}

function pair(left: { id: string; name: string; x: number }, right: { id: string; name: string; x: number }): World {
    return new World({
        markers: [
            { locationId: 'inn', x: 8, y: 8, category: 'social' },
            { locationId: `spawn_${left.id}`, x: left.x, y: 8, category: 'spawn' },
            { locationId: `spawn_${right.id}`, x: right.x, y: 8, category: 'spawn' }
        ],
        walk: grid(16, 2),
        characters: [resident(left.id, left.name), resident(right.id, right.name)],
        schedules: []
    });
}

function daySchedule(characterId: string, activity: ScheduleActivityType, locationId: string): DailySchedule {
    return {
        characterId,
        entries: [{
            id: `${characterId}-day`,
            startMinute: 0,
            endMinute: MINUTES_PER_DAY,
            activity,
            locationId
        }]
    };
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

describe('greeting text', () => {
    it('chooses the line from the simulation hour', () => {
        expect(greetingText('Arthur', 8)).toBe('Good morning, Arthur!');
        expect(greetingText('Arthur', 12)).toBe('Good afternoon, Arthur!');
        expect(greetingText('Arthur', 16)).toBe('Good afternoon, Arthur!');
        expect(greetingText('Arthur', 17)).toBe('Good evening, Arthur!');
        expect(greetingText('A'.repeat(50), 12)).toBe('Good afternoon!');
    });
});

describe('deterministic greetings', () => {
    it('lets the earlier resident speak once, and only while both are awake and standing together', () => {
        const world = pair({ id: 'farmer', name: 'Oliver', x: 8 }, { id: 'blacksmith', name: 'Arthur', x: 8 });
        occupyInn(world, ['farmer', 'blacksmith']);
        for (let guard = 0; guard < 8 && greetings(world.events()).length === 0; guard += 1) {
            expect(character(world, 'farmer').movement).not.toBe('walking');
            expect(character(world, 'blacksmith').movement).not.toBe('walking');
            world.step();
        }
        const spoken = greetings(world.events());
        expect(spoken).toHaveLength(1);
        expect(spoken[0]).toMatchObject({
            encounterId: 1,
            requestId: 'greeting:1',
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            text: 'Good morning, Arthur!',
            source: 'rules',
            providerId: 'rules',
            model: null,
            requestedTick: spoken[0].tick,
            tick: spoken[0].tick,
            relatedIds: ['farmer', 'blacksmith']
        });
        expect(Object.isFrozen(spoken[0])).toBe(true);
        const held = JSON.parse(JSON.stringify(spoken[0])) as SimulationEvent;
        const started = world.events().find((event) => event.type === 'encounter_started');
        const startedCopy = JSON.parse(JSON.stringify(started)) as SimulationEvent;
        world.advance(12);
        expect(greetings(world.events())).toEqual([held]);
        expect(world.events().find((event) => event.id === startedCopy.id)).toEqual(startedCopy);
        expect(character(world, 'farmer').movement).toBe('idle');
        expect(character(world, 'blacksmith').movement).toBe('idle');
        expect(Object.keys(world.snapshot())).not.toContain('greetings');
    });

    it('uses resident order, so the second resident speaks when listed first', () => {
        const world = pair({ id: 'blacksmith', name: 'Arthur', x: 8 }, { id: 'farmer', name: 'Oliver', x: 8 });
        occupyInn(world, ['blacksmith', 'farmer']);
        world.advance(4);
        expect(greetings(world.events())[0]).toMatchObject({
            actorId: 'blacksmith',
            targetId: 'farmer',
            text: 'Good morning, Oliver!'
        });
    });

    it('waits until a passing meeting becomes a shared stationary place', () => {
        const world = pair({ id: 'farmer', name: 'Oliver', x: 8 }, { id: 'blacksmith', name: 'Arthur', x: 200 });
        occupyInn(world, ['farmer']);
        expect(world.goTo('blacksmith', 'inn').ok).toBe(true);
        let spoken = greetings(world.events());
        for (let tick = 0; tick < 80 && spoken.length === 0; tick += 1) {
            expect(character(world, 'blacksmith').movement === 'walking' || spoken.length === 0).toBe(true);
            world.step();
            spoken = greetings(world.events());
            if (character(world, 'blacksmith').movement === 'walking') {
                expect(spoken).toEqual([]);
            }
        }
        expect(spoken).toHaveLength(1);
        expect(spoken[0]).toMatchObject({
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            source: 'rules'
        });
        expect(character(world, 'farmer').movement).toBe('idle');
        expect(character(world, 'blacksmith').movement).toBe('idle');
        expect(character(world, 'farmer').locationId).toBe('inn');
        expect(character(world, 'blacksmith').locationId).toBe('inn');
        expect(character(world, 'farmer').x).not.toBe(character(world, 'blacksmith').x);
        const started = world.events().find((event) => event.type === 'encounter_started');
        expect(started).toMatchObject({ residentIds: ['farmer', 'blacksmith'] });
        if (started && 'classification' in started && started.classification === 'passing') {
            expect(started).toMatchObject({ locationId: null });
            expect(spoken[0].tick).toBeGreaterThan(started.tick);
        } else {
            expect(started).toMatchObject({ classification: 'shared_location', locationId: 'inn' });
        }
        world.advance(8);
        expect(greetings(world.events())).toHaveLength(1);
    });

    it('stays silent for a passing encounter, a nearby pair, and sleeping residents', () => {
        const passing = new World({
            markers: [
                { locationId: 'inn', x: 8, y: 8, category: 'social' },
                { locationId: 'gate', x: 200, y: 8, category: 'social' },
                { locationId: 'spawn_a', x: 72, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 8, y: 8, category: 'spawn' }
            ],
            walk: grid(16, 2),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules: []
        });
        expect(passing.goTo('b', 'gate').ok).toBe(true);
        for (let tick = 0; tick < 40; tick += 1) {
            passing.step();
        }
        expect(passing.events().some((event) => event.type === 'encounter_started')).toBe(true);
        expect(greetings(passing.events())).toEqual([]);

        const nearby = new World({
            markers: [
                { locationId: 'inn', x: 8, y: 8, category: 'social' },
                { locationId: 'well', x: 24, y: 8, category: 'social' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 24, y: 8, category: 'spawn' }
            ],
            walk: grid(16, 2),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules: []
        });
        nearby.advance(8);
        expect(nearby.encounters()[0]?.classification).toBe('nearby_stationary');
        expect(greetings(nearby.events())).toEqual([]);

        const asleep = new World({
            markers: [
                { locationId: 'inn', x: 8, y: 8, category: 'social' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 8, y: 8, category: 'spawn' }
            ],
            walk: grid(16, 2),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules: [daySchedule('a', 'sleeping', 'inn'), daySchedule('b', 'sleeping', 'inn')]
        });
        expect(asleep.setSchedule(true).ok).toBe(true);
        for (let guard = 0; guard < 400 && (character(asleep, 'a').activity !== 'sleeping' || character(asleep, 'b').activity !== 'sleeping'); guard += 1) {
            asleep.step();
        }
        expect(character(asleep, 'a').activity).toBe('sleeping');
        expect(character(asleep, 'b').activity).toBe('sleeping');
        expect(asleep.encounters()).toEqual([]);
        expect(greetings(asleep.events())).toEqual([]);
    });

    it('repeats the same events for the same steps, including advance', () => {
        const run = () => {
            const world = pair({ id: 'farmer', name: 'Oliver', x: 8 }, { id: 'blacksmith', name: 'Arthur', x: 8 });
            occupyInn(world, ['farmer', 'blacksmith']);
            world.advance(8);
            return world.events();
        };
        expect(run()).toEqual(run());

        const stepped = pair({ id: 'farmer', name: 'Oliver', x: 8 }, { id: 'blacksmith', name: 'Arthur', x: 8 });
        const jumped = pair({ id: 'farmer', name: 'Oliver', x: 8 }, { id: 'blacksmith', name: 'Arthur', x: 8 });
        occupyInn(stepped, ['farmer', 'blacksmith']);
        occupyInn(jumped, ['farmer', 'blacksmith']);
        for (let tick = 0; tick < 8; tick += 1) {
            stepped.step();
        }
        jumped.advance(8);
        expect(jumped.events()).toEqual(stepped.events());
        expect(greetings(jumped.events())).toHaveLength(1);
    });

    it('clears the greeting on reset and can speak again', () => {
        const world = pair({ id: 'farmer', name: 'Oliver', x: 8 }, { id: 'blacksmith', name: 'Arthur', x: 8 });
        occupyInn(world, ['farmer', 'blacksmith']);
        for (let guard = 0; guard < 8 && greetings(world.events()).length === 0; guard += 1) {
            world.step();
        }
        expect(greetings(world.events())).toHaveLength(1);
        world.reset();
        expect(world.events()).toEqual([]);
        expect(world.encounters()).toEqual([]);
        occupyInn(world, ['farmer', 'blacksmith']);
        for (let guard = 0; guard < 8 && greetings(world.events()).length === 0; guard += 1) {
            world.step();
        }
        expect(greetings(world.events())).toEqual([expect.objectContaining({
            encounterId: 1,
            actorId: 'farmer',
            text: 'Good morning, Arthur!'
        })]);
    });

    it('speaks once per day when Oliver and Arthur share the Inn', () => {
        const world = villageWorld();
        expect(world.setSchedule(true).ok).toBe(true);
        const spoken = [];
        for (let day = 0; day < 3; day += 1) {
            const before = world.eventSequence();
            world.advance(TICKS_PER_DAY);
            const todays = world.events().filter((event) => event.id >= before);
            const todaysGreetings = greetings(todays);
            expect(todaysGreetings).toHaveLength(1);
            spoken.push(todaysGreetings[0]);
            expect(todays.some((event) =>
                (event.type === 'activity_interrupted' || event.type === 'destination_cancelled')
                && event.tick === todaysGreetings[0].tick
                && (event.actorId === 'farmer' || event.actorId === 'blacksmith')
            )).toBe(false);
        }
        expect(spoken.map((event) => timeAtTick(event.tick).day)).toEqual([1, 2, 3]);
        for (const event of spoken) {
            if (event.type !== 'greeting_spoken') {
                continue;
            }
            expect(event).toMatchObject({
                actorId: 'farmer',
                targetId: 'blacksmith',
                locationId: 'inn',
                text: 'Good afternoon, Arthur!',
                source: 'rules',
                providerId: 'rules',
                model: null,
                requestedTick: event.tick
            });
            expect(timeAtTick(event.tick).hour).toBe(12);
        }
    });
});
