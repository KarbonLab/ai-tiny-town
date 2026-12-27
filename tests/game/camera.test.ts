import { describe, expect, it } from 'vitest';
import {
    CAMERA_ZOOMS,
    alignCameraScroll,
    cameraBounds,
    centeredScroll,
    clampScroll,
    fitZoom,
    nextCameraZoom,
    scrollToHoldPoint,
    visibleWorld,
    worldPoint
} from '../../src/game/map/cameraMath';
import { canvasCssBox, LOGICAL_HEIGHT, LOGICAL_WIDTH } from '../../src/game/map/displayScale';

const MAP_WIDTH = 960;
const MAP_HEIGHT = 544;

describe('integer canvas scaling', () => {
    it('uses 2× CSS pixels on a 1920×1080 window', () => {
        const box = canvasCssBox(1920, 1080);
        expect(box).toEqual({ width: 1920, height: 1080, marginLeft: 0, marginTop: 0, scale: 2 });
    });

    it('stays at 1× instead of a fractional upscale', () => {
        const box = canvasCssBox(1600, 900);
        expect(box.scale).toBe(1);
        expect(box.width).toBe(LOGICAL_WIDTH);
        expect(box.height).toBe(LOGICAL_HEIGHT);
        expect(box.marginLeft).toBe(Math.floor((1600 - LOGICAL_WIDTH) / 2));
        expect(box.marginTop).toBe(Math.floor((900 - LOGICAL_HEIGHT) / 2));
    });

    it('falls back to a fractional scale in whole CSS pixels when the window is smaller', () => {
        const box = canvasCssBox(800, 450);
        expect(box.scale).toBeLessThan(1);
        expect(box.width).toBeLessThanOrEqual(800);
        expect(box.height).toBeLessThanOrEqual(450);
        expect(Number.isInteger(box.width)).toBe(true);
        expect(Number.isInteger(box.height)).toBe(true);
        expect(Number.isInteger(box.marginLeft)).toBe(true);
        expect(Number.isInteger(box.marginTop)).toBe(true);
        expect(box.width / box.height).toBeCloseTo(LOGICAL_WIDTH / LOGICAL_HEIGHT, 1);
    });
});

describe('camera zoom steps', () => {
    it('steps through 1×, 2×, 3× and 4×', () => {
        expect(nextCameraZoom(1, 'in')).toBe(2);
        expect(nextCameraZoom(2, 'in')).toBe(3);
        expect(nextCameraZoom(3, 'in')).toBe(4);
        expect(nextCameraZoom(4, 'in')).toBe(4);
        expect(nextCameraZoom(4, 'out')).toBe(3);
        expect(nextCameraZoom(1, 'out')).toBe(1);
    });

    it('returns to 1× from a fractional fit zoom', () => {
        expect(nextCameraZoom(0.4, 'in')).toBe(1);
        expect(nextCameraZoom(0.4, 'out')).toBe(0.4);
    });

    it('picks the largest integer zoom that still fits', () => {
        expect(fitZoom(960, 540, 960, 544)).toBeCloseTo(540 / 544);
        expect(fitZoom(960, 540, 800, 400)).toBe(1);
        expect(fitZoom(2000, 1200, 960, 544)).toBe(2);
        expect(fitZoom(960, 540, 100, 100)).toBe(4);
    });
});

