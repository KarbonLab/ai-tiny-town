import type { MovementState } from './characters';

/** World-pixel distance at which a new encounter may begin. */
export const ENCOUNTER_ENTER_RADIUS = 32;

/** World-pixel distance beyond which a confirmed encounter ends. */
export const ENCOUNTER_EXIT_RADIUS = 40;

/** Consecutive in-range ticks required before an encounter is confirmed. */
export const ENCOUNTER_CONFIRM_TICKS = 4;

export const ENCOUNTER_CLASSIFICATIONS = ['passing', 'shared_location', 'nearby_stationary'] as const;

export type EncounterClassification = (typeof ENCOUNTER_CLASSIFICATIONS)[number];

export interface EncounterResident {
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly movement: MovementState;
    readonly activity: string;
    /** Logical presence from `logicalLocationId`. Null while travelling or absent. */
    readonly locationId: string | null;
}

export interface EncounterLocation {
    readonly id: string;
    readonly x: number;
    readonly y: number;
}

export interface EncounterSettings {
    readonly enterRadius: number;
    readonly exitRadius: number;
    readonly confirmTicks: number;
}

export const DEFAULT_ENCOUNTER_SETTINGS: EncounterSettings = {
    enterRadius: ENCOUNTER_ENTER_RADIUS,
    exitRadius: ENCOUNTER_EXIT_RADIUS,
    confirmTicks: ENCOUNTER_CONFIRM_TICKS
};

export interface EncounterContact {
    /** Stable id assigned when the meeting is confirmed. Null while it is still pending. */
    readonly encounterId: number | null;
    readonly residentIds: readonly [string, string];
    readonly phase: 'pending' | 'active';
    readonly ticks: number;
    readonly classification: EncounterClassification | null;
    readonly locationId: string | null;
}

export interface EncounterNotice {
    readonly encounterId: number | null;
    readonly residentIds: readonly [string, string];
    readonly classification: EncounterClassification;
    /** Classification before this notice. Null on the start and end notices. */
    readonly previousClassification: EncounterClassification | null;
    readonly locationId: string | null;
    readonly durationTicks: number;
}

export interface EncounterStep {
    readonly contacts: readonly EncounterContact[];
    readonly started: readonly EncounterNotice[];
    readonly ended: readonly EncounterNotice[];
    /** Active encounters whose classification settled after the start event. */
    readonly refined: readonly EncounterNotice[];
}

export function encounterSettings(options?: Partial<EncounterSettings>): EncounterSettings {
    const enterRadius = options?.enterRadius ?? ENCOUNTER_ENTER_RADIUS;
    const exitRadius = options?.exitRadius ?? ENCOUNTER_EXIT_RADIUS;
    const confirmTicks = options?.confirmTicks ?? ENCOUNTER_CONFIRM_TICKS;
    if (!Number.isFinite(enterRadius) || enterRadius < 0) {
        throw new RangeError('Encounter enter radius must be a non-negative finite number.');
    }
    if (!Number.isFinite(exitRadius) || exitRadius < enterRadius) {
        throw new RangeError('Encounter exit radius must be at least the enter radius.');
    }
    if (!Number.isSafeInteger(confirmTicks) || confirmTicks < 1) {
        throw new RangeError('Encounter confirmation must be a positive number of ticks.');
    }
    return { enterRadius, exitRadius, confirmTicks };
}

