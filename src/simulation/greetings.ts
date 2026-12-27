import type { EncounterContact, EncounterResident } from './encounters';
import { GREETING_TEXT_MAX, type GreetingContext } from '../shared/decisions';

/** Provider id for lines chosen by the simulation itself. */
export const RULES_GREETING_PROVIDER = 'rules';

/** `deterministic` speaks immediately. `external` waits for `submitGreeting`. */
export const GREETING_MODES = ['deterministic', 'external'] as const;

export type GreetingMode = (typeof GREETING_MODES)[number];

/**
 * Ticks after the opening tick, exclusive, before a missing proposal becomes a rules line.
 * At 1x this is 4 seconds. At 10x it is 0.4 seconds, so a live model usually misses.
 */
export const DEFAULT_GREETING_DEADLINE_TICKS = 40;

export const GREETING_REJECTION_REASONS = [
    'stale_session',
    'bad_action',
    'bad_text',
    'bad_provider',
    'unknown_request',
    'bad_encounter',
    'bad_conversation',
    'bad_turn',
    'bad_actor',
    'bad_target',
    'duplicate',
    'deadline',
    'encounter_inactive',
    'not_awake',
    'not_stationary',
    'not_shared'
] as const;

export type GreetingRejectionReason = (typeof GREETING_REJECTION_REASONS)[number];

export type GreetingSubmission =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: GreetingRejectionReason };

/** A frozen external opportunity. It is not part of the world snapshot. */
export interface GreetingRequest {
    readonly kind: 'greeting';
    readonly requestId: string;
    readonly sessionId: number;
    readonly encounterId: number;
    readonly actorId: string;
    readonly targetId: string;
    readonly locationId: string;
    readonly openingTick: number;
    readonly deadlineTick: number;
    readonly context: GreetingContext;
}

const TEMPLATES = [
    { untilHour: 12, lead: 'Good morning' },
    { untilHour: 17, lead: 'Good afternoon' },
    { untilHour: 24, lead: 'Good evening' }
] as const;

export interface GreetingOpportunity {
    readonly actorId: string;
    readonly targetId: string;
    readonly locationId: string;
}

/**
 * A confirmed encounter may produce one greeting when both residents are
 * standing still, awake, and logically present at the same location.
 * The stored classification is not consulted: passing and nearby pairs fail
 * these checks. The speaker is the first resident in the encounter's pair order.
 */
export function greetingOpportunity(
    contact: EncounterContact,
    residents: readonly EncounterResident[]
): GreetingOpportunity | null {
    if (contact.phase !== 'active' || contact.encounterId === null) {
        return null;
    }
    const actor = residents.find((resident) => resident.id === contact.residentIds[0]);
    const target = residents.find((resident) => resident.id === contact.residentIds[1]);
    if (!actor || !target) {
        return null;
    }
    if (!standingAwake(actor) || !standingAwake(target)) {
        return null;
    }
    const actorPlace = actor.locationId;
    const targetPlace = target.locationId;
    if (actorPlace === null || actorPlace !== targetPlace) {
        return null;
    }
    return { actorId: actor.id, targetId: target.id, locationId: actorPlace };
}

/** Picks one fixed line from the hour. Hour 0–11 morning, 12–16 afternoon, 17–23 evening. */
export function greetingText(targetName: string, hour: number): string {
    const lead = TEMPLATES.find((template) => hour < template.untilHour)?.lead ?? 'Hello';
    const spoken = `${lead}, ${targetName}!`;
    if (spoken.length <= GREETING_TEXT_MAX) {
        return spoken;
    }
    const shorter = `${lead}!`;
    return shorter.length <= GREETING_TEXT_MAX ? shorter : 'Hello!';
}

export function greetingRequestId(encounterId: number): string {
    return `greeting:${encounterId}`;
}

/** Unique across resets, because encounter ids start again at 1 and the session does not. */
export function externalGreetingRequestId(sessionId: number, encounterId: number): string {
    return `greeting:${sessionId}:${encounterId}`;
}

export type GreetingPermission =
    | { readonly ok: true; readonly opportunity: GreetingOpportunity }
    | { readonly ok: false; readonly reason: 'encounter_inactive' | 'not_awake' | 'not_stationary' | 'not_shared' };

/** Live check. The stored encounter classification is not used. */
export function greetingPermission(
    contact: EncounterContact | undefined,
    residents: readonly EncounterResident[]
): GreetingPermission {
    if (!contact || contact.phase !== 'active' || contact.encounterId === null) {
        return { ok: false, reason: 'encounter_inactive' };
    }
    const actor = residents.find((resident) => resident.id === contact.residentIds[0]);
    const target = residents.find((resident) => resident.id === contact.residentIds[1]);
    if (!actor || !target) {
        return { ok: false, reason: 'encounter_inactive' };
    }
    if (actor.activity === 'sleeping' || target.activity === 'sleeping') {
        return { ok: false, reason: 'not_awake' };
    }
    if (actor.movement === 'walking' || target.movement === 'walking') {
        return { ok: false, reason: 'not_stationary' };
    }
    const actorPlace = actor.locationId;
    const targetPlace = target.locationId;
    if (actorPlace === null || actorPlace !== targetPlace) {
        return { ok: false, reason: 'not_shared' };
    }
    return {
        ok: true,
        opportunity: { actorId: actor.id, targetId: target.id, locationId: actorPlace }
    };
}

function standingAwake(resident: EncounterResident): boolean {
    return resident.movement !== 'walking' && resident.activity !== 'sleeping';
}
