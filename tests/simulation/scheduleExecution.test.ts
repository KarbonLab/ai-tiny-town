import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { INITIAL_CHARACTERS, type CharacterDefinition } from '../../src/simulation/characters';
import { DEMO_ROUTES } from '../../src/simulation/demoRoutes';
import { bodyFits } from '../../src/simulation/navigation/pathfinding';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import {
    MINUTES_PER_DAY,
    MINUTES_PER_HOUR,
    SECONDS_PER_DAY,
    SECONDS_PER_MINUTE,
    SECONDS_PER_TICK,
    START_SECOND_OF_DAY,
    TICKS_PER_DAY,
    TICKS_PER_HOUR,
    TICKS_PER_MINUTE
} from '../../src/simulation/SimulationClock';
import { INITIAL_SCHEDULES, type DailySchedule, type ScheduleActivityType, type ScheduleEntry } from '../../src/simulation/schedules';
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
        workplaceId: 'far',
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

function villageWorld(routeTrace?: { plans: number }) {
    const parsed = parseVillageMap(JSON.parse(Object.values(villageSources)[0]));
    const raw = JSON.parse(Object.values(villageSources)[0]) as {
        width: number;
        height: number;
        tilewidth: number;
        tileheight: number;
        layers: { name: string; data?: number[] }[];
    };
    const water = raw.layers.find((layer) => layer.name === 'water')?.data ?? [];
    return {
        parsed,
        world: new World({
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
            routeTrace
        })
    };
}

function character(snapshot: WorldSnapshot, id: string) {
    const found = snapshot.characters.find((entry) => entry.id === id);
    if (!found) {
        throw new Error(`Missing ${id}.`);
    }
    return found;
}

function pose(snapshot: WorldSnapshot) {
    return snapshot.characters.map((entry) => ({
        id: entry.id,
        x: entry.x,
        y: entry.y,
        facing: entry.facing,
        activity: entry.activity,
        intendedActivity: entry.intendedActivity,
        movement: entry.movement,
        destinationId: entry.destinationId,
        scheduleEntryId: entry.scheduleEntryId,
        scheduleFault: entry.scheduleFault,
        waypointIndex: entry.waypointIndex,
        arrived: entry.arrived
    }));
}

describe('schedule activation', () => {
    it('sends each resident toward the Day 1 08:00 activity without teleporting', () => {
        const { parsed, world } = villageWorld();
        const before = world.snapshot();
        expect(before).toMatchObject({ tick: 0, day: 1, hour: 8, minute: 0, mode: 'manual', demo: false });
        expect(world.setSchedule(true)).toMatchObject({ ok: true });

        const started = world.snapshot();
        expect(started).toMatchObject({ tick: 0, hour: 8, minute: 0, mode: 'schedule', demo: false });
        for (const residentState of started.characters) {
            const spawn = before.characters.find((entry) => entry.id === residentState.id);
            expect(residentState.x).toBe(spawn?.x);
            expect(residentState.y).toBe(spawn?.y);
        }

        const oliver = character(started, 'farmer');
        const farm = parsed.markers.find((marker) => marker.locationId === 'farm');
        expect(oliver).toMatchObject({
            destinationId: 'farm',
            movement: 'walking',
            activity: 'walking',
            intendedActivity: 'working',
            scheduleEntryId: 'farmer-work-morning',
            scheduleFault: null
        });
        expect(oliver.x).not.toBe(farm?.x);
        expect(oliver.activity).not.toBe('working');

        const clara = character(started, 'merchant');
        const home = parsed.markers.find((marker) => marker.locationId === 'home_merchant');
        expect(clara.intendedActivity).toBe('home_routine');
        expect(clara.scheduleEntryId).toBe('merchant-home-morning');
        if (clara.x === home?.x && clara.y === home?.y) {
            expect(clara).toMatchObject({ movement: 'idle', activity: 'home_routine', arrived: true });
        } else {
            expect(clara).toMatchObject({
                destinationId: 'home_merchant',
                movement: 'walking',
                activity: 'walking'
            });
        }

        const arthur = character(started, 'blacksmith');
        expect(arthur).toMatchObject({
            destinationId: 'smithy',
            movement: 'walking',
            activity: 'walking',
            intendedActivity: 'working',
            scheduleEntryId: 'blacksmith-work-morning'
        });
        expect(arthur.activity).not.toBe('working');
    });

    it('begins the scheduled activity only once the resident arrives, then stays still', () => {
        const { parsed, world } = villageWorld();
        const walk = buildWalkMap({
            width: 60,
            height: 34,
            tileWidth: 16,
            tileHeight: 16,
            water: (JSON.parse(Object.values(villageSources)[0]) as { layers: { name: string; data?: number[] }[] }).layers.find(
                (layer) => layer.name === 'water'
            )?.data ?? [],
            collision: parsed.collision
        });
        world.setSchedule(true);

        let guard = 0;
        while (!character(world.snapshot(), 'farmer').arrived && guard < 4000) {
            const moving = character(world.snapshot(), 'farmer');
            expect(moving.activity).toBe('walking');
            expect(moving.intendedActivity).toBe('working');
            expect(bodyFits(walk, parsed.collision, moving.x, moving.y)).toBe(true);
            world.step();
            guard += 1;
        }
        expect(guard).toBeGreaterThan(0);
        expect(guard).toBeLessThan(240);

        const farm = parsed.markers.find((marker) => marker.locationId === 'farm');
        const arrived = character(world.snapshot(), 'farmer');
        expect(arrived).toMatchObject({
            x: farm?.x,
            y: farm?.y,
            arrived: true,
            movement: 'idle',
            activity: 'working',
            intendedActivity: 'working',
            destinationId: 'farm'
        });

        const settled = { x: arrived.x, y: arrived.y, activity: arrived.activity };
        world.advance(10);
        expect(character(world.snapshot(), 'farmer')).toMatchObject({ ...settled, movement: 'idle' });
    });
});

