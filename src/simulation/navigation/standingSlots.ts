import { ENCOUNTER_ENTER_RADIUS } from '../encounters';
import type { PixelRect } from './footprints';
import { bodyFits, findPath, type WorldPoint } from './pathfinding';
import type { WalkMap } from './walkability';

/** Preferred gap between neighbouring stand points, in world pixels. */
export const PREFERRED_SLOT_SEPARATION = 24;

/** Slot pairs at one location must stay inside the encounter entry radius. */
export const SLOT_PAIR_LIMIT = ENCOUNTER_ENTER_RADIUS;

export interface StandingSlot {
    readonly index: number;
    readonly x: number;
    readonly y: number;
}

const CANDIDATE_OFFSETS: readonly WorldPoint[] = buildCandidateOffsets();

/**
 * Deterministic stand points around one authored marker.
 * Slot 0 is always the marker. Later slots prefer about 24 px of separation,
 * keep every pair within the encounter entry radius, and must be reachable
 * from the marker with the resident body.
 */
export function generateStandingSlots(
    marker: WorldPoint,
    walk: WalkMap,
    collision: readonly PixelRect[],
    slotCount: number
): StandingSlot[] {
    const slots: StandingSlot[] = [{ index: 0, x: marker.x, y: marker.y }];
    const wanted = Math.max(1, slotCount);
    while (slots.length < wanted) {
        const next = pickNextSlot(marker, walk, collision, slots);
        if (!next) {
            break;
        }
        slots.push({ index: slots.length, x: next.x, y: next.y });
    }
    return slots;
}

export function slotDistance(left: WorldPoint, right: WorldPoint): number {
    return Math.hypot(left.x - right.x, left.y - right.y);
}

function pickNextSlot(
    marker: WorldPoint,
    walk: WalkMap,
    collision: readonly PixelRect[],
    chosen: readonly StandingSlot[]
): WorldPoint | null {
    let best: WorldPoint | null = null;
    let bestSeparation = -1;
    let bestPreference = Number.POSITIVE_INFINITY;
    for (const offset of CANDIDATE_OFFSETS) {
        const candidate = { x: marker.x + offset.x, y: marker.y + offset.y };
        if (!candidateFits(marker, candidate, walk, collision, chosen)) {
            continue;
        }
        const separation = Math.min(...chosen.map((slot) => slotDistance(candidate, slot)));
        const preference = Math.abs(separation - PREFERRED_SLOT_SEPARATION);
        if (
            best === null
            || preference < bestPreference
            || (preference === bestPreference && separation > bestSeparation)
        ) {
            best = candidate;
            bestSeparation = separation;
            bestPreference = preference;
        }
    }
    return best;
}

function candidateFits(
    marker: WorldPoint,
    candidate: WorldPoint,
    walk: WalkMap,
    collision: readonly PixelRect[],
    chosen: readonly StandingSlot[]
): boolean {
    if (chosen.some((slot) => slot.x === candidate.x && slot.y === candidate.y)) {
        return false;
    }
    if (!bodyFits(walk, collision, candidate.x, candidate.y)) {
        return false;
    }
    if (chosen.some((slot) => slotDistance(candidate, slot) > SLOT_PAIR_LIMIT)) {
        return false;
    }
    const path = findPath(walk, collision, marker, candidate);
    return path.ok;
}

function buildCandidateOffsets(): WorldPoint[] {
    const offsets: WorldPoint[] = [];
    const seen = new Set<string>();
    const push = (x: number, y: number) => {
        if (x === 0 && y === 0) {
            return;
        }
        const key = `${x},${y}`;
        if (seen.has(key)) {
            return;
        }
        if (Math.hypot(x, y) > SLOT_PAIR_LIMIT) {
            return;
        }
        seen.add(key);
        offsets.push({ x, y });
    };

    for (const radius of [24, 20, 16, 28, 32, 12, 8]) {
        push(-radius, 0);
        push(radius, 0);
        push(0, radius);
        push(0, -radius);
    }
    for (let dy = -SLOT_PAIR_LIMIT; dy <= SLOT_PAIR_LIMIT; dy += 4) {
        for (let dx = -SLOT_PAIR_LIMIT; dx <= SLOT_PAIR_LIMIT; dx += 4) {
            push(dx, dy);
        }
    }
    return offsets;
}
