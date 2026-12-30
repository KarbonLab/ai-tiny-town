import { parseConversationReply, parseGreetingReply, recallFitsByteLimit, RELATIONSHIP_BANDS, REPLY_TONES } from '../shared/decisions';
import { parseEmotionalEdit, RESIDENT_MOODS } from '../shared/emotions';
import { FACING_DIRECTIONS } from './characters';
import { CONVERSATION_ACTIVE_PHASES, CONVERSATION_INTERRUPTION_REASONS } from './conversations';
import { ROUTE_CANCEL_REASONS, type SimulationEvent } from './events';
import { GREETING_MODES, GREETING_REJECTION_REASONS } from './greetings';
import { SCHEDULE_ACTIVITY_TYPES } from './schedules';
import { MAX_REPRESENTABLE_TICK } from './SimulationClock';
import { MAX_MEMORY_IMPORTANCE, MEMORY_LIMITS } from './individualMemories';

export const CHECKPOINT_FORMAT = 'ai-tiny-town-world';
export const CHECKPOINT_VERSION = 3;
export const MAX_CHECKPOINT_BYTES = 4 * 1024 * 1024;

export class InvalidCheckpointError extends Error {}
export class IncompatibleCheckpointError extends InvalidCheckpointError {}

export function requireCheckpoint(condition: unknown, path: string, message: string): asserts condition {
    if (!condition) {
        throw new InvalidCheckpointError(`Invalid checkpoint at ${path}: ${message}`);
    }
}

type Reader<T> = (value: unknown, path: string) => T;
type Value<R> = R extends Reader<infer T> ? T : never;
type Fields = Record<string, Reader<unknown>>;
type RecordValue<F extends Fields> = { [K in keyof F]: Value<F[K]> };

function object(value: unknown, path: string): Record<string, unknown> {
    requireCheckpoint(value !== null && typeof value === 'object' && !Array.isArray(value), path, 'expected an object');
    return value as Record<string, unknown>;
}

function record<F extends Fields>(fields: F): Reader<RecordValue<F>> {
    return (value, path) => {
        const input = object(value, path);
        for (const key of Object.keys(input)) {
            requireCheckpoint(Object.prototype.hasOwnProperty.call(fields, key), `${path}.${key}`, 'unknown field');
        }
        const output: Record<string, unknown> = {};
        for (const [key, read] of Object.entries(fields)) {
            const field = `${path}.${key}`;
            requireCheckpoint(Object.prototype.hasOwnProperty.call(input, key), field, 'missing field');
            output[key] = read(input[key], field);
        }
        return output as RecordValue<F>;
    };
}

function list<T>(read: Reader<T>): Reader<T[]> {
    return (value, path) => {
        requireCheckpoint(Array.isArray(value), path, 'expected an array');
        return value.map((entry: unknown, index) => read(entry, `${path}[${index}]`));
    };
}

function pair<T>(read: Reader<T>): Reader<[T, T]> {
    const readList = list(read);
    return (value, path) => {
        const values = readList(value, path);
        requireCheckpoint(values.length === 2, path, 'expected two entries');
        return [values[0], values[1]];
    };
}

function nullable<T>(read: Reader<T>): Reader<T | null> {
    return (value, path) => value === null ? null : read(value, path);
}

function choice<T extends string | number>(...values: readonly T[]): Reader<T> {
    return (value, path) => {
        requireCheckpoint(values.includes(value as T), path, `expected one of ${values.join(', ')}`);
        return value as T;
    };
}

const text: Reader<string> = (value, path) => {
    requireCheckpoint(typeof value === 'string', path, 'expected a string');
    return value;
};
const id: Reader<string> = (value, path) => {
    const result = text(value, path);
    requireCheckpoint(result.trim().length > 0, path, 'expected a nonempty identifier');
    return result;
};
const number: Reader<number> = (value, path) => {
    requireCheckpoint(typeof value === 'number' && Number.isFinite(value), path, 'expected a finite number');
    return value;
};
const bool: Reader<boolean> = (value, path) => {
    requireCheckpoint(typeof value === 'boolean', path, 'expected a boolean');
    return value;
};

