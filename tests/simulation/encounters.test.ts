import { describe, expect, it } from 'vitest';
import type { CharacterDefinition } from '../../src/simulation/characters';
import {
    ENCOUNTER_CONFIRM_TICKS,
    ENCOUNTER_ENTER_RADIUS,
    ENCOUNTER_EXIT_RADIUS,
    encounterSettings,
    stepEncounters,
    type EncounterContact,
    type EncounterLocation,
    type EncounterResident
} from '../../src/simulation/encounters';
import { MOVEMENT_SPEED } from '../../src/simulation/navigation/pathfinding';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import { MINUTES_PER_DAY, MINUTES_PER_HOUR } from '../../src/simulation/SimulationClock';
import type { DailySchedule, ScheduleActivityType, ScheduleEntry } from '../../src/simulation/schedules';
import { World, type WorldSnapshot } from '../../src/simulation/World';
import type { SimulationEvent } from '../../src/simulation/events';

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

function standing(
    id: string,
    x: number,
    y = 0,
    movement: EncounterResident['movement'] = 'idle',
    activity = 'idle',
    locationId: string | null = null
): EncounterResident {
    return { id, x, y, movement, activity, locationId };
}

function character(world: World, id: string) {
    const found = world.snapshot().characters.find((entry) => entry.id === id);
    if (!found) {
        throw new Error(`Missing ${id}.`);
    }
    return found;
}

function occupy(world: World, ids: readonly string[], locationId: string): void {
    for (const id of ids) {
        const result = world.goTo(id, locationId);
        if (!result.ok) {
            throw new Error(result.message);
        }
    }
    waitPresent(world, ids, locationId);
}

function waitPresent(world: World, ids: readonly string[], locationId: string): void {
    for (let guard = 0; guard < 400; guard += 1) {
        if (ids.every((id) => character(world, id).locationId === locationId && character(world, id).movement !== 'walking')) {
            return;
        }
        world.step();
    }
    throw new Error(`Residents did not become present at ${locationId}.`);
}

function encountersOf<Type extends 'encounter_started' | 'encounter_updated' | 'encounter_ended'>(events: readonly SimulationEvent[], type: Type) {
    return events.filter((event): event is Extract<SimulationEvent, { type: Type }> => event.type === type);
}

function entry(id: string, startMinute: number, endMinute: number, activity: ScheduleActivityType, locationId: string): ScheduleEntry {
    return { id, startMinute, endMinute, activity, locationId };
}