/** True when any unordered pair is close enough to begin an encounter. */
export function hasPairWithin(residents: readonly EncounterResident[], enterRadius: number): boolean {
    const limit = enterRadius * enterRadius;
    for (let left = 0; left < residents.length; left += 1) {
        for (let right = left + 1; right < residents.length; right += 1) {
            if (distanceSquared(residents[left], residents[right]) <= limit) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Advances every unordered pair one tick. Pairs follow the resident array order.
 * A candidate starts at the enter radius and must stay there for `confirmTicks`.
 * A confirmed encounter continues until the pair is outside the exit radius.
 * A sleeping resident never starts or keeps a social encounter.
 */
export function stepEncounters(
    residents: readonly EncounterResident[],
    _locations: readonly EncounterLocation[],
    previous: readonly EncounterContact[],
    settings: EncounterSettings = DEFAULT_ENCOUNTER_SETTINGS
): EncounterStep {
    const enterSquared = settings.enterRadius * settings.enterRadius;
    const exitSquared = settings.exitRadius * settings.exitRadius;
    const contacts: EncounterContact[] = [];
    const started: EncounterNotice[] = [];
    const ended: EncounterNotice[] = [];
    const refined: EncounterNotice[] = [];
    const seen = new Set<string>();

    for (let left = 0; left < residents.length; left += 1) {
        for (let right = left + 1; right < residents.length; right += 1) {
            const first = residents[left];
            const second = residents[right];
            const ids: readonly [string, string] = [first.id, second.id];
            const key = pairKey(ids);
            seen.add(key);
            const prior = previous.find((contact) => pairKey(contact.residentIds) === key);
            const sleeping = first.activity === 'sleeping' || second.activity === 'sleeping';
            const distance = distanceSquared(first, second);
            if (sleeping) {
                if (prior?.phase === 'active' && prior.classification !== null) {
                    ended.push(noticeFrom(prior));
                }
                continue;
            }
            if (!prior) {
                if (distance <= enterSquared) {
                    const contact = pending(ids);
                    if (contact.ticks >= settings.confirmTicks) {
                        const confirmed = confirm(contact, first, second);
                        contacts.push(confirmed);
                        started.push(noticeFrom(confirmed));
                    } else {
                        contacts.push(contact);
                    }
                }
                continue;
            }
            const limit = prior.phase === 'active' ? exitSquared : enterSquared;
            if (distance > limit) {
                if (prior.phase === 'active' && prior.classification !== null) {
                    ended.push(noticeFrom(prior));
                }
                continue;
            }
            const ticks = prior.ticks + 1;
            if (prior.phase === 'pending' && ticks >= settings.confirmTicks) {
                const confirmed = confirm({ ...prior, residentIds: ids, ticks }, first, second);
                contacts.push(confirmed);
                started.push(noticeFrom(confirmed));
                continue;
            }
            if (prior.phase === 'pending' || prior.classification === null) {
                contacts.push({ ...prior, residentIds: ids, ticks });
                continue;
            }
            const settled = settle(prior, classify(first, second));
            const contact: EncounterContact = {
                encounterId: prior.encounterId,
                residentIds: ids,
                phase: 'active',
                ticks,
                classification: settled.classification,
                locationId: settled.locationId
            };
            contacts.push(contact);
            if (settled.classification !== prior.classification) {
                refined.push({
                    ...noticeFrom(contact),
                    previousClassification: prior.classification
                });
            }
        }
    }

    for (const contact of previous) {
        if (seen.has(pairKey(contact.residentIds)) || contact.phase !== 'active' || contact.classification === null) {
            continue;
        }
        ended.push(noticeFrom(contact));
    }

    return { contacts, started, ended, refined };
}

export function activeEncounters(contacts: readonly EncounterContact[]): readonly EncounterNotice[] {
    return contacts.flatMap((contact) => {
        if (contact.phase !== 'active' || contact.classification === null) {
            return [];
        }
        return [{
            encounterId: contact.encounterId,
            residentIds: contact.residentIds,
            classification: contact.classification,
            previousClassification: null,
            locationId: contact.locationId,
            durationTicks: contact.ticks
        }];
    });
}

export function nearbyResidentIds(
    residents: readonly EncounterResident[],
    residentId: string,
    enterRadius: number
): readonly string[] {
    const self = residents.find((resident) => resident.id === residentId);
    if (!self) {
        return [];
    }
    const limit = enterRadius * enterRadius;
    return residents
        .filter((resident) => resident.id !== residentId && distanceSquared(self, resident) <= limit)
        .map((resident) => resident.id);
}

/**
 * A meeting can begin while someone is still walking and become stationary
 * before the pair separates. The live label can move from passing or nearby
 * to a stationary meeting. It does not change back once both residents have
 * shared a location. The caller records that change; this function does not
 * edit a stored event.
 */
function settle(
    prior: EncounterContact,
    place: { classification: EncounterClassification; locationId: string | null }
): { classification: EncounterClassification; locationId: string | null } {
    if (prior.classification === null || prior.classification === 'shared_location' || place.classification === 'passing') {
        return { classification: prior.classification ?? 'passing', locationId: prior.locationId };
    }
    if (prior.classification === 'nearby_stationary' && place.classification === 'nearby_stationary') {
        return { classification: prior.classification, locationId: prior.locationId };
    }
    return { classification: place.classification, locationId: place.locationId };
}

function confirm(
    contact: EncounterContact,
    first: EncounterResident,
    second: EncounterResident
): EncounterContact {
    const place = classify(first, second);
    return {
        encounterId: contact.encounterId,
        residentIds: contact.residentIds,
        phase: 'active',
        ticks: contact.ticks,
        classification: place.classification,
        locationId: place.locationId
    };
}

function pending(ids: readonly [string, string]): EncounterContact {
    return {
        encounterId: null,
        residentIds: ids,
        phase: 'pending',
        ticks: 1,
        classification: null,
        locationId: null
    };
}

function noticeFrom(contact: EncounterContact): EncounterNotice {
    if (contact.classification === null) {
        throw new Error('An encounter notice needs a classification.');
    }
    return {
        encounterId: contact.encounterId,
        residentIds: contact.residentIds,
        classification: contact.classification,
        previousClassification: null,
        locationId: contact.locationId,
        durationTicks: contact.ticks
    };
}

function classify(
    first: EncounterResident,
    second: EncounterResident
): { classification: EncounterClassification; locationId: string | null } {
    if (first.movement === 'walking' || second.movement === 'walking') {
        return { classification: 'passing', locationId: null };
    }
    if (first.locationId !== null && first.locationId === second.locationId) {
        return { classification: 'shared_location', locationId: first.locationId };
    }
    return { classification: 'nearby_stationary', locationId: null };
}

function distanceSquared(first: EncounterResident, second: EncounterResident): number {
    const dx = first.x - second.x;
    const dy = first.y - second.y;
    return dx * dx + dy * dy;
}

function pairKey(ids: readonly [string, string]): string {
    return `${ids[0]}\u0000${ids[1]}`;
}
