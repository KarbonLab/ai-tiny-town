import { describe, expect, it } from 'vitest';
import { fitZoom } from '../../src/game/map/cameraMath';
import {
    decodeGid,
    MapDataError,
    parseVillageMap,
    readTilesetAnimation,
    resolveMapAssetUrl
} from '../../src/game/map/parseTiledMap';
import { collisionRectFor } from '../../src/simulation/navigation/footprints';
import { missingLocationIds, validateLocationMarkers } from '../../src/simulation/navigation/locations';

const villageSources = import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw',
    import: 'default',
    eager: true
});
const village = JSON.parse(Object.values(villageSources)[0]) as VillageJson;

interface VillageJson {
    width: number;
    height: number;
    tilewidth: number;
    tileheight: number;
    layers: VillageLayer[];
    tilesets: { name: string; firstgid: number; tilecount: number; tiles?: unknown; image?: string }[];
}

interface VillageLayer {
    name: string;
    type: string;
    objects?: VillageObject[];
    data?: number[];
}

interface VillageObject {
    id?: number;
    name?: string;
    gid?: number;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    rotation?: number;
    properties?: { name: string; type?: string; value: unknown }[];
}

function layer(map: VillageJson, name: string): VillageLayer {
    const found = map.layers.find((entry) => entry.name === name);
    if (!found) {
        throw new Error(`missing layer ${name}`);
    }
    return found;
}

describe('map asset urls', () => {
    it('resolves tileset images relative to the exported json', () => {
        expect(resolveMapAssetUrl('assets/maps/village.json', '../village/tilesets/ground_tileset.png')).toBe(
            'assets/village/tilesets/ground_tileset.png'
        );
    });

    it('rejects paths that leave the site root', () => {
        expect(() => resolveMapAssetUrl('assets/maps/village.json', '../../../secret.png')).toThrow(MapDataError);
    });
});

describe('gid flags', () => {
    it('strips Tiled flip bits', () => {
        expect(decodeGid(169)).toEqual({ gid: 169, flipped: false });
        expect(decodeGid((169 + 0x80000000) >>> 0)).toEqual({ gid: 169, flipped: true });
    });
});

describe('fit zoom', () => {
    it('zooms out slightly when the 960Ãƒâ€”544 map is taller than 960Ãƒâ€”540', () => {
        expect(fitZoom(960, 540, 960, 544)).toBeCloseTo(540 / 544);
    });

    it('uses a fraction only when the map is larger than the viewport at 1Ãƒâ€”', () => {
        expect(fitZoom(480, 270, 960, 544)).toBeCloseTo(270 / 544);
    });
});

