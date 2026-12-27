import type { WorldPoint } from './navigation/pathfinding';
import { SECONDS_PER_TICK } from './SimulationClock';

/**
 * Read-only travel estimate. Movement still advances `speed` pixels per tick in
 * `advanceMovement`. Simulated duration is that tick count times the fixed
 * seconds per tick. Nothing here changes a route, the speed, or the clock.
 */
export interface TravelEstimate {
    readonly distance: number;
    readonly ticks: number;
    readonly seconds: number;
}

/** Pixels still to walk, including the partial segment to the current waypoint. */
export function remainingRouteDistance(
    x: number,
    y: number,
    path: readonly WorldPoint[],
    waypointIndex: number
): number {
    let cursorX = x;
    let cursorY = y;
    let distance = 0;
    const start = Math.max(0, waypointIndex);
    for (let index = start; index < path.length; index += 1) {
        const target = path[index];
        distance += Math.hypot(target.x - cursorX, target.y - cursorY);
        cursorX = target.x;
        cursorY = target.y;
    }
    return distance;
}

/**
 * Ticks `advanceMovement` needs to cover `distance` at `speed` pixels per tick.
 * A partial last step still costs a tick. Zero distance costs none.
 */
export function travelTicksForDistance(distance: number, speed: number): number {
    if (!(distance > 0)) {
        return 0;
    }
    if (!(speed > 0) || !Number.isFinite(speed)) {
        throw new RangeError(`Travel speed must be positive, received ${String(speed)}.`);
    }
    return Math.ceil(distance / speed);
}

export function estimateRouteTravel(
    x: number,
    y: number,
    path: readonly WorldPoint[],
    waypointIndex: number,
    speed: number
): TravelEstimate {
    const distance = remainingRouteDistance(x, y, path, waypointIndex);
    const ticks = travelTicksForDistance(distance, speed);
    return { distance, ticks, seconds: ticks * SECONDS_PER_TICK };
}

/**
 * The clock advances before movement on a tick, and a schedule boundary retargets
 * before that movement. The resident arrives in time only when the remaining
 * travel ticks are strictly fewer than the ticks left in the current entry.
 * Equality misses: the transition happens before the last step.
 * An existing fault, or no route while still away, does not arrive in time.
 * Already standing there does.
 */
export function reachesBeforeTransition(
    travelTicks: number,
    ticksUntilTransition: number,
    arrived: boolean,
    fault: string | null
): boolean {
    if (fault !== null) {
        return false;
    }
    if (arrived && travelTicks === 0) {
        return true;
    }
    return travelTicks < ticksUntilTransition;
}