function integer(min: number, max = Number.MAX_SAFE_INTEGER): Reader<number> {
    return (value, path) => {
        const result = number(value, path);
        requireCheckpoint(Number.isSafeInteger(result) && result >= min && result <= max, path, `expected an integer from ${min} to ${max}`);
        return result;
    };
}

const count = integer(0);
const serial = integer(1);
const tick = integer(0, MAX_REPRESENTABLE_TICK);
const turn = choice(1, 2, 3);
const replyTurn = choice(2, 3);
const source = choice('rules', 'model', 'fallback');
const classification = choice('passing', 'nearby_stationary', 'shared_location');
const activity = choice(...SCHEDULE_ACTIVITY_TYPES);
const mood = choice(...RESIDENT_MOODS);
const emotion = record({ mood, intensity: integer(0, 100), opinion: text });
const emotionalState: Reader<Value<typeof emotion>> = (value, path) => {
    const state = emotion(value, path);
    const parsed = parseEmotionalEdit(state);
    requireCheckpoint(parsed.ok && parsed.state.opinion === state.opinion, path, 'invalid emotional state');
    return state;
};
const point = record({ x: number, y: number });
const resident = record({
    id, x: number, y: number, facing: choice(...FACING_DIRECTIONS), activity: text,
    intendedActivity: nullable(activity), scheduleEntryId: nullable(text), scheduleFault: nullable(text),
    destinationId: nullable(id), locationId: nullable(id), reservedLocationId: nullable(id),
    slotIndex: nullable(count), path: list(point), waypointIndex: count,
    movement: choice('idle', 'walking', 'waiting'), speed: number,
    arrived: bool, waitTicks: count, routeIndex: count
});
const contact = record({
    encounterId: nullable(serial), residentIds: pair(id), phase: choice('pending', 'active'),
    ticks: serial, classification: nullable(classification), locationId: nullable(id)
});
const lineFields = { turn, speakerId: id, listenerId: id, text, source, spokenTick: tick };
const line = record(lineFields);
const conversationFields = {
    conversationId: serial, encounterId: serial, participantIds: pair(id), locationId: id,
    phase: choice(...CONVERSATION_ACTIVE_PHASES), transcript: list(line), greetingTick: nullable(tick),
    nextDueTick: nullable(count), completionTick: nullable(count), requestId: nullable(id),
    replyRequestId: nullable(id), usesRulesReplies: bool, openingTick: tick
};
const participant = record({
    id, name: text, occupation: text, activity: text,
    personality: record({ traits: list(text), speakingStyle: list(text), interests: list(text) }),
    emotionalState
});
const contextFields = {
    day: serial, time: text, locationId: id, locationName: id, actor: participant, target: participant
};
const requestFields = {
    requestId: id, sessionId: serial, encounterId: serial, actorId: id, targetId: id,
    locationId: id, openingTick: tick, deadlineTick: count
};
const greetingRequest = record({ kind: choice('greeting'), ...requestFields, context: record(contextFields) });
const replyRequestFields = {
    kind: choice('reply'), ...requestFields, conversationId: serial, turn: replyTurn, earliestSpeechTick: count,
};
const replyContextFields = {
    ...contextFields,
    transcript: list(record({ turn, speakerId: id, speakerName: text, listenerId: id, text }))
};
const providerFields = { providerId: text, model: nullable(text) };
const draftFields = { text, ...providerFields, acceptedTick: tick };
const tone = choice(...REPLY_TONES);
const actorAffinity = choice(...RELATIONSHIP_BANDS);
const eventFields = { id: serial, tick, relatedIds: list(id) };
const locationEvent = { actorId: id, locationId: id };
const scheduleEvent = { actorId: id, locationId: nullable(id), scheduleEntryId: nullable(text) };
const encounterEvent = {
    encounterId: serial, residentIds: pair(id), classification,
    locationId: nullable(id), durationTicks: serial
};
const conversationEvent = { conversationId: serial, encounterId: serial, participantIds: pair(id), locationId: id };
const speechEvent = {
    ...locationEvent, conversationId: serial, encounterId: serial, targetId: id, requestId: id,
    text, source, ...providerFields, requestedTick: tick, appliedTick: tick
};

function eventRecord<K extends SimulationEvent['type'], F extends Fields>(type: K, fields: F) {
    return record({ ...fields, ...eventFields, type: choice(type) });
}

