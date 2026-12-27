import { describe, expect, it } from 'vitest';
import { INITIAL_CHARACTERS } from '../../src/simulation/characters';
import { REQUIRED_LOCATION_IDS } from '../../src/simulation/navigation/locations';
import {
    MINUTES_PER_DAY,
    MINUTES_PER_HOUR,
    SECONDS_PER_DAY,
    SECONDS_PER_MINUTE,
    SECONDS_PER_TICK,
    START_SECOND_OF_DAY,
    TICKS_PER_MINUTE,
    timeAtTick
} from '../../src/simulation/SimulationClock';
import {
    INITIAL_SCHEDULES,
    SCHEDULE_ACTIVITY_LABELS,
    SCHEDULE_ACTIVITY_TYPES,
    minutesUntilTransition,
    minutesUntilTransitionAtTick,
    minuteOfDayAtTick,
    ticksUntilTransitionAtTick,
    nextScheduledActivity,
    nextScheduledActivityAtTick,
    scheduledActivity,
    scheduledActivityAtTick,
    scheduleFor,
    validateSchedule,
    validateScheduleDestinations,
    type DailySchedule,
    type ScheduleActivityType,
    type ScheduleEntry
} from '../../src/simulation/schedules';

interface ExpectedEntry {
    id: string;
    startHour: number;
    endHour: number;
    activity: ScheduleActivityType;
    locationId: string;
    description: string;
}

const RESIDENT_DAYS: Record<string, readonly ExpectedEntry[]> = {
    farmer: [
        { id: 'farmer-sleep-night', startHour: 0, endHour: 6, activity: 'sleeping', locationId: 'home_farmer', description: 'Sleep' },
        { id: 'farmer-home-morning', startHour: 6, endHour: 7, activity: 'home_routine', locationId: 'home_farmer', description: 'Morning routine' },
        { id: 'farmer-work-morning', startHour: 7, endHour: 12, activity: 'working', locationId: 'farm', description: 'Work at the farm' },
        { id: 'farmer-eat', startHour: 12, endHour: 13, activity: 'eating', locationId: 'inn', description: 'Lunch at the inn' },
        { id: 'farmer-work-afternoon', startHour: 13, endHour: 17, activity: 'working', locationId: 'farm', description: 'Work at the farm' },
        { id: 'farmer-socialize', startHour: 17, endHour: 20, activity: 'socializing', locationId: 'town_square', description: 'Evening in the town square' },
        { id: 'farmer-home-evening', startHour: 20, endHour: 22, activity: 'home_routine', locationId: 'home_farmer', description: 'Evening routine' },
        { id: 'farmer-sleep-late', startHour: 22, endHour: 24, activity: 'sleeping', locationId: 'home_farmer', description: 'Sleep' }
    ],
    merchant: [
        { id: 'merchant-sleep-night', startHour: 0, endHour: 7, activity: 'sleeping', locationId: 'home_merchant', description: 'Sleep' },
        { id: 'merchant-home-morning', startHour: 7, endHour: 9, activity: 'home_routine', locationId: 'home_merchant', description: 'Morning routine' },
        { id: 'merchant-work-morning', startHour: 9, endHour: 13, activity: 'working', locationId: 'market', description: 'Work at the market' },
        { id: 'merchant-eat', startHour: 13, endHour: 14, activity: 'eating', locationId: 'inn', description: 'Lunch at the inn' },
        { id: 'merchant-work-afternoon', startHour: 14, endHour: 18, activity: 'working', locationId: 'market', description: 'Work at the market' },
        { id: 'merchant-socialize', startHour: 18, endHour: 21, activity: 'socializing', locationId: 'fountain', description: 'Evening at the fountain' },
        { id: 'merchant-home-evening', startHour: 21, endHour: 23, activity: 'home_routine', locationId: 'home_merchant', description: 'Evening routine' },
        { id: 'merchant-sleep-late', startHour: 23, endHour: 24, activity: 'sleeping', locationId: 'home_merchant', description: 'Sleep' }
    ],
    blacksmith: [
        { id: 'blacksmith-sleep-night', startHour: 0, endHour: 6, activity: 'sleeping', locationId: 'home_blacksmith', description: 'Sleep' },
        { id: 'blacksmith-home-morning', startHour: 6, endHour: 8, activity: 'home_routine', locationId: 'home_blacksmith', description: 'Morning routine' },
        { id: 'blacksmith-work-morning', startHour: 8, endHour: 12, activity: 'working', locationId: 'smithy', description: 'Work at the smithy' },
        { id: 'blacksmith-eat', startHour: 12, endHour: 13, activity: 'eating', locationId: 'inn', description: 'Lunch at the inn' },
        { id: 'blacksmith-work-afternoon', startHour: 13, endHour: 18, activity: 'working', locationId: 'smithy', description: 'Work at the smithy' },
        { id: 'blacksmith-socialize', startHour: 18, endHour: 21, activity: 'socializing', locationId: 'inn', description: 'Evening at the inn' },
        { id: 'blacksmith-home-evening', startHour: 21, endHour: 22, activity: 'home_routine', locationId: 'home_blacksmith', description: 'Evening routine' },
        { id: 'blacksmith-sleep-late', startHour: 22, endHour: 24, activity: 'sleeping', locationId: 'home_blacksmith', description: 'Sleep' }
    ]
};

