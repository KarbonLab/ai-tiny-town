import { describe, expect, it } from 'vitest';
import {
    formatDuration,
    formatTime,
    MAX_REPRESENTABLE_TICK,
    SECONDS_PER_DAY,
    SECONDS_PER_MINUTE,
    SECONDS_PER_TICK,
    TICKS_PER_DAY,
    TICKS_PER_HOUR,
    TICKS_PER_MINUTE,
    timeAtTick
} from '../../src/simulation/SimulationClock';
import { World } from '../../src/simulation/World';

const START = { tick: 0, day: 1, hour: 8, minute: 0, second: 0, demo: false, mode: 'manual' as const, characters: [] as [] };

describe('World', () => {
    it('starts at Day 1, 08:00:00 with tick 0', () => {
        expect(new World().snapshot()).toEqual(START);
    });

    it('advances exactly 15 simulated seconds per step', () => {
        const world = new World();
        world.step();
        expect(world.snapshot()).toEqual({ ...START, tick: 1, second: SECONDS_PER_TICK });
    });

    it('advances exactly one simulated minute in four steps', () => {
        const world = new World();
        world.step();
        world.step();
        world.step();
        world.step();
        expect(TICKS_PER_MINUTE).toBe(4);
        expect(world.snapshot()).toEqual({ ...START, tick: TICKS_PER_MINUTE, minute: 1, second: 0 });
    });

    it('advances multiple ticks at once', () => {
        const world = new World();
        world.advance(45);
        expect(world.snapshot()).toEqual({ ...START, tick: 45, minute: 11, second: 15 });
    });

    it('treats advance(0) as a no-op', () => {
        const world = new World();
        world.advance(0);
        expect(world.snapshot().tick).toBe(0);
    });

    it('rolls over to the next hour', () => {
        const world = new World();
        world.advance(TICKS_PER_HOUR - 1);
        expect(world.snapshot()).toMatchObject({ day: 1, hour: 8, minute: 59, second: 45 });
        world.step();
        expect(world.snapshot()).toMatchObject({ tick: TICKS_PER_HOUR, day: 1, hour: 9, minute: 0, second: 0 });
    });

    it('rolls over at midnight to the next day', () => {
        const world = new World();
        const ticksUntilMidnight = 16 * TICKS_PER_HOUR;

        world.advance(ticksUntilMidnight - 1);
        expect(world.snapshot()).toMatchObject({ day: 1, hour: 23, minute: 59, second: 45 });

        world.step();
        expect(world.snapshot()).toEqual({
            tick: ticksUntilMidnight,
            day: 2,
            hour: 0,
            minute: 0,
            second: 0,
            demo: false,
            mode: 'manual',
            characters: []
        });
    });

    it('tracks multiple simulated days', () => {
        const world = new World();
        world.advance(TICKS_PER_DAY * 3);
        expect(world.snapshot()).toEqual({
            tick: TICKS_PER_DAY * 3,
            day: 4,
            hour: 8,
            minute: 0,
            second: 0,
            demo: false,
            mode: 'manual',
            characters: []
        });

        world.advance(TICKS_PER_DAY * 365 + 90 * TICKS_PER_MINUTE);
        expect(world.snapshot()).toMatchObject({ day: 369, hour: 9, minute: 30, second: 0 });
    });

    it('produces identical results for identical step sequences', () => {
        const run = () => {
            const world = new World();
            const history = [];
            for (const ticks of [1, 0, 59, 1000, 3, 1440, 7]) {
                world.advance(ticks);
                world.step();
                history.push(world.snapshot());
            }
            return history;
        };

        expect(run()).toEqual(run());
    });

    it('reaches the same state by stepping or by advancing in bulk', () => {
        const stepped = new World();
        for (let i = 0; i < 2000; i++) {
            stepped.step();
        }
        const advanced = new World();
        advanced.advance(2000);

        expect(stepped.snapshot()).toEqual(advanced.snapshot());
    });

    it('resets to the initial state', () => {
        const world = new World();
        world.advance(5000);
        world.reset();
        expect(world.snapshot()).toEqual(new World().snapshot());

        world.step();
        expect(world.snapshot()).toEqual({ ...START, tick: 1, second: SECONDS_PER_TICK });
    });

    it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '5' as unknown as number])(
        'rejects invalid tick count %s without changing state',
        (ticks) => {
            const world = new World();
            world.advance(10);
            expect(() => world.advance(ticks)).toThrow(RangeError);
            expect(world.snapshot().tick).toBe(10);
        }
    );

    it('rejects a tick whose simulated seconds would not fit in a safe integer', () => {
        const world = new World();
        world.advance(MAX_REPRESENTABLE_TICK);
        expect(world.snapshot().tick).toBe(MAX_REPRESENTABLE_TICK);
        expect(() => world.step()).toThrow(RangeError);
        expect(world.snapshot().tick).toBe(MAX_REPRESENTABLE_TICK);

        const fresh = new World();
        expect(() => fresh.advance(Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
        expect(fresh.snapshot().tick).toBe(0);
    });

    it('returns snapshots that cannot be mutated and do not change afterwards', () => {
        const world = new World();
        const snapshot = world.snapshot();

        expect(Object.isFrozen(snapshot)).toBe(true);
        expect(() => {
            (snapshot as { tick: number }).tick = 999;
        }).toThrow(TypeError);

        world.advance(100);
        expect(snapshot).toEqual(START);
        expect(Object.isFrozen(snapshot.characters)).toBe(true);
        expect(world.snapshot().tick).toBe(100);
    });

    it('returns a new snapshot object on each call', () => {
        const world = new World();
        expect(world.snapshot()).not.toBe(world.snapshot());
    });
});

describe('time helpers', () => {
    it('uses 15 simulated seconds per tick, dividing a minute and a day exactly', () => {
        expect(SECONDS_PER_TICK).toBe(15);
        expect(SECONDS_PER_MINUTE % SECONDS_PER_TICK).toBe(0);
        expect(SECONDS_PER_DAY % SECONDS_PER_TICK).toBe(0);
        expect(TICKS_PER_DAY).toBe(5760);
    });

    it('converts ticks to calendar time without storing partial seconds', () => {
        expect(timeAtTick(0)).toEqual({ day: 1, hour: 8, minute: 0, second: 0 });
        expect(timeAtTick(1)).toEqual({ day: 1, hour: 8, minute: 0, second: 15 });
        expect(timeAtTick(TICKS_PER_DAY - 1)).toEqual({ day: 2, hour: 7, minute: 59, second: 45 });
        expect(timeAtTick(TICKS_PER_DAY)).toEqual({ day: 2, hour: 8, minute: 0, second: 0 });
    });

    it('formats time as zero-padded HH:MM:SS and durations in minutes and seconds', () => {
        expect(formatTime({ hour: 8, minute: 0, second: 0 })).toBe('08:00:00');
        expect(formatTime({ hour: 0, minute: 5, second: 15 })).toBe('00:05:15');
        expect(formatTime({ hour: 23, minute: 59, second: 45 })).toBe('23:59:45');
        expect(formatDuration(0)).toBe('0 s');
        expect(formatDuration(15)).toBe('15 s');
        expect(formatDuration(300)).toBe('5 min');
        expect(formatDuration(2655)).toBe('44 min 15 s');
    });
});
