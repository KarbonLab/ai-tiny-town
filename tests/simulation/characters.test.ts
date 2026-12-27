import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { INITIAL_CHARACTERS, type CharacterDefinition } from '../../src/simulation/characters';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import { World } from '../../src/simulation/World';

const villageSources = import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw',
    import: 'default',
    eager: true
});

function openWalk(width = 4, height = 4): WalkMap {
    return buildWalkMap({
        width,
        height,
        tileWidth: 16,
        tileHeight: 16,
        water: Array.from({ length: width * height }, () => 0),
        collision: []
    });
}

function resident(overrides: Partial<CharacterDefinition> = {}): CharacterDefinition {
    return {
        id: 'farmer',
        name: 'Oliver',
        occupation: 'Farmer',
        homeId: 'home_farmer',
        workplaceId: 'farm',
        spawnId: 'spawn_farmer',
        artwork: 'farmer',
        facing: 'down',
        activity: 'idle',
        ...overrides
    };
}

describe('NPC initialization', () => {
    it('places each resident on their spawn marker', () => {
        const world = new World({
            markers: [
                { locationId: 'spawn_farmer', x: 24, y: 40 },
                { locationId: 'spawn_merchant', x: 48, y: 40 }
            ],
            walk: openWalk(),
            characters: [
                resident(),
                resident({
                    id: 'merchant',
                    name: 'Ada',
                    occupation: 'Merchant',
                    homeId: 'home_merchant',
                    workplaceId: 'market',
                    spawnId: 'spawn_merchant',
                    artwork: 'merchant'
                })
            ]
        });
        const snapshot = world.snapshot();

        expect(snapshot.characters.map((character) => character.id)).toEqual(['farmer', 'merchant']);
        expect(new Set(snapshot.characters.map((character) => character.id)).size).toBe(snapshot.characters.length);
        expect(snapshot.characters[0]).toMatchObject({
            name: 'Oliver',
            occupation: 'Farmer',
            x: 24,
            y: 40,
            facing: 'down',
            activity: 'idle',
            homeId: 'home_farmer',
            workplaceId: 'farm',
            spawnId: 'spawn_farmer',
            artwork: 'farmer'
        });
        expect(snapshot.characters[1].name).toBe('Ada');
        expect(snapshot.characters[1]).toMatchObject({ x: 48, y: 40, spawnId: 'spawn_merchant' });
    });

    it('uses the configured catalog for the village spawns', () => {
        const parsed = parseVillageMap(JSON.parse(Object.values(villageSources)[0]));
        const village = JSON.parse(Object.values(villageSources)[0]) as {
            width: number;
            height: number;
            tilewidth: number;
            tileheight: number;
            layers: { name: string; data?: number[] }[];
        };
        const water = village.layers.find((layer) => layer.name === 'water')?.data ?? [];
        const first = new World({
            markers: parsed.markers.map((marker) => ({ locationId: marker.locationId, x: marker.x, y: marker.y })),
            walk: buildWalkMap({
                width: village.width,
                height: village.height,
                tileWidth: village.tilewidth,
                tileHeight: village.tileheight,
                water,
                collision: parsed.collision
            })
        });
        const second = new World({
            markers: parsed.markers.map((marker) => ({ locationId: marker.locationId, x: marker.x, y: marker.y })),
            walk: buildWalkMap({
                width: village.width,
                height: village.height,
                tileWidth: village.tilewidth,
                tileHeight: village.tileheight,
                water,
                collision: parsed.collision
            })
        });

        expect(first.snapshot().characters.map((character) => character.id)).toEqual(INITIAL_CHARACTERS.map((character) => character.id));
        expect(first.snapshot()).toEqual(second.snapshot());
        for (const character of first.snapshot().characters) {
            const marker = parsed.markers.find((entry) => entry.locationId === character.spawnId);
            expect(marker).toBeDefined();
            expect(character.x).toBe(marker?.x);
            expect(character.y).toBe(marker?.y);
            expect(character.activity).toBe('idle');
        }

        first.advance(30);
        first.reset();
        expect(first.snapshot().tick).toBe(0);
        expect(first.snapshot().characters).toEqual(second.snapshot().characters);
    });

    it('rejects a duplicated character id', () => {
        expect(() =>
            new World({
                markers: [{ locationId: 'spawn_farmer', x: 8, y: 8 }],
                walk: openWalk(),
                characters: [resident(), resident({ name: 'Second' })]
            })
        ).toThrow(/farmer is duplicated/);
    });

    it('rejects a missing spawn marker', () => {
        expect(() =>
            new World({
                markers: [],
                walk: openWalk(),
                characters: [resident()]
            })
        ).toThrow(/spawn_farmer is missing/);
    });

    it('rejects a blocked spawn marker', () => {
        const walk = buildWalkMap({
            width: 2,
            height: 1,
            tileWidth: 16,
            tileHeight: 16,
            water: [1, 0],
            collision: []
        });
        expect(() =>
            new World({
                markers: [{ locationId: 'spawn_farmer', x: 4, y: 4 }],
                walk,
                characters: [resident()]
            })
        ).toThrow(/spawn_farmer is not walkable/);
    });

    it('freezes character snapshots and leaves them unchanged by later steps', () => {
        const world = new World({
            markers: [{ locationId: 'spawn_farmer', x: 24, y: 40 }],
            walk: openWalk(),
            characters: [resident()]
        });
        const snapshot = world.snapshot();
        const character = snapshot.characters[0];

        expect(Object.isFrozen(snapshot.characters)).toBe(true);
        expect(Object.isFrozen(character)).toBe(true);
        expect(() => {
            (character as { x: number }).x = 0;
        }).toThrow(TypeError);

        world.advance(12);
        world.step();
        expect(character).toMatchObject({ x: 24, y: 40, activity: 'idle' });
        expect(world.snapshot().characters[0]).toMatchObject({ x: 24, y: 40 });
        expect(world.snapshot().tick).toBe(13);
    });
});