function minute(hour: number, mins = 0): number {
    return hour * MINUTES_PER_HOUR + mins;
}

/** Tick 0 is Day 1, 08:00:00. The requested time must fall on a tick. */
function tickAt(day: number, hour: number, mins = 0, seconds = 0): number {
    const absolute = (day - 1) * SECONDS_PER_DAY + (hour * SECONDS_PER_MINUTE + mins) * SECONDS_PER_MINUTE + seconds;
    const delta = absolute - START_SECOND_OF_DAY;
    if (delta % SECONDS_PER_TICK !== 0) {
        throw new Error(`${day} ${hour}:${mins}:${seconds} is not on a tick.`);
    }
    return delta / SECONDS_PER_TICK;
}

function copySchedule(schedule: DailySchedule): DailySchedule {
    return {
        characterId: schedule.characterId,
        entries: schedule.entries.map((item) => ({ ...item }))
    };
}

function edited(characterId: string, mutate: (entries: ScheduleEntry[]) => void): DailySchedule {
    const schedule = copySchedule(scheduleFor(characterId)!);
    mutate(schedule.entries as ScheduleEntry[]);
    return schedule;
}

describe('resident schedules', () => {
    it('defines one frozen day for each initial resident', () => {
        expect(INITIAL_SCHEDULES.map((schedule) => schedule.characterId)).toEqual(
            INITIAL_CHARACTERS.map((character) => character.id)
        );
        expect(Object.keys(RESIDENT_DAYS)).toEqual(INITIAL_CHARACTERS.map((character) => character.id));
    });

    it.each(INITIAL_CHARACTERS.map((character) => [character.name, character.id] as const))(
        'covers %s (%s) for 24 hours without gaps',
        (name, characterId) => {
            expect(INITIAL_CHARACTERS.find((character) => character.id === characterId)?.name).toBe(name);
            const schedule = scheduleFor(characterId);
            const expected = RESIDENT_DAYS[characterId];
            expect(schedule).toBeDefined();
            expect(validateSchedule(schedule!)).toEqual([]);
            expect(validateScheduleDestinations(schedule!, REQUIRED_LOCATION_IDS)).toEqual([]);
            expect(schedule!.entries.map((item) => ({
                id: item.id,
                startHour: item.startMinute / MINUTES_PER_HOUR,
                endHour: item.endMinute / MINUTES_PER_HOUR,
                activity: item.activity,
                locationId: item.locationId,
                description: item.description
            }))).toEqual(expected);

            const covered = schedule!.entries.reduce((sum, item) => sum + (item.endMinute - item.startMinute), 0);
            expect(covered).toBe(MINUTES_PER_DAY);
        }
    );

    it('keeps sleep and home routine at home, and work at the workplace', () => {
        for (const character of INITIAL_CHARACTERS) {
            const schedule = scheduleFor(character.id)!;
            for (const item of schedule.entries) {
                if (item.activity === 'sleeping' || item.activity === 'home_routine') {
                    expect(item.locationId).toBe(character.homeId);
                }
                if (item.activity === 'working') {
                    expect(item.locationId).toBe(character.workplaceId);
                }
                expect(SCHEDULE_ACTIVITY_TYPES).toContain(item.activity);
                expect(SCHEDULE_ACTIVITY_LABELS[item.activity]).toMatch(/^[A-Z]/);
            }
        }
    });

    it('names the five activity types', () => {
        expect(SCHEDULE_ACTIVITY_LABELS).toEqual({
            sleeping: 'Sleeping',
            home_routine: 'Home routine',
            working: 'Working',
            eating: 'Eating',
            socializing: 'Socializing'
        });
    });
});

