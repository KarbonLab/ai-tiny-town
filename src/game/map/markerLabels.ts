/** Debug-label size in logical pixels. Counter-scaled so camera zoom does not change it. */
export const MARKER_LABEL_FONT_SIZE = 13;

const CIRCLE_RADIUS = 5;
const LABEL_GAP = 4;
const BOX_PAD = 2;
const MAP_INSET = 2;

const CATEGORY_COLORS: Record<string, number> = {
    residential: 0x3b82f6,
    workplace: 0xf97316,
    social: 0xa855f7,
    spawn: 0x22c55e
};

export function markerCategoryColor(category: string): number {
    return CATEGORY_COLORS[category] ?? 0xffe08a;
}

/** Location id only. The category is shown by the circle color. */
export function markerDebugLabel(marker: { locationId: string; name: string }): string {
    const locationId = marker.locationId.trim();
    return locationId !== '' ? locationId : marker.name;
}

export interface MarkerLabelInput {
    id: string;
    x: number;
    y: number;
    category: string;
    width: number;
    height: number;
}

export interface MarkerLabelPlacement {
    id: string;
    /** Screen-pixel offset from the marker point to the label anchor. */
    offsetX: number;
    offsetY: number;
    /** 1 pins the bottom of the label to the anchor. 0 pins the top. */
    originY: 0 | 1;
}

interface WorkingLabel extends MarkerLabelInput {
    below: boolean;
    originY: 0 | 1;
    screenX: number;
    screenY: number;
}

interface ScreenBox {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

function screenBox(label: WorkingLabel): ScreenBox {
    const top = label.originY === 1 ? label.screenY - label.height : label.screenY;
    return {
        left: label.screenX - label.width / 2,
        right: label.screenX + label.width / 2,
        top,
        bottom: top + label.height
    };
}

function overlapAmount(a: WorkingLabel, b: WorkingLabel): { x: number; y: number } | undefined {
    const boxA = screenBox(a);
    const boxB = screenBox(b);
    const x = Math.min(boxA.right, boxB.right) - Math.max(boxA.left, boxB.left);
    const y = Math.min(boxA.bottom, boxB.bottom) - Math.max(boxA.top, boxB.top);
    if (x > 0 && y > 0) {
        return { x, y };
    }
    return undefined;
}

function separateY(a: WorkingLabel, b: WorkingLabel, push: number): void {
    if (a.below !== b.below) {
        const spawn = a.below ? a : b;
        const other = a.below ? b : a;
        spawn.screenY += push;
        other.screenY -= push;
        return;
    }
    if (a.below) {
        const lower = a.screenY > b.screenY || (a.screenY === b.screenY && a.x > b.x) ? a : b;
        lower.screenY += push;
        return;
    }
    const higher = a.screenY < b.screenY || (a.screenY === b.screenY && a.x <= b.x) ? a : b;
    higher.screenY -= push;
}

function separateX(a: WorkingLabel, b: WorkingLabel, push: number): void {
    const half = push / 2;
    if (a.screenX <= b.screenX) {
        a.screenX -= half;
        b.screenX += half;
        return;
    }
    b.screenX -= half;
    a.screenX += half;
}

function clampHorizontally(label: WorkingLabel, mapWidth: number, zoom: number): boolean {
    const box = screenBox(label);
    const minLeft = MAP_INSET;
    const maxRight = mapWidth * zoom - MAP_INSET;
    let dx = 0;
    if (box.right - box.left > maxRight - minLeft) {
        dx = minLeft - box.left;
    } else if (box.left < minLeft) {
        dx = minLeft - box.left;
    } else if (box.right > maxRight) {
        dx = maxRight - box.right;
    }
    if (dx === 0) {
        return false;
    }
    label.screenX += dx;
    return true;
}

/**
 * Places label anchors in screen pixels so chips stay near their circles
 * without covering one another. Marker coordinates are not changed.
 */
export function placeMarkerLabels(
    markers: readonly MarkerLabelInput[],
    zoom: number,
    mapWidth: number
): MarkerLabelPlacement[] {
    const gap = CIRCLE_RADIUS + LABEL_GAP;
    const labels: WorkingLabel[] = markers.map((marker) => {
        const below = marker.category === 'spawn';
        return {
            ...marker,
            below,
            originY: below ? 0 : 1,
            screenX: marker.x * zoom,
            screenY: (below ? marker.y * zoom + gap : marker.y * zoom - gap)
        };
    });

    for (let pass = 0; pass < 24; pass += 1) {
        let moved = false;
        for (const label of labels) {
            if (clampHorizontally(label, mapWidth, zoom)) {
                moved = true;
            }
        }
        for (let i = 0; i < labels.length; i += 1) {
            for (let j = i + 1; j < labels.length; j += 1) {
                const hit = overlapAmount(labels[i], labels[j]);
                if (!hit) {
                    continue;
                }
                const push = Math.min(hit.x, hit.y) + BOX_PAD;
                if (hit.y + BOX_PAD < hit.x) {
                    separateY(labels[i], labels[j], push);
                } else {
                    separateX(labels[i], labels[j], push);
                }
                moved = true;
            }
        }
        if (!moved) {
            break;
        }
    }

    return labels.map((label) => ({
        id: label.id,
        offsetX: label.screenX - label.x * zoom,
        offsetY: label.screenY - label.y * zoom,
        originY: label.originY
    }));
}