describe('encounter proximity', () => {
    const inn: EncounterLocation = { id: 'inn', x: 0, y: 0 };

    it('confirms only after four continuous ticks inside the enter radius', () => {
        expect(ENCOUNTER_ENTER_RADIUS).toBe(32);
        expect(ENCOUNTER_EXIT_RADIUS).toBe(40);
        expect(ENCOUNTER_CONFIRM_TICKS).toBe(4);
        let contacts: readonly EncounterContact[] = [];
        const started = [];
        for (let tick = 0; tick < 3; tick += 1) {
            const step = stepEncounters([standing('a', 0), standing('b', 32)], [inn], contacts);
            contacts = step.contacts;
            started.push(...step.started);
            expect(step.ended).toEqual([]);
        }
        expect(started).toEqual([]);
        expect(contacts).toHaveLength(1);
        expect(contacts[0].phase).toBe('pending');

        const dropped = stepEncounters([standing('a', 0), standing('b', 33)], [inn], contacts);
        expect(dropped.started).toEqual([]);
        expect(dropped.ended).toEqual([]);
        expect(dropped.contacts).toEqual([]);

        contacts = [];
        for (let tick = 0; tick < 3; tick += 1) {
            contacts = stepEncounters([standing('a', 0), standing('b', 32)], [inn], contacts).contacts;
        }
        const confirmed = stepEncounters([standing('a', 0), standing('b', 32)], [inn], contacts);
        expect(confirmed.started).toEqual([{
            encounterId: null,
            residentIds: ['a', 'b'],
            classification: 'nearby_stationary',
            previousClassification: null,
            locationId: null,
            durationTicks: 4
        }]);
        expect(confirmed.contacts[0].phase).toBe('active');
    });

    it('keeps a confirmed encounter through the exit radius and ends beyond it', () => {
        let contacts: readonly EncounterContact[] = [];
        for (let tick = 0; tick < 4; tick += 1) {
            contacts = stepEncounters([standing('a', 0, 0, 'idle', 'idle', 'inn'), standing('b', 0, 0, 'idle', 'idle', 'inn')], [inn], contacts).contacts;
        }
        const edge = stepEncounters([standing('a', 0, 0, 'idle', 'idle', 'inn'), standing('b', 40)], [inn], contacts);
        expect(edge.ended).toEqual([]);
        expect(edge.contacts[0].phase).toBe('active');
        expect(edge.contacts[0].ticks).toBe(5);

        const left = stepEncounters([standing('a', 0, 0, 'idle', 'idle', 'inn'), standing('b', 41)], [inn], edge.contacts);
        expect(left.contacts).toEqual([]);
        expect(left.ended).toEqual([{
            encounterId: null,
            residentIds: ['a', 'b'],
            classification: 'shared_location',
            previousClassification: null,
            locationId: 'inn',
            durationTicks: 5
        }]);
        const again = stepEncounters([standing('a', 0, 0, 'idle', 'idle', 'inn'), standing('b', 41)], [], left.contacts);
        expect(again.started).toEqual([]);
        expect(again.ended).toEqual([]);
    });

    it('classifies passing, shared, and nearby meetings once, in resident order', () => {
        let contacts: readonly EncounterContact[] = [];
        let started: EncounterContact[] | ReturnType<typeof stepEncounters>['started'] = [];
        const people = [
            standing('zed', 0, 0, 'idle', 'idle', 'inn'),
            standing('amy', 0, 0, 'idle', 'idle', 'inn'),
            standing('bob', 10)
        ];
        for (let tick = 0; tick < 4; tick += 1) {
            const step = stepEncounters(people, [inn, { id: 'well', x: 10, y: 0 }], contacts);
            contacts = step.contacts;
            if (tick === 3) {
                started = step.started;
            } else {
                expect(step.started).toEqual([]);
            }
        }
        expect(started.map((notice) => notice.residentIds)).toEqual([
            ['zed', 'amy'],
            ['zed', 'bob'],
            ['amy', 'bob']
        ]);
        expect(started.map((notice) => notice.classification)).toEqual([
            'shared_location',
            'nearby_stationary',
            'nearby_stationary'
        ]);
        expect(started[0].locationId).toBe('inn');
        expect(started[1].locationId).toBeNull();

        const passing = stepEncounters(
            [standing('a', 0, 0, 'walking'), standing('b', 0, 0, 'idle', 'idle', 'inn')],
            [inn],
            [],
            encounterSettings({ confirmTicks: 1 })
        );
        expect(passing.started[0]).toMatchObject({ classification: 'passing', locationId: null, durationTicks: 1 });

        for (let tick = 0; tick < 6; tick += 1) {
            const step = stepEncounters(people, [inn], contacts);
            contacts = step.contacts;
            expect(step.started).toEqual([]);
            expect(step.ended).toEqual([]);
        }
        expect(contacts).toHaveLength(3);
    });

    it('does not start an encounter for a sleeping resident and ends one when sleep begins', () => {
        const asleep = [standing('a', 0, 0, 'idle', 'sleeping', 'inn'), standing('b', 0, 0, 'idle', 'idle', 'inn')];
        let contacts: readonly EncounterContact[] = [];
        for (let tick = 0; tick < 6; tick += 1) {
            const step = stepEncounters(asleep, [inn], contacts);
            contacts = step.contacts;
            expect(step.started).toEqual([]);
            expect(step.ended).toEqual([]);
        }
        expect(contacts).toEqual([]);

        for (let tick = 0; tick < 4; tick += 1) {
            contacts = stepEncounters([standing('a', 0, 0, 'idle', 'idle', 'inn'), standing('b', 0, 0, 'idle', 'idle', 'inn')], [inn], contacts).contacts;
        }
        const ended = stepEncounters([standing('a', 0, 0, 'idle', 'sleeping', 'inn'), standing('b', 0, 0, 'idle', 'idle', 'inn')], [inn], contacts);
        expect(ended.started).toEqual([]);
        expect(ended.ended).toHaveLength(1);
        expect(ended.ended[0].classification).toBe('shared_location');
        expect(ended.contacts).toEqual([]);
    });

    it('settles a passing approach once both residents are stationary at one place', () => {
        let contacts: readonly EncounterContact[] = [];
        const walking = [standing('a', 0, 0, 'walking'), standing('b', 0, 0, 'idle', 'idle', 'inn')];
        for (let tick = 0; tick < 4; tick += 1) {
            const step = stepEncounters(walking, [inn], contacts);
            contacts = step.contacts;
            expect(step.refined).toEqual([]);
        }
        expect(contacts[0].classification).toBe('passing');
        const settled = stepEncounters([standing('a', 0, 0, 'idle', 'idle', 'inn'), standing('b', 0, 0, 'idle', 'idle', 'inn')], [inn], contacts);
        expect(settled.started).toEqual([]);
        expect(settled.ended).toEqual([]);
        expect(settled.refined).toEqual([{
            encounterId: null,
            residentIds: ['a', 'b'],
            classification: 'shared_location',
            previousClassification: 'passing',
            locationId: 'inn',
            durationTicks: 5
        }]);
        const held = stepEncounters([standing('a', 0, 0, 'idle', 'idle', 'inn'), standing('b', 0, 0, 'idle', 'idle', 'inn')], [inn], settled.contacts);
        expect(held.refined).toEqual([]);
        expect(held.started).toEqual([]);
        expect(held.contacts[0].classification).toBe('shared_location');
        const leaving = stepEncounters([standing('a', 0, 0, 'walking'), standing('b', 0, 0, 'walking')], [inn], held.contacts);
        expect(leaving.refined).toEqual([]);
        expect(leaving.contacts[0].classification).toBe('shared_location');
    });

    it('rejects an exit radius inside the enter radius', () => {
        expect(() => encounterSettings({ exitRadius: 10 })).toThrow(RangeError);
        expect(() => encounterSettings({ confirmTicks: 0 })).toThrow(RangeError);
    });
});

