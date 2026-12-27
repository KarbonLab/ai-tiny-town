/** Discrete world-camera magnifications. 1× is one logical pixel per world pixel. */
export const CAMERA_ZOOMS = [1, 2, 3, 4] as const;

export type CameraZoom = (typeof CAMERA_ZOOMS)[number];

/**
 * Zoom that shows the whole map.
 * Uses the largest 1×–4× step that still fits. A fractional zoom is used only when the map
 * is larger than the viewport even at 1×.
 */
export function fitZoom(viewWidth: number, viewHeight: number, mapWidth: number, mapHeight: number): number {
    const exact = Math.min(viewWidth / mapWidth, viewHeight / mapHeight);
    let integer = 0;
    for (const zoom of CAMERA_ZOOMS) {
        if (zoom <= exact + 1e-9) {
            integer = zoom;
        }
    }
    return integer > 0 ? integer : exact;
}

/** Next wheel step. Zooming out stops at 1×; a fractional fit zoom is left unchanged until the user zooms in. */
export function nextCameraZoom(current: number, direction: 'in' | 'out'): number {
    if (direction === 'in') {
        for (const zoom of CAMERA_ZOOMS) {
            if (zoom > current + 1e-6) {
                return zoom;
            }
        }
        return CAMERA_ZOOMS[CAMERA_ZOOMS.length - 1];
    }

    for (let index = CAMERA_ZOOMS.length - 1; index >= 0; index -= 1) {
        const zoom = CAMERA_ZOOMS[index];
        if (zoom < current - 1e-6) {
            return zoom;
        }
    }
    return current;
}

/** World-pixel rectangle currently visible in the camera. */
export function visibleWorld(
    scrollX: number,
    scrollY: number,
    cameraWidth: number,
    cameraHeight: number,
    zoom: number
): { x: number; y: number; width: number; height: number } {
    const width = cameraWidth / zoom;
    const height = cameraHeight / zoom;
    return {
        x: scrollX + cameraWidth / 2 - width / 2,
        y: scrollY + cameraHeight / 2 - height / 2,
        width,
        height
    };
}

/**
 * Scroll limits that match Phaser's camera clamp.
 * When the view is larger than the map, the limits collapse to the centred position.
 * When the view is smaller, the map edges stay inside the view.
 */
export function cameraBounds(
    cameraWidth: number,
    cameraHeight: number,
    zoom: number,
    mapWidth: number,
    mapHeight: number
): { x: number; y: number; width: number; height: number } {
    const viewWidth = cameraWidth / zoom;
    const viewHeight = cameraHeight / zoom;
    const padX = Math.max(0, (viewWidth - mapWidth) / 2);
    const padY = Math.max(0, (viewHeight - mapHeight) / 2);
    return {
        x: -padX,
        y: -padY,
        width: mapWidth + padX * 2,
        height: mapHeight + padY * 2
    };
}

/** Phaser `Camera.clampX` / `clampY` for one axis. */
export function clampScroll(
    scroll: number,
    cameraSize: number,
    zoom: number,
    boundsStart: number,
    boundsSize: number
): number {
    const display = cameraSize / zoom;
    const min = boundsStart + (display - cameraSize) / 2;
    const max = Math.max(min, min + boundsSize - display);
    return Math.min(max, Math.max(min, scroll));
}

/** Scroll that places the map in the middle of the viewport. */
export function centeredScroll(
    cameraWidth: number,
    cameraHeight: number,
    zoom: number,
    mapWidth: number,
    mapHeight: number
): { scrollX: number; scrollY: number } {
    const view = visibleWorld(0, 0, cameraWidth, cameraHeight, zoom);
    const originX = (mapWidth - view.width) / 2;
    const originY = (mapHeight - view.height) / 2;
    return scrollForWorldOrigin(originX, originY, cameraWidth, cameraHeight, zoom);
}

export function scrollForWorldOrigin(
    originX: number,
    originY: number,
    cameraWidth: number,
    cameraHeight: number,
    zoom: number
): { scrollX: number; scrollY: number } {
    const viewWidth = cameraWidth / zoom;
    const viewHeight = cameraHeight / zoom;
    return {
        scrollX: originX - cameraWidth / 2 + viewWidth / 2,
        scrollY: originY - cameraHeight / 2 + viewHeight / 2
    };
}

/**
 * Screen pixel (camera space) to world pixel.
 * Phaser camera scroll is the world point at the camera origin, not at the view centre.
 */
export function worldPoint(
    scrollX: number,
    scrollY: number,
    cameraWidth: number,
    cameraHeight: number,
    zoom: number,
    screenX: number,
    screenY: number
): { x: number; y: number } {
    return {
        x: scrollX + cameraWidth / 2 + (screenX - cameraWidth / 2) / zoom,
        y: scrollY + cameraHeight / 2 + (screenY - cameraHeight / 2) / zoom
    };
}

/** Scroll that keeps a world point under the same screen pixel after a zoom change. */
export function scrollToHoldPoint(
    worldX: number,
    worldY: number,
    screenX: number,
    screenY: number,
    cameraWidth: number,
    cameraHeight: number,
    zoom: number
): { scrollX: number; scrollY: number } {
    return {
        scrollX: worldX - cameraWidth / 2 - (screenX - cameraWidth / 2) / zoom,
        scrollY: worldY - cameraHeight / 2 - (screenY - cameraHeight / 2) / zoom
    };
}

/**
 * Clamp the scroll, then nudge it so the visible world's top-left sits on a whole world pixel.
 * At 4× the vertical scroll that does this is a half pixel, because 540 is not divisible by 8.
 */
export function alignCameraScroll(
    scrollX: number,
    scrollY: number,
    cameraWidth: number,
    cameraHeight: number,
    zoom: number,
    mapWidth: number,
    mapHeight: number
): { scrollX: number; scrollY: number } {
    const bounds = cameraBounds(cameraWidth, cameraHeight, zoom, mapWidth, mapHeight);
    const clampedX = clampScroll(scrollX, cameraWidth, zoom, bounds.x, bounds.width);
    const clampedY = clampScroll(scrollY, cameraHeight, zoom, bounds.y, bounds.height);
    const view = visibleWorld(clampedX, clampedY, cameraWidth, cameraHeight, zoom);
    const snapped = scrollForWorldOrigin(Math.round(view.x), Math.round(view.y), cameraWidth, cameraHeight, zoom);
    return {
        scrollX: clampScroll(snapped.scrollX, cameraWidth, zoom, bounds.x, bounds.width),
        scrollY: clampScroll(snapped.scrollY, cameraHeight, zoom, bounds.y, bounds.height)
    };
}