describe('schedule transitions', () => {
    it('sends Oliver to lunch at noon and to the square in the evening', () => {
        const { world } = villageWorld();
        world.setSchedule(true);
        world.advance(4 * TICKS_PER_HOUR);
        expect(world.snapshot()).toMatchObject({ day: 1, hour: 12, minute: 0, second: 0 });
        const lunch = character(world.snapshot(), 'farmer');
        expect(lunch.destinationId).toBe('inn');
        expect(lunch.intendedActivity).toBe('eating');
        expect(lunch.scheduleEntryId).toBe('farmer-eat');
        expect(lunch.activity).not.toBe('working');

        world.advance(5 * TICKS_PER_HOUR);
        expect(world.snapshot()).toMatchObject({ hour: 17, minute: 0, second: 0 });
        const evening = character(world.snapshot(), 'farmer');
        expect(evening.destinationId).toBe('town_square');
        expect(evening.intendedActivity).toBe('socializing');
        expect(evening.scheduleEntryId).toBe('farmer-socialize');
    });

    it('keeps a same-place midnight change from requesting another route', () => {
        const trace = { plans: 0 };
        const { parsed, world } = villageWorld(trace);
        world.setSchedule(true);
        world.advance(16 * TICKS_PER_HOUR - 1);
        expect(world.snapshot()).toMatchObject({ day: 1, hour: 23, minute: 59, second: 45 });
        const before = character(world.snapshot(), 'farmer');
        const home = parsed.markers.find((marker) => marker.locationId === 'home_farmer');
        const plans = trace.plans;
        expect(before.scheduleEntryId).toBe('farmer-sleep-late');

        world.step();
        const after = character(world.snapshot(), 'farmer');
        expect(world.snapshot()).toMatchObject({ day: 2, hour: 0, minute: 0, second: 0 });
        expect(after.scheduleEntryId).toBe('farmer-sleep-night');
        expect(after.intendedActivity).toBe('sleeping');
        expect(after).toMatchObject({ x: home?.x, y: home?.y, movement: 'idle', activity: 'sleeping', destinationId: 'home_farmer' });
        expect(before).toMatchObject({ x: home?.x, y: home?.y, movement: 'idle', activity: 'sleeping' });
        expect(trace.plans).toBe(plans);
    });

    it('repeats the settled day on the next day', () => {
        const first = villageWorld().world;
        const second = villageWorld().world;
        first.setSchedule(true);
        second.setSchedule(true);
        first.advance(TICKS_PER_DAY);
        second.advance(TICKS_PER_DAY * 2);
        expect(first.snapshot()).toMatchObject({ day: 2, hour: 8, minute: 0, second: 0 });
        expect(second.snapshot()).toMatchObject({ day: 3, hour: 8, minute: 0, second: 0 });
        expect(pose(second.snapshot())).toEqual(pose(first.snapshot()));
    });

    it('retargets during travel and does not rebuild a route that is still valid', () => {
        const trace = { plans: 0 };
        const schedules: DailySchedule[] = [{
            characterId: 'farmer',
            entries: [
                entry('night', 0, 8 * MINUTES_PER_HOUR, 'sleeping', 'home'),
                entry('errand', 8 * MINUTES_PER_HOUR, 8 * MINUTES_PER_HOUR + 10, 'working', 'far'),
                entry('meal', 8 * MINUTES_PER_HOUR + 10, MINUTES_PER_DAY, 'eating', 'home')
            ]
        }];
        const world = new World({
            markers: [
                { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
                { locationId: 'home', x: 8, y: 8, category: 'residential' },
                { locationId: 'far', x: 8 + 16 * 8, y: 8, category: 'workplace' }
            ],
            walk: grid(12, 1),
            characters: [resident()],
            schedules,
            routeTrace: trace
        });
        expect(world.setSchedule(true)).toMatchObject({ ok: true });
        expect(character(world.snapshot(), 'farmer')).toMatchObject({
            x: 8,
            y: 8,
            destinationId: 'far',
            activity: 'walking',
            intendedActivity: 'working'
        });
        expect(trace.plans).toBe(1);

        world.step();
        const outbound = character(world.snapshot(), 'farmer');
        expect(outbound.destinationId).toBe('far');
        expect(outbound.x).toBeGreaterThan(8);
        const path = outbound.path.map((point) => ({ ...point }));
        const plansWhileTravelling = trace.plans;

        world.advance(4);
        const stillGoing = character(world.snapshot(), 'farmer');
        expect(stillGoing.path).toEqual(path);
        expect(stillGoing.waypointIndex).toBeGreaterThan(outbound.waypointIndex);
        expect(trace.plans).toBe(plansWhileTravelling);

        world.advance(10 * TICKS_PER_MINUTE - world.snapshot().tick);
        const retargeted = character(world.snapshot(), 'farmer');
        expect(world.snapshot()).toMatchObject({ hour: 8, minute: 10, second: 0 });
        expect(retargeted).toMatchObject({
            destinationId: 'home',
            activity: 'walking',
            intendedActivity: 'eating',
            scheduleEntryId: 'meal'
        });
        expect(retargeted.activity).not.toBe('eating');
        expect(trace.plans).toBe(plansWhileTravelling + 1);
        const mealPath = retargeted.path.map((point) => ({ ...point }));
        world.advance(3);
        expect(character(world.snapshot(), 'farmer').path).toEqual(mealPath);
        expect(trace.plans).toBe(plansWhileTravelling + 1);
    });

    it('changes activity in place when the next entry uses the same destination', () => {
        const trace = { plans: 0 };
        const world = new World({
            markers: [
                { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
                { locationId: 'home', x: 8, y: 8, category: 'residential' }
            ],
            walk: grid(3, 1),
            characters: [resident({ homeId: 'home', workplaceId: 'home' })],
            schedules: [{
                characterId: 'farmer',
                entries: [
                    entry('night', 0, 8 * MINUTES_PER_HOUR, 'sleeping', 'home'),
                    entry('routine', 8 * MINUTES_PER_HOUR, 8 * MINUTES_PER_HOUR + 2, 'home_routine', 'home'),
                    entry('nap', 8 * MINUTES_PER_HOUR + 2, MINUTES_PER_DAY, 'sleeping', 'home')
                ]
            }],
            routeTrace: trace
        });
        world.setSchedule(true);
        expect(character(world.snapshot(), 'farmer')).toMatchObject({
            x: 8,
            y: 8,
            movement: 'idle',
            activity: 'home_routine',
            intendedActivity: 'home_routine',
            scheduleEntryId: 'routine',
            arrived: true
        });
        expect(trace.plans).toBe(1);

        world.advance(2 * TICKS_PER_MINUTE);
        expect(world.snapshot()).toMatchObject({ hour: 8, minute: 2, second: 0 });
        expect(character(world.snapshot(), 'farmer')).toMatchObject({
            x: 8,
            y: 8,
            movement: 'idle',
            activity: 'sleeping',
            intendedActivity: 'sleeping',
            scheduleEntryId: 'nap',
            destinationId: 'home'
        });
        expect(trace.plans).toBe(1);
    });

    it('records one failure for an unreachable destination and does not ask again', () => {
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
        const failed = character(world.snapshot(), 'farmer');
        expect(failed).toMatchObject({
            x: 8,
            y: 8,
            movement: 'idle',
            activity: 'idle',
            intendedActivity: 'working',
            scheduleEntryId: 'stuck',
            destinationId: 'void',
            arrived: false
        });
        expect(failed.scheduleFault).toMatch(/blocked/);
        expect(trace.plans).toBe(1);

        world.advance(30);
        expect(character(world.snapshot(), 'farmer')).toEqual(failed);
        expect(trace.plans).toBe(1);
    });
});

describe('control modes', () => {
    it('keeps manual, demo, and schedule from driving at the same time', () => {
        const { world } = villageWorld();
        world.setDemo(true);
        expect(character(world.snapshot(), 'merchant').destinationId).toBe('market');
        expect(world.setSchedule(true)).toMatchObject({ ok: true });
        const scheduled = world.snapshot();
        expect(scheduled.mode).toBe('schedule');
        expect(scheduled.demo).toBe(false);
        expect(character(scheduled, 'merchant').destinationId).toBe('home_merchant');
        expect(character(scheduled, 'merchant').routeIndex).toBe(0);

        const position = { x: character(scheduled, 'farmer').x, y: character(scheduled, 'farmer').y };
        expect(world.goTo('farmer', 'inn').ok).toBe(false);
        expect(world.stop('farmer').ok).toBe(false);
        expect(character(world.snapshot(), 'farmer')).toMatchObject(position);
        expect(world.setDemo(false).ok).toBe(true);
        expect(world.snapshot().mode).toBe('schedule');
        expect(character(world.snapshot(), 'farmer').destinationId).toBe('farm');

        expect(world.setDemo(true)).toMatchObject({ ok: true });
        const demo = world.snapshot();
        expect(demo.mode).toBe('demo');
        expect(demo.demo).toBe(true);
        expect(character(demo, 'merchant')).toMatchObject({
            destinationId: 'market',
            scheduleEntryId: null,
            intendedActivity: null,
            scheduleFault: null
        });
        expect(DEMO_ROUTES.find((route) => route.characterId === 'merchant')?.stops[0]).toBe('market');

        world.advance(15);
        const stoppedAt = world.snapshot().characters.map((entry) => ({ id: entry.id, x: entry.x, y: entry.y }));
        expect(world.setSchedule(false)).toMatchObject({ ok: true, message: 'Schedule is already off.' });
        expect(world.snapshot().mode).toBe('demo');
        expect(world.setDemo(false)).toMatchObject({ ok: true });
        expect(world.snapshot().mode).toBe('manual');
        for (const entry of world.snapshot().characters) {
            const place = stoppedAt.find((item) => item.id === entry.id);
            expect(entry).toMatchObject({
                x: place?.x,
                y: place?.y,
                movement: 'idle',
                activity: 'idle',
                destinationId: null,
                path: [],
                scheduleEntryId: null
            });
        }
        world.advance(20);
        expect(character(world.snapshot(), 'farmer')).toMatchObject({ x: stoppedAt[0]?.x, movement: 'idle' });
        expect(world.goTo('farmer', 'inn').ok).toBe(true);
    });

    it('turns schedule off in place and reset returns manual spawns', () => {
        const { parsed, world } = villageWorld();
        world.setSchedule(true);
        world.advance(25);
        const mid = world.snapshot().characters.map((entry) => ({ id: entry.id, x: entry.x, y: entry.y }));
        expect(mid.some((entry, index) => {
            const spawn = parsed.markers.find((marker) => marker.locationId === INITIAL_CHARACTERS[index].spawnId);
            return entry.x !== spawn?.x || entry.y !== spawn?.y;
        })).toBe(true);

        expect(world.setSchedule(false)).toMatchObject({ ok: true });
        expect(world.snapshot().mode).toBe('manual');
        for (const entry of world.snapshot().characters) {
            const place = mid.find((item) => item.id === entry.id);
            expect(entry).toMatchObject({
                x: place?.x,
                y: place?.y,
                movement: 'idle',
                activity: 'idle',
                path: [],
                scheduleEntryId: null,
                intendedActivity: null
            });
        }
        const paused = world.snapshot();
        expect(world.snapshot()).toEqual(paused);

        world.reset();
        const restored = world.snapshot();
        expect(restored).toMatchObject({ tick: 0, day: 1, hour: 8, minute: 0, mode: 'manual', demo: false });
        for (const entry of restored.characters) {
            const spawn = parsed.markers.find((marker) => marker.locationId === entry.spawnId);
            expect(entry).toMatchObject({
                x: spawn?.x,
                y: spawn?.y,
                movement: 'idle',
                activity: 'idle',
                destinationId: null,
                scheduleEntryId: null,
                intendedActivity: null,
                scheduleFault: null
            });
        }
    });

    it('matches a stepped run, a second run, and an idle pause', () => {
        const stepped = villageWorld().world;
        const advanced = villageWorld().world;
        stepped.setSchedule(true);
        advanced.setSchedule(true);
        for (let tick = 0; tick < 40; tick += 1) {
            stepped.step();
        }
        advanced.advance(40);
        expect(advanced.snapshot()).toEqual(stepped.snapshot());

        const again = villageWorld().world;
        again.setSchedule(true);
        again.advance(40);
        expect(again.snapshot()).toEqual(stepped.snapshot());

        const paused = again.snapshot();
        expect(again.snapshot()).toEqual(paused);
        expect(paused.characters.every((entry) => entry.movement === 'walking' || entry.movement === 'idle')).toBe(true);
    });

    it('keeps Oliver on the town square marker through the Day 5 19:45 evening', () => {
        const { parsed, world } = villageWorld();
        world.setSchedule(true);
        world.advance(tickAt(5, 19, 45));
        const snapshot = world.snapshot();
        expect(snapshot).toMatchObject({ day: 5, hour: 19, minute: 45, second: 0, mode: 'schedule' });
        const square = parsed.markers.find((marker) => marker.locationId === 'town_square');
        const fountain = parsed.markers.find((marker) => marker.locationId === 'fountain');
        expect(square).toBeDefined();
        expect(fountain).toBeDefined();
        expect(square?.x).not.toBe(fountain?.x);
        expect(character(snapshot, 'farmer')).toMatchObject({
            destinationId: 'town_square',
            scheduleEntryId: 'farmer-socialize',
            activity: 'socializing',
            intendedActivity: 'socializing',
            movement: 'idle',
            arrived: true,
            scheduleFault: null,
            x: square?.x,
            y: square?.y
        });
    });

    it('reaches every scheduled place and performs the activity before the entry ends, for three simulated days', () => {
        const { parsed, world } = villageWorld();
        world.setSchedule(true);
        const checks = INITIAL_SCHEDULES.flatMap((schedule) => schedule.entries.flatMap((item) => {
            const lastSecond = item.endMinute * SECONDS_PER_MINUTE - SECONDS_PER_TICK;
            return [1, 2, 3].flatMap((day) => {
                const tick = ((day - 1) * SECONDS_PER_DAY + lastSecond - START_SECOND_OF_DAY) / SECONDS_PER_TICK;
                return tick < 0 ? [] : [{ characterId: schedule.characterId, entry: item, tick, day }];
            });
        })).sort((left, right) => left.tick - right.tick);
        expect(checks).toHaveLength(67);

        let tick = 0;
        const missed: string[] = [];
        for (const check of checks) {
            world.advance(check.tick - tick);
            tick = check.tick;
            const person = character(world.snapshot(), check.characterId);
            const marker = parsed.markers.find((item) => item.locationId === check.entry.locationId);
            const performing = person.movement === 'idle'
                && person.arrived
                && person.activity === check.entry.activity
                && person.intendedActivity === check.entry.activity
                && person.destinationId === check.entry.locationId
                && person.locationId === check.entry.locationId
                && person.scheduleEntryId === check.entry.id
                && person.scheduleFault === null
                && marker !== undefined;
            if (!performing) {
                missed.push(
                    `day ${check.day} ${check.entry.id} ${person.activity}/${person.movement} -> ${person.destinationId ?? 'none'}`
                );
            }
        }
        expect(missed).toEqual([]);
        expect(world.snapshot()).toMatchObject({ day: 3, hour: 23, minute: 59, second: 45 });
    });
});

function tickAt(day: number, hour: number, mins = 0): number {
    return ((day - 1) * SECONDS_PER_DAY + (hour * 60 + mins) * SECONDS_PER_MINUTE - START_SECOND_OF_DAY) / SECONDS_PER_TICK;
}