describe('schedule resolution', () => {
    it('resolves Day 1 08:00, which is tick 0', () => {
        expect(timeAtTick(0)).toEqual({ day: 1, hour: 8, minute: 0, second: 0 });
        expect(minuteOfDayAtTick(0)).toBe(minute(8));

        expect(scheduledActivityAtTick(scheduleFor('farmer')!, 0)).toMatchObject({
            id: 'farmer-work-morning',
            activity: 'working',
            locationId: 'farm'
        });
        expect(minutesUntilTransitionAtTick(scheduleFor('farmer')!, 0)).toBe(minute(4));
        expect(nextScheduledActivityAtTick(scheduleFor('farmer')!, 0).id).toBe('farmer-eat');

        expect(scheduledActivityAtTick(scheduleFor('merchant')!, 0)).toMatchObject({
            id: 'merchant-home-morning',
            activity: 'home_routine',
            locationId: 'home_merchant'
        });
        expect(minutesUntilTransitionAtTick(scheduleFor('merchant')!, 0)).toBe(minute(1));
        expect(nextScheduledActivityAtTick(scheduleFor('merchant')!, 0).id).toBe('merchant-work-morning');

        expect(scheduledActivityAtTick(scheduleFor('blacksmith')!, 0)).toMatchObject({
            id: 'blacksmith-work-morning',
            activity: 'working',
            locationId: 'smithy'
        });
        expect(minutesUntilTransitionAtTick(scheduleFor('blacksmith')!, 0)).toBe(minute(4));
        expect(nextScheduledActivityAtTick(scheduleFor('blacksmith')!, 0).id).toBe('blacksmith-eat');
    });

    it('treats each start as inside the entry and each end as the next entry', () => {
        for (const schedule of INITIAL_SCHEDULES) {
            const ordered = [...schedule.entries].sort((a, b) => a.startMinute - b.startMinute);
            for (let index = 0; index < ordered.length; index += 1) {
                const item = ordered[index];
                const following = ordered[(index + 1) % ordered.length];
                expect(scheduledActivity(schedule, item.startMinute)).toBe(item);
                expect(minutesUntilTransition(schedule, item.startMinute)).toBe(item.endMinute - item.startMinute);
                expect(minutesUntilTransition(schedule, item.endMinute - 1)).toBe(1);
                expect(nextScheduledActivity(schedule, item.startMinute)).toBe(following);
                expect(nextScheduledActivity(schedule, item.endMinute - 1)).toBe(following);
                if (item.endMinute < MINUTES_PER_DAY) {
                    expect(scheduledActivity(schedule, item.endMinute)).toBe(following);
                }
            }
        }
    });

    it('puts Arthur at work on the 08:00 boundary and Clara at work on the 09:00 boundary', () => {
        const arthur = scheduleFor('blacksmith')!;
        expect(scheduledActivity(arthur, minute(7, 59)).id).toBe('blacksmith-home-morning');
        expect(minutesUntilTransition(arthur, minute(7, 59))).toBe(1);
        expect(nextScheduledActivity(arthur, minute(7, 59)).id).toBe('blacksmith-work-morning');
        expect(scheduledActivity(arthur, minute(8)).activity).toBe('working');

        const clara = scheduleFor('merchant')!;
        expect(tickAt(1, 8, 59)).toBe(59 * TICKS_PER_MINUTE);
        expect(scheduledActivityAtTick(clara, tickAt(1, 8, 59)).id).toBe('merchant-home-morning');
        expect(scheduledActivityAtTick(clara, tickAt(1, 8, 59, 45)).id).toBe('merchant-home-morning');
        expect(ticksUntilTransitionAtTick(clara, tickAt(1, 8, 59, 45))).toBe(1);
        expect(minutesUntilTransitionAtTick(clara, tickAt(1, 8, 59, 45))).toBe(1);
        expect(scheduledActivityAtTick(clara, tickAt(1, 9)).id).toBe('merchant-work-morning');
        expect(scheduledActivityAtTick(clara, tickAt(1, 9)).locationId).toBe('market');
        expect(minuteOfDayAtTick(1)).toBe(minute(8));
        expect(ticksUntilTransitionAtTick(scheduleFor('farmer')!, 0)).toBe(4 * MINUTES_PER_HOUR * TICKS_PER_MINUTE);
        expect(ticksUntilTransitionAtTick(scheduleFor('farmer')!, 1)).toBe(4 * MINUTES_PER_HOUR * TICKS_PER_MINUTE - 1);
    });

    it('rolls the late sleep entry into the after-midnight sleep entry', () => {
        expect(timeAtTick(tickAt(1, 23, 59))).toEqual({ day: 1, hour: 23, minute: 59, second: 0 });
        expect(timeAtTick(tickAt(1, 23, 59, 45))).toEqual({ day: 1, hour: 23, minute: 59, second: 45 });
        expect(timeAtTick(tickAt(2, 0, 0))).toEqual({ day: 2, hour: 0, minute: 0, second: 0 });

        for (const schedule of INITIAL_SCHEDULES) {
            const before = scheduledActivityAtTick(schedule, tickAt(1, 23, 59));
            const atMidnight = scheduledActivityAtTick(schedule, tickAt(2, 0, 0));
            expect(before.endMinute).toBe(MINUTES_PER_DAY);
            expect(atMidnight.startMinute).toBe(0);
            expect(before.id).not.toBe(atMidnight.id);
            expect(minutesUntilTransitionAtTick(schedule, tickAt(1, 23, 59))).toBe(1);
            expect(ticksUntilTransitionAtTick(schedule, tickAt(1, 23, 59))).toBe(TICKS_PER_MINUTE);
            expect(ticksUntilTransitionAtTick(schedule, tickAt(1, 23, 59, 45))).toBe(1);
            expect(scheduledActivityAtTick(schedule, tickAt(1, 23, 59, 45)).id).toBe(before.id);
            expect(nextScheduledActivityAtTick(schedule, tickAt(1, 23, 59))).toBe(atMidnight);
            expect(scheduledActivity(schedule, 0)).toBe(atMidnight);
            expect(nextScheduledActivity(schedule, 0).startMinute).toBe(atMidnight.endMinute);
        }
    });

    it('repeats the same activity on later days', () => {
        for (const extraDays of [0, 1, 3, 10]) {
            const morning = tickAt(1 + extraDays, 8);
            const midnight = tickAt(2 + extraDays, 0);
            expect(timeAtTick(morning)).toMatchObject({ day: 1 + extraDays, hour: 8, minute: 0 });
            expect(timeAtTick(midnight)).toMatchObject({ day: 2 + extraDays, hour: 0, minute: 0 });
            for (const schedule of INITIAL_SCHEDULES) {
                expect(scheduledActivityAtTick(schedule, morning)).toBe(scheduledActivityAtTick(schedule, 0));
                expect(nextScheduledActivityAtTick(schedule, morning)).toBe(nextScheduledActivityAtTick(schedule, 0));
                expect(minutesUntilTransitionAtTick(schedule, morning)).toBe(minutesUntilTransitionAtTick(schedule, 0));
                expect(scheduledActivityAtTick(schedule, midnight)).toBe(scheduledActivity(schedule, 0));
            }
        }
    });

    it('returns one activity for every minute of the day', () => {
        for (const schedule of INITIAL_SCHEDULES) {
            for (let value = 0; value < MINUTES_PER_DAY; value += 1) {
                const item = scheduledActivity(schedule, value);
                expect(item.startMinute).toBeLessThanOrEqual(value);
                expect(value).toBeLessThan(item.endMinute);
                const next = nextScheduledActivity(schedule, value);
                expect(next).not.toBe(item);
                expect(minutesUntilTransition(schedule, value)).toBe(item.endMinute - value);
            }
        }
    });
});

