import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { INITIAL_CHARACTERS, type CharacterDefinition } from '../../src/simulation/characters';
import { ENCOUNTER_ENTER_RADIUS } from '../../src/simulation/encounters';
import { bodyFits } from '../../src/simulation/navigation/pathfinding';
import {
    generateStandingSlots,
    PREFERRED_SLOT_SEPARATION,
    SLOT_PAIR_LIMIT,
    slotDistance
} from '../../src/simulation/navigation/standingSlots';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import { isPresentAt, logicalLocationId } from '../../src/simulation/presence';
import { inspectResident } from '../../src/game/characters/residentInspector';
import { World } from '../../src/simulation/World';
import type { GreetingProposal } from '../../src/shared/decisions';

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

function resident(id: string, name: string, spawnId = `spawn_${id}`): CharacterDefinition {
    return {
        id,
        name,
        occupation: 'Resident',
        homeId: 'home',
        workplaceId: 'work',
        spawnId,
        artwork: 'farmer',
        facing: 'down',
        activity: 'idle'
    };
}

function character(world: World, id: string) {
    const found = world.snapshot().characters.find((entry) => entry.id === id);
    if (!found) {
        throw new Error(`Missing ${id}.`);
    }
    return found;
}

function facingToward(
    self: { x: number; y: number },
    partner: { x: number; y: number }
): 'down' | 'up' | 'left' | 'right' {
    const dx = partner.x - self.x;
    const dy = partner.y - self.y;
    if (Math.abs(dx) >= Math.abs(dy)) {
        return dx > 0 ? 'right' : 'left';
    }
    return dy > 0 ? 'down' : 'up';
}

function occupy(world: World, ids: readonly string[], locationId: string): void {
    for (const id of ids) {
        const result = world.goTo(id, locationId);
        if (!result.ok) {
            throw new Error(result.message);
        }
    }
    for (let guard = 0; guard < 400; guard += 1) {
        if (ids.every((id) => isPresentAt(character(world, id), locationId))) {
            return;
        }
        world.step();
    }
    throw new Error(`Residents did not become present at ${locationId}.`);
}

function village() {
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
    const walk = buildWalkMap({
        width: raw.width,
        height: raw.height,
        tileWidth: raw.tilewidth,
        tileHeight: raw.tileheight,
        water,
        collision: parsed.collision
    });
    return {
        parsed,
        walk,
        world: new World({
            markers: parsed.markers.map((marker) => ({
                locationId: marker.locationId,
                x: marker.x,
                y: marker.y,
                category: marker.category
            })),
            walk,
            collision: parsed.collision,
            characters: INITIAL_CHARACTERS
        })
    };
}

