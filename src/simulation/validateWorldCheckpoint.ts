import { relationshipBand } from './relationships';
import { MEMORY_BASE_IMPORTANCE, MEMORY_LIMITS, type IndividualMemory } from './individualMemories';
import { parseEmotionalEdit } from '../shared/emotions';
import { personalitySnapshotFor } from '../shared/personalities';
import type { CharacterState, SpawnMarker } from './characters';
import { requireCheckpoint, validSpokenText, type RelationshipCheckpointWorld, type WorldCheckpoint } from './checkpointSchema';
import {
    completionTick, conversationPermission, conversationReplyText, DEFAULT_RETIRED_REQUEST_LIMIT, listenerForTurn,
    nextTurnTick, replyRequestId, speakerForTurn
} from './conversations';
import { DEMO_ROUTES, DEMO_WAIT_TICKS } from './demoRoutes';
import { externalGreetingRequestId, greetingRequestId, greetingText, RULES_GREETING_PROVIDER } from './greetings';
import type { PixelRect } from './navigation/footprints';
import { segmentClear, type WorldPoint } from './navigation/pathfinding';
import type { StandingSlot } from './navigation/standingSlots';
import { tileIndexForPoint, type WalkMap } from './navigation/walkability';
import type { SimulationEvent } from './events';
import { logicalLocationId } from './presence';
import { SCHEDULE_ACTIVITY_TYPES, type DailySchedule } from './schedules';
import { formatTime, timeAtTick } from './SimulationClock';

interface Village {
    residents: readonly CharacterState[];
    markers: readonly SpawnMarker[];
    walk: WalkMap | undefined;
    collision: readonly PixelRect[];
    slots: ReadonlyMap<string, readonly StandingSlot[]>;
    schedules: readonly DailySchedule[];
    eventHistoryLimit: number;
    encounterConfirmTicks: number;
    greetingDeadlineTicks: number;
}

const check: typeof requireCheckpoint = requireCheckpoint;

function unique<T>(seen: Set<T>, key: T, path: string): void {
    check(!seen.has(key), path, 'duplicate identifier or reservation');
    seen.add(key);
}