describe('camera bounds', () => {
    it.each(CAMERA_ZOOMS)('stays on the 960×544 map at %s×', (zoom) => {
        const bounds = cameraBounds(LOGICAL_WIDTH, LOGICAL_HEIGHT, zoom, MAP_WIDTH, MAP_HEIGHT);
        const minX = clampScroll(-10_000, LOGICAL_WIDTH, zoom, bounds.x, bounds.width);
        const maxX = clampScroll(10_000, LOGICAL_WIDTH, zoom, bounds.x, bounds.width);
        const minY = clampScroll(-10_000, LOGICAL_HEIGHT, zoom, bounds.y, bounds.height);
        const maxY = clampScroll(10_000, LOGICAL_HEIGHT, zoom, bounds.y, bounds.height);

        for (const scrollX of [minX, maxX]) {
            for (const scrollY of [minY, maxY]) {
                const view = visibleWorld(scrollX, scrollY, LOGICAL_WIDTH, LOGICAL_HEIGHT, zoom);
                const aligned = alignCameraScroll(
                    scrollX,
                    scrollY,
                    LOGICAL_WIDTH,
                    LOGICAL_HEIGHT,
                    zoom,
                    MAP_WIDTH,
                    MAP_HEIGHT
                );
                const alignedView = visibleWorld(
                    aligned.scrollX,
                    aligned.scrollY,
                    LOGICAL_WIDTH,
                    LOGICAL_HEIGHT,
                    zoom
                );
                expect(Number.isInteger(alignedView.x)).toBe(true);
                expect(Number.isInteger(alignedView.y)).toBe(true);

                if (view.width >= MAP_WIDTH) {
                    expect(view.x).toBeCloseTo((MAP_WIDTH - view.width) / 2);
                    expect(alignedView.x).toBeLessThanOrEqual(0);
                    expect(alignedView.x + alignedView.width).toBeGreaterThanOrEqual(MAP_WIDTH);
                } else {
                    expect(view.x).toBeGreaterThanOrEqual(-1e-6);
                    expect(view.x + view.width).toBeLessThanOrEqual(MAP_WIDTH + 1e-6);
                }
                if (view.height >= MAP_HEIGHT) {
                    expect(view.y).toBeCloseTo((MAP_HEIGHT - view.height) / 2);
                } else {
                    expect(view.y).toBeGreaterThanOrEqual(-1e-6);
                    expect(view.y + view.height).toBeLessThanOrEqual(MAP_HEIGHT + 1e-6);
                }
            }
        }
    });

    it('covers the 960×540 canvas at 1×', () => {
        const scroll = centeredScroll(LOGICAL_WIDTH, LOGICAL_HEIGHT, 1, MAP_WIDTH, MAP_HEIGHT);
        const aligned = alignCameraScroll(
            scroll.scrollX,
            scroll.scrollY,
            LOGICAL_WIDTH,
            LOGICAL_HEIGHT,
            1,
            MAP_WIDTH,
            MAP_HEIGHT
        );
        const view = visibleWorld(aligned.scrollX, aligned.scrollY, LOGICAL_WIDTH, LOGICAL_HEIGHT, 1);
        expect(view.x).toBe((MAP_WIDTH - LOGICAL_WIDTH) / 2);
        expect(view.y).toBe((MAP_HEIGHT - LOGICAL_HEIGHT) / 2);
        expect(view.x).toBeGreaterThanOrEqual(0);
        expect(view.y).toBeGreaterThanOrEqual(0);
        expect(view.x + view.width).toBeLessThanOrEqual(MAP_WIDTH);
        expect(view.y + view.height).toBeLessThanOrEqual(MAP_HEIGHT);
    });

    it('keeps the pointer anchor when zooming from 1× to 2×', () => {
        const start = centeredScroll(LOGICAL_WIDTH, LOGICAL_HEIGHT, 1, MAP_WIDTH, MAP_HEIGHT);
        const screenX = 400;
        const screenY = 220;
        const anchor = worldPoint(start.scrollX, start.scrollY, LOGICAL_WIDTH, LOGICAL_HEIGHT, 1, screenX, screenY);
        const held = scrollToHoldPoint(anchor.x, anchor.y, screenX, screenY, LOGICAL_WIDTH, LOGICAL_HEIGHT, 2);
        const aligned = alignCameraScroll(
            held.scrollX,
            held.scrollY,
            LOGICAL_WIDTH,
            LOGICAL_HEIGHT,
            2,
            MAP_WIDTH,
            MAP_HEIGHT
        );
        const after = worldPoint(
            aligned.scrollX,
            aligned.scrollY,
            LOGICAL_WIDTH,
            LOGICAL_HEIGHT,
            2,
            screenX,
            screenY
        );
        expect(after.x).toBeCloseTo(anchor.x, 0);
        expect(after.y).toBeCloseTo(anchor.y, 0);
    });
});