function proposalFrom(world: World, text: string): GreetingProposal {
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

describe('logical presence', () => {
    it('does not treat a travelling resident as present at the destination', () => {
        const world = new World({
            markers: [
                { locationId: 'inn', x: 72, y: 8, category: 'social' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' }
            ],
            walk: grid(8, 2),
            characters: [resident('a', 'Ada')],
            schedules: []
        });
        expect(logicalLocationId(character(world, 'a'))).toBe('spawn_a');
        expect(world.goTo('a', 'inn').ok).toBe(true);
        expect(character(world, 'a').movement).toBe('walking');
        expect(logicalLocationId(character(world, 'a'))).toBeNull();
        expect(isPresentAt(character(world, 'a'), 'inn')).toBe(false);
        occupy(world, ['a'], 'inn');
        expect(isPresentAt(character(world, 'a'), 'inn')).toBe(true);
        expect(character(world, 'a').locationId).toBe('inn');
    });

    it('keeps spawn presence when a home slot overlaps the spawn coordinates', () => {
        const { parsed, walk, world } = village();
        const home = parsed.markers.find((marker) => marker.locationId === 'home_farmer');
        const spawn = parsed.markers.find((marker) => marker.locationId === 'spawn_farmer');
        expect(home).toBeDefined();
        expect(spawn).toBeDefined();
        const slots = generateStandingSlots(home!, walk, parsed.collision, 3);
        const overlapping = slots.find((slot) => slot.x === spawn!.x && slot.y === spawn!.y);
        const oliver = character(world, 'farmer');
        expect(oliver.x).toBe(spawn!.x);
        expect(oliver.y).toBe(spawn!.y);
        expect(oliver.locationId).toBe('spawn_farmer');
        expect(isPresentAt(oliver, 'home_farmer')).toBe(false);
        if (overlapping) {
            expect(overlapping.index).toBeGreaterThan(0);
        }
        const view = inspectResident(
            oliver,
            'manual',
            0,
            new Map([['spawn_farmer', 'Farmer spawn'], ['home_farmer', 'Farmer home']]),
            []
        );
        expect(view.lines.some((line) => line.includes('Farmer home'))).toBe(false);
    });
});

describe('standing slots', () => {
    it('keeps slot 0 on the authored marker and spaces later slots deterministically', () => {
        const { parsed, walk } = village();
        for (const locationId of ['inn', 'town_square', 'fountain', 'home_farmer']) {
            const marker = parsed.markers.find((entry) => entry.locationId === locationId);
            expect(marker).toBeDefined();
            const first = generateStandingSlots(marker!, walk, parsed.collision, 3);
            const second = generateStandingSlots(marker!, walk, parsed.collision, 3);
            expect(second).toEqual(first);
            expect(first[0]).toEqual({ index: 0, x: marker!.x, y: marker!.y });
            expect(first.length).toBeGreaterThanOrEqual(2);
            for (const slot of first) {
                expect(bodyFits(walk, parsed.collision, slot.x, slot.y)).toBe(true);
            }
            for (let left = 0; left < first.length; left += 1) {
                for (let right = left + 1; right < first.length; right += 1) {
                    expect(slotDistance(first[left], first[right])).toBeLessThanOrEqual(SLOT_PAIR_LIMIT);
                }
            }
            if (first[1]) {
                expect(Math.abs(slotDistance(first[0], first[1]) - PREFERRED_SLOT_SEPARATION)).toBeLessThanOrEqual(8);
            }
        }
        expect(SLOT_PAIR_LIMIT).toBe(ENCOUNTER_ENTER_RADIUS);
        expect(ENCOUNTER_ENTER_RADIUS).toBe(32);
    });
});

describe('reservation lifecycle', () => {
    function innWorld(): World {
        return new World({
            markers: [
                { locationId: 'inn', x: 40, y: 24, category: 'social' },
                { locationId: 'gate', x: 200, y: 24, category: 'social' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 8, y: 40, category: 'spawn' },
                { locationId: 'spawn_c', x: 24, y: 8, category: 'spawn' }
            ],
            walk: grid(16, 4),
            characters: [resident('a', 'Ada'), resident('b', 'Ben'), resident('c', 'Cara')],
            schedules: ['a', 'b', 'c'].map((id) => ({
                characterId: id,
                entries: [{
                    id: `${id}-inn`,
                    startMinute: 0,
                    endMinute: 24 * 60,
                    activity: 'socializing' as const,
                    locationId: 'inn'
                }]
            }))
        });
    }

    it('does not displace an existing reservation when another resident arrives', () => {
        const world = innWorld();
        occupy(world, ['a'], 'inn');
        const held = { slotIndex: character(world, 'a').slotIndex, x: character(world, 'a').x, y: character(world, 'a').y };
        expect(world.goTo('b', 'inn').ok).toBe(true);
        expect(character(world, 'a').slotIndex).toBe(held.slotIndex);
        occupy(world, ['b'], 'inn');
        expect(character(world, 'a')).toMatchObject(held);
        expect(character(world, 'b').slotIndex).not.toBe(held.slotIndex);
        expect(world.goTo('c', 'inn').ok).toBe(true);
        expect(character(world, 'a').slotIndex).toBe(held.slotIndex);
        expect(character(world, 'b').reservedLocationId).toBe('inn');
        occupy(world, ['c'], 'inn');
        expect(character(world, 'a')).toMatchObject(held);
        expect(new Set(['a', 'b', 'c'].map((id) => character(world, id).slotIndex)).size).toBe(3);
    });

    it('releases a travelling reservation on cancellation and keeps a stationary occupant', () => {
        const world = innWorld();
        expect(world.goTo('a', 'inn').ok).toBe(true);
        expect(character(world, 'a').reservedLocationId).toBe('inn');
        expect(world.stop('a').ok).toBe(true);
        expect(character(world, 'a').reservedLocationId).toBeNull();
        expect(character(world, 'a').slotIndex).toBeNull();
        expect(character(world, 'a').locationId).toBeNull();
        expect(isPresentAt(character(world, 'a'), 'inn')).toBe(false);

        occupy(world, ['a'], 'inn');
        const occupied = {
            locationId: character(world, 'a').locationId,
            slotIndex: character(world, 'a').slotIndex,
            x: character(world, 'a').x,
            y: character(world, 'a').y
        };
        expect(world.stop('a').ok).toBe(true);
        expect(character(world, 'a')).toMatchObject({
            ...occupied,
            reservedLocationId: 'inn',
            movement: 'idle'
        });
        expect(isPresentAt(character(world, 'a'), 'inn')).toBe(true);
    });

    it('does not create duplicate occupancy when switching control modes', () => {
        const world = innWorld();
        occupy(world, ['a', 'b', 'c'], 'inn');
        const before = world.snapshot().characters.map((entry) => ({
            id: entry.id,
            slotIndex: entry.slotIndex,
            reservedLocationId: entry.reservedLocationId,
            locationId: entry.locationId
        }));
        expect(world.setSchedule(true).ok).toBe(true);
        expect(world.setSchedule(false).ok).toBe(true);
        expect(world.snapshot().characters.map((entry) => ({
            id: entry.id,
            slotIndex: entry.slotIndex,
            reservedLocationId: entry.reservedLocationId,
            locationId: entry.locationId
        }))).toEqual(before);
        const slots = world.snapshot().characters
            .filter((entry) => entry.reservedLocationId === 'inn')
            .map((entry) => entry.slotIndex);
        expect(new Set(slots).size).toBe(slots.length);
    });

    it('keeps a stationary reservation when a later schedule destination is unreachable', () => {
        const world = new World({
            markers: [
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 8, y: 8, category: 'spawn' },
                { locationId: 'inn', x: 40, y: 24, category: 'social' },
                { locationId: 'void', x: 120, y: 8, category: 'workplace' }
            ],
            walk: buildWalkMap({
                width: 8,
                height: 3,
                tileWidth: 16,
                tileHeight: 16,
                water: [
                    0, 0, 0, 0, 0, 1, 1, 0,
                    0, 0, 0, 0, 0, 1, 1, 0,
                    0, 0, 0, 0, 0, 1, 1, 0
                ],
                collision: []
            }),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules: [
                {
                    characterId: 'a',
                    entries: [
                        { id: 'inn', startMinute: 0, endMinute: 12 * 60, activity: 'eating', locationId: 'inn' },
                        { id: 'void', startMinute: 12 * 60, endMinute: 24 * 60, activity: 'working', locationId: 'void' }
                    ]
                },
                {
                    characterId: 'b',
                    entries: [
                        { id: 'wait', startMinute: 0, endMinute: 12 * 60, activity: 'working', locationId: 'void' },
                        { id: 'b-inn', startMinute: 12 * 60, endMinute: 24 * 60, activity: 'socializing', locationId: 'inn' }
                    ]
                }
            ]
        });
        expect(world.setSchedule(true).ok).toBe(true);
        for (let guard = 0; guard < 400 && !isPresentAt(character(world, 'a'), 'inn'); guard += 1) {
            world.step();
        }
        expect(isPresentAt(character(world, 'a'), 'inn')).toBe(true);
        const held = {
            locationId: character(world, 'a').locationId,
            reservedLocationId: character(world, 'a').reservedLocationId,
            slotIndex: character(world, 'a').slotIndex,
            x: character(world, 'a').x,
            y: character(world, 'a').y
        };
        expect(held).toMatchObject({ locationId: 'inn', reservedLocationId: 'inn', slotIndex: 0 });
        while (world.snapshot().hour < 12) {
            world.step();
        }
        expect(character(world, 'a')).toMatchObject({
            ...held,
            destinationId: 'void',
            movement: 'idle'
        });
        expect(character(world, 'a').scheduleFault).toMatch(/unreachable|blocked/);
        expect(isPresentAt(character(world, 'a'), 'inn')).toBe(true);
        for (let guard = 0; guard < 80 && character(world, 'b').locationId !== 'inn'; guard += 1) {
            world.step();
        }
        expect(character(world, 'a')).toMatchObject(held);
        expect(character(world, 'b').locationId).toBe('inn');
        expect(character(world, 'b').slotIndex).not.toBe(held.slotIndex);
        expect(world.setSchedule(false).ok).toBe(true);
        expect(character(world, 'a')).toMatchObject({
            ...held,
            reservedLocationId: 'inn'
        });
        expect(isPresentAt(character(world, 'a'), 'inn')).toBe(true);
        world.reset();
        expect(character(world, 'a')).toMatchObject({
            locationId: 'spawn_a',
            reservedLocationId: null,
            slotIndex: null
        });
        expect(isPresentAt(character(world, 'a'), 'spawn_a')).toBe(true);
    });

    it('falls back to the marker when no other reachable slot remains', () => {
        const world = new World({
            markers: [
                { locationId: 'inn', x: 8, y: 8, category: 'social' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 8, y: 8, category: 'spawn' }
            ],
            walk: grid(2, 2),
            collision: [
                { x: 0, y: 0, width: 2, height: 32 },
                { x: 14, y: 0, width: 18, height: 32 },
                { x: 0, y: 8, width: 32, height: 24 }
            ],
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules: []
        });
        occupy(world, ['a'], 'inn');
        expect(world.goTo('b', 'inn').ok).toBe(true);
        occupy(world, ['b'], 'inn');
        expect(character(world, 'a').locationId).toBe('inn');
        expect(character(world, 'b').locationId).toBe('inn');
        expect(character(world, 'b').slotIndex).toBe(0);
    });
});

describe('social spacing', () => {
    it('gathers three residents deterministically on separate reachable slots', () => {
        const run = () => {
            const { world } = village();
            occupy(world, ['farmer', 'merchant', 'blacksmith'], 'town_square');
            return world.snapshot().characters.map((entry) => ({
                id: entry.id,
                x: entry.x,
                y: entry.y,
                slotIndex: entry.slotIndex,
                locationId: entry.locationId
            }));
        };
        const first = run();
        expect(run()).toEqual(first);
        expect(first.every((entry) => entry.locationId === 'town_square')).toBe(true);
        expect(new Set(first.map((entry) => `${entry.x},${entry.y}`)).size).toBe(3);
        expect(new Set(first.map((entry) => entry.slotIndex)).size).toBe(3);
        for (let left = 0; left < first.length; left += 1) {
            for (let right = left + 1; right < first.length; right += 1) {
                expect(Math.hypot(first[left].x - first[right].x, first[left].y - first[right].y)).toBeLessThanOrEqual(32);
            }
        }
    });

    it('classifies separate standing slots as one shared location and greets from them', () => {
        const world = new World({
            markers: [
                { locationId: 'inn', x: 40, y: 24, category: 'social' },
                { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_blacksmith', x: 8, y: 40, category: 'spawn' }
            ],
            walk: grid(8, 4),
            characters: [resident('farmer', 'Oliver'), resident('blacksmith', 'Arthur')],
            schedules: [],
            greetingMode: 'external'
        });
        occupy(world, ['farmer', 'blacksmith'], 'inn');
        expect(character(world, 'farmer').x).not.toBe(character(world, 'blacksmith').x);
        for (let guard = 0; guard < 8 && world.greetingRequests().length === 0; guard += 1) {
            world.step();
        }
        expect(world.encounters()[0]).toMatchObject({ classification: 'shared_location', locationId: 'inn' });
        expect(world.submitGreeting(proposalFrom(world, 'Hello from the other slot.'))).toEqual({ ok: true });
        expect(world.events().some((event) => event.type === 'greeting_spoken' && event.source === 'model')).toBe(true);

        const fallback = new World({
            markers: [
                { locationId: 'inn', x: 40, y: 24, category: 'social' },
                { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_blacksmith', x: 8, y: 40, category: 'spawn' }
            ],
            walk: grid(8, 4),
            characters: [resident('farmer', 'Oliver'), resident('blacksmith', 'Arthur')],
            schedules: [],
            greetingMode: 'external'
        });
        occupy(fallback, ['farmer', 'blacksmith'], 'inn');
        for (let guard = 0; guard < 8 && fallback.greetingRequests().length === 0; guard += 1) {
            fallback.step();
        }
        fallback.advance(40);
        expect(fallback.events().some((event) => event.type === 'greeting_spoken' && event.source === 'fallback')).toBe(true);
    });

    it('faces stationary partners with a stable priority and does not oscillate', () => {
        const world = new World({
            markers: [
                { locationId: 'inn', x: 40, y: 24, category: 'social' },
                { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_blacksmith', x: 8, y: 40, category: 'spawn' },
                { locationId: 'spawn_merchant', x: 24, y: 8, category: 'spawn' }
            ],
            walk: grid(8, 4),
            characters: [
                resident('farmer', 'Oliver'),
                resident('blacksmith', 'Arthur'),
                resident('merchant', 'Clara')
            ],
            schedules: []
        });
        occupy(world, ['farmer', 'blacksmith', 'merchant'], 'inn');
        for (let guard = 0; guard < 12; guard += 1) {
            world.step();
        }
        const facing = world.snapshot().characters.map((entry) => entry.facing);
        world.advance(20);
        expect(world.snapshot().characters.map((entry) => entry.facing)).toEqual(facing);

        const farmer = character(world, 'farmer');
        const partner = character(world, 'blacksmith');
        const dx = partner.x - farmer.x;
        const dy = partner.y - farmer.y;
        if (Math.abs(dx) >= Math.abs(dy)) {
            expect(farmer.facing).toBe(dx > 0 ? 'right' : 'left');
        } else {
            expect(farmer.facing).toBe(dy > 0 ? 'down' : 'up');
        }
        expect(partner.facing).toBe(facingToward(partner, farmer));
    });

    it('faces Oliver and Arthur toward each other on village inn lunch slots', () => {
        const { world } = village();
        expect(world.setSchedule(true).ok).toBe(true);
        for (let guard = 0; guard < 1600; guard += 1) {
            const farmer = character(world, 'farmer');
            const smith = character(world, 'blacksmith');
            if (isPresentAt(farmer, 'inn') && isPresentAt(smith, 'inn')) {
                break;
            }
            world.step();
        }
        const farmer = character(world, 'farmer');
        const smith = character(world, 'blacksmith');
        expect(isPresentAt(farmer, 'inn')).toBe(true);
        expect(isPresentAt(smith, 'inn')).toBe(true);
        expect(farmer.x).not.toBe(smith.x);
        expect(farmer.slotIndex).not.toBe(smith.slotIndex);
        expect(farmer.facing).toBe(facingToward(farmer, smith));
        expect(smith.facing).toBe(facingToward(smith, farmer));
        const slots = [farmer.slotIndex, smith.slotIndex];
        const positions = [
            { id: farmer.id, x: farmer.x, y: farmer.y },
            { id: smith.id, x: smith.x, y: smith.y }
        ];
        world.advance(12);
        expect(character(world, 'farmer').facing).toBe(facingToward(character(world, 'farmer'), character(world, 'blacksmith')));
        expect(character(world, 'blacksmith').facing).toBe(facingToward(character(world, 'blacksmith'), character(world, 'farmer')));
        expect([character(world, 'farmer').slotIndex, character(world, 'blacksmith').slotIndex]).toEqual(slots);
        expect(character(world, 'farmer')).toMatchObject(positions[0]);
        expect(character(world, 'blacksmith')).toMatchObject(positions[1]);
        expect(world.encounters().some((encounter) =>
            encounter.classification === 'shared_location' && encounter.locationId === 'inn'
        )).toBe(true);
    });

    it('does not override walking facing', () => {
        const world = new World({
            markers: [
                { locationId: 'inn', x: 72, y: 8, category: 'social' },
                { locationId: 'gate', x: 200, y: 8, category: 'social' },
                { locationId: 'spawn_a', x: 8, y: 8, category: 'spawn' },
                { locationId: 'spawn_b', x: 40, y: 8, category: 'spawn' }
            ],
            walk: grid(16, 2),
            characters: [resident('a', 'Ada'), resident('b', 'Ben')],
            schedules: []
        });
        occupy(world, ['b'], 'inn');
        expect(world.goTo('a', 'gate').ok).toBe(true);
        world.step();
        expect(character(world, 'a').movement).toBe('walking');
        expect(character(world, 'a').facing).toBe('right');
    });
});
