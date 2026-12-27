import {
    MINUTES_PER_DAY,
    MINUTES_PER_HOUR,
    SECONDS_PER_MINUTE,
    SECONDS_PER_TICK,
    secondOfDayAtTick,
    timeAtTick
} from './SimulationClock';

/**
 * Daily schedules are data. Resolving one is a pure function of that data and
 * a minute of day, or of a simulation tick. Nothing here moves a resident.
 * Travelling stays a movement state, and `CharacterState.activity` is left alone.
 *
 * Intervals are minutes from midnight, start-inclusive and end-exclusive.
 * An entry does not cross midnight. The day is the half-open range [0, 1440).
 */

export const SCHEDULE_ACTIVITY_TYPES = ['sleeping', 'home_routine', 'working', 'eating', 'socializing'] as const;

export type ScheduleActivityType = (typeof SCHEDULE_ACTIVITY_TYPES)[number];

export const SCHEDULE_ACTIVITY_LABELS: { readonly [Type in ScheduleActivityType]: string } = {
    sleeping: 'Sleeping',
    home_routine: 'Home routine',
    working: 'Working',
    eating: 'Eating',
    socializing: 'Socializing'
};

export interface ScheduleEntry {
    readonly id: string;
    readonly startMinute: number;
    readonly endMinute: number;
    readonly activity: ScheduleActivityType;
    readonly locationId: string;
    readonly description?: string;
}

export interface DailySchedule {
    readonly characterId: string;
    readonly entries: readonly ScheduleEntry[];
}

function entry(
    id: string,
    startHour: number,
    endHour: number,
    activity: ScheduleActivityType,
    locationId: string,
    description: string
): ScheduleEntry {
    return {
        id,
        startMinute: startHour * MINUTES_PER_HOUR,
        endMinute: endHour * MINUTES_PER_HOUR,
        activity,
        locationId,
        description
    };
}

function freezeSchedule(schedule: DailySchedule): DailySchedule {
    return Object.freeze({
        characterId: schedule.characterId,
        entries: Object.freeze(schedule.entries.map((item) => Object.freeze({ ...item })))
    });
}

/** Home routine uses the resident's home. Sleep is also at home. */
export const INITIAL_SCHEDULES: readonly DailySchedule[] = Object.freeze([
    freezeSchedule({
        characterId: 'farmer',
        entries: [
            entry('farmer-sleep-night', 0, 6, 'sleeping', 'home_farmer', 'Sleep'),
            entry('farmer-home-morning', 6, 7, 'home_routine', 'home_farmer', 'Morning routine'),
            entry('farmer-work-morning', 7, 12, 'working', 'farm', 'Work at the farm'),
            entry('farmer-eat', 12, 13, 'eating', 'inn', 'Lunch at the inn'),
            entry('farmer-work-afternoon', 13, 17, 'working', 'farm', 'Work at the farm'),
            entry('farmer-socialize', 17, 20, 'socializing', 'town_square', 'Evening in the town square'),
            entry('farmer-home-evening', 20, 22, 'home_routine', 'home_farmer', 'Evening routine'),
            entry('farmer-sleep-late', 22, 24, 'sleeping', 'home_farmer', 'Sleep')
        ]
    }),
    freezeSchedule({
        characterId: 'merchant',
        entries: [
            entry('merchant-sleep-night', 0, 7, 'sleeping', 'home_merchant', 'Sleep'),
            entry('merchant-home-morning', 7, 9, 'home_routine', 'home_merchant', 'Morning routine'),
            entry('merchant-work-morning', 9, 13, 'working', 'market', 'Work at the market'),
            entry('merchant-eat', 13, 14, 'eating', 'inn', 'Lunch at the inn'),
            entry('merchant-work-afternoon', 14, 18, 'working', 'market', 'Work at the market'),
            entry('merchant-socialize', 18, 21, 'socializing', 'fountain', 'Evening at the fountain'),
            entry('merchant-home-evening', 21, 23, 'home_routine', 'home_merchant', 'Evening routine'),
            entry('merchant-sleep-late', 23, 24, 'sleeping', 'home_merchant', 'Sleep')
        ]
    }),
    freezeSchedule({
        characterId: 'blacksmith',
        entries: [
            entry('blacksmith-sleep-night', 0, 6, 'sleeping', 'home_blacksmith', 'Sleep'),
            entry('blacksmith-home-morning', 6, 8, 'home_routine', 'home_blacksmith', 'Morning routine'),
            entry('blacksmith-work-morning', 8, 12, 'working', 'smithy', 'Work at the smithy'),
            entry('blacksmith-eat', 12, 13, 'eating', 'inn', 'Lunch at the inn'),
            entry('blacksmith-work-afternoon', 13, 18, 'working', 'smithy', 'Work at the smithy'),
            entry('blacksmith-socialize', 18, 21, 'socializing', 'inn', 'Evening at the inn'),
            entry('blacksmith-home-evening', 21, 22, 'home_routine', 'home_blacksmith', 'Evening routine'),
            entry('blacksmith-sleep-late', 22, 24, 'sleeping', 'home_blacksmith', 'Sleep')
        ]
    })
]);

