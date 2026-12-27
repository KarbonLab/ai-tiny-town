import { describe, expect, it } from 'vitest';
import { advanceMovement, type Mover } from '../../src/simulation/navigation/movement';
import { MOVEMENT_SPEED } from '../../src/simulation/navigation/pathfinding';
import { buildWalkMap } from '../../src/simulation/navigation/walkability';
import { SECONDS_PER_TICK } from '../../src/simulation/SimulationClock';
import {
    estimateRouteTravel,
    reachesBeforeTransition,
    remainingRouteDistance,
    travelTicksForDistance
} from '../../src/simulation/travelEstimate';

const open = buildWalkMap({
    width: 8,
    height: 8,
    tileWidth: 16,
    tileHeight: 16,
    water: Array.from({ length: 64 }, () => 0),
    collision: []
});

function walker(x: number, y: number, path: { x: number; y: number }[]): Mover {
    return {
        x,
        y,
        facing: 'right',
        activity: 'walking',
        movement: 'walking',
        speed: MOVEMENT_SPEED,
        path,
        waypointIndex: 0,
        arrived: false
    };
}

describe('travel estimates', () => {
    it('counts a partial last step as a tick and converts ticks to simulated seconds', () => {
        expect(travelTicksForDistance(0, MOVEMENT_SPEED)).toBe(0);
        expect(travelTicksForDistance(8, 4)).toBe(2);
        expect(travelTicksForDistance(10, 4)).toBe(3);
        const estimate = estimateRouteTravel(0, 0, [{ x: 10, y: 0 }], 0, 4);
        expect(estimate).toEqual({ distance: 10, ticks: 3, seconds: 3 * SECONDS_PER_TICK });
    });

    it('skips waypoints that are already behind the resident', () => {
        const path = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 6 }];
        expect(remainingRouteDistance(8, 0, path, 2)).toBe(6);
        expect(remainingRouteDistance(8, 6, path, 3)).toBe(0);
    });

    it('matches the number of advanceMovement steps on a bent route', () => {
        const path = [
            { x: 40, y: 8 },
            { x: 40, y: 24 },
            { x: 56, y: 24 }
        ];
        const estimate = estimateRouteTravel(8, 8, path, 0, MOVEMENT_SPEED);
        const mover = walker(8, 8, path);
        let ticks = 0;
        while (!mover.arrived && ticks < 200) {
            advanceMovement(mover, open, []);
            ticks += 1;
        }
        expect(mover.arrived).toBe(true);
        expect(mover.x).toBe(56);
        expect(mover.y).toBe(24);
        expect(ticks).toBe(estimate.ticks);
        expect(estimate.seconds).toBe(estimate.ticks * SECONDS_PER_TICK);
        expect(estimate.distance).toBe(32 + 16 + 16);
    });

    it('matches advanceMovement when the last step is shorter than the speed', () => {
        const path = [{ x: 18, y: 8 }];
        const estimate = estimateRouteTravel(8, 8, path, 0, MOVEMENT_SPEED);
        expect(estimate.ticks).toBe(3);
        const mover = walker(8, 8, path);
        advanceMovement(mover, open, []);
        advanceMovement(mover, open, []);
        expect(mover.arrived).toBe(false);
        advanceMovement(mover, open, []);
        expect(mover.arrived).toBe(true);
        expect(estimate.seconds).toBe(3 * SECONDS_PER_TICK);
    });

    it('expects arrival only when the remaining ticks are strictly fewer than the ticks until the boundary', () => {
        expect(reachesBeforeTransition(3, 4, false, null)).toBe(true);
        expect(reachesBeforeTransition(3, 3, false, null)).toBe(false);
        expect(reachesBeforeTransition(20, 20, false, null)).toBe(false);
        expect(reachesBeforeTransition(20, 21, false, null)).toBe(true);
        expect(reachesBeforeTransition(0, 1, true, null)).toBe(true);
        expect(reachesBeforeTransition(0, 40, false, 'Destination is unreachable.')).toBe(false);
    });

    it('rejects a non-positive speed when there is still distance to cover', () => {
        expect(() => travelTicksForDistance(4, 0)).toThrow(RangeError);
    });
});