const eventReaders = {
    schedule_control: eventRecord('schedule_control', { enabled: bool }),
    destination_assigned: eventRecord('destination_assigned', locationEvent),
    destination_cancelled: eventRecord('destination_cancelled', { ...locationEvent, reason: choice(...ROUTE_CANCEL_REASONS) }),
    arrived: eventRecord('arrived', locationEvent),
    activity_started: eventRecord('activity_started', { ...scheduleEvent, activity }),
    activity_ended: eventRecord('activity_ended', { ...scheduleEvent, activity }),
    activity_interrupted: eventRecord('activity_interrupted', { ...scheduleEvent, activity }),
    destination_unreachable: eventRecord('destination_unreachable', { ...scheduleEvent, reason: text }),
    encounter_started: eventRecord('encounter_started', encounterEvent),
    encounter_updated: eventRecord('encounter_updated', { ...encounterEvent, previousClassification: classification }),
    encounter_ended: eventRecord('encounter_ended', encounterEvent),
    greeting_spoken: eventRecord('greeting_spoken', { ...speechEvent, turn: choice(1) }),
    conversation_reply_spoken: eventRecord('conversation_reply_spoken', { ...speechEvent, turn: replyTurn, tone: nullable(tone) }),
    conversation_started: eventRecord('conversation_started', conversationEvent),
    conversation_completed: eventRecord('conversation_completed', { ...conversationEvent, spokenCount: choice(3) }),
    conversation_interrupted: eventRecord('conversation_interrupted', {
        ...conversationEvent, spokenCount: choice(0, 1, 2, 3), reason: choice(...CONVERSATION_INTERRUPTION_REASONS)
    }),
    relationship_changed: eventRecord('relationship_changed', {
        fromId: id, toId: id, previousScore: integer(-10, 10), score: integer(-10, 10), spokenEventId: serial
    }),
    emotional_state_changed: eventRecord('emotional_state_changed', {
        actorId: id, mood, intensity: integer(0, 100), opinion: text,
        previousMood: mood, previousIntensity: integer(0, 100), previousOpinion: text
    })
} satisfies { [K in SimulationEvent['type']]: Reader<Extract<SimulationEvent, { type: K }>> };

const event: Reader<SimulationEvent> = (value, path) => {
    const type = object(value, path).type;
    requireCheckpoint(typeof type === 'string' && Object.prototype.hasOwnProperty.call(eventReaders, type), `${path}.type`, 'unknown event type');
    return eventReaders[type as SimulationEvent['type']](value, path);
};

const worldFields = {
    tick, mode: choice('manual', 'demo', 'schedule'), greetingMode: choice(...GREETING_MODES),
    decisionSession: serial, residents: list(resident),
    emotions: list(record({ residentId: id, state: emotionalState })),
    contacts: list(contact), consumedEncounterIds: list(serial),

    retiredRequests: list(record({ requestId: id, sessionId: serial, reason: choice(...GREETING_REJECTION_REASONS) })),
    nextEncounterId: serial, nextConversationId: serial, nextReplySerial: serial,
};
const legacyReplyEvent = eventRecord('conversation_reply_spoken', { ...speechEvent, turn: replyTurn });
const legacyEvent = (value: unknown, path: string) => {
    if (object(value, path).type === 'conversation_reply_spoken') {
        return legacyReplyEvent(value, path);
    }
    const parsed = event(value, path);
    requireCheckpoint(parsed.type !== 'relationship_changed', path + '.type', 'unknown v1 event type');
    return parsed;
};
const legacyEnvelope = record({
    format: choice(CHECKPOINT_FORMAT), schemaVersion: choice(1), villageRevision: id, runId: id,
    world: record({
        ...worldFields,
        conversations: list(record(conversationFields)), greetingRequests: list(greetingRequest),
        replies: list(record({ request: record({ ...replyRequestFields, context: record(replyContextFields) }), draft: nullable(record(draftFields)) })),
        journal: record({ events: list(legacyEvent), nextEventId: serial })
    })
});
const relationshipWorldFields = {
    ...worldFields,
    conversations: list(record({ ...conversationFields, transcript: list(record({ ...lineFields, tone: nullable(tone) })) })),
    greetingRequests: list(record({ kind: choice('greeting'), ...requestFields, context: record({ ...contextFields, actorAffinity }) })),
    relationships: list(record({ fromId: id, toId: id, score: integer(-10, 10) })),
    journal: record({ events: list(event), nextEventId: serial })
};
const relationshipReplyContextFields = { ...replyContextFields, actorAffinity };
const replyDraft = nullable(record({ ...draftFields, tone }));
const envelopeFields = { format: choice(CHECKPOINT_FORMAT), villageRevision: id, runId: id };
const relationshipEnvelope = record({
    ...envelopeFields, schemaVersion: choice(2),
    world: record({
        ...relationshipWorldFields,
        replies: list(record({
            request: record({ ...replyRequestFields, context: record(relationshipReplyContextFields) }),
            draft: replyDraft
        }))
    })
});

