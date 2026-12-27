import type { FacingDirection } from '../characters';
import type { PixelRect } from './footprints';
import { segmentClear, type WorldPoint } from './pathfinding';
import type { WalkMap } from './walkability';

export interface Mover {
    x: number;
    y: number;
    facing: FacingDirection;
    activity: string;
    movement: 'idle' | 'walking' | 'waiting';
    speed: number;
    path: WorldPoint[];
    waypointIndex: number;
    arrived: boolean;
}

/** Moves one resident along the current path for a single tick, stopping exactly on each waypoint. */
export function advanceMovement(mover: Mover, map: WalkMap, collision: readonly PixelRect[]): void {
    let budget = mover.speed;
    while (budget > 0 && mover.waypointIndex < mover.path.length) {
        const target = mover.path[mover.waypointIndex];
        const dx = target.x - mover.x;
        const dy = target.y - mover.y;
        const distance = Math.hypot(dx, dy);
        if (distance === 0) {
            mover.waypointIndex += 1;
            continue;
        }
        const step = Math.min(budget, distance);
        const next = {
            x: step === distance ? target.x : mover.x + (dx / distance) * step,
            y: step === distance ? target.y : mover.y + (dy / distance) * step
        };
        if (!segmentClear(map, collision, mover, next)) {
            mover.movement = 'idle';
            mover.activity = 'idle';
            mover.path = mover.path.slice(0, mover.waypointIndex);
            return;
        }
        mover.facing = facingFor(dx, dy, mover.facing);
        mover.x = next.x;
        mover.y = next.y;
        mover.movement = 'walking';
        mover.activity = 'walking';
        if (step === distance) {
            mover.waypointIndex += 1;
        }
        budget -= step;
    }
    if (mover.waypointIndex >= mover.path.length) {
        mover.arrived = true;
        mover.activity = 'idle';
        mover.movement = 'idle';
    }
}

/** Cardinal facing from a movement delta. A zero delta keeps the current facing. */
export function facingFor(dx: number, dy: number, current: FacingDirection): FacingDirection {
    if (dx === 0 && dy === 0) {
        return current;
    }
    if (Math.abs(dx) >= Math.abs(dy)) {
        return dx > 0 ? 'right' : 'left';
    }
    return dy > 0 ? 'down' : 'up';
}
