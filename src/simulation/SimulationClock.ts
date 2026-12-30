export const SECONDS_PER_TICK = 15;
export const SECONDS_PER_MINUTE = 60;
export const MINUTES_PER_HOUR = 60;
export const HOURS_PER_DAY = 24;
export const MINUTES_PER_DAY = MINUTES_PER_HOUR * HOURS_PER_DAY;
export const SECONDS_PER_HOUR = SECONDS_PER_MINUTE * MINUTES_PER_HOUR;
export const SECONDS_PER_DAY = SECONDS_PER_HOUR * HOURS_PER_DAY;

/**
 * The simulated seconds represented by one tick must land on every minute and
 * every midnight. A scale that fails this cannot keep schedule boundaries on ticks.
 */
function assertDivisible(span: number, label: string): void {
    if (!Number.isInteger(SECONDS_PER_TICK) || SECONDS_PER_TICK <= 0 || span % SECONDS_PER_TICK !== 0) {
        throw new Error(`${label} (${span}) is not an exact multiple of ${SECONDS_PER_TICK} simulated seconds per tick.`);
    }
}

assertDivisible(SECONDS_PER_MINUTE, 'A minute');
assertDivisible(SECONDS_PER_DAY, 'A day');

export const TICKS_PER_MINUTE = SECONDS_PER_MINUTE / SECONDS_PER_TICK;
export const TICKS_PER_HOUR = SECONDS_PER_HOUR / SECONDS_PER_TICK;
export const TICKS_PER_DAY = SECONDS_PER_DAY / SECONDS_PER_TICK;

export const START_DAY = 1;
export const START_MINUTE_OF_DAY = 8 * MINUTES_PER_HOUR;
export const START_SECOND_OF_DAY = START_MINUTE_OF_DAY * SECONDS_PER_MINUTE;

/** Largest tick whose elapsed simulated second is still an exact safe integer. */
export const MAX_REPRESENTABLE_TICK = Math.floor((Number.MAX_SAFE_INTEGER - START_SECOND_OF_DAY) / SECONDS_PER_TICK);

export interface SimulationTime {
    readonly day: number;
    readonly hour: number;
    readonly minute: number;
    readonly second: number;
}

/**
 * Elapsed simulated seconds at a tick, counting from midnight before Day 1.
 * Tick 0 is Day 1, 08:00:00. The result is an integer; seconds are not accumulated.
 */
export function elapsedSecondsAtTick(tick: number): number {
    if (!Number.isSafeInteger(tick) || tick < 0) {
        throw new RangeError(`Tick count must be a non-negative integer, received ${String(tick)}.`);
    }
    if (tick > MAX_REPRESENTABLE_TICK) {
        throw new RangeError('Tick count would exceed the maximum safe integer.');
    }
    return START_SECOND_OF_DAY + tick * SECONDS_PER_TICK;
}

/** Simulated second within the current day, in `0 .. SECONDS_PER_DAY - SECONDS_PER_TICK`. */
export function secondOfDayAtTick(tick: number): number {
    return elapsedSecondsAtTick(tick) % SECONDS_PER_DAY;
}

/** Derives calendar time from a tick. Day, hour, minute, and second are not stored. */
export function timeAtTick(tick: number): SimulationTime {
    const secondOfDay = secondOfDayAtTick(tick);
    return {
        day: START_DAY + Math.floor(elapsedSecondsAtTick(tick) / SECONDS_PER_DAY),
        hour: Math.floor(secondOfDay / SECONDS_PER_HOUR),
        minute: Math.floor((secondOfDay % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE),
        second: secondOfDay % SECONDS_PER_MINUTE
    };
}

/** Formats a time as `HH:MM:SS`. */
export function formatTime(time: Pick<SimulationTime, 'hour' | 'minute' | 'second'>): string {
    return `${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`;
}

/** Formats a non-negative duration of whole simulated seconds. */
export function formatDuration(totalSeconds: number): string {
    if (!Number.isSafeInteger(totalSeconds) || totalSeconds < 0) {
        throw new RangeError(`Duration must be a non-negative integer number of seconds, received ${String(totalSeconds)}.`);
    }
    const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
    const seconds = totalSeconds % SECONDS_PER_MINUTE;
    if (minutes === 0) {
        return `${seconds} s`;
    }
    if (seconds === 0) {
        return `${minutes} min`;
    }
    return `${minutes} min ${seconds} s`;
}

function pad(value: number): string {
    return String(value).padStart(2, '0');
}

export class SimulationClock {
    private currentTick: number;

    constructor(initialTick = 0) {
        elapsedSecondsAtTick(initialTick);
        this.currentTick = initialTick;
    }

    get tick(): number {
        return this.currentTick;
    }

    get time(): SimulationTime {
        return timeAtTick(this.currentTick);
    }

    step(): void {
        this.advance(1);
    }

    /** Advances by a non-negative integer number of ticks. Throws `RangeError` otherwise. */
    advance(ticks: number): void {
        if (!Number.isSafeInteger(ticks) || ticks < 0) {
            throw new RangeError(`Tick count must be a non-negative integer, received ${String(ticks)}.`);
        }
        // Reject the whole step before changing the tick, including a result whose seconds would not fit.
        elapsedSecondsAtTick(this.currentTick + ticks);
        this.currentTick += ticks;
    }

    reset(): void {
        this.currentTick = 0;
    }
}