describe('village export', () => {
    const parsed = parseVillageMap(village);

    it('derives world size from the map', () => {
        expect(village.width).toBe(60);
        expect(village.height).toBe(34);
        expect(parsed.mapWidth).toBe(960);
        expect(parsed.mapHeight).toBe(544);
        expect(parsed.mapWidth).toBe(village.width * village.tilewidth);
        expect(parsed.mapHeight).toBe(village.height * village.tileheight);
        expect(parsed.tileWidth).toBe(village.tilewidth);
        expect(parsed.tileHeight).toBe(village.tileheight);
    });

    it('places every above-ground tile object from its bottom-left point', () => {
        const objects = layer(village, 'above_ground').objects ?? [];
        const sprites = parsed.sprites.filter((sprite) => sprite.layer === 'above_ground');
        expect(sprites).toHaveLength(objects.length);

        for (const object of objects) {
            const sprite = sprites.find((entry) => entry.id === object.id);
            expect(sprite).toBeDefined();
            expect(sprite?.x).toBe((object.x ?? 0) + (object.width ?? 0) / 2);
            expect(sprite?.y).toBe(object.y);
            expect(sprite?.width).toBe(object.width);
            expect(sprite?.height).toBe(object.height);
        }
    });

    it('loads the demonstration house, oak, and fountain from the export', () => {
        const house = parsed.sprites.find((sprite) => sprite.name === 'house_small_red');
        const oak = parsed.sprites.find((sprite) => sprite.name === 'tree_oak');
        const fountain = parsed.sprites.find((sprite) => sprite.name === 'fountain');

        expect(house?.textureKey.endsWith('buildings/house_small_red.png')).toBe(true);
        expect(house?.frame).toBeUndefined();
        expect(oak?.textureKey.endsWith('nature/tree_oak.png')).toBe(true);
        if (!oak || !house) {
            throw new Error('missing house or oak');
        }
        expect(oak.y).toBeLessThan(house.y);
        expect(house.depth).toBeGreaterThan(oak.depth);

        expect(fountain?.textureKey.endsWith('buildings/fountain_anim.png')).toBe(true);
        expect(fountain?.animation?.loop).toBe(true);
        expect(fountain?.animation?.frames).toHaveLength(6);
        expect(fountain?.animation?.frames.every((frame) => frame.duration === 125)).toBe(true);
    });

    it('sorts static and animated sprites by the same bottom edge', () => {
        const house = parsed.sprites.find((sprite) => sprite.name === 'house_small_red');
        const fountain = parsed.sprites.find((sprite) => sprite.name === 'fountain');
        const barn = parsed.sprites.find((sprite) => sprite.textureKey.endsWith('buildings/barn.png'));
        const lamp = parsed.sprites.find((sprite) => sprite.id === 34);

        if (!fountain || !house || !barn || !lamp) {
            throw new Error('missing depth sprites');
        }
        expect(fountain.y).toBeGreaterThan(house.y);
        expect(fountain.depth).toBeGreaterThan(house.depth);
        expect(fountain.depth - house.depth).toBeCloseTo(fountain.y - house.y, 3);
        expect(barn.depth).toBeGreaterThan(fountain.depth);
        expect(lamp.y).toBe(house.y);
        expect(lamp.depth).toBeGreaterThan(house.depth);
        expect(lamp.depth - house.depth).toBeLessThan(0.01);
    });

    it('loads the water sheet for the painted pond and skips it when the layer is empty', () => {
        expect(parsed.textures.some((texture) => texture.url.endsWith('water_tileset_animated.png'))).toBe(true);

        const copy = structuredClone(village);
        const water = layer(copy, 'water');
        water.data = water.data!.map(() => 0);
        const dry = parseVillageMap(copy);
        expect(dry.textures.some((texture) => texture.url.endsWith('water_tileset_animated.png'))).toBe(false);

        water.data[0] = 97;
        const withWater = parseVillageMap(copy);
        expect(withWater.textures.some((texture) => texture.url.endsWith('water_tileset_animated.png'))).toBe(true);
        expect(withWater.tileLayers.find((entry) => entry.name === 'water')?.tilesets).toContain('water');
    });

    it('reads the water strip as four 200ms frames', () => {
        const water = village.tilesets.find((tileset) => tileset.name === 'water');
        expect(water).toBeDefined();
        for (let localId = 0; localId < 16; localId += 1) {
            const animation = readTilesetAnimation(water!, localId);
            expect(animation).toHaveLength(4);
            expect(animation?.every((frame) => frame.duration === 200)).toBe(true);
            expect(animation?.map((frame) => frame.tileid)).toEqual([localId, localId + 16, localId + 32, localId + 48]);
        }
    });

    it('builds one collision rectangle from each solid sprite footprint', () => {
        const expected = parsed.sprites.flatMap((sprite) => {
            const image = sprite.textureKey.split('/').pop() ?? '';
            const rect = collisionRectFor({
                image,
                x: sprite.x - sprite.width / 2,
                y: sprite.y,
                width: sprite.width,
                height: sprite.height
            });
            return rect ? [rect] : [];
        });
        expect(parsed.collision).toHaveLength(expected.length);
        for (const rect of expected) {
            expect(parsed.collision).toContainEqual(expect.objectContaining(rect));
        }
        expect(parsed.collision.find((rect) => rect.name === 'tree_oak')?.width).toBe(8);
        expect(parsed.collision.find((rect) => rect.name === 'house_small_red')).toMatchObject({
            x: 18,
            y: 264,
            width: 48,
            height: 16
        });
    });

    it('reads unique location markers', () => {
        expect(validateLocationMarkers(parsed.markers)).toEqual([]);
        expect(missingLocationIds(parsed.markers)).toEqual([]);
        expect(parsed.markers.find((marker) => marker.locationId === 'home_farmer')).toMatchObject({
            category: 'residential',
            displayName: 'Farmer home',
            x: 42,
            y: 296
        });
    });
});

