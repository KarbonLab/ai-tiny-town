import { describe, expect, it } from 'vitest';
import {
    markerCategoryColor,
    markerDebugLabel,
    placeMarkerLabels,
    type MarkerLabelInput,
    type MarkerLabelPlacement
} from '../../src/game/map/markerLabels';

const MAP_WIDTH = 960;

const VILLAGE: MarkerLabelInput[] = [
    ['home_farmer', 42, 296, 'residential'],
    ['home_villager', 106, 296, 'residential'],
    ['home_blacksmith', 186, 376, 'residential'],
    ['home_merchant', 250, 376, 'residential'],
    ['farm', 48, 136, 'workplace'],
    ['barn', 603, 432, 'workplace'],
    ['market', 872, 296, 'workplace'],
    ['smithy', 896, 416, 'workplace'],
    ['windmill', 171, 128, 'workplace'],
    ['woodland', 736, 168, 'workplace'],
    ['town_square', 411, 336, 'social'],
    ['fountain', 368, 312, 'social'],
    ['inn', 591, 300, 'social'],
    ['chapel', 612, 160, 'social'],
    ['pond', 200, 488, 'social'],
    ['spawn_farmer', 42, 304, 'spawn'],
    ['spawn_merchant', 266, 376, 'spawn'],
    ['spawn_blacksmith', 202, 376, 'spawn']
].map(([id, x, y, category]) => ({
    id: String(id),
    x: Number(x),
    y: Number(y),
    category: String(category),
    width: String(id).length * 8 + 8,
    height: 18
}));

function box(marker: MarkerLabelInput, placement: MarkerLabelPlacement, zoom: number) {
    const anchorX = marker.x * zoom + placement.offsetX;
    const anchorY = marker.y * zoom + placement.offsetY;
    const top = placement.originY === 1 ? anchorY - marker.height : anchorY;
    return {
        left: anchorX - marker.width / 2,
        right: anchorX + marker.width / 2,
        top,
        bottom: top + marker.height
    };
}

function overlaps(
    a: { left: number; right: number; top: number; bottom: number },
    b: { left: number; right: number; top: number; bottom: number }
): boolean {
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

describe('marker debug labels', () => {
    it('uses the location id and a category color', () => {
        expect(markerDebugLabel({ locationId: 'home_farmer', name: 'home_farmer' })).toBe('home_farmer');
        expect(markerDebugLabel({ locationId: '  ', name: 'chapel' })).toBe('chapel');
        expect(markerCategoryColor('residential')).toBe(0x3b82f6);
        expect(markerCategoryColor('workplace')).toBe(0xf97316);
        expect(markerCategoryColor('social')).toBe(0xa855f7);
        expect(markerCategoryColor('spawn')).toBe(0x22c55e);
    });

    it.each([1, 2, 4])('keeps village labels apart at %sx zoom', (zoom) => {
        const placed = placeMarkerLabels(VILLAGE, zoom, MAP_WIDTH);
        const byId = new Map(placed.map((placement) => [placement.id, placement]));

        for (const marker of VILLAGE) {
            const placement = byId.get(marker.id);
            expect(placement).toBeDefined();
            if (!placement) {
                continue;
            }
            if (marker.category === 'spawn') {
                expect(placement.originY).toBe(0);
                expect(placement.offsetY).toBeGreaterThan(0);
            } else {
                expect(placement.originY).toBe(1);
                expect(placement.offsetY).toBeLessThan(0);
            }
            const label = box(marker, placement, zoom);
            expect(label.left).toBeGreaterThanOrEqual(2);
            expect(label.right).toBeLessThanOrEqual(MAP_WIDTH * zoom - 2);
        }

        for (let i = 0; i < VILLAGE.length; i += 1) {
            for (let j = i + 1; j < VILLAGE.length; j += 1) {
                const a = byId.get(VILLAGE[i].id);
                const b = byId.get(VILLAGE[j].id);
                expect(a && b && overlaps(box(VILLAGE[i], a, zoom), box(VILLAGE[j], b, zoom))).toBe(false);
            }
        }
    });
});