describe('schedule validation', () => {
    it('accepts a valid day even when the entries are stored out of order', () => {
        const schedule = copySchedule(scheduleFor('farmer')!);
        (schedule.entries as ScheduleEntry[]).reverse();
        const order = schedule.entries.map((item) => item.id);
        expect(validateSchedule(schedule)).toEqual([]);
        expect(scheduledActivity(schedule, minute(8)).id).toBe('farmer-work-morning');
        expect(schedule.entries.map((item) => item.id)).toEqual(order);
    });

    it('reports a gap, an overlap, and a day that does not reach both ends', () => {
        const gap = edited('farmer', (entries) => {
            entries[1] = { ...entries[1], startMinute: minute(6, 30) };
        });
        expect(validateSchedule(gap)).toEqual(['farmer has a gap from minute 360 to 390.']);

        const overlap = edited('farmer', (entries) => {
            entries[1] = { ...entries[1], startMinute: minute(5, 30) };
        });
        expect(validateSchedule(overlap)).toEqual(['farmer-home-morning overlaps farmer-sleep-night.']);

        const lateStart = edited('farmer', (entries) => {
            entries[0] = { ...entries[0], startMinute: 1 };
        });
        expect(validateSchedule(lateStart)).toEqual(['farmer starts at minute 1 instead of 0.']);

        const earlyEnd = edited('farmer', (entries) => {
            const last = entries[entries.length - 1];
            entries[entries.length - 1] = { ...last, endMinute: MINUTES_PER_DAY - 1 };
        });
        expect(validateSchedule(earlyEnd)).toEqual([`farmer ends at minute ${MINUTES_PER_DAY - 1} instead of ${MINUTES_PER_DAY}.`]);
    });

    it('reports empty, duplicated, and unusable entries', () => {
        expect(validateSchedule({ characterId: 'farmer', entries: [] })).toEqual(['farmer has no entries.']);
        expect(validateSchedule({ characterId: ' ', entries: [] })).toEqual([
            'Schedule character id is empty.',
            'schedule has no entries.'
        ]);

        const duplicated = edited('merchant', (entries) => {
            entries[2] = { ...entries[2], id: entries[1].id };
        });
        expect(validateSchedule(duplicated)).toEqual(['merchant-home-morning is used 2 times.']);

        const blankId = edited('merchant', (entries) => {
            entries[0] = { ...entries[0], id: ' ' };
        });
        expect(validateSchedule(blankId)).toContain('merchant has an entry with no id.');

        const badActivity = edited('blacksmith', (entries) => {
            entries[2] = { ...entries[2], activity: 'walking' as ScheduleActivityType };
        });
        expect(validateSchedule(badActivity)).toEqual(['blacksmith-work-morning has activity "walking".']);

        const zeroLength = edited('blacksmith', (entries) => {
            entries[1] = { ...entries[1], endMinute: entries[1].startMinute };
        });
        expect(validateSchedule(zeroLength)).toEqual([
            'blacksmith-home-morning ends at minute 360, at or before its start 360.'
        ]);

        const negative = edited('blacksmith', (entries) => {
            entries[0] = { ...entries[0], startMinute: -5 };
        });
        expect(validateSchedule(negative)).toEqual(['blacksmith-sleep-night starts at minute -5.']);

        const pastMidnight = edited('blacksmith', (entries) => {
            const last = entries[entries.length - 1];
            entries[entries.length - 1] = { ...last, endMinute: MINUTES_PER_DAY + 15 };
        });
        expect(validateSchedule(pastMidnight)).toEqual([
            `blacksmith-sleep-late ends at minute ${MINUTES_PER_DAY + 15}.`
        ]);

        const fractional = edited('farmer', (entries) => {
            entries[3] = { ...entries[3], startMinute: minute(12) + 0.5 };
        });
        expect(validateSchedule(fractional)).toEqual(['farmer-eat starts at minute 720.5.']);

        const blankDescription = edited('farmer', (entries) => {
            entries[4] = { ...entries[4], description: '  ' };
        });
        expect(validateSchedule(blankDescription)).toEqual(['farmer-work-afternoon has an empty description.']);

        const noDestination = edited('farmer', (entries) => {
            entries[5] = { ...entries[5], locationId: ' ' };
        });
        expect(validateSchedule(noDestination)).toEqual(['farmer-socialize has no destination.']);
    });

    it('reports a destination that is not a world location', () => {
        const unknown = edited('farmer', (entries) => {
            entries[2] = { ...entries[2], locationId: 'pasture' };
        });
        expect(validateSchedule(unknown)).toEqual([]);
        expect(validateScheduleDestinations(unknown, REQUIRED_LOCATION_IDS)).toEqual([
            'farmer-work-morning destination pasture is missing.'
        ]);

        const withoutFarm = REQUIRED_LOCATION_IDS.filter((locationId) => locationId !== 'farm');
        const missing = validateScheduleDestinations(scheduleFor('farmer')!, withoutFarm);
        expect(missing).toEqual([
            'farmer-work-morning destination farm is missing.',
            'farmer-work-afternoon destination farm is missing.'
        ]);
    });

    it('rejects a minute or tick outside the clock', () => {
        const schedule = scheduleFor('farmer')!;
        for (const value of [-1, 1.5, MINUTES_PER_DAY, Number.NaN]) {
            expect(() => scheduledActivity(schedule, value)).toThrow(RangeError);
            expect(() => nextScheduledActivity(schedule, value)).toThrow(RangeError);
            expect(() => minutesUntilTransition(schedule, value)).toThrow(RangeError);
        }
        for (const tick of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER]) {
            expect(() => scheduledActivityAtTick(schedule, tick)).toThrow(RangeError);
        }
        expect(scheduledActivity(schedule, 0).id).toBe('farmer-sleep-night');
    });

    it('fails closed when a queried minute is in a gap or an overlap', () => {
        const gap = edited('merchant', (entries) => {
            entries[0] = { ...entries[0], endMinute: minute(6) };
        });
        expect(() => scheduledActivity(gap, minute(6, 30))).toThrow(/matches 0 activities at minute 390/);

        const overlap = edited('merchant', (entries) => {
            entries[1] = { ...entries[1], startMinute: minute(6) };
        });
        expect(() => scheduledActivity(overlap, minute(6, 30))).toThrow(/matches 2 activities at minute 390/);
    });
});