export function scheduleFor(characterId: string): DailySchedule | undefined {
    return INITIAL_SCHEDULES.find((schedule) => schedule.characterId === characterId);
}

/** Minute of day containing a tick. The partial seconds inside that minute stay in the same entry. */
export function minuteOfDayAtTick(tick: number): number {
    const time = timeAtTick(tick);
    return time.hour * MINUTES_PER_HOUR + time.minute;
}

export function scheduledActivity(schedule: DailySchedule, minuteOfDay: number): ScheduleEntry {
    return entryAt(schedule, minuteOfDay);
}

export function scheduledActivityAtTick(schedule: DailySchedule, tick: number): ScheduleEntry {
    return scheduledActivity(schedule, minuteOfDayAtTick(tick));
}

export function nextScheduledActivity(schedule: DailySchedule, minuteOfDay: number): ScheduleEntry {
    const current = entryAt(schedule, minuteOfDay);
    const sorted = [...schedule.entries].sort((a, b) => a.startMinute - b.startMinute);
    const index = sorted.findIndex((item) => item === current);
    if (index < 0 || sorted.length === 0) {
        throw new Error(`Schedule ${schedule.characterId} lost the activity at minute ${minuteOfDay}.`);
    }
    return sorted[(index + 1) % sorted.length];
}

export function nextScheduledActivityAtTick(schedule: DailySchedule, tick: number): ScheduleEntry {
    return nextScheduledActivity(schedule, minuteOfDayAtTick(tick));
}

/** Minutes until the current entry's exclusive end. One means the next minute is the transition. */
export function minutesUntilTransition(schedule: DailySchedule, minuteOfDay: number): number {
    const current = entryAt(schedule, minuteOfDay);
    return current.endMinute - minuteOfDay;
}

export function minutesUntilTransitionAtTick(schedule: DailySchedule, tick: number): number {
    return minutesUntilTransition(schedule, minuteOfDayAtTick(tick));
}

/**
 * Ticks until the current entry's exclusive end.
 * Because every boundary is a whole number of ticks, this is exact.
 * One means the next tick is the transition.
 */
export function ticksUntilTransitionAtTick(schedule: DailySchedule, tick: number): number {
    const secondOfDay = secondOfDayAtTick(tick);
    const current = entryAt(schedule, Math.floor(secondOfDay / SECONDS_PER_MINUTE));
    const secondsLeft = current.endMinute * SECONDS_PER_MINUTE - secondOfDay;
    if (secondsLeft <= 0 || secondsLeft % SECONDS_PER_TICK !== 0) {
        throw new RangeError(
            `Schedule ${schedule.characterId} is ${String(secondsLeft)} seconds from its boundary at tick ${String(tick)}.`
        );
    }
    return secondsLeft / SECONDS_PER_TICK;
}