const memoryQuote: Reader<string> = (value, path) => {
    const quote = text(value, path);
    requireCheckpoint(validSpokenText(quote, 2), path, 'expected exact valid spoken text');
    return quote;
};
const memoryQuoteFields = { text: memoryQuote, tone, source: choice('rules', 'model') };
const recallRows = list(record(memoryQuoteFields));
const memoryRecall: Reader<Value<typeof recallRows>> = (value, path) => {
    requireCheckpoint(Array.isArray(value) && value.length <= MEMORY_LIMITS.perReply, path, 'too many recalled memories');
    const rows = recallRows(value, path);
    requireCheckpoint(recallFitsByteLimit(rows), path, 'recalled memories exceed the serialized byte limit');
    const keys = new Set(rows.map(({ source, tone, text }) => JSON.stringify([source, tone, text])));
    requireCheckpoint(keys.size === rows.length, path, 'duplicate recalled memory');
    return rows;
};
const memoryEvidence = record({ eventId: serial, conversationId: serial, turn: replyTurn, tick });
const memory = record({
    id: serial, ownerId: id, counterpartId: id, ...memoryQuoteFields,
    importance: integer(1, MAX_MEMORY_IMPORTANCE),
    first: memoryEvidence, latestReinforcement: nullable(memoryEvidence)
});
const envelope = record({
    ...envelopeFields, schemaVersion: choice(CHECKPOINT_VERSION),
    world: record({
        ...relationshipWorldFields,
        replies: list(record({
            request: record({
                ...replyRequestFields, context: record({ ...relationshipReplyContextFields, memories: memoryRecall })
            }),
            draft: replyDraft
        })),
        memories: list(memory)
    })
});

export type WorldCheckpoint = Value<typeof envelope>;
export type CheckpointWorld = WorldCheckpoint['world'];
type LegacyCheckpoint = Value<typeof legacyEnvelope>;
type RelationshipCheckpoint = Value<typeof relationshipEnvelope>;
export type RelationshipCheckpointWorld = RelationshipCheckpoint['world'];
export type ReadableWorldCheckpoint = WorldCheckpoint | RelationshipCheckpoint | LegacyCheckpoint;

export function validSpokenText(value: string, turn: number): boolean {
    const parsed = turn === 1
        ? parseGreetingReply({ action: 'greet', text: value })
        : parseConversationReply({ action: 'reply', text: value, tone: 'neutral' });
    return parsed.ok && parsed.text === value;
}

/**
 * Check the work and size before processing object inputs. Reject values JSON
 * would silently coerce, as well as accessors, sparse arrays and cycles.
 */
