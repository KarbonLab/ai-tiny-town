import { describe, expect, it } from 'vitest';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { walkMapFromVillage } from '../../src/game/map/villageWalk';
import { collisionRectFor } from '../../src/simulation/navigation/footprints';
import { findPath } from '../../src/simulation/navigation/pathfinding';
import { generateStandingSlots } from '../../src/simulation/navigation/standingSlots';
import { TICKS_PER_DAY } from '../../src/simulation/SimulationClock';
import { World } from '../../src/simulation/World';

interface ExportedObject {
    readonly name: string;
}

interface ExportedLayer {
    readonly name: string;
    readonly objects?: readonly ExportedObject[];
}

const sources = import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw', import: 'default', eager: true
});
const source = JSON.parse(Object.values(sources)[0]);
const withoutAnvil = {
    ...source,
    layers: source.layers.map((layer: ExportedLayer) => layer.name === 'above_ground' ? {
        ...layer,
        objects: layer.objects?.filter((object) => object.name !== 'smithy_anvil')
    } : layer)
};
const map = parseVillageMap(source);
const baseline = parseVillageMap(withoutAnvil);
const walk = walkMapFromVillage(source, map);
const baselineWalk = walkMapFromVillage(withoutAnvil, baseline);

describe('smithy anvil', () => {
    it('places a native-sized decoration in front of the working feet without adding collision', () => {
        const anvil = map.sprites.filter((sprite) => sprite.name === 'smithy_anvil');
        expect(anvil).toHaveLength(1);
        expect(anvil[0]).toMatchObject({ layer: 'above_ground', x: 921, y: 436, width: 26, height: 24 });
        expect(anvil[0].textureKey).toContain('dwarf_anvil.png');
        expect(anvil[0].depth).toBeGreaterThan(416);
        expect(map.sprites.find((sprite) => sprite.id === 15)?.depth).toBeLessThan(416);
        expect(collisionRectFor({ image: 'dwarf_anvil.png', x: 908, y: 436, width: 26, height: 24 })).toBeNull();
        expect(map.collision).toEqual(baseline.collision);
        expect(map.markers).toEqual(baseline.markers);
        expect(walk.blocked).toEqual(baselineWalk.blocked);
        expect(map.sprites.filter((sprite) => sprite.name !== 'smithy_anvil')).toEqual(baseline.sprites);
    });

    it('preserves all smithy slots and the approach and departure routes', () => {
        const smithy = map.markers.find((marker) => marker.locationId === 'smithy')!;
        const slots = generateStandingSlots(smithy, walk, map.collision, 3);
        expect(slots).toEqual([
            { index: 0, x: 896, y: 416 }, { index: 1, x: 872, y: 416 }, { index: 2, x: 876, y: 440 }
        ]);
        expect(slots).toEqual(generateStandingSlots(smithy, baselineWalk, baseline.collision, 3));
        for (const id of ['spawn_blacksmith', 'inn', 'market', 'barn']) {
            const marker = map.markers.find((location) => location.locationId === id)!;
            for (const [from, to] of [[marker, smithy], [smithy, marker]]) {
                const route = findPath(walk, map.collision, from, to);
                expect(route.ok).toBe(true);
                expect(route).toEqual(findPath(baselineWalk, baseline.collision, from, to));
            }
        }
    });

    it('preserves every scheduled snapshot and ordered event over a full day', () => {
        const before = new World({ markers: baseline.markers, collision: baseline.collision, walk: baselineWalk });
        const after = new World({ markers: map.markers, collision: map.collision, walk });
        expect(before.setSchedule(true).ok).toBe(true);
        expect(after.setSchedule(true).ok).toBe(true);
        expect(after.events()).toEqual(before.events());
        let previousSequence = before.eventSequence();
        for (let tick = 1; tick <= TICKS_PER_DAY; tick++) {
            before.step();
            after.step();
            // Canonical serialization gives a cheap exact comparison at every tick.
            expect(JSON.stringify(after.snapshot()), `snapshot at tick ${tick}`).toBe(JSON.stringify(before.snapshot()));
            expect(after.eventSequence(), `event sequence at tick ${tick}`).toBe(before.eventSequence());
            if (before.eventSequence() !== previousSequence) {
                expect(after.events(), `ordered journal at tick ${tick}`).toEqual(before.events());
                previousSequence = before.eventSequence();
            }
        }
        expect(after.snapshot().tick).toBe(5760);
    });
});