export function validateSchedule(schedule: DailySchedule): string[] {
    const problems: string[] = [];
    const label = typeof schedule.characterId === 'string' && schedule.characterId.trim() !== ''
        ? schedule.characterId
        : 'schedule';
    if (typeof schedule.characterId !== 'string' || schedule.characterId.trim() === '') {
        problems.push('Schedule character id is empty.');
    }
    if (!Array.isArray(schedule.entries) || schedule.entries.length === 0) {
        problems.push(`${label} has no entries.`);
        return problems;
    }

    const ids = new Map<string, number>();
    let intervalsUsable = true;
    for (const item of schedule.entries) {
        const entryLabel = typeof item.id === 'string' && item.id.trim() !== '' ? item.id : `${label} entry`;
        if (typeof item.id !== 'string' || item.id.trim() === '') {
            problems.push(`${label} has an entry with no id.`);
        } else {
            ids.set(item.id, (ids.get(item.id) ?? 0) + 1);
        }
        if (!(SCHEDULE_ACTIVITY_TYPES as readonly string[]).includes(item.activity)) {
            problems.push(`${entryLabel} has activity "${String(item.activity)}".`);
        }
        if (typeof item.locationId !== 'string' || item.locationId.trim() === '') {
            problems.push(`${entryLabel} has no destination.`);
        }
        const startUsable = Number.isSafeInteger(item.startMinute) && item.startMinute >= 0 && item.startMinute < MINUTES_PER_DAY;
        const endInRange = Number.isSafeInteger(item.endMinute) && item.endMinute > 0 && item.endMinute <= MINUTES_PER_DAY;
        if (!startUsable) {
            problems.push(`${entryLabel} starts at minute ${String(item.startMinute)}.`);
            intervalsUsable = false;
        }
        if (!endInRange) {
            problems.push(`${entryLabel} ends at minute ${String(item.endMinute)}.`);
            intervalsUsable = false;
        } else if (startUsable && item.endMinute <= item.startMinute) {
            problems.push(`${entryLabel} ends at minute ${item.endMinute}, at or before its start ${item.startMinute}.`);
            intervalsUsable = false;
        }
        if (item.description !== undefined && (typeof item.description !== 'string' || item.description.trim() === '')) {
            problems.push(`${entryLabel} has an empty description.`);
        }
    }
    for (const [id, count] of ids) {
        if (count > 1) {
            problems.push(`${id} is used ${count} times.`);
        }
    }
    if (!intervalsUsable) {
        return problems;
    }

    const ordered = [...schedule.entries].sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute);
    if (ordered[0].startMinute !== 0) {
        problems.push(`${label} starts at minute ${ordered[0].startMinute} instead of 0.`);
    }
    for (let index = 1; index < ordered.length; index += 1) {
        const previous = ordered[index - 1];
        const current = ordered[index];
        if (current.startMinute < previous.endMinute) {
            problems.push(`${current.id} overlaps ${previous.id}.`);
        } else if (current.startMinute > previous.endMinute) {
            problems.push(`${label} has a gap from minute ${previous.endMinute} to ${current.startMinute}.`);
        }
    }
    const last = ordered[ordered.length - 1];
    if (last.endMinute !== MINUTES_PER_DAY) {
        problems.push(`${label} ends at minute ${last.endMinute} instead of ${MINUTES_PER_DAY}.`);
    }
    return problems;
}

export function validateScheduleDestinations(schedule: DailySchedule, locationIds: readonly string[]): string[] {
    const known = new Set(locationIds);
    const problems: string[] = [];
    for (const item of schedule.entries) {
        if (typeof item.locationId !== 'string' || item.locationId.trim() === '') {
            continue;
        }
        if (!known.has(item.locationId)) {
            const entryLabel = typeof item.id === 'string' && item.id.trim() !== '' ? item.id : schedule.characterId;
            problems.push(`${entryLabel} destination ${item.locationId} is missing.`);
        }
    }
    return problems;
}

function entryAt(schedule: DailySchedule, minuteOfDay: number): ScheduleEntry {
    if (!Number.isSafeInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= MINUTES_PER_DAY) {
        throw new RangeError(
            `Minute of day must be an integer from 0 through ${MINUTES_PER_DAY - 1}, received ${String(minuteOfDay)}.`
        );
    }
    const matches = schedule.entries.filter(
        (item) => item.startMinute <= minuteOfDay && minuteOfDay < item.endMinute
    );
    if (matches.length !== 1) {
        throw new Error(`Schedule ${schedule.characterId} matches ${matches.length} activities at minute ${minuteOfDay}.`);
    }
    return matches[0];
}