function equalList<T>(left: readonly T[], right: readonly T[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}

function samePoint(a: WorldPoint, b: WorldPoint): boolean {
    return a.x === b.x && a.y === b.y;
}

function historicalSession(requestId: string, currentSession: number, path: string): number {
    const session = Number(requestId.split(':')[1]);
    check(Number.isSafeInteger(session) && session >= 1 && session <= currentSession, path, 'invalid decision generation');
    return session;
}

/** Movement uses fractional steps. Allow the rounding from repeated steps along a segment. */
function pointOnSegment(position: WorldPoint, start: WorldPoint, end: WorldPoint): boolean {
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const progress = Math.hypot(position.x - start.x, position.y - start.y);
    const remaining = Math.hypot(end.x - position.x, end.y - position.y);
    return Math.abs(progress + remaining - length) < 1e-6;
}

function validateResidents(state: RelationshipCheckpointWorld, village: Village) {
    const roster = new Map(village.residents.map((resident) => [resident.id, resident]));
    const markers = new Map(village.markers.map((marker) => [marker.locationId, marker]));
    const schedules = new Map(village.schedules.map((schedule) => [schedule.characterId, schedule.entries]));
    const claims = new Set<string>();
    check(state.residents.length === roster.size, 'world.residents', 'resident count differs from the roster');

    for (const [index, resident] of state.residents.entries()) {
        const path = `world.residents[${index}]`;
        const initial = village.residents[index];
        check(resident.id === initial.id, `${path}.id`, 'resident IDs must match the roster in order');
        check(resident.speed === initial.speed, `${path}.speed`, 'speed differs from the simulation setting');
        const entry = schedules.get(resident.id)?.find((item) => item.id === resident.scheduleEntryId);
        check(resident.scheduleEntryId === null || entry !== undefined, `${path}.scheduleEntryId`, 'unknown schedule entry');
        check(resident.locationId === null || markers.has(resident.locationId), `${path}.locationId`, 'unknown location');
        check(resident.destinationId === null || markers.has(resident.destinationId)
            || (resident.scheduleFault !== null && resident.destinationId === entry?.locationId),
        `${path}.destinationId`, 'unknown destination');
        check(state.mode === 'schedule' || (resident.scheduleEntryId === null
            && resident.intendedActivity === null && resident.scheduleFault === null), path, 'schedule state requires schedule mode');
        if (entry) {
            check(resident.intendedActivity === entry.activity && resident.destinationId === entry.locationId,
                path, 'schedule activity or destination disagrees with its entry');
        }
        check(resident.activity === initial.activity || resident.activity === 'idle'
            || resident.activity === 'walking' || resident.activity === entry?.activity, `${path}.activity`, 'unknown performed activity');

        const route = DEMO_ROUTES.find((item) => item.characterId === resident.id);
        check(resident.routeIndex === 0 || (state.mode === 'demo' && route && resident.routeIndex < route.stops.length),
            `${path}.routeIndex`, 'invalid demo route progress');
        const waiting = resident.movement === 'waiting';
        check(waiting
            ? state.mode === 'demo' && resident.arrived && resident.waitTicks > 0 && resident.waitTicks <= DEMO_WAIT_TICKS
                && resident.destinationId === route?.stops[resident.routeIndex] && resident.activity === 'idle'
            : resident.waitTicks === 0, `${path}.waitTicks`, 'inconsistent demo wait state');

        const walk = village.walk;
        check(walk, path, 'resident requires a walk map');
        for (const [pointIndex, point] of [resident, ...resident.path].entries()) {
            const tile = tileIndexForPoint(walk, point.x, point.y);
            check(tile !== null && walk.blocked[tile] === false, pointIndex === 0 ? path : `${path}.path[${pointIndex - 1}]`,
                'position must be in a walkable map cell');
        }
        const walking = resident.movement === 'walking';
        check(walking ? resident.waypointIndex < resident.path.length && !resident.arrived
            && resident.locationId === null && resident.activity === 'walking'
            : resident.waypointIndex === resident.path.length, `${path}.waypointIndex`, 'inconsistent movement progress');
        if (resident.path.length > 0 && !walking) {
            check(samePoint(resident, resident.path[resident.path.length - 1]) || !resident.arrived,
                `${path}.path`, 'completed route must end at the resident position');
        }
        for (let waypoint = 1; waypoint < resident.path.length; waypoint += 1) {
            check(segmentClear(walk, village.collision, resident.path[waypoint - 1], resident.path[waypoint]),
                `${path}.path[${waypoint}]`, 'route segment crosses blocked geometry');
        }
        if (walking) {
            check(segmentClear(walk, village.collision, resident, resident.path[resident.waypointIndex]),
                `${path}.waypointIndex`, 'next route segment crosses blocked geometry');
            if (resident.waypointIndex > 0) {
                check(pointOnSegment(resident, resident.path[resident.waypointIndex - 1], resident.path[resident.waypointIndex]),
                    `${path}.waypointIndex`, 'resident position is off the current route segment');
            }
        }

        const { reservedLocationId, slotIndex } = resident;
        check((reservedLocationId === null) === (slotIndex === null), path, 'reservation needs both a location and a slot');
        if (reservedLocationId === null || slotIndex === null) {
            check(!walking && !waiting, path, 'travelling or waiting requires a reserved destination');
            continue;
        }
        const slot = village.slots.get(reservedLocationId)?.[slotIndex]
            ?? (slotIndex === 0 && resident.arrived && reservedLocationId === initial.spawnId
                ? markers.get(reservedLocationId) : undefined);
        check(slot, `${path}.slotIndex`, 'unknown standing slot');
        // World deliberately permits overlapping at the marker when no reachable free slot is found.
        if (slotIndex !== 0) {
            unique(claims, JSON.stringify([reservedLocationId, slotIndex]), `${path}.slotIndex`);
        }
        if (walking) {
            check(resident.destinationId === reservedLocationId && samePoint(resident.path[resident.path.length - 1], slot),
                `${path}.path`, 'route must end at the reserved destination slot');
        }
        if (resident.arrived) {
            check(resident.locationId === reservedLocationId, path, 'arrived resident must occupy the reserved location');
            check(resident.destinationId === reservedLocationId || resident.destinationId === null,
                `${path}.destinationId`, 'arrived resident has a conflicting destination');
            check(samePoint(resident, slot), `${path}.slotIndex`, 'arrived resident is not at the reserved standing slot');
        }
    }
    check(state.emotions.length === roster.size, 'world.emotions', 'missing resident emotional state');
    const emos = new Set<string>();
    for (const { residentId } of state.emotions) {
        check(roster.has(residentId), 'world.emotions', `unknown resident ${residentId}`);
        unique(emos, residentId, 'world.emotions');
    }
    return { roster, markers, schedules };
}

type References = ReturnType<typeof validateResidents>;
type Conversation = RelationshipCheckpointWorld['conversations'][number];

function validateContacts(state: RelationshipCheckpointWorld, { roster, markers }: References, confirmTicks: number) {
    const ids = new Map<number, RelationshipCheckpointWorld['contacts'][number]>();
    const pairs = new Set<string>();
    const order = [...roster.keys()];
    let previousPair = -1;
    for (const [index, contact] of state.contacts.entries()) {
        const path = `world.contacts[${index}]`;
        const [left, right] = contact.residentIds.map((id) => order.indexOf(id));
        check(left >= 0 && right > left, `${path}.residentIds`, 'invalid encounter pair or roster order');
        const pairOrder = left * order.length + right;
        check(pairOrder > previousPair, `${path}.residentIds`, 'encounters must be in unique roster-pair order');
        previousPair = pairOrder;
        unique(pairs, JSON.stringify(contact.residentIds), `${path}.residentIds`);
        check(contact.ticks <= state.tick, `${path}.ticks`, 'encounter duration exceeds elapsed ticks');
        if (contact.phase === 'pending') {
            check(contact.encounterId === null && contact.classification === null && contact.locationId === null
                && contact.ticks < confirmTicks, path, 'forming encounter has confirmed state');
        } else {
            const id = contact.encounterId;
            check(id !== null && id < state.nextEncounterId && !ids.has(id), `${path}.encounterId`, 'invalid or duplicate encounter ID');
            check(contact.ticks >= confirmTicks && contact.classification !== null, path, 'incomplete confirmed encounter');
            check(contact.classification === 'shared_location'
                ? contact.locationId !== null && markers.has(contact.locationId) : contact.locationId === null,
            `${path}.locationId`, 'invalid encounter location');
            ids.set(id, contact);
        }
    }
    const consumed = new Set<number>();
    for (const id of state.consumedEncounterIds) {
        check(ids.has(id), 'world.consumedEncounterIds', 'unknown confirmed encounter');
        unique(consumed, id, 'world.consumedEncounterIds');
    }
    return { ids, consumed };
}

type Request = RelationshipCheckpointWorld['greetingRequests'][number] | RelationshipCheckpointWorld['replies'][number]['request'];

function validateRequestContext(request: Request, conversation: Conversation, { roster }: References, path: string): void {
    const time = timeAtTick(request.openingTick);
    const { context } = request;
    check(context.day === time.day && context.time === formatTime(time)
        && context.locationId === request.locationId && context.locationName === request.locationId,
    `${path}.context`, 'request time or location does not match its context');
    check(request.actorId === speakerForTurn(conversation.participantIds, request.kind === 'greeting' ? 1 : request.turn)
        && request.targetId === listenerForTurn(conversation.participantIds, request.kind === 'greeting' ? 1 : request.turn),
    path, 'request participants do not match the conversation turn');
    check(context.actor.id === request.actorId && context.target.id === request.targetId, `${path}.context`, 'request context has different participants');
    for (const participant of [context.actor, context.target]) {
        const resident = roster.get(participant.id);
        const personality = personalitySnapshotFor(participant.id);
        check(resident && participant.name === resident.name && participant.occupation === resident.occupation
            && (participant.activity === resident.activity || participant.activity === 'idle'
                || SCHEDULE_ACTIVITY_TYPES.some((activity) => activity === participant.activity))
            && equalList(participant.personality.traits, personality.traits)
            && equalList(participant.personality.interests, personality.interests)
            && equalList(participant.personality.speakingStyle, personality.speakingStyle),
        `${path}.context`, 'participant snapshot does not match the roster');
    }
    if (request.kind === 'reply') {
        check(request.context.transcript.length === conversation.transcript.length
            && request.context.transcript.every((line, index) => {
                const spoken = conversation.transcript[index];
                return line.turn === spoken.turn && line.speakerId === spoken.speakerId && line.listenerId === spoken.listenerId
                    && line.text === spoken.text && line.speakerName === roster.get(line.speakerId)?.name;
            }), `${path}.context.transcript`, 'expected the same already-spoken lines');
    }
}

function validateConversations(state: RelationshipCheckpointWorld, village: Village, refs: References) {
    const contacts = validateContacts(state, refs, village.encounterConfirmTicks);
    const conversations = new Map<number, Conversation>();
    const reserved = new Set<string>();
    const encounterIds = new Set<number>();
    const residents = state.residents.map((resident) => ({ ...resident, locationId: logicalLocationId(resident) }));
    for (const [index, conversation] of state.conversations.entries()) {
        const path = `world.conversations[${index}]`;
        const { conversationId, encounterId, openingTick, transcript, participantIds, phase } = conversation;
        const contact = contacts.ids.get(encounterId);
        check(conversationId < state.nextConversationId && !conversations.has(conversationId), `${path}.conversationId`,
            'invalid or duplicate conversation ID');
        check(contact && contacts.consumed.has(encounterId) && equalList(contact.residentIds, participantIds)
            && conversationPermission(contact, residents, conversation.locationId).ok,
        path, 'conversation has no eligible matching encounter');
        check(openingTick <= state.tick, `${path}.openingTick`, 'conversation starts in the future');
        unique(encounterIds, encounterId, `${path}.encounterId`);
        for (const resident of participantIds) {
            unique(reserved, resident, `${path}.participantIds`);
        }
        conversations.set(conversationId, conversation);

        for (const [lineIndex, line] of transcript.entries()) {
            check(validSpokenTone(line.turn, line.source, line.tone), `${path}.transcript[${lineIndex}].tone`, 'invalid spoken tone');
            const target = refs.roster.get(line.listenerId);
            const rulesText = line.turn === 1
                ? greetingText(target?.name ?? line.listenerId, timeAtTick(line.spokenTick).hour)
                : conversationReplyText(line.turn);
            check(line.turn === lineIndex + 1 && line.speakerId === speakerForTurn(participantIds, line.turn)
                && line.listenerId === listenerForTurn(participantIds, line.turn)
                && line.spokenTick >= openingTick && line.spokenTick <= state.tick
                && (lineIndex === 0 || line.spokenTick === nextTurnTick(transcript[lineIndex - 1].spokenTick))
                && (line.source === 'model' ? validSpokenText(line.text, line.turn) : line.text === rulesText),
            `${path}.transcript[${lineIndex}]`, 'invalid spoken turn or timing');
        }
        const last = transcript[transcript.length - 1];
        check(conversation.greetingTick === (transcript[0]?.spokenTick ?? null), `${path}.greetingTick`, 'does not match spoken greeting');
        if (conversation.requestId !== null) {
            const generation = phase === 'awaiting_greeting' ? state.decisionSession
                : historicalSession(conversation.requestId, state.decisionSession, `${path}.requestId`);
            check(conversation.requestId === externalGreetingRequestId(generation, encounterId),
                `${path}.requestId`, 'invalid greeting request ID');
        }
        if (transcript[0]) {
            check((conversation.requestId === null) === (transcript[0].source === 'rules'),
                `${path}.requestId`, 'greeting origin disagrees with its request ID');
        }
        switch (phase) {
            case 'awaiting_greeting':
                check(!last && conversation.requestId !== null && conversation.replyRequestId === null
                    && conversation.nextDueTick === null && conversation.completionTick === null && !conversation.usesRulesReplies,
                path, 'invalid pending greeting phase');
                break;
            case 'between_turns':
                check(last && transcript.length < 3 && conversation.completionTick === null
                    && conversation.nextDueTick === nextTurnTick(last.spokenTick) && conversation.nextDueTick > state.tick
                    && (!conversation.usesRulesReplies || conversation.replyRequestId === null),
                path, 'invalid between-turn phase');
                break;
            case 'closing':
                check(transcript.length === 3 && conversation.nextDueTick === null && conversation.replyRequestId === null
                    && conversation.completionTick === completionTick(last.spokenTick) && conversation.completionTick > state.tick,
                path, 'invalid closing phase');
                break;
        }
    }
    return conversations;
}

function validateRequests(state: RelationshipCheckpointWorld, village: Village, refs: References, conversations: Map<number, Conversation>): void {
    const live = new Set<string>();
    const replySerials = new Set<number>();
    const checkRequest = (request: Request, conversation: Conversation, path: string) => {
        unique(live, request.requestId, `${path}.requestId`);
        check(request.encounterId === conversation.encounterId
            && request.locationId === conversation.locationId && request.openingTick <= state.tick && request.deadlineTick > state.tick,
        path, 'inconsistent request encounter, location or deadline');
        validateRequestContext(request, conversation, refs, path);
    };
    const byEncounter = new Map([...conversations.values()].map((conversation) => [conversation.encounterId, conversation]));
    for (const [index, request] of state.greetingRequests.entries()) {
        const path = `world.greetingRequests[${index}]`;
        const conversation = byEncounter.get(request.encounterId);
        check(conversation?.phase === 'awaiting_greeting' && request.requestId === conversation.requestId
            && request.sessionId === state.decisionSession && request.openingTick === conversation.openingTick
            && request.deadlineTick === request.openingTick + village.greetingDeadlineTicks,
        path, 'greeting does not match the awaiting conversation');
        checkRequest(request, conversation, path);
    }
    for (const [index, { request, draft }] of state.replies.entries()) {
        const path = `world.replies[${index}]`;
        const conversation = conversations.get(request.conversationId);
        check(conversation?.phase === 'between_turns' && request.requestId === conversation.replyRequestId
            && request.turn === conversation.transcript.length + 1
            && request.openingTick >= conversation.transcript[conversation.transcript.length - 1].spokenTick
            && request.earliestSpeechTick === conversation.nextDueTick && request.deadlineTick === conversation.nextDueTick,
        path, 'reply does not match the active conversation turn');
        check(draft === null ? request.sessionId === state.decisionSession : request.sessionId <= state.decisionSession,
            `${path}.request.sessionId`, 'invalid decision generation for this reply');
        const serial = Number(request.requestId.split(':')[4]);
        check(Number.isSafeInteger(serial) && serial > 0 && serial < state.nextReplySerial
            && request.requestId === replyRequestId(request.sessionId, request.conversationId, request.turn, serial),
        `${path}.request.requestId`, 'invalid reply ID or serial');
        unique(replySerials, serial, `${path}.request.requestId`);
        checkRequest(request, conversation, `${path}.request`);
        if (draft !== null) {
            check(draft.acceptedTick >= request.openingTick && draft.acceptedTick <= state.tick
                && draft.providerId.length > 0 && validSpokenText(draft.text, request.turn), `${path}.draft`, 'invalid accepted reply');
        }
    }
    for (const conversation of conversations.values()) {
        if (conversation.phase === 'awaiting_greeting') {
            check(conversation.requestId !== null && live.has(conversation.requestId), 'world.greetingRequests', 'missing pending greeting');
        }
        if (conversation.replyRequestId !== null) {
            check(live.has(conversation.replyRequestId), 'world.replies', 'missing pending reply');
        }
    }
    check(state.retiredRequests.length <= DEFAULT_RETIRED_REQUEST_LIMIT, 'world.retiredRequests', 'retired request limit exceeded');
    for (const [index, request] of state.retiredRequests.entries()) {
        const path = `world.retiredRequests[${index}]`;
        check(request.sessionId === state.decisionSession, `${path}.sessionId`, 'retired request belongs to another simulation session');
        const [kind, , target, turn, serial] = request.requestId.split(':');
        const targetId = Number(target);
        const sequence = Number(serial);
        check(Number.isSafeInteger(targetId) && targetId > 0 && (kind === 'greeting'
            ? targetId < state.nextEncounterId && request.requestId === externalGreetingRequestId(state.decisionSession, targetId)
            : kind === 'reply' && targetId < state.nextConversationId && (turn === '2' || turn === '3')
                && Number.isSafeInteger(sequence) && sequence > 0 && sequence < state.nextReplySerial
                && request.requestId === replyRequestId(state.decisionSession, targetId, turn === '2' ? 2 : 3, sequence)),
        `${path}.requestId`, 'invalid retired request ID');
        if (kind === 'reply') {
            unique(replySerials, sequence, `${path}.requestId`);
        }
        unique(live, request.requestId, `${path}.requestId`);
    }
}

function validSpokenTone(turn: number, source: SpeechEvent['source'], tone: string | null): boolean {
    return turn === 1 ? tone === null : tone === null || source === 'model'
        || tone === (source === 'rules' ? 'friendly' : 'neutral');
}

type SpeechEvent = Extract<SimulationEvent, { type: 'greeting_spoken' | 'conversation_reply_spoken' }>;

function validateSpokenEvent(event: SpeechEvent, state: RelationshipCheckpointWorld, refs: References, path: string): void {
    check(event.appliedTick === event.tick && event.requestedTick <= event.tick && event.providerId.length > 0,
        path, 'invalid recorded speech timing or provenance');
    if (event.source === 'model') {
        check(validSpokenText(event.text, event.turn), `${path}.text`, 'invalid recorded model line');
    } else {
        const rulesText = event.turn === 1
            ? greetingText(refs.roster.get(event.targetId)?.name ?? event.targetId, timeAtTick(event.appliedTick).hour)
            : conversationReplyText(event.turn);
        check(event.text === rulesText && event.providerId === RULES_GREETING_PROVIDER && event.model === null,
            path, 'invalid recorded rules or fallback line');
    }
    if (event.type === 'conversation_reply_spoken') {
        check(validSpokenTone(event.turn, event.source, event.tone), path, 'invalid recorded reply tone');
    }
    const idPath = `${path}.requestId`;
    if (event.turn === 1) {
        const expected = event.source === 'rules' ? greetingRequestId(event.encounterId)
            : externalGreetingRequestId(historicalSession(event.requestId, state.decisionSession, idPath), event.encounterId);
        check(event.requestId === expected, idPath, 'invalid spoken greeting request ID');
        return;
    }
    if (event.source === 'rules') {
        check(event.requestId === `rules-reply:${event.conversationId}:${event.turn}`, idPath, 'invalid rules reply ID');
        return;
    }
    const generation = historicalSession(event.requestId, state.decisionSession, idPath);
    const missed = `reply:${generation}:${event.conversationId}:${event.turn}:missed`;
    if (event.source === 'fallback' && event.requestId === missed) {
        return;
    }
    const serial = Number(event.requestId.split(':')[4]);
    check(Number.isSafeInteger(serial) && serial > 0 && serial < state.nextReplySerial
        && event.requestId === replyRequestId(generation, event.conversationId, event.turn, serial),
    idPath, 'invalid spoken reply request ID or serial');
}

function validateJournal(state: RelationshipCheckpointWorld, limit: number, refs: References, active: Map<number, Conversation>): void {
    const { events, nextEventId } = state.journal;
    check(events.length === Math.min(limit, nextEventId - 1), 'world.journal', 'expected the complete retained suffix of the event journal');
    const truncated = nextEventId - events.length > 1;
    let lastEncounterId = truncated ? null : 0;
    let lastConversationId = truncated ? null : 0;
    let lastTick = 0;
    const recent = new Map<number, {
        encounterId: number; locationId: string; participants: readonly string[];
        turn: number | null; ended: boolean;
    }>();
    for (const [index, event] of events.entries()) {
        const path = `world.journal.events[${index}]`;
        check(event.id === nextEventId - events.length + index, `${path}.id`, 'event IDs must be contiguous and agree with the next event ID');
        check(event.tick >= lastTick && event.tick <= state.tick, `${path}.tick`, 'event ticks must be ordered and within the saved time');
        lastTick = event.tick;
        const pair = 'residentIds' in event ? event.residentIds : 'participantIds' in event ? event.participantIds
            : 'targetId' in event ? (event.turn === 2 ? [event.targetId, event.actorId] : [event.actorId, event.targetId]) : [];
        check(pair.length === 0 || pair[0] !== pair[1], path, 'event participants must be distinct');
        const related = event.type === 'relationship_changed' ? [event.fromId, event.toId]
            : event.type === 'emotional_state_changed' ? [event.actorId] : pair;
        check(equalList(event.relatedIds, related), `${path}.relatedIds`, 'event relations disagree with participants');
        for (const resident of [...event.relatedIds, ...pair, ...('actorId' in event ? [event.actorId] : [])]) {
            check(refs.roster.has(resident), path, `unknown event resident ${resident}`);
        }
        if ('locationId' in event && event.locationId !== null) {
            check(refs.markers.has(event.locationId) || (event.type === 'destination_unreachable'
                && refs.schedules.get(event.actorId)?.some((entry) => entry.id === event.scheduleEntryId && entry.locationId === event.locationId)),
            `${path}.locationId`, 'unknown event location');
        }
        if ('scheduleEntryId' in event && event.scheduleEntryId !== null) {
            check(refs.schedules.get(event.actorId)?.some((entry) => entry.id === event.scheduleEntryId),
                `${path}.scheduleEntryId`, 'unknown event schedule entry');
        }
        if ('encounterId' in event) {
            check(event.encounterId < state.nextEncounterId, `${path}.encounterId`, 'event ID exceeds encounter allocation');
        }
        if (event.type === 'encounter_started') {
            check(lastEncounterId === null || event.encounterId === lastEncounterId + 1, `${path}.encounterId`,
                'encounter allocations must be consecutive');
            lastEncounterId = event.encounterId;
        }
        if ('conversationId' in event) {
            const { conversationId, encounterId, locationId } = event;
            check(conversationId < state.nextConversationId, `${path}.conversationId`, 'event ID exceeds conversation allocation');
            const previous = recent.get(conversationId);
            const started = event.type === 'conversation_started';
            if (started) {
                check(lastConversationId === null || conversationId === lastConversationId + 1, `${path}.conversationId`,
                    'conversation allocations must be consecutive');
                lastConversationId = conversationId;
            }
            if (previous) {
                check(!started && !previous.ended && previous.encounterId === encounterId
                    && previous.locationId === locationId && equalList(pair, previous.participants),
                path, 'conversation event disagrees with its retained history');
            } else {
                check(started || truncated, path, 'missing conversation start from complete history');
            }
            const ended = event.type === 'conversation_completed' || event.type === 'conversation_interrupted';
            const turn = 'turn' in event ? event.turn : started ? 0 : previous?.turn ?? null;
            if ('turn' in event && previous?.turn != null) {
                check(turn === previous.turn + 1, `${path}.turn`, 'spoken turns must be consecutive');
            }
            if (ended && turn !== null) {
                check(event.spokenCount === turn, `${path}.spokenCount`, 'spoken count disagrees with retained turns');
            }
            const live = active.get(conversationId);
            if (live) {
                check(!ended && live.encounterId === encounterId && live.locationId === locationId
                    && equalList(pair, live.participantIds) && (!started || live.openingTick === event.tick),
                path, 'conversation event disagrees with the active conversation');
            }
            recent.set(conversationId, { encounterId, locationId, participants: pair, turn, ended });
        }
        if ('durationTicks' in event) {
            check(event.durationTicks <= event.tick && (event.classification === 'shared_location') === (event.locationId !== null),
                path, 'invalid encounter event duration or classification');
        }
        if ('appliedTick' in event) {
            validateSpokenEvent(event, state, refs, path);
            const conversation = active.get(event.conversationId);
            if (conversation) {
                const line = conversation.transcript[event.turn - 1];
                check(line && line.tone === (event.type === 'conversation_reply_spoken' ? event.tone : null)
                    && conversation.encounterId === event.encounterId && conversation.locationId === event.locationId
                    && line.speakerId === event.actorId && line.listenerId === event.targetId && line.text === event.text
                    && line.source === event.source && line.spokenTick === event.appliedTick,
                path, 'recorded speech disagrees with the active transcript');
            }
        }
        if (event.type === 'emotional_state_changed') {
            const previous = parseEmotionalEdit({
                mood: event.previousMood, intensity: event.previousIntensity, opinion: event.previousOpinion
            });
            const current = parseEmotionalEdit({ mood: event.mood, intensity: event.intensity, opinion: event.opinion });
            check(previous.ok && previous.state.opinion === event.previousOpinion && current.ok && current.state.opinion === event.opinion,
                path, 'invalid journal emotional state');
        }
    }
    for (const [conversationId, history] of recent) {
        check(history.ended || active.has(conversationId), 'world.conversations', 'retained dialogue has no terminal event or active conversation');
    }
    check(lastEncounterId === null || state.nextEncounterId === lastEncounterId + 1,
        'world.nextEncounterId', 'counter disagrees with the last encounter allocation');
    check(lastConversationId === null || state.nextConversationId === lastConversationId + 1,
        'world.nextConversationId', 'counter disagrees with the last conversation allocation');
}

function validateRelationships(state: RelationshipCheckpointWorld, refs: References): void {
    const key = (fromId: string, toId: string) => JSON.stringify([fromId, toId]);
    const order = new Map([...refs.roster.keys()].map((id, index) => [id, index]));
    const scores = new Map<string, number>();
    let previousFrom = -1;
    let previousTo = -1;
    for (const { fromId, toId, score } of state.relationships) {
        const from = order.get(fromId);
        const to = order.get(toId);
        check(from !== undefined && to !== undefined && from !== to && score !== 0,
            'world.relationships', 'expected a nonzero relationship between distinct roster residents');
        check(from > previousFrom || (from === previousFrom && to > previousTo),
            'world.relationships', 'relationship rows must be unique and in roster order');
        previousFrom = from;
        previousTo = to;
        scores.set(key(fromId, toId), score);
    }

    // Verify the score chain backwards from the saved snapshot. Any prefix
    // evicted from the journal is already reflected in the snapshot.
    for (const request of [...state.greetingRequests, ...state.replies.map(entry => entry.request)]) {
        const score = scores.get(key(request.actorId, request.targetId)) ?? 0;
        check(request.context.actorAffinity === relationshipBand(score), 'world.relationships', 'request affinity disagrees with the directed score');
    }
    const { events, nextEventId } = state.journal;
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.type === 'conversation_reply_spoken' && (event.tone === 'friendly' || event.tone === 'unpleasant')) {
            const before = scores.get(key(event.targetId, event.actorId)) ?? 0;
            const bound = event.tone === 'friendly' ? 10 : -10;
            const next = events[index + 1];
            const recorded = next?.type === 'relationship_changed' && next.spokenEventId === event.id;
            check(recorded === (before !== bound), 'world.journal', 'spoken tone disagrees with recorded relationship effect');
        }
        if (event.type !== 'relationship_changed') {
            continue;
        }
        const path = 'world.journal.events[' + index + ']';
        const spoken = events[index - 1];
        check(event.spokenEventId === event.id - 1 && event.spokenEventId > 0
            && event.fromId !== event.toId && Math.abs(event.score - event.previousScore) === 1,
        path, 'invalid relationship change or speech reference');
        if (spoken) {
            check(spoken.type === 'conversation_reply_spoken'
                && spoken.tone === (event.score > event.previousScore ? 'friendly' : 'unpleasant')
                && spoken.id === event.spokenEventId && spoken.tick === event.tick
                && spoken.actorId === event.toId && spoken.targetId === event.fromId,
            path, 'relationship change disagrees with its originating reply');
        }
        const edge = key(event.fromId, event.toId);
        check((scores.get(edge) ?? 0) === event.score, path, 'relationship scores disagree with retained effects');
        scores.set(edge, event.previousScore);
    }
    if (nextEventId - events.length === 1) {
        check([...scores.values()].every(score => score === 0),
            'world.relationships', 'relationship scores disagree with complete history');
    }
}

