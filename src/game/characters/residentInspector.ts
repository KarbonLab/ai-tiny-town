import {
    DEFAULT_EMOTIONAL_STATE,
    moodLabel,
    type EmotionalState
} from '../../shared/emotions';
import { formatPersonalityList, personalityFor } from '../../shared/personalities';
import type { RelationshipBand, ReplyTone } from '../../shared/decisions';
import type { IndividualMemory } from '../../simulation/individualMemories';
import { relationshipBand } from '../../simulation/relationships';
import type { CharacterState } from '../../simulation/characters';
import { logicalLocationId } from '../../simulation/presence';
import type { EncounterClassification } from '../../simulation/encounters';
import {
    SCHEDULE_ACTIVITY_LABELS,
    SCHEDULE_ACTIVITY_TYPES,
    minuteOfDayAtTick,
    nextScheduledActivityAtTick,
    scheduleFor,
    ticksUntilTransitionAtTick,
    type ScheduleActivityType
} from '../../simulation/schedules';
import {
    formatDuration,
    formatTime,
    MINUTES_PER_DAY,
    MINUTES_PER_HOUR,
    TICKS_PER_MINUTE,
    SECONDS_PER_DAY,
    SECONDS_PER_TICK,
    secondOfDayAtTick
} from '../../simulation/SimulationClock';
import { estimateRouteTravel, reachesBeforeTransition } from '../../simulation/travelEstimate';
import type { ControlMode } from '../../simulation/World';

export const TIMELINE_COLORS: { readonly [Type in ScheduleActivityType]: number } = {
    sleeping: 0x3d5a80,
    home_routine: 0xd4a017,
    working: 0xe07a3d,
    eating: 0x5e9a5e,
    socializing: 0x9b6bb3
};

const WORK_LABELS: Readonly<Record<string, string>> = {
    farmer: 'Farming',
    merchant: 'Trading',
    blacksmith: 'Blacksmithing'
};

export interface TimelineSegment {
    readonly id: string;
    readonly activity: ScheduleActivityType;
    readonly start: number;
    readonly end: number;
    readonly active: boolean;
}

export interface InspectionField {
    readonly label: string;
    readonly value: string;
}

export interface ResidentPersonalityView {
    readonly traits: string;
    readonly speakingStyle: string;
    readonly interests: string;
}

export interface ResidentEmotionalView {
    readonly mood: EmotionalState['mood'];
    readonly moodLabel: string;
    readonly intensity: number;
    readonly opinion: string;
}

export interface ResidentRelationshipView {
    readonly residentId: string;
    readonly name: string;
    readonly score: string;
    readonly band: RelationshipBand;
}

export function inspectRelationships(
    selectedId: string,
    roster: readonly Pick<CharacterState, 'id' | 'name'>[],
    scoreToward: (otherId: string) => number
): readonly ResidentRelationshipView[] {
    return roster.filter(({ id }) => id !== selectedId).map(({ id, name }) => {
        const score = scoreToward(id);
        return { residentId: id, name, score: score > 0 ? `+${score}` : String(score), band: relationshipBand(score) };
    });
}

export interface ResidentMemoryView {
    readonly counterpartName: string;
    readonly quote: string;
    readonly firstHeardAge: string;
    readonly latestHeardAge: string | null;
    readonly tone: ReplyTone;
    readonly source: 'Rules' | 'Model';
}

