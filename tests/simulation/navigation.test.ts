import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { DEMO_ROUTES, DEMO_WAIT_TICKS } from '../../src/simulation/demoRoutes';
import { bodyFits, cellIndexAt, findPath, MOVEMENT_SPEED } from '../../src/simulation/navigation/pathfinding';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import { World } from '../../src/simulation/World';

const villageSources = import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw',
    import: 'default',
    eager: true
});

function grid(width: number, height: number, blocked: number[] = [], water: number[] = []): WalkMap {
    const cells = Array.from({ length: width * height }, () => 0);
    for (const index of water) {
        cells[index] = 1;
    }
    return buildWalkMap({
        width,
        height,
        tileWidth: 16,
        tileHeight: 16,
        water: cells,
        collision: blocked.map((index) => ({
            x: (index % width) * 16,
            y: Math.floor(index / width) * 16,
            width: 16,
            height: 16
        }))
    });
}

function point(index: number, width: number) {
    return { x: (index % width) * 16 + 8, y: Math.floor(index / width) * 16 + 8 };
}

describe('pathfinding', () => {
    it('walks in a straight line and treats the same point as already arrived', () => {
        const map = grid(6, 1);
        const path = findPath(map, [], point(0, 6), point(5, 6));
        expect(path.ok).toBe(true);
        if (!path.ok) {
            return;
        }
        expect(path.waypoints.every((waypoint) => waypoint.y === 8)).toBe(true);
        expect(path.waypoints[path.waypoints.length - 1]).toEqual(point(5, 6));
        expect(findPath(map, [], point(2, 6), point(2, 6))).toEqual({ ok: true, waypoints: [] });
    });

    it('routes around a blocked tile and avoids water', () => {
        const blocked = grid(3, 3, [4]);
        const around = findPath(blocked, [], point(3, 3), point(5, 3));
        expect(around.ok).toBe(true);
        if (around.ok) {
            expect(around.waypoints.some((waypoint) => cellIndexAt(blocked, waypoint.x, waypoint.y) === 4)).toBe(false);
        }

        const water = grid(3, 3, [], [4]);
        const dry = findPath(water, [], point(3, 3), point(5, 3));
        expect(dry.ok).toBe(true);
        if (dry.ok) {
            expect(dry.waypoints.some((waypoint) => cellIndexAt(water, waypoint.x, waypoint.y) === 4)).toBe(false);
        }
    });

    it('returns a stable path when two routes have the same length', () => {
        const map = grid(3, 3, [4]);
        const first = findPath(map, [], point(3, 3), point(5, 3));
        const second = findPath(map, [], point(3, 3), point(5, 3));
        expect(first).toEqual(second);
        expect(first.ok).toBe(true);
    });

    it('reports unreachable, blocked, and out-of-range cells', () => {
        const map = grid(3, 3, [1, 4, 7]);
        expect(findPath(map, [], point(0, 3), point(2, 3)).ok).toBe(false);
        expect(findPath(map, [], point(0, 3), point(2, 3))).toMatchObject({ reason: 'Destination is unreachable.' });
        expect(findPath(map, [], point(1, 3), point(0, 3))).toMatchObject({ reason: 'Start is blocked.' });
        expect(findPath(map, [], point(0, 3), { x: -1, y: 8 })).toMatchObject({ reason: 'Destination is outside the map.' });
        expect(findPath(map, [], { x: 80, y: 8 }, point(0, 3))).toMatchObject({ reason: 'Start is outside the map.' });
    });

    it('rejects a destination whose body would overlap a neighbouring obstacle', () => {
        const map = buildWalkMap({
            width: 2,
            height: 1,
            tileWidth: 16,
            tileHeight: 16,
            water: [0, 0],
            collision: [{ x: 16, y: 0, width: 4, height: 16 }]
        });
        const destination = { x: 14, y: 8 };
        expect(findPath(map, [{ x: 16, y: 0, width: 4, height: 16 }], { x: 8, y: 8 }, destination)).toMatchObject({
            reason: 'Destination footprint is blocked.'
        });
    });
});