function validateMemories(state: WorldCheckpoint['world'], refs: References): void {
    const rosterOrder = new Map([...refs.roster.keys()].map((id, index) => [id, index]));
    const { events, nextEventId } = state.journal;
    const firstRetainedId = nextEventId - events.length;
    const active = new Map(state.conversations.map(conversation => [conversation.conversationId, conversation]));
    const evidenceIds = new Set<number>();
    const conversationReplies = new Map<number, {
        evidence: IndividualMemory['first']; ownerId: string; counterpartId: string; hasBothTurns: boolean;
    }>();
    let previousOwner = -1;
    let previousCounterpart = -1;
    let previousId = 0;
    let ownerCount = 0;
    let pairCount = 0;
    const pairQuotes = new Set<string>();

    for (const [index, row] of state.memories.entries()) {
        const path = `world.memories[${index}]`;
        const owner = rosterOrder.get(row.ownerId);
        const counterpart = rosterOrder.get(row.counterpartId);
        check(owner !== undefined && counterpart !== undefined && owner !== counterpart, path,
            'expected distinct owner and counterpart from the roster');
        check(owner > previousOwner || (owner === previousOwner && (counterpart > previousCounterpart
            || (counterpart === previousCounterpart && row.id > previousId))), path,
        'memories must be in canonical roster and event ID order');
        if (owner !== previousOwner) {
            ownerCount = 0;
        }
        if (owner !== previousOwner || counterpart !== previousCounterpart) {
            pairCount = 0;
            pairQuotes.clear();
        }
        check(++ownerCount <= MEMORY_LIMITS.perResident && ++pairCount <= MEMORY_LIMITS.perCounterpart, path,
            'memory capacity exceeded');
        unique(pairQuotes, JSON.stringify([row.source, row.tone, row.text]), path + '.text');
        previousOwner = owner;
        previousCounterpart = counterpart;
        previousId = row.id;

        const { first, latestReinforcement: latest } = row;
        check(row.id === first.eventId, path + '.id', 'memory ID must identify the first spoken event');
        const base = MEMORY_BASE_IMPORTANCE[row.source];
        check(latest ? row.importance >= base : row.importance === base, path + '.importance',
            'importance does not agree with the source and reinforcement');
        if (latest) {
            check(latest.eventId > first.eventId && latest.conversationId > first.conversationId && latest.tick >= first.tick,
                path + '.latestReinforcement', 'reinforcement must follow the first reply in a newer conversation');
        }

        const validateEvidence = (evidence: IndividualMemory['first'], field: string) => {
            check(evidence.eventId < nextEventId && evidence.conversationId < state.nextConversationId && evidence.tick <= state.tick,
                field, 'speech provenance exceeds saved progress');
            unique(evidenceIds, evidence.eventId, field + '.eventId');
            const other = conversationReplies.get(evidence.conversationId);
            if (other) {
                check(!other.hasBothTurns && evidence.turn !== other.evidence.turn
                    && row.ownerId === other.counterpartId && row.counterpartId === other.ownerId
                    && (evidence.turn === 3 ? evidence.eventId > other.evidence.eventId && evidence.tick >= other.evidence.tick
                        : evidence.eventId < other.evidence.eventId && evidence.tick <= other.evidence.tick),
                field, 'conversation reply evidence must describe opposite turns in speech order');
                other.hasBothTurns = true;
            } else {
                conversationReplies.set(evidence.conversationId, { evidence, ownerId: row.ownerId, counterpartId: row.counterpartId, hasBothTurns: false });
            }
            if (row.source === 'rules') {
                check(row.tone === 'friendly' && row.text === conversationReplyText(evidence.turn), field,
                    'Rules evidence must describe the authored reply');
            }
            if (evidence.eventId >= firstRetainedId) {
                const spoken = events[evidence.eventId - firstRetainedId];
                check(spoken.type === 'conversation_reply_spoken' && spoken.conversationId === evidence.conversationId
                    && spoken.turn === evidence.turn && spoken.tick === evidence.tick && spoken.targetId === row.ownerId
                    && spoken.actorId === row.counterpartId && spoken.text === row.text
                    && spoken.tone === row.tone && spoken.source === row.source, field,
                'memory evidence disagrees with its retained spoken event');
            } else {
                check(evidence.tick <= events[0].tick, field, 'evicted speech cannot follow retained journal time');
            }
            const conversation = active.get(evidence.conversationId);
            if (conversation) {
                const line = conversation.transcript[evidence.turn - 1];
                check(line && line.spokenTick === evidence.tick && line.speakerId === row.counterpartId
                    && line.listenerId === row.ownerId && line.text === row.text && line.source === row.source && line.tone === row.tone,
                field, 'memory evidence disagrees with the active transcript');
            }
        };
        validateEvidence(first, path + '.first');
        if (latest) {
            validateEvidence(latest, path + '.latestReinforcement');
        }
    }
}

export function validateWorldCheckpoint(state: RelationshipCheckpointWorld | WorldCheckpoint['world'], village: Village): void {
    const refs = validateResidents(state, village);
    const conversations = validateConversations(state, village, refs);
    validateRequests(state, village, refs, conversations);
    validateJournal(state, village.eventHistoryLimit, refs, conversations);
    validateRelationships(state, refs);
    if ('memories' in state) {
        validateMemories(state, refs);
    }
}
