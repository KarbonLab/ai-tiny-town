import type { ReplyTone } from '../shared/decisions';
import type { ResidentMood } from '../shared/emotions';
import type { ConversationInterruptionReason } from './conversations';
import type { EncounterClassification } from './encounters';
import type { ScheduleActivityType } from './schedules';

/**
 * Authoritative simulation events. Presentation text is derived later from
 * these fields and the clock. This buffer is in memory only. Once it drops
 * the oldest entries, those entries are gone: a future replay has to store
 * them itself, together with the session's seconds-per-tick.
 */
const NO_RELATIONS: readonly string[] = Object.freeze([]);

export const DEFAULT_EVENT_HISTORY_LIMIT = 1000;

/** Why an active route was cleared. These are data, not journal sentences. */
export const ROUTE_CANCEL_REASONS = ['stopped', 'schedule_off', 'demo_off'] as const;

export type RouteCancelReason = (typeof ROUTE_CANCEL_REASONS)[number];

type SimulationEventBody =
    | {
        readonly type: 'schedule_control';
        readonly enabled: boolean;
    }
    | {
        readonly type: 'destination_assigned';
        readonly actorId: string;
        readonly locationId: string;
    }
    | {
        readonly type: 'destination_cancelled';
        readonly actorId: string;
        readonly locationId: string;
        readonly reason: RouteCancelReason;
    }
    | {
        readonly type: 'arrived';
        readonly actorId: string;
        readonly locationId: string;
    }
    | {
        readonly type: 'activity_started';
        readonly actorId: string;
        readonly locationId: string | null;
        readonly activity: ScheduleActivityType;
        readonly scheduleEntryId: string | null;
    }
    | {
        readonly type: 'activity_ended';
        readonly actorId: string;
        readonly locationId: string | null;
        readonly activity: ScheduleActivityType;
        readonly scheduleEntryId: string | null;
    }
    | {
        readonly type: 'activity_interrupted';
        readonly actorId: string;
        readonly locationId: string | null;
        readonly activity: ScheduleActivityType;
        readonly scheduleEntryId: string | null;
    }
    | {
        readonly type: 'destination_unreachable';
        readonly actorId: string;
        readonly locationId: string | null;
        readonly scheduleEntryId: string | null;
        readonly reason: string;
    }
    | {
        readonly type: 'encounter_started';
        readonly encounterId: number;
        readonly residentIds: readonly [string, string];
        readonly classification: EncounterClassification;
        readonly locationId: string | null;
        readonly durationTicks: number;
    }
    | {
        readonly type: 'encounter_updated';
        readonly encounterId: number;
        readonly residentIds: readonly [string, string];
        readonly classification: EncounterClassification;
        readonly previousClassification: EncounterClassification;
        readonly locationId: string | null;
        readonly durationTicks: number;
    }
    | {
        readonly type: 'encounter_ended';
        readonly encounterId: number;
        readonly residentIds: readonly [string, string];
        readonly classification: EncounterClassification;
        readonly locationId: string | null;
        readonly durationTicks: number;
    }
    | {
        readonly type: 'greeting_spoken';
        readonly conversationId: number;
        readonly encounterId: number;
        readonly turn: 1;
        readonly requestId: string;
        readonly actorId: string;
        readonly targetId: string;
        readonly locationId: string;
        readonly text: string;
        /** `rules` is an immediate line, `model` an accepted proposal, `fallback` the deadline line. */
        readonly source: 'rules' | 'model' | 'fallback';
        readonly providerId: string;
        readonly model: string | null;
        /** Tick when the opportunity was opened. Equals `appliedTick` for an immediate rules line. */
        readonly requestedTick: number;
        /** Tick when the line was recorded. This is the same value as the event `tick`. */
        readonly appliedTick: number;
    }
    | {
        readonly type: 'conversation_started';
        readonly conversationId: number;
        readonly encounterId: number;
        readonly participantIds: readonly [string, string];
        readonly locationId: string;
    }
    | {
        readonly type: 'conversation_reply_spoken';
        readonly tone: ReplyTone | null;
        readonly conversationId: number;
        readonly encounterId: number;
        readonly turn: 2 | 3;
        readonly requestId: string;
        readonly actorId: string;
        readonly targetId: string;
        readonly locationId: string;
        readonly text: string;
        /** `rules` is an immediate line, `model` an accepted draft, `fallback` the due-tick line. */
        readonly source: 'rules' | 'model' | 'fallback';
        readonly providerId: string;
        readonly model: string | null;
        /** Tick when the reply opportunity was opened. Equals `appliedTick` for an immediate rules line. */
        readonly requestedTick: number;
        /** Tick when the line was recorded. This is the same value as the event `tick`. */
        readonly appliedTick: number;
    }
    | {
        readonly type: 'conversation_completed';
        readonly conversationId: number;
        readonly encounterId: number;
        readonly participantIds: readonly [string, string];
        readonly locationId: string;
        readonly spokenCount: number;
    }
    | {
        readonly type: 'conversation_interrupted';
        readonly conversationId: number;
        readonly encounterId: number;
        readonly participantIds: readonly [string, string];
        readonly locationId: string;
        readonly reason: ConversationInterruptionReason;
        readonly spokenCount: number;
    }
    | {
        readonly type: 'relationship_changed';
        readonly fromId: string;
        readonly toId: string;
        readonly previousScore: number;
        readonly score: number;
        readonly spokenEventId: number;
    }
    | {
        readonly type: 'emotional_state_changed';
        readonly actorId: string;
        readonly mood: ResidentMood;
        readonly intensity: number;
        readonly opinion: string;
        readonly previousMood: ResidentMood;
        readonly previousIntensity: number;
        readonly previousOpinion: string;
    };

