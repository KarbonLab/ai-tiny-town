import { OLLAMA_PROVIDER_ID, SIMULATED_PROVIDER_ID } from '../../agent/DecisionProvider';
import { moodLabel } from '../../shared/emotions';
import { executedActivityLabel } from '../characters/residentInspector';
import type { SimulationEvent } from '../../simulation/events';
import { formatTime, timeAtTick } from '../../simulation/SimulationClock';

export interface JournalNames {
    readonly resident: (id: string) => string;
    readonly place: (id: string) => string;
}

/** Newest events first. The simulation log stays oldest first. */
export function formatJournal(events: readonly SimulationEvent[], names: JournalNames): readonly string[] {
    const lines: string[] = [];
    for (let index = events.length - 1; index >= 0; index -= 1) {
        lines.push(formatJournalLine(events[index], names));
    }
    return lines;
}

/**
 * One journal sentence from typed event fields and the simulation clock.
 * Greeting and reply text is the decision content stored on the event.
 * Other events store no display sentence.
 */
export function formatJournalLine(event: SimulationEvent, names: JournalNames): string {
    const time = timeAtTick(event.tick);
    return `Day ${time.day}  ${formatTime(time)}  ${describe(event, names)}`;
}

function describe(event: SimulationEvent, names: JournalNames): string {
    switch (event.type) {
        case 'schedule_control':
            return event.enabled ? 'Schedule on' : 'Schedule off';
        case 'destination_assigned':
            return `${names.resident(event.actorId)} headed to ${names.place(event.locationId)}`;
        case 'destination_cancelled':
            return `${names.resident(event.actorId)} stopped going to ${names.place(event.locationId)}`;
        case 'arrived':
            return `${names.resident(event.actorId)} arrived at ${names.place(event.locationId)}`;
        case 'activity_started':
            return `${names.resident(event.actorId)} started ${activityLabel(event.actorId, event.activity)}${atPlace(event.locationId, names)}`;
        case 'activity_ended':
            return `${names.resident(event.actorId)} finished ${activityLabel(event.actorId, event.activity)}${atPlace(event.locationId, names)}`;
        case 'activity_interrupted':
            return `${names.resident(event.actorId)} stopped ${activityLabel(event.actorId, event.activity)}${atPlace(event.locationId, names)}`;
        case 'destination_unreachable':
            return event.locationId === null
                ? `${names.resident(event.actorId)} could not follow the schedule`
                : `${names.resident(event.actorId)} could not reach ${names.place(event.locationId)}`;
        case 'encounter_started':
        case 'encounter_updated':
            return `${pair(event.residentIds, names)} ${meeting(event, names)}`;
        case 'encounter_ended':
            return `${pair(event.residentIds, names)} parted after ${event.durationTicks} ticks`;
        case 'greeting_spoken':
            return `${names.resident(event.actorId)} to ${names.resident(event.targetId)} (${greetingSourceLabel(event)}): "${event.text}"`;
        case 'conversation_started':
            return `${pair(event.participantIds, names)} started talking at ${names.place(event.locationId)}`;
        case 'conversation_reply_spoken': {
            const tone = event.tone;
            const label = tone ? `${replySourceLabel(event)} · ${tone[0].toUpperCase()}${tone.slice(1)}` : replySourceLabel(event);
            return `${names.resident(event.actorId)} replied to ${names.resident(event.targetId)} (${label}): "${event.text}"`;
        }
        case 'conversation_completed':
            return `${pair(event.participantIds, names)} finished talking at ${names.place(event.locationId)}`;
        case 'conversation_interrupted':
            return `${pair(event.participantIds, names)} stopped talking at ${names.place(event.locationId)}`;
        case 'relationship_changed':
            return `Relationship from ${names.resident(event.fromId)} toward ${names.resident(event.toId)}: ${signedScore(event.previousScore)} → ${signedScore(event.score)} (change ${signedScore(event.score - event.previousScore)})`;
        case 'emotional_state_changed':
            return emotionalChange(event, names);
        default: {
            const unknown: never = event;
            return unknown;
        }
    }
}

function replySourceLabel(event: { readonly source: 'rules' | 'model' | 'fallback'; readonly providerId: string }): string {
    if (event.source === 'rules') {
        return 'Rules';
    }
    if (event.source === 'fallback') {
        return 'Fallback';
    }
    if (event.providerId === SIMULATED_PROVIDER_ID) {
        return 'Simulated';
    }
    if (event.providerId === OLLAMA_PROVIDER_ID) {
        return 'Ollama';
    }
    return 'Model';
}

function signedScore(score: number): string {
    return score > 0 ? `+${score}` : String(score);
}

function greetingSourceLabel(event: { readonly source: 'rules' | 'model' | 'fallback'; readonly providerId: string }): string {
    if (event.source === 'rules') {
        return 'rules';
    }
    if (event.source === 'fallback') {
        return 'fallback';
    }
    if (event.providerId === SIMULATED_PROVIDER_ID) {
        return 'simulated';
    }
    if (event.providerId === OLLAMA_PROVIDER_ID) {
        return 'ollama';
    }
    return 'model';
}

function activityLabel(actorId: string, activity: string): string {
    return executedActivityLabel({ id: actorId, activity });
}

function atPlace(locationId: string | null, names: JournalNames): string {
    return locationId === null ? '' : ` at ${names.place(locationId)}`;
}

function emotionalChange(
    event: {
        readonly actorId: string;
        readonly mood: Parameters<typeof moodLabel>[0];
        readonly intensity: number;
        readonly opinion: string;
    },
    names: JournalNames
): string {
    const mood = `${moodLabel(event.mood).toLowerCase()} (${event.intensity})`;
    if (event.opinion.length === 0) {
        return `${names.resident(event.actorId)} is now ${mood}`;
    }
    return `${names.resident(event.actorId)} is now ${mood}: "${event.opinion}"`;
}

function pair(residentIds: readonly [string, string], names: JournalNames): string {
    return `${names.resident(residentIds[0])} and ${names.resident(residentIds[1])}`;
}

function meeting(
    event: { readonly classification: 'passing' | 'shared_location' | 'nearby_stationary'; readonly locationId: string | null },
    names: JournalNames
): string {
    if (event.classification === 'passing') {
        return 'passed each other';
    }
    if (event.classification === 'shared_location') {
        return event.locationId === null ? 'met' : `met at ${names.place(event.locationId)}`;
    }
    return 'stood near each other';
}