describe('movement', () => {
    function world() {
        return new World({
            markers: [
                { locationId: 'home', x: 8, y: 8, category: 'residential' },
                { locationId: 'work', x: 8 + 16 * 5, y: 8, category: 'workplace' },
                { locationId: 'spawn_farmer', x: 8, y: 24, category: 'spawn' }
            ],
            walk: grid(8, 3),
            characters: [
                {
                    id: 'farmer',
                    name: 'Oliver',
                    occupation: 'Farmer',
                    homeId: 'home',
                    workplaceId: 'work',
                    spawnId: 'spawn_farmer',
                    artwork: 'farmer',
                    facing: 'down',
                    activity: 'idle'
                }
            ]
        });
    }

    it('moves at the configured speed, faces the travel direction, and stops on the destination', () => {
        const simulation = world();
        const started = simulation.snapshot().characters[0];
        expect(simulation.goTo('farmer', 'work')).toMatchObject({ ok: true });
        simulation.step();
        const moving = simulation.snapshot().characters[0];
        expect(moving.movement).toBe('walking');
        expect(moving.activity).toBe('walking');
        expect(moving.facing).toBe('up');
        expect(started.y - moving.y).toBe(MOVEMENT_SPEED);
        expect(moving.x).toBe(started.x);

        const facings = new Set<string>([moving.facing]);
        let guard = 0;
        while (!simulation.snapshot().characters[0].arrived && guard < 200) {
            simulation.step();
            facings.add(simulation.snapshot().characters[0].facing);
            guard += 1;
        }
        expect(facings.has('up')).toBe(true);
        expect(facings.has('right')).toBe(true);
        const arrived = simulation.snapshot().characters[0];
        expect(arrived.arrived).toBe(true);
        expect(arrived.movement).toBe('idle');
        expect(arrived.activity).toBe('idle');
        expect(arrived.x).toBe(8 + 16 * 5);
        expect(arrived.y).toBe(8);
        expect(arrived.destinationId).toBe('work');
    });

    it('covers the same distance after the same number of movement ticks', () => {
        const placeAfter = (steps: number) => {
            const simulation = world();
            const started = simulation.snapshot().characters[0];
            expect(simulation.goTo('farmer', 'work')).toMatchObject({ ok: true });
            simulation.advance(steps);
            const person = simulation.snapshot().characters[0];
            return {
                x: person.x,
                y: person.y,
                moved: Math.hypot(person.x - started.x, person.y - started.y)
            };
        };
        const ten = placeAfter(10);
        expect(ten).toEqual(placeAfter(10));
        expect(placeAfter(1).moved).toBe(MOVEMENT_SPEED);
        expect(ten.moved).toBeGreaterThan(MOVEMENT_SPEED);
    });

    it('does not overshoot a short final step', () => {
        const simulation = new World({
            markers: [
                { locationId: 'near', x: 8 + 6, y: 8, category: 'workplace' },
                { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' }
            ],
            walk: grid(3, 1),
            characters: [
                {
                    id: 'farmer',
                    name: 'Oliver',
                    occupation: 'Farmer',
                    homeId: 'near',
                    workplaceId: 'near',
                    spawnId: 'spawn_farmer',
                    artwork: 'farmer',
                    facing: 'down',
                    activity: 'idle'
                }
            ]
        });
        simulation.goTo('farmer', 'near');
        simulation.step();
        const partial = simulation.snapshot().characters[0];
        expect(partial.x).toBe(8 + MOVEMENT_SPEED);
        expect(partial.x).toBeLessThan(8 + 6);
        simulation.step();
        expect(simulation.snapshot().characters[0].x).toBe(8 + 6);
        expect(simulation.snapshot().characters[0].arrived).toBe(true);
    });

    it('rejects spawn markers and unknown destinations without moving', () => {
        const simulation = world();
        const before = simulation.snapshot();
        expect(simulation.goTo('farmer', 'spawn_farmer').message).toMatch(/spawn marker/);
        expect(simulation.goTo('farmer', 'missing').message).toMatch(/No location/);
        expect(simulation.goTo('nobody', 'work').message).toMatch(/No character/);
        expect(simulation.snapshot().characters[0]).toEqual(before.characters[0]);
    });

    it('keeps a frozen snapshot stable and restores spawn state on reset', () => {
        const simulation = world();
        simulation.goTo('farmer', 'work');
        simulation.advance(3);
        const snapshot = simulation.snapshot();
        expect(Object.isFrozen(snapshot.characters[0].path)).toBe(true);
        expect(Object.isFrozen(snapshot.characters[0].path[0])).toBe(true);
        expect(() => {
            (snapshot.characters[0] as { x: number }).x = 0;
        }).toThrow(TypeError);

        simulation.advance(5);
        expect(snapshot.characters[0].x).toBeLessThan(simulation.snapshot().characters[0].x);
        simulation.reset();
        const restored = simulation.snapshot();
        expect(restored.tick).toBe(0);
        expect(restored.demo).toBe(false);
        expect(restored.characters[0]).toMatchObject({
            x: 8,
            y: 24,
            movement: 'idle',
            destinationId: null,
            path: [],
            arrived: false
        });
        expect(snapshot.characters[0].movement).toBe('walking');
    });

    it('leaves an idle world unchanged until a command, which is what pause relies on', () => {
        const simulation = world();
        const before = simulation.snapshot().characters[0];
        simulation.advance(5);
        expect(simulation.snapshot().characters[0]).toEqual(before);
        expect(simulation.snapshot().tick).toBe(5);
    });
});

describe('village routes', () => {
    function villageWorld() {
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
                collision: parsed.collision
            })
        };
    }

    it('walks each resident between the real homes, workplaces, and social spots', () => {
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

        for (const route of DEMO_ROUTES) {
            for (const stop of route.stops) {
                const result = world.goTo(route.characterId, stop);
                expect(result.ok, result.message).toBe(true);
                let guard = 0;
                while (!world.snapshot().characters.find((character) => character.id === route.characterId)?.arrived && guard < 4000) {
                    world.step();
                    guard += 1;
                    const character = world.snapshot().characters.find((entry) => entry.id === route.characterId);
                    expect(character && bodyFits(walk, parsed.collision, character.x, character.y)).toBe(true);
                }
                const arrived = world.snapshot().characters.find((character) => character.id === route.characterId);
                const marker = parsed.markers.find((entry) => entry.locationId === stop);
                expect(arrived).toMatchObject({ x: marker?.x, y: marker?.y, arrived: true, movement: 'idle' });
            }
        }
    });

    it('runs the three demo routes independently and repeats after the wait', () => {
        const first = villageWorld().world;
        const second = villageWorld().world;
        expect(first.setDemo(true)).toMatchObject({ ok: true });
        expect(second.setDemo(true)).toMatchObject({ ok: true });
        first.advance(25);
        second.advance(25);
        expect(first.snapshot()).toEqual(second.snapshot());

        const moving = first.snapshot().characters;
        expect(new Set(moving.map((character) => character.destinationId))).toEqual(
            new Set(DEMO_ROUTES.map((route) => route.stops[0]))
        );
        expect(moving.every((character) => character.movement === 'walking')).toBe(true);

        const oliver = () => first.snapshot().characters.find((character) => character.id === 'farmer');
        let guard = 0;
        while (oliver()?.movement !== 'waiting' && guard < 4000) {
            first.step();
            guard += 1;
        }
        expect(oliver()).toMatchObject({ movement: 'waiting', waitTicks: DEMO_WAIT_TICKS, destinationId: 'farm' });
        const claraWhileOliverWaits = first.snapshot().characters.find((character) => character.id === 'merchant');
        expect(claraWhileOliverWaits?.movement === 'waiting' || claraWhileOliverWaits?.movement === 'walking').toBe(true);

        first.advance(DEMO_WAIT_TICKS);
        expect(oliver()?.destinationId).toBe('windmill');
        expect(oliver()?.movement).toBe('walking');

        first.reset();
        const restored = first.snapshot();
        expect(restored.demo).toBe(false);
        expect(restored.tick).toBe(0);
        for (const character of restored.characters) {
            const spawn = villageWorld().parsed.markers.find((marker) => marker.locationId === character.spawnId);
            expect(character).toMatchObject({ x: spawn?.x, y: spawn?.y, movement: 'idle', path: [], destinationId: null });
        }
    });

    it('cancels a demo in place, stays idle, and can start again from there', () => {
        const world = villageWorld().world;
        expect(world.setDemo(true)).toMatchObject({ ok: true });
        world.advance(40);
        const stoppedAt = world.snapshot().characters.map((character) => ({
            id: character.id,
            x: character.x,
            y: character.y
        }));
        expect(world.setDemo(false)).toMatchObject({ ok: true });

        const stopped = world.snapshot();
        expect(stopped.demo).toBe(false);
        for (const character of stopped.characters) {
            const place = stoppedAt.find((entry) => entry.id === character.id);
            expect(character).toMatchObject({
                x: place?.x,
                y: place?.y,
                movement: 'idle',
                activity: 'idle',
                destinationId: null,
                path: [],
                waypointIndex: 0,
                waitTicks: 0,
                arrived: false,
                routeIndex: 0
            });
        }

        world.advance(20);
        for (const character of world.snapshot().characters) {
            const place = stoppedAt.find((entry) => entry.id === character.id);
            expect(character).toMatchObject({ x: place?.x, y: place?.y, movement: 'idle', activity: 'idle', path: [] });
        }

        expect(world.setDemo(true)).toMatchObject({ ok: true });
        const resumed = world.snapshot();
        expect(resumed.demo).toBe(true);
        world.step();
        const moved = world.snapshot().characters.some((character) => {
            const before = resumed.characters.find((entry) => entry.id === character.id);
            return before?.movement === 'walking' && (character.x !== before.x || character.y !== before.y);
        });
        expect(moved).toBe(true);
    });
});