export type SimulationEvent = SimulationEventBody & {
    readonly id: number;
    readonly tick: number;
    readonly relatedIds: readonly string[];
};

export type SimulationEventInput = SimulationEventBody & {
    readonly relatedIds?: readonly string[];
};

/**
 * Bounded in-memory event log. Ids start at 1 and are not reused when the
 * oldest entries are dropped. `reset()` clears the log and starts ids at 1.
 */
export class EventHistory {
    private readonly limit: number;
    private items: SimulationEvent[] = [];
    private nextId = 1;

    constructor(limit: number = DEFAULT_EVENT_HISTORY_LIMIT) {
        if (!Number.isSafeInteger(limit) || limit < 1) {
            throw new RangeError('Event history limit must be a positive integer.');
        }
        this.limit = limit;
    }

    record(tick: number, input: SimulationEventInput): number {
        const relatedIds = input.relatedIds !== undefined && input.relatedIds.length > 0
            ? Object.freeze(input.relatedIds.slice())
            : NO_RELATIONS;
        const event = Object.freeze({
            ...input,
            id: this.nextId,
            tick,
            relatedIds
        }) as SimulationEvent;
        this.nextId += 1;
        this.items.push(event);
        if (this.items.length > this.limit) {
            this.items.shift();
        }
        return event.id;
    }

    /** Frozen chronological copy. Later records do not change an entry already stored. */
    snapshot(): readonly SimulationEvent[] {
        return Object.freeze(this.items.map((event) => Object.freeze({
            ...event,
            relatedIds: event.relatedIds
        })));
    }

    reset(): void {
        this.items = [];
        this.nextId = 1;
    }

    /** Installs the journal of a detached, validated world candidate. */
    restoreCheckpoint(events: readonly SimulationEvent[], nextId: number): void {
        this.items = events.map((event) => {
            if ('residentIds' in event) {
                Object.freeze(event.residentIds);
            }
            if ('participantIds' in event) {
                Object.freeze(event.participantIds);
            }
            Object.freeze(event.relatedIds);
            return Object.freeze(event);
        });
        this.nextId = nextId;
    }

    /** Next id that will be assigned. Starts at 1 and returns to 1 on reset. */
    get sequence(): number {
        return this.nextId;
    }
}