function inspectJson(value: unknown): void {
    let budget = MAX_CHECKPOINT_BYTES;
    const utf8 = new TextEncoder();
    const ancestors = new Set<object>();
    const charge = (amount: number) => {
        budget -= amount;
        requireCheckpoint(budget >= 0, '$', 'checkpoint exceeds the 4 MiB size limit');
    };
    const visit = (entry: unknown, depth: number) => {
        requireCheckpoint(depth <= 24, '$', 'checkpoint nesting is too deep');
        if (entry === null || typeof entry === 'boolean' || typeof entry === 'number') {
            requireCheckpoint(typeof entry !== 'number' || Number.isFinite(entry), '$', 'expected finite JSON numbers');
            charge(String(entry).length);
            return;
        }
        if (typeof entry === 'string') {
            charge(entry.length);
            charge(utf8.encode(JSON.stringify(entry)).length - entry.length);
            return;
        }
        requireCheckpoint(typeof entry === 'object', '$', 'expected JSON data');
        const array = Array.isArray(entry);
        const prototype: unknown = Object.getPrototypeOf(entry);
        requireCheckpoint(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null,
            '$', 'expected plain JSON objects and arrays');
        requireCheckpoint(!ancestors.has(entry), '$', 'checkpoint contains a cycle');
        ancestors.add(entry);
        charge(2);
        if (array) {
            requireCheckpoint(entry.length <= budget, '$', 'checkpoint array exceeds the size limit');
        }
        const keys = Reflect.ownKeys(entry);
        requireCheckpoint(!array || keys.length === entry.length + 1, '$', 'expected a dense JSON array');
        for (const [index, key] of keys.entries()) {
            if (array && key === 'length') {
                continue;
            }
            requireCheckpoint(typeof key === 'string' && (!array || key === String(index)), '$', 'invalid JSON key');
            const field = Object.getOwnPropertyDescriptor(entry, key);
            requireCheckpoint(field?.enumerable && 'value' in field, '$', 'expected plain JSON fields');
            if (index > 0) {
                charge(1);
            }
            if (!array) {
                visit(key, depth + 1);
                charge(1);
            }
            visit(field.value, depth + 1);
        }
        ancestors.delete(entry);
    };
    visit(value, 0);
}

export function decodeWorldCheckpoint(input: unknown): ReadableWorldCheckpoint {
    let value: unknown = input;
    if (typeof input === 'string') {
        requireCheckpoint(input.length <= MAX_CHECKPOINT_BYTES && new TextEncoder().encode(input).length <= MAX_CHECKPOINT_BYTES,
            '$', 'checkpoint exceeds the 4 MiB size limit');
        try {
            value = JSON.parse(input) as unknown;
        } catch {
            throw new InvalidCheckpointError('Invalid checkpoint at $: malformed JSON');
        }
    }
    inspectJson(value);
    const header = object(value, '$');
    requireCheckpoint(header.format === CHECKPOINT_FORMAT, '$.format', 'unrecognized save format');
    if (typeof header.schemaVersion === 'number' && Number.isInteger(header.schemaVersion)
        && header.schemaVersion !== CHECKPOINT_VERSION && header.schemaVersion !== 2 && header.schemaVersion !== 1) {
        throw new IncompatibleCheckpointError('Invalid checkpoint at $.schemaVersion: unsupported save version');
    }
    if (header.schemaVersion === 1) {
        return legacyEnvelope(value, '$');
    }
    if (typeof header.villageRevision === 'string' && header.villageRevision.startsWith('rules-2-')) {
        throw new IncompatibleCheckpointError('This save uses the unpublished M013.2 development format.');
    }
    return header.schemaVersion === 2 ? relationshipEnvelope(value, '$') : envelope(value, '$');
}

export function normalizeLegacyWorld(legacy: LegacyCheckpoint): RelationshipCheckpointWorld {
    const { world } = legacy;
    const withAffinity = <T extends { context: object }>(request: T) => ({
        ...request, context: { ...request.context, actorAffinity: 'neutral' as const }
    });
    return {
        ...world,
        relationships: [],
        conversations: world.conversations.map(conversation => ({
            ...conversation, transcript: conversation.transcript.map(line => ({ ...line, tone: null }))
        })),
        greetingRequests: world.greetingRequests.map(request => withAffinity(request)),
        replies: world.replies.map(({ request, draft }) => ({
            request: withAffinity(request), draft: draft === null ? null : { ...draft, tone: 'neutral' }
        })),
        journal: {
            ...world.journal,
            events: world.journal.events.map(entry => entry.type === 'conversation_reply_spoken'
                ? { ...entry, tone: null } : entry)
        }
    };
}

export function initializeCheckpointMemories(world: RelationshipCheckpointWorld): CheckpointWorld {
    return {
        ...world,
        memories: [],
        replies: world.replies.map(({ request, draft }) => ({
            request: { ...request, context: { ...request.context, memories: [] } }, draft
        }))
    };
}

export function encodeWorldCheckpoint(checkpoint: WorldCheckpoint): string {
    return JSON.stringify(decodeWorldCheckpoint(checkpoint));
}