function memoryAge(ticks: number): string {
    const minutes = Math.floor(ticks / TICKS_PER_MINUTE);
    if (minutes < 1) return 'just now';
    if (minutes < MINUTES_PER_HOUR) return `${minutes} min ago`;
    if (minutes < MINUTES_PER_DAY) return `${Math.floor(minutes / MINUTES_PER_HOUR)} h ago`;
    const days = Math.floor(minutes / MINUTES_PER_DAY);
    return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** Format the short, live projection returned by World for the selected resident. */
export function inspectMemories(
    memories: readonly IndividualMemory[],
    roster: readonly Pick<CharacterState, 'id' | 'name'>[],
    tick: number
): readonly ResidentMemoryView[] {
    return Object.freeze(memories.map(memory => Object.freeze({
        counterpartName: roster.find(({ id }) => id === memory.counterpartId)?.name ?? memory.counterpartId,
        quote: memory.text,
        firstHeardAge: memoryAge(tick - memory.first.tick),
        latestHeardAge: memory.latestReinforcement ? memoryAge(tick - memory.latestReinforcement.tick) : null,
        tone: memory.tone,
        source: memory.source === 'rules' ? 'Rules' as const : 'Model' as const
    })));
}

export interface ResidentInspection {
    readonly residentId: string;
    readonly name: string;
    readonly occupation: string;
    readonly fields: readonly InspectionField[];
    readonly lines: readonly string[];
    readonly timeline: readonly TimelineSegment[];
    readonly cursor: number;
    readonly personality: ResidentPersonalityView | null;
    readonly emotionalState: ResidentEmotionalView;
    readonly relationships: readonly ResidentRelationshipView[];
    readonly memories: readonly ResidentMemoryView[];
}

export interface InspectionPlace {
    readonly id: string;
    readonly x: number;
    readonly y: number;
}

/** Label for what the resident is doing now. Walking is travelling, not the scheduled activity. */
export function executedActivityLabel(character: Pick<CharacterState, 'id' | 'activity'>): string {
    if (character.activity === 'walking') {
        return 'Travelling';
    }
    if (character.activity === 'working') {
        return WORK_LABELS[character.id] ?? 'Working';
    }
    if (character.activity === 'home_routine') {
        return 'Home';
    }
    if (character.activity === 'eating') {
        return 'Eating';
    }
    if (character.activity === 'socializing') {
        return 'Socializing';
    }
    if (character.activity === 'sleeping') {
        return 'Sleeping';
    }
    if (character.activity === 'idle') {
        return 'Idle';
    }
    if (character.activity === 'waiting') {
        return 'Waiting';
    }
    return character.activity;
}

export function intendedActivityLabel(activity: string | null): string {
    if (activity === null) {
        return 'none';
    }
    if ((SCHEDULE_ACTIVITY_TYPES as readonly string[]).includes(activity)) {
        return SCHEDULE_ACTIVITY_LABELS[activity as ScheduleActivityType];
    }
    return activity;
}

export function timelineSegments(
    entries: readonly { id: string; activity: ScheduleActivityType; startMinute: number; endMinute: number }[],
    minuteOfDay: number
): TimelineSegment[] {
    return entries.map((entry) => ({
        id: entry.id,
        activity: entry.activity,
        start: entry.startMinute / MINUTES_PER_DAY,
        end: entry.endMinute / MINUTES_PER_DAY,
        active: entry.startMinute <= minuteOfDay && minuteOfDay < entry.endMinute
    }));
}

export interface ResidentEncounterView {
    readonly name: string;
    readonly classification: EncounterClassification;
    readonly locationName: string | null;
    readonly durationTicks: number;
}

export interface ResidentConversationView {
    readonly partnerName: string;
    readonly status: string;
    readonly turnProgress: string;
    readonly latestLine: string | null;
}

export interface ResidentAwareness {
    readonly nearbyNames: readonly string[];
    readonly encounters: readonly ResidentEncounterView[];
    /** `said` while this resident's greeting encounter is still active. */
    readonly greeting?: 'none' | 'said';
    readonly conversation?: ResidentConversationView | null;
}

const NO_AWARENESS: ResidentAwareness = { nearbyNames: [], encounters: [], greeting: 'none', conversation: null };

/**
 * Formats one resident for the inspector from a snapshot and simulation
 * awareness. Nearby residents and conversations come from `World`, not from
 * sprite overlap. Travel estimates are read-only and do not change a route.
 */
export function inspectResident(
    character: CharacterState,
    mode: ControlMode,
    tick: number,
    locationNames: ReadonlyMap<string, string>,
    _places: readonly InspectionPlace[],
    awareness: ResidentAwareness = NO_AWARENESS,
    emotionalState: EmotionalState = DEFAULT_EMOTIONAL_STATE,
    relationships: readonly ResidentRelationshipView[] = [],
    memories: readonly ResidentMemoryView[] = []
): ResidentInspection {
    const schedule = scheduleFor(character.id);
    const minute = minuteOfDayAtTick(tick);
    const fields: InspectionField[] = [];
    const add = (label: string, value: string) => {
        fields.push({ label, value });
    };
    add('Mode', modeLabel(mode));
    add('Intended', intendedActivityLabel(character.intendedActivity));
    add('Actual', executedActivityLabel(character));
    add('Movement', character.movement);
    add('Destination', character.destinationId ? locationLabel(character.destinationId, locationNames) : 'none');
    const here = placeAt(character);
    if (here) {
        add('Location', locationLabel(here, locationNames));
    }
    if (schedule) {
        const next = nextScheduledActivityAtTick(schedule, tick);
        const ticksLeft = ticksUntilTransitionAtTick(schedule, tick);
        add('Next', SCHEDULE_ACTIVITY_LABELS[next.activity]);
        add('Next stop', locationLabel(next.locationId, locationNames));
        add('Transition', formatTime({
            hour: Math.floor(next.startMinute / MINUTES_PER_HOUR) % 24,
            minute: next.startMinute % MINUTES_PER_HOUR,
            second: 0
        }));
        add('Remaining', formatDuration(ticksLeft * SECONDS_PER_TICK));
    } else {
        add('Next', 'none');
        add('Next stop', 'none');
        add('Transition', 'none');
        add('Remaining', 'none');
    }

    const travel = estimateRouteTravel(
        character.x,
        character.y,
        character.path,
        character.waypointIndex,
        character.speed
    );
    add('Distance', `${formatDistance(travel.distance)} px`);
    add('Travel', `${travel.ticks} ticks`);
    add('Duration', formatDuration(travel.seconds));
    if (mode === 'schedule' && schedule) {
        const onTime = reachesBeforeTransition(
            travel.ticks,
            ticksUntilTransitionAtTick(schedule, tick),
            character.arrived && character.movement !== 'walking',
            character.scheduleFault
        );
        add('Before next', onTime ? 'yes' : 'no');
    } else {
        add('Before next', '—');
    }
    if (character.scheduleFault) {
        add('Problem', character.scheduleFault);
    }
    add('Nearby', awareness.nearbyNames.length > 0 ? awareness.nearbyNames.join(', ') : 'none');
    if (awareness.encounters.length === 0) {
        add('Encounter', 'none');
    } else {
        for (const encounter of awareness.encounters) {
            add('Encounter', encounterText(encounter));
        }
    }
    add('Greeting', awareness.greeting === 'said' ? 'said' : 'none');
    const conversation = awareness.conversation ?? null;
    add('Partner', conversation?.partnerName ?? 'none');
    add('Talk', conversation?.status ?? 'none');
    add('Turns', conversation?.turnProgress ?? 'none');
    add('Last line', conversation?.latestLine ?? 'none');

    const profile = personalityFor(character.id);
    const personality = profile
        ? {
            traits: formatPersonalityList(profile.traits),
            speakingStyle: formatPersonalityList(profile.speakingStyle),
            interests: formatPersonalityList(profile.interests)
        }
        : null;

    return {
        residentId: character.id,
        name: character.name,
        occupation: character.occupation,
        fields,
        lines: [
            character.name,
            character.occupation,
            ...fields.map((entry) => field(entry.label, entry.value))
        ],
        timeline: schedule ? timelineSegments(schedule.entries, minute) : [],
        cursor: secondOfDayAtTick(tick) / SECONDS_PER_DAY,
        personality,
        relationships,
        memories,
        emotionalState: {
            mood: emotionalState.mood,
            moodLabel: moodLabel(emotionalState.mood),
            intensity: emotionalState.intensity,
            opinion: emotionalState.opinion
        }
    };
}

function placeAt(character: CharacterState): string | undefined {
    return logicalLocationId(character) ?? undefined;
}

function locationLabel(locationId: string, locationNames: ReadonlyMap<string, string>): string {
    return locationNames.get(locationId) ?? locationId;
}

function modeLabel(mode: ControlMode): string {
    if (mode === 'demo') {
        return 'Demo';
    }
    if (mode === 'schedule') {
        return 'Schedule';
    }
    return 'Manual';
}

function encounterText(encounter: ResidentEncounterView): string {
    const duration = `${encounter.durationTicks} ticks`;
    if (encounter.classification === 'shared_location') {
        const place = encounter.locationName ?? 'here';
        return `${encounter.name}, at ${place}, ${duration}`;
    }
    const kind = encounter.classification === 'passing' ? 'passing' : 'nearby';
    return `${encounter.name}, ${kind}, ${duration}`;
}

function field(label: string, value: string): string {
    return `${label.padEnd(12, ' ')}${value}`;
}

function formatDistance(distance: number): string {
    const rounded = Math.round(distance * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