describe('world encounters', () => {
    function meet(extra: { x: number; y?: number; locationId?: string }[] = []): World {
        const people = [
            { id: 'a', name: 'Ada', x: 8, y: 8 },
            { id: 'b', name: 'Ben', x: extra[0]?.x ?? 8, y: extra[0]?.y ?? 8 }
        ];
        const world = new World({
            markers: [
                { locationId: 'inn', x: 8, y: 8, category: 'social' },
                { locationId: 'gate', x: 8 + 16 * 7, y: 8, category: 'social' },
                { locationId: 'well', x: 24, y: 8, category: 'social' },
                ...people.map((person) => ({
                    locationId: `spawn_${person.id}`,
                    x: person.x,
                    y: person.y,
                    category: 'spawn'
                })),
                ...extra.filter((marker) => marker.locationId).map((marker) => ({
                    locationId: marker.locationId ?? 'marker',
                    x: marker.x,
                    y: marker.y ?? 8
                }))
            ],
            walk: grid(16, 2),
            characters: people.map((person) => resident(person.id, person.name)),
            schedules: []
        });
        if (extra.length === 0) {
            occupy(world, ['a', 'b'], 'inn');
            waitShared(world);
        }
        return world;
    }

    function waitShared(world: World): void {
        for (let guard = 0; guard < 20; guard += 1) {
            if (world.encounters().some((encounter) => encounter.classification === 'shared_location')) {
                return;
            }
            world.step();
        }
        throw new Error('The inn meeting was not confirmed.');
    }

    it('records one shared meeting at a marker and clears it on reset', () => {
        const world = meet();
        const started = encountersOf(world.events(), 'encounter_started');
        expect(started).toEqual([expect.objectContaining({
            encounterId: 1,
            residentIds: ['a', 'b'],
            classification: started[0]?.classification,
            durationTicks: 4,
            relatedIds: ['a', 'b']
        })]);
        expect(['passing', 'shared_location']).toContain(started[0]?.classification);
        expect(world.nearbyResidentIds('a')).toEqual(['b']);
        expect(world.encounters()[0]).toMatchObject({
            classification: 'shared_location',
            locationId: 'inn'
        });
        const held = world.encounters()[0].durationTicks;
        world.advance(10);
        expect(encountersOf(world.events(), 'encounter_started')).toHaveLength(1);
        expect(world.encounters()[0].durationTicks).toBe(held + 10);
        expect(Object.keys(world.snapshot())).not.toContain('encounters');

        world.reset();
        expect(world.encounters()).toEqual([]);
        expect(world.events()).toEqual([]);
        expect(world.eventSequence()).toBe(1);
        occupy(world, ['a', 'b'], 'inn');
        waitShared(world);
        expect(encountersOf(world.events(), 'encounter_started')).toEqual([expect.objectContaining({
            encounterId: 1
        })]);
        expect(encountersOf(world.events(), 'encounter_ended')).toEqual([]);
        expect(world.encounters()[0].durationTicks).toBeGreaterThanOrEqual(4);
        expect(world.encounters()[0].encounterId).toBe(1);
    });

    it('distinguishes a nearby stationary pair from a shared marker', () => {
        const world = meet([{ x: 24 }]);
        world.advance(4);
        expect(encountersOf(world.events(), 'encounter_started')).toEqual([expect.objectContaining({
            classification: 'nearby_stationary',
            locationId: null,
            residentIds: ['a', 'b']
        })]);
        expect(character(world, 'a').x).toBe(8);
        expect(character(world, 'b').x).toBe(24);
    });

    it('ends a meeting only after the exit radius and does not stop the walker', () => {
        const world = meet();
        world.advance(4);
        expect(world.goTo('b', 'gate').ok).toBe(true);
        let durationAtEdge = 0;
        let separated = false;
        for (let tick = 0; tick < 40; tick += 1) {
            const distance = Math.abs(character(world, 'b').x - character(world, 'a').x);
            if (distance <= ENCOUNTER_EXIT_RADIUS) {
                expect(world.encounters()).toHaveLength(1);
                durationAtEdge = world.encounters()[0].durationTicks;
                world.step();
                continue;
            }
            const ended = encountersOf(world.events(), 'encounter_ended');
            expect(ended).toHaveLength(1);
            expect(ended[0].durationTicks).toBe(durationAtEdge);
            expect(ended[0].classification).toBe('shared_location');
            expect(character(world, 'b').movement).toBe('walking');
            expect(character(world, 'b').destinationId).toBe('gate');
            expect(character(world, 'b').speed).toBe(MOVEMENT_SPEED);
            expect(character(world, 'a').movement).toBe('idle');
            separated = true;
            break;
        }
        expect(separated).toBe(true);
        expect(encountersOf(world.events(), 'encounter_started')).toHaveLength(1);
    });

    it('classifies a resident who is still walking as passing', () => {
        const world = new World({
            markers: [
                { locationId: 'spawn_a', x: 72, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 8, y: 8, category: 'spawn' },
                { locationId: 'gate', x: 200, y: 8, category: 'social' }
            ],
            walk: grid(16, 2),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules: []
        });
        expect(world.goTo('b', 'gate').ok).toBe(true);
        let started = encountersOf(world.events(), 'encounter_started');
        for (let tick = 0; tick < 20 && started.length === 0; tick += 1) {
            world.step();
            started = encountersOf(world.events(), 'encounter_started');
        }
        expect(started).toHaveLength(1);
        expect(started[0]).toMatchObject({
            classification: 'passing',
            locationId: null,
            residentIds: ['a', 'b'],
            durationTicks: 4
        });
        expect(character(world, 'b').movement).toBe('walking');
        expect(character(world, 'b').destinationId).toBe('gate');
        expect(character(world, 'a').x).toBe(72);
        let separated = false;
        for (let tick = 0; tick < 40; tick += 1) {
            world.step();
            const ended = encountersOf(world.events(), 'encounter_ended');
            if (ended.length === 0) {
                expect(character(world, 'b').movement).toBe('walking');
                continue;
            }
            expect(ended).toHaveLength(1);
            expect(ended[0].classification).toBe('passing');
            expect(ended[0].locationId).toBeNull();
            expect(character(world, 'b').movement).toBe('walking');
            expect(character(world, 'b').destinationId).toBe('gate');
            separated = true;
            break;
        }
        expect(separated).toBe(true);
        expect(encountersOf(world.events(), 'encounter_started')).toEqual([expect.objectContaining({
            classification: 'passing',
            locationId: null
        })]);
    });

    it('keeps the start event and appends one update when a passing meeting becomes shared', () => {
        const world = new World({
            markers: [
                { locationId: 'inn', x: 8, y: 8, category: 'social' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 72, y: 8, category: 'spawn' }
            ],
            walk: grid(16, 2),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules: []
        });
        occupy(world, ['a'], 'inn');
        expect(world.goTo('b', 'inn').ok).toBe(true);
        let original: ReturnType<typeof encountersOf<'encounter_started'>>[number] | undefined;
        for (let tick = 0; tick < 40 && original === undefined; tick += 1) {
            world.step();
            original = encountersOf(world.events(), 'encounter_started')[0];
        }
        if (original === undefined) {
            throw new Error('The passing encounter did not start.');
        }
        const started = [original];
        expect(original).toMatchObject({
            residentIds: ['a', 'b']
        });
        expect(['passing', 'shared_location']).toContain(original.classification);
        expect(original.encounterId).toBeGreaterThan(0);
        const saved = world.events().map((event) => ({ ...event, relatedIds: [...event.relatedIds] }));
        let updated = false;
        for (let tick = 0; tick < 40; tick += 1) {
            world.step();
            const changes = encountersOf(world.events(), 'encounter_updated');
            if (changes.length === 0) {
                continue;
            }
            expect(changes).toHaveLength(1);
            expect(changes[0]).toMatchObject({
                encounterId: original.encounterId,
                residentIds: ['a', 'b'],
                classification: 'shared_location',
                locationId: 'inn'
            });
            expect(changes[0].id).not.toBe(original.id);
            expect(changes[0].tick).toBeGreaterThan(original.tick);
            expect(character(world, 'a').movement).toBe('idle');
            expect(character(world, 'b').movement).toBe('idle');
            expect(character(world, 'b').locationId).toBe('inn');
            expect(world.encounters()[0]).toMatchObject({
                encounterId: original.encounterId,
                classification: 'shared_location',
                locationId: 'inn'
            });
            updated = true;
            break;
        }
        expect(updated || original.classification === 'shared_location').toBe(true);
        const reread = encountersOf(world.events(), 'encounter_started');
        expect(reread).toEqual(started);
        expect(reread[0]).toMatchObject({
            id: original.id,
            tick: original.tick,
            encounterId: original.encounterId,
            classification: original.classification,
            locationId: original.locationId
        });
        expect(saved.filter((event) => event.type === 'encounter_started')).toEqual(
            world.events().filter((event) => event.type === 'encounter_started').map((event) => ({
                ...event,
                relatedIds: [...event.relatedIds]
            }))
        );
        const encounterCount = world.events().filter((event) =>
            event.type === 'encounter_started' || event.type === 'encounter_updated' || event.type === 'encounter_ended'
        ).length;
        world.advance(8);
        expect(encountersOf(world.events(), 'encounter_updated')).toHaveLength(original.classification === 'passing' ? 1 : 0);
        expect(world.events().filter((event) =>
            event.type === 'encounter_started' || event.type === 'encounter_updated' || event.type === 'encounter_ended'
        )).toHaveLength(encounterCount);
        expect(encountersOf(world.events(), 'encounter_ended')).toEqual([]);
        expect(Object.isFrozen(world.events()[0])).toBe(true);
    });

    it('keeps simultaneous meetings in resident-list order', () => {
        const people = [
            { id: 'zed', name: 'Zed', x: 8 },
            { id: 'amy', name: 'Amy', x: 8 },
            { id: 'bea', name: 'Bea', x: 200 },
            { id: 'cam', name: 'Cam', x: 200 }
        ];
        const world = new World({
            markers: people.map((person) => ({
                locationId: `spawn_${person.id}`,
                x: person.x,
                y: 8,
                category: 'spawn'
            })),
            walk: grid(16, 2),
            characters: people.map((person) => resident(person.id, person.name)),
            schedules: []
        });
        world.advance(4);
        const started = encountersOf(world.events(), 'encounter_started');
        expect(started.map((event) => event.type === 'encounter_started' ? event.residentIds : [])).toEqual([
            ['zed', 'amy'],
            ['bea', 'cam']
        ]);
        expect(world.encounters()).toHaveLength(2);
        expect(world.nearbyResidentIds('zed')).toEqual(['amy']);
        expect(world.nearbyResidentIds('bea')).toEqual(['cam']);
    });

    it('keeps a sleeping resident out of meetings while still listing them nearby', () => {
        const schedules: DailySchedule[] = ['a', 'b'].map((id) => ({
            characterId: id,
            entries: [entry(id, 0, MINUTES_PER_DAY, 'sleeping', 'inn')]
        }));
        const world = new World({
            markers: [
                { locationId: 'inn', x: 8, y: 8, category: 'residential' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 8, y: 8, category: 'spawn' }
            ],
            walk: grid(4, 1),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules
        });
        expect(world.setSchedule(true).ok).toBe(true);
        for (let guard = 0; guard < 400 && (character(world, 'a').activity !== 'sleeping' || character(world, 'b').activity !== 'sleeping'); guard += 1) {
            world.step();
        }
        expect(character(world, 'a').activity).toBe('sleeping');
        expect(character(world, 'b').activity).toBe('sleeping');
        expect(world.nearbyResidentIds('a')).toEqual(['b']);
        expect(world.encounters()).toEqual([]);
        expect(encountersOf(world.events(), 'encounter_started')).toEqual([]);
    });

    it('ends a shared meeting when the schedule changes to sleep', () => {
        const mealEnd = 8 * MINUTES_PER_HOUR + 10;
        const schedules: DailySchedule[] = ['a', 'b'].map((id) => ({
            characterId: id,
            entries: [
                entry(`${id}-meal`, 0, mealEnd, 'eating', 'inn'),
                entry(`${id}-sleep`, mealEnd, MINUTES_PER_DAY, 'sleeping', 'inn')
            ]
        }));
        const world = new World({
            markers: [
                { locationId: 'inn', x: 8, y: 8, category: 'social' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 8, y: 8, category: 'spawn' }
            ],
            walk: grid(4, 1),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules
        });
        expect(world.setSchedule(true).ok).toBe(true);
        waitPresent(world, ['a', 'b'], 'inn');
        world.advance(4);
        expect(character(world, 'a').activity).toBe('eating');
        expect(character(world, 'a').movement).toBe('idle');
        expect(world.encounters()[0]).toMatchObject({
            classification: 'shared_location',
            locationId: 'inn'
        });
        world.advance((mealEnd - 8 * 60) * 4 - world.snapshot().tick);
        expect(character(world, 'a').activity).toBe('sleeping');
        expect(character(world, 'b').movement).toBe('idle');
        expect(world.encounters()).toEqual([]);
        expect(encountersOf(world.events(), 'encounter_ended')).toHaveLength(1);
        expect(encountersOf(world.events(), 'encounter_started')).toHaveLength(1);
    });

    it('repeats the same encounters for the same steps and for advance', () => {
        const run = () => {
            const world = meet();
            world.advance(6);
            return { events: world.events(), encounters: world.encounters(), snapshot: world.snapshot() };
        };
        const first = run();
        const second = run();
        expect(second.events).toEqual(first.events);
        expect(second.encounters).toEqual(first.encounters);
        expect(second.snapshot).toEqual(first.snapshot);

        const stepped = meet();
        const advanced = meet();
        for (let tick = 0; tick < 6; tick += 1) {
            stepped.step();
        }
        advanced.advance(6);
        expect(advanced.events()).toEqual(stepped.events());
        expect(advanced.encounters()).toEqual(stepped.encounters());
        expect(advanced.snapshot()).toEqual(stepped.snapshot());

        const far = (advance: boolean) => {
            const world = meet([{ x: 200 }]);
            if (advance) {
                world.advance(30);
            } else {
                for (let tick = 0; tick < 30; tick += 1) {
                    world.step();
                }
            }
            return world;
        };
        const byAdvance = far(true);
        const byStep = far(false);
        expect(byAdvance.events()).toEqual(byStep.events());
        expect(byAdvance.encounters()).toEqual([]);
        expect(byAdvance.snapshot()).toEqual(byStep.snapshot());
        expect(byAdvance.snapshot().tick).toBe(30);
    });

    it('does not put encounter contacts on the snapshot', () => {
        const world = meet();
        world.advance(4);
        const snapshot: WorldSnapshot = world.snapshot();
        expect(snapshot.characters.map((entry) => entry.activity)).toEqual(['idle', 'idle']);
        expect(world.events().some((event) => event.type === 'encounter_started')).toBe(true);
    });
});
