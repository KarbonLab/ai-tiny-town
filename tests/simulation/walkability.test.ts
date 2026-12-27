import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { collisionRectFor, FOOTPRINTS } from '../../src/simulation/navigation/footprints';
import { missingLocationIds, validateLocationMarkers } from '../../src/simulation/navigation/locations';
import { buildWalkMap, reachability, tileIndexForPoint } from '../../src/simulation/navigation/walkability';

const villageSources = import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw',
    import: 'default',
    eager: true
});
const village = JSON.parse(Object.values(villageSources)[0]) as {
    width: number;
    height: number;
    tilewidth: number;
    tileheight: number;
    layers: { name: string; data?: number[] }[];
};

describe('footprints', () => {
    it('uses the trunk of a tree and skips smoke', () => {
        expect(
            collisionRectFor({ image: 'tree_oak.png', x: 320, y: 208, width: 40, height: 52 })
        ).toEqual({ x: 336, y: 199, width: 8, height: 8 });
        expect(FOOTPRINTS['chimney_smoke.png']).toBeNull();
        expect(collisionRectFor({ image: 'fireflies.png', x: 0, y: 0, width: 32, height: 32 })).toBeNull();
    });

    it('rejects an unknown image', () => {
        expect(() => collisionRectFor({ image: 'unknown.png', x: 0, y: 0, width: 16, height: 16 })).toThrow(
            /unknown\.png/
        );
    });
});

describe('location markers', () => {
    it('reports duplicate ids, empty names, and unknown categories', () => {
        const problems = validateLocationMarkers([
            { locationId: 'inn', category: 'social', displayName: 'Inn' },
            { locationId: 'inn', category: 'social', displayName: 'Inn again' },
            { locationId: '', category: 'road', displayName: '' }
        ]);
        expect(problems).toEqual([
            'marker 2 has no locationId.',
            'marker 2 has category "road".',
            'marker 2 has no displayName.',
            'inn is used 2 times.'
        ]);
    });

    it('accepts a complete unique set', () => {
        const markers = missingLocationIds([]).map((locationId) => ({
            locationId,
            category: locationId.startsWith('home_')
                ? 'residential'
                : locationId.startsWith('spawn_')
                  ? 'spawn'
                  : locationId === 'town_square' || locationId === 'fountain' || locationId === 'inn' || locationId === 'chapel' || locationId === 'pond'
                    ? 'social'
                    : 'workplace',
            displayName: locationId
        }));
        expect(validateLocationMarkers(markers)).toEqual([]);
        expect(missingLocationIds(markers)).toEqual([]);
    });
});

describe('walkability', () => {
    it('blocks water and collision, and ignores a rectangle that only touches the next tile', () => {
        const map = buildWalkMap({
            width: 2,
            height: 2,
            tileWidth: 16,
            tileHeight: 16,
            water: [97, 0, 0, 0],
            collision: [{ x: 16, y: 0, width: 16, height: 16 }]
        });
        expect(map.blocked).toEqual([true, true, false, false]);
        expect(tileIndexForPoint(map, 0, 0)).toBe(0);
        expect(tileIndexForPoint(map, 32, 0)).toBeNull();

        const edge = buildWalkMap({
            width: 2,
            height: 1,
            tileWidth: 16,
            tileHeight: 16,
            water: [0, 0],
            collision: [{ x: 0, y: 0, width: 16, height: 16 }]
        });
        expect(edge.blocked).toEqual([true, false]);
    });

    it('keeps an open tile disconnected when water surrounds it', () => {
        const map = buildWalkMap({
            width: 3,
            height: 1,
            tileWidth: 16,
            tileHeight: 16,
            water: [0, 97, 0],
            collision: []
        });
        const report = reachability(
            map,
            [
                { id: 'town_square', x: 4, y: 4 },
                { id: 'pond', x: 20, y: 4 },
                { id: 'chapel', x: 36, y: 4 }
            ],
            'town_square'
        );
        expect(report.blocked).toEqual(['pond']);
        expect(report.disconnected).toEqual(['chapel']);
    });

    it('connects the village homes, workplaces, and town square', () => {
        const parsed = parseVillageMap(JSON.parse(Object.values(villageSources)[0]));
        const water = village.layers.find((layer) => layer.name === 'water')?.data ?? [];
        const map = buildWalkMap({
            width: village.width,
            height: village.height,
            tileWidth: village.tilewidth,
            tileHeight: village.tileheight,
            water,
            collision: parsed.collision
        });
        const points = parsed.markers.map((marker) => ({ id: marker.locationId, x: marker.x, y: marker.y }));
        expect(reachability(map, points, 'town_square')).toEqual({ blocked: [], disconnected: [] });
    });
});
