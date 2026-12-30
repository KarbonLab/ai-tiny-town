import { GREETING_TEXT_MAX, type ReplyContext, type ReplyTone } from '../shared/decisions';
import type { RecalledMemory } from './individualMemories';
import type { EncounterContact, EncounterResident } from './encounters';
import { greetingPermission, type GreetingPermission, type GreetingRequest } from './greetings';

/** Ticks a spoken line stays visible. The interval is half-open: [T, T+15). */
export const CONVERSATION_SPEECH_TICKS = 15;

/** Silent ticks between the end of one line and the next turn. */
export const CONVERSATION_GAP_TICKS = 2;

/** Spoken messages in one conversation, including the opening greeting. */
export const CONVERSATION_MAX_TURNS = 3;

/** Ticks from one applied line to the next due turn. */
export const CONVERSATION_TURN_SPACING_TICKS = CONVERSATION_SPEECH_TICKS + CONVERSATION_GAP_TICKS;

// A reply may arrive early and wait as a draft. It is spoken only at the due tick, and only if the meeting still holds.

/** How many retired request records the world keeps for stale-response rejection. */
export const DEFAULT_RETIRED_REQUEST_LIMIT = 32;

export const CONVERSATION_PHASES = [
    'awaiting_greeting',
    'between_turns',
    'closing',
    'completed',
    'interrupted'
] as const;

export type ConversationPhase = (typeof CONVERSATION_PHASES)[number];

export const CONVERSATION_ACTIVE_PHASES = ['awaiting_greeting', 'between_turns', 'closing'] as const;

export type ConversationActivePhase = (typeof CONVERSATION_ACTIVE_PHASES)[number];

export const CONVERSATION_INTERRUPTION_REASONS = [
    'encounter_inactive',
    'not_awake',
    'not_stationary',
    'not_shared'
] as const;

export type ConversationInterruptionReason = (typeof CONVERSATION_INTERRUPTION_REASONS)[number];

export interface ConversationLine {
    readonly turn: 1 | 2 | 3;
    readonly speakerId: string;
    readonly listenerId: string;
    readonly text: string;
    readonly source: 'rules' | 'model' | 'fallback';
    readonly spokenTick: number;
    readonly tone: ReplyTone | null;
}

/**
 * Active conversation copy for presentation. Terminal history lives in the
 * event journal. The transcript is kept even if those journal entries have
 * been dropped. `currentLine` is null during the silent gap.
 */
export interface ConversationView {
    readonly conversationId: number;
    readonly encounterId: number;
    readonly participantIds: readonly [string, string];
    readonly locationId: string;
    readonly phase: ConversationActivePhase;
    readonly transcript: readonly ConversationLine[];
    readonly nextSpeakerId: string | null;
    readonly currentLine: ConversationLine | null;
}

export interface VisibleConversationSpeech {
    readonly conversationId: number;
    readonly actorId: string;
    readonly text: string;
}

/** Deterministic replies used for turns 2 and 3 when rules speak or a reply misses. */
export function conversationReplyText(turn: 2 | 3): string {
    const spoken = turn === 2 ? 'Good to see you.' : 'Likewise. Enjoy your day!';
    return spoken.length <= GREETING_TEXT_MAX ? spoken : spoken.slice(0, GREETING_TEXT_MAX);
}

/** A frozen external reply opportunity. It is not part of the world snapshot. */
export interface ReplyRequest {
    readonly kind: 'reply';
    readonly requestId: string;
    readonly sessionId: number;
    readonly conversationId: number;
    readonly encounterId: number;
    readonly turn: 2 | 3;
    readonly actorId: string;
    readonly targetId: string;
    readonly locationId: string;
    readonly openingTick: number;
    readonly earliestSpeechTick: number;
    readonly deadlineTick: number;
    readonly context: ReplyContext & { readonly memories: readonly RecalledMemory[] };
}

export type DecisionRequest = GreetingRequest | ReplyRequest;

export function replyRequestId(sessionId: number, conversationId: number, turn: 2 | 3, serial: number): string {
    return `reply:${sessionId}:${conversationId}:${turn}:${serial}`;
}

/** Turns speak in order A, B, A. Participant 0 is the greeting speaker. */
export function speakerForTurn(participantIds: readonly [string, string], turn: 1 | 2 | 3): string {
    return turn === 2 ? participantIds[1] : participantIds[0];
}

export function listenerForTurn(participantIds: readonly [string, string], turn: 1 | 2 | 3): string {
    return turn === 2 ? participantIds[0] : participantIds[1];
}

export function nextTurnTick(spokenTick: number): number {
    return spokenTick + CONVERSATION_TURN_SPACING_TICKS;
}

export function completionTick(spokenTick: number): number {
    return spokenTick + CONVERSATION_SPEECH_TICKS;
}

/** Half-open visibility: the applied tick is visible, the tick 15 later is not. */
export function speechVisibleAt(spokenTick: number, tick: number): boolean {
    return tick >= spokenTick && tick < spokenTick + CONVERSATION_SPEECH_TICKS;
}

export function currentVisibleLine(transcript: readonly ConversationLine[], tick: number): ConversationLine | null {
    const last = transcript[transcript.length - 1];
    if (!last || !speechVisibleAt(last.spokenTick, tick)) {
        return null;
    }
    return last;
}

/**
 * Live conversation eligibility. Both residents must stay awake, stationary,
 * in the confirmed encounter, and at the location pinned when it started.
 */
export function conversationPermission(
    contact: EncounterContact | undefined,
    residents: readonly EncounterResident[],
    locationId: string
): GreetingPermission {
    const permission = greetingPermission(contact, residents);
    if (!permission.ok) {
        return permission;
    }
    if (permission.opportunity.locationId !== locationId) {
        return { ok: false, reason: 'not_shared' };
    }
    return permission;
}

export function interruptionReason(
    permission: GreetingPermission
): ConversationInterruptionReason {
    return permission.ok ? 'not_shared' : permission.reason;
}

export function copyConversationLine(line: ConversationLine): ConversationLine {
    return Object.freeze({ ...line });
}

export function freezeConversationView(view: ConversationView): ConversationView {
    return Object.freeze({
        conversationId: view.conversationId,
        encounterId: view.encounterId,
        participantIds: Object.freeze([view.participantIds[0], view.participantIds[1]]) as readonly [string, string],
        locationId: view.locationId,
        phase: view.phase,
        transcript: Object.freeze(view.transcript.map(copyConversationLine)),
        nextSpeakerId: view.nextSpeakerId,
        currentLine: view.currentLine === null ? null : copyConversationLine(view.currentLine)
    });
}

/** Presentation helper: only the current speaker of each active conversation has a line. */
export function visibleSpeechFromConversations(
    conversations: readonly ConversationView[]
): readonly VisibleConversationSpeech[] {
    const lines: VisibleConversationSpeech[] = [];
    for (const conversation of conversations) {
        if (conversation.currentLine === null) {
            continue;
        }
        lines.push(Object.freeze({
            conversationId: conversation.conversationId,
            actorId: conversation.currentLine.speakerId,
            text: conversation.currentLine.text
        }));
    }
    return Object.freeze(lines);
}