describe('schedule determinism', () => {
    it('repeats the same resolution for the same input', () => {
        const run = () => INITIAL_SCHEDULES.map((schedule) => (
            Array.from({ length: MINUTES_PER_DAY }, (_, value) => {
                const item = scheduledActivity(schedule, value);
                return [item.id, nextScheduledActivity(schedule, value).id, minutesUntilTransition(schedule, value)];
            })
        ));

        expect(run()).toEqual(run());
        const farmer = scheduleFor('farmer')!;
        expect(scheduledActivity(farmer, minute(12))).toBe(scheduledActivity(farmer, minute(12)));
        expect(scheduledActivityAtTick(farmer, 0)).toBe(farmer.entries[2]);
    });

    it('freezes the catalog', () => {
        const schedule = scheduleFor('merchant')!;
        expect(Object.isFrozen(INITIAL_SCHEDULES)).toBe(true);
        expect(Object.isFrozen(schedule)).toBe(true);
        expect(Object.isFrozen(schedule.entries)).toBe(true);
        expect(Object.isFrozen(schedule.entries[0])).toBe(true);
        expect(() => {
            (schedule.entries[0] as { locationId: string }).locationId = 'pond';
        }).toThrow(TypeError);
        expect(() => {
            (schedule.entries as ScheduleEntry[]).push(schedule.entries[0]);
        }).toThrow(TypeError);
        expect(schedule.entries[0].locationId).toBe('home_merchant');
    });

    it('does not mutate a schedule while resolving or validating it', () => {
        const schedule = copySchedule(scheduleFor('blacksmith')!);
        (schedule.entries as ScheduleEntry[]).reverse();
        const before = JSON.stringify(schedule);
        scheduledActivity(schedule, 0);
        nextScheduledActivity(schedule, minute(8));
        minutesUntilTransition(schedule, minute(23, 59));
        validateSchedule(schedule);
        validateScheduleDestinations(schedule, REQUIRED_LOCATION_IDS);
        expect(JSON.stringify(schedule)).toBe(before);
    });

    it('has no schedule for an unknown resident', () => {
        expect(scheduleFor('villager')).toBeUndefined();
    });
});