describe('generic object loading', () => {
    it('loads a sparse collection ID and an animated strip by their tilesets', () => {
        const copy = structuredClone(village);
        const nature = copy.tilesets.find((tileset) => tileset.name === 'nature')!;
        const windmillTileset = copy.tilesets.find((tileset) => tileset.name === 'windmill')!;
        const treeLocalId = 25;
        expect(treeLocalId).toBeGreaterThan(nature.tilecount);
        layer(copy, 'above_ground').objects?.push({
            gid: nature.firstgid + treeLocalId,
            id: 90,
            name: 'additional_tree',
            x: 64,
            y: 80,
            width: 32,
            height: 41,
            rotation: 0
        });
        layer(copy, 'animated_objects').objects?.push({
            gid: windmillTileset.firstgid,
            id: 91,
            name: 'windmill',
            x: 16,
            y: 200,
            width: 86,
            height: 114,
            rotation: 0
        });

        const parsed = parseVillageMap(copy);
        const tree = parsed.sprites.find((sprite) => sprite.name === 'additional_tree');
        const windmill = parsed.sprites.find((sprite) => sprite.name === 'windmill');

        expect(tree?.textureKey.endsWith('nature/tree_oak_small.png')).toBe(true);
        expect(tree).toMatchObject({ x: 80, y: 80, width: 32, height: 41 });
        expect(windmill?.textureKey.endsWith('buildings/windmill_anim.png')).toBe(true);
        expect(windmill?.animation?.frames).toHaveLength(8);
        expect(windmill?.animation?.frames.every((frame) => frame.duration === 125)).toBe(true);
        expect(windmill).toMatchObject({ x: 59, y: 200, width: 86, height: 114 });
    });

    it('rejects a missing local ID inside an image collection', () => {
        const copy = structuredClone(village);
        const nature = copy.tilesets.find((tileset) => tileset.name === 'nature')!;
        const object = layer(copy, 'above_ground').objects![0];
        object.gid = nature.firstgid + 1;

        expect(() => parseVillageMap(copy)).toThrow(/GID .* does not match an embedded tileset/);
    });

    it('applies a numeric depthOffset without moving the sprite', () => {
        const copy = structuredClone(village);
        const house = layer(copy, 'above_ground').objects?.find((object) => object.name === 'house_small_red');
        house!.properties = [{ name: 'depthOffset', type: 'float', value: -4 }];

        const sprite = parseVillageMap(copy).sprites.find((entry) => entry.name === 'house_small_red');
        expect(sprite?.y).toBe(house?.y);
        expect(sprite?.depth).toBeCloseTo((house?.y ?? 0) - 4, 4);
    });
});

describe('unsupported map data', () => {
    it('names the object when a tile object is rotated, flipped, or scaled', () => {
        const rotated = structuredClone(village);
        layer(rotated, 'above_ground').objects![0].rotation = 15;
        expect(() => parseVillageMap(rotated)).toThrow(/house_small_red[\s\S]*rotated/);

        const flipped = structuredClone(village);
        layer(flipped, 'above_ground').objects![0].gid = (169 + 0x80000000) >>> 0;
        expect(() => parseVillageMap(flipped)).toThrow(/house_small_red[\s\S]*flipped/);

        const scaled = structuredClone(village);
        layer(scaled, 'above_ground').objects![0].width = 26;
        expect(() => parseVillageMap(scaled)).toThrow(/house_small_red[\s\S]*scaled/);
    });

    it('rejects an external tileset and encoded tile data', () => {
        const external = structuredClone(village);
        external.tilesets[0] = { ...external.tilesets[0], source: 'tilesets/ground.tsx' } as VillageJson['tilesets'][number];
        expect(() => parseVillageMap(external)).toThrow(/external/);

        const encoded = structuredClone(village);
        (layer(encoded, 'ground') as VillageLayer & { encoding?: string }).encoding = 'base64';
        expect(() => parseVillageMap(encoded)).toThrow(/uncompressed/);
    });

    it('rejects a collection image painted on a tile layer', () => {
        const copy = structuredClone(village);
        layer(copy, 'ground').data![0] = 169;
        expect(() => parseVillageMap(copy)).toThrow(
            /tile \(0, 0\)[\s\S]*collection GID 169[\s\S]*house_small_red\.png[\s\S]*above_ground/
        );
    });

    it('rejects an animation strip painted on the ground layer', () => {
        const copy = structuredClone(village);
        const fountain = copy.tilesets.find((tileset) => tileset.name === 'fountain')!;
        layer(copy, 'ground').data![1] = fountain.firstgid;
        expect(() => parseVillageMap(copy)).toThrow(
            new RegExp(String.raw`tile \(1, 0\)[\s\S]*GID ${fountain.firstgid}[\s\S]*fountain_anim\.png[\s\S]*animated_objects`)
        );
    });

    it('rejects a location property that is not text', () => {
        const copy = structuredClone(village);
        const marker = layer(copy, 'markers').objects?.[0];
        marker!.properties = [{ name: 'locationId', type: 'int', value: 4 }];
        expect(() => parseVillageMap(copy)).toThrow(/locationId must be text/);
    });

    it('rejects a rectangle on the sprite layer', () => {
        const copy = structuredClone(village);
        layer(copy, 'above_ground').objects?.push({ id: 50, name: 'zone', x: 0, y: 0, width: 16, height: 16 });
        expect(() => parseVillageMap(copy)).toThrow(/zone[\s\S]*rectangle/);
    });
});
