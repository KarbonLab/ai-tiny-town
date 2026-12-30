import type { EmotionalState } from './emotions';
import type { PersonalitySnapshot } from './personalities';

/** Bump for incompatible changes to decision requests or responses. Independent of saves and releases. */
export const DECISION_PROTOCOL_VERSION = 2;

/** Inclusive upper limit accepted by the decision bridge. */
export const MAX_DECISION_SESSION_ID = 1_000_000_000;

/** Actions a decision proposal may name. */
export const GREETING_ACTIONS = ['greet'] as const;

export type GreetingAction = (typeof GREETING_ACTIONS)[number];

export const REPLY_ACTIONS = ['reply'] as const;

export const REPLY_TONES = ['friendly', 'neutral', 'unpleasant'] as const;
export type ReplyTone = (typeof REPLY_TONES)[number];

export const RELATIONSHIP_BANDS = ['wary', 'neutral', 'warm'] as const;
export type RelationshipBand = (typeof RELATIONSHIP_BANDS)[number];

export type ReplyAction = (typeof REPLY_ACTIONS)[number];

export const DECISION_KINDS = ['greeting', 'reply'] as const;

export type DecisionKind = (typeof DECISION_KINDS)[number];

/** Spoken text is capped so a bubble and the journal stay one short line. */
export const GREETING_TEXT_MAX = 60;

export const REPLY_MEMORY_LIMITS = Object.freeze({ count: 3, serializedBytes: 768 });

/** A previous reply attributed to the current counterpart by the request. */
export interface RecalledMemory {
    readonly source: 'rules' | 'model';
    readonly tone: ReplyTone;
    readonly text: string;
}

const memoryEncoder = new TextEncoder();

export function recallFitsByteLimit(memories: readonly RecalledMemory[]): boolean {
    return memoryEncoder.encode(JSON.stringify(memories)).length <= REPLY_MEMORY_LIMITS.serializedBytes;
}

export interface GreetingParticipant {
    readonly id: string;
    readonly name: string;
    readonly occupation: string;
    readonly activity: string;
    /** Dialogue colour only. It does not authorize actions, trades, or schedule changes. */
    readonly personality: PersonalitySnapshot;
    /** Captured when the request opens. Later edits do not rewrite this snapshot. */
    readonly emotionalState: EmotionalState;
}

/**
 * Facts a future provider may see. The simulation builds this from its own
 * state. A provider does not get to choose the actor, target, or place.
 */
export interface GreetingContext {
    readonly day: number;
    readonly time: string;
    readonly locationId: string;
    readonly locationName: string;
    readonly actor: GreetingParticipant;
    readonly target: GreetingParticipant;
    readonly actorAffinity: RelationshipBand;
}

/** One already-spoken line copied into a reply request. */
export interface ReplyTranscriptLine {
    readonly turn: 1 | 2 | 3;
    readonly speakerId: string;
    readonly speakerName: string;
    readonly listenerId: string;
    readonly text: string;
}

/**
 * Facts a reply provider may see. The transcript is the actual spoken prefix,
 * including deterministic fallbacks. Later turns cannot rewrite it.
 */
export interface ReplyContext {
    readonly day: number;
    readonly time: string;
    readonly locationId: string;
    readonly locationName: string;
    readonly actor: GreetingParticipant;
    readonly target: GreetingParticipant;
    readonly actorAffinity: RelationshipBand;
    readonly transcript: readonly ReplyTranscriptLine[];
    /** Frozen when this reply opportunity opens. An empty list is still required. */
    readonly memories: readonly RecalledMemory[];
}

/**
 * A proposal from a provider. Identity fields are copies of the request.
 * The simulation checks them again before accepting the text.
 */
export interface GreetingProposal {
    readonly requestId: string;
    readonly sessionId: number;
    readonly encounterId: number;
    readonly actorId: string;
    readonly targetId: string;
    readonly action: GreetingAction;
    readonly text: string;
    readonly providerId: string;
    readonly model: string | null;
}

export interface ReplyProposal {
    readonly requestId: string;
    readonly sessionId: number;
    readonly conversationId: number;
    readonly encounterId: number;
    readonly turn: 2 | 3;
    readonly actorId: string;
    readonly targetId: string;
    readonly action: ReplyAction;
    readonly text: string;
    readonly tone: ReplyTone;
    readonly providerId: string;
    readonly model: string | null;
}

export const GREETING_PARSE_REASONS = ['not_object', 'extra_fields', 'bad_action', 'bad_text'] as const;

export type GreetingParseReason = (typeof GREETING_PARSE_REASONS)[number];

export type GreetingParse =
    | { readonly ok: true; readonly action: 'greet'; readonly text: string }
    | { readonly ok: false; readonly reason: GreetingParseReason };

export type ReplyParse =
    | { readonly ok: true; readonly action: 'reply'; readonly text: string; readonly tone: ReplyTone }
    | { readonly ok: false; readonly reason: GreetingParseReason | 'bad_tone' };

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

/**
 * Accepts only `{ action: "greet", text }` with a nonempty single-line string.
 * Extra fields, other actions, control characters, and text over 60 characters
 * are rejected. The returned text has surrounding whitespace removed.
 */
export function parseGreetingReply(raw: unknown): GreetingParse {
    return parseSpokenAction(raw, 'greet');
}

/** Validates the action, speech and tone structurally. Tone accuracy is a model judgment. */
export function parseConversationReply(raw: unknown): ReplyParse {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, reason: 'not_object' };
    }
    const { tone, ...speech } = raw as Record<string, unknown>;
    const parsed = parseSpokenAction(speech, 'reply');
    if (!parsed.ok) {
        return parsed;
    }
    if (tone !== 'friendly' && tone !== 'neutral' && tone !== 'unpleasant') {
        return { ok: false, reason: 'bad_tone' };
    }
    return { ...parsed, tone };
}

function parseSpokenAction<Action extends 'greet' | 'reply'>(
    raw: unknown,
    expected: Action
): { readonly ok: true; readonly action: Action; readonly text: string } | { readonly ok: false; readonly reason: GreetingParseReason } {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, reason: 'not_object' };
    }
    const record = raw as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.some((key) => key !== 'action' && key !== 'text')) {
        return { ok: false, reason: 'extra_fields' };
    }
    if (keys.length !== 2) {
        return record.action === undefined
            ? { ok: false, reason: 'bad_action' }
            : { ok: false, reason: 'bad_text' };
    }
    if (record.action !== expected) {
        return { ok: false, reason: 'bad_action' };
    }
    if (typeof record.text !== 'string' || CONTROL_CHARACTERS.test(record.text)) {
        return { ok: false, reason: 'bad_text' };
    }
    const text = record.text.trim();
    if (text.length === 0 || text.length > GREETING_TEXT_MAX) {
        return { ok: false, reason: 'bad_text' };
    }
    return { ok: true, action: expected, text };
}
