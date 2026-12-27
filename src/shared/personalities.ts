/**
 * Resident personalities are data. They colour spoken lines only.
 * Lookup is by stable resident id. Nothing here moves a resident, changes a
 * schedule, or authorizes a trade, promise, or other gameplay action.
 */

export interface PersonalitySnapshot {
    readonly traits: readonly string[];
    readonly speakingStyle: readonly string[];
    readonly interests: readonly string[];
}

export interface PersonalityProfile extends PersonalitySnapshot {
    readonly residentId: string;
}

/** Used when a resident id has no catalog entry, so a greeting request still has a complete snapshot. */
export const UNKNOWN_PERSONALITY: PersonalitySnapshot = freezeSnapshot({
    traits: ['plain'],
    speakingStyle: ['brief'],
    interests: ['the village']
});

function freezeSnapshot(snapshot: PersonalitySnapshot): PersonalitySnapshot {
    return Object.freeze({
        traits: Object.freeze([...snapshot.traits]),
        speakingStyle: Object.freeze([...snapshot.speakingStyle]),
        interests: Object.freeze([...snapshot.interests])
    });
}

function freezeProfile(profile: PersonalityProfile): PersonalityProfile {
    const snapshot = freezeSnapshot(profile);
    return Object.freeze({
        residentId: profile.residentId,
        traits: snapshot.traits,
        speakingStyle: snapshot.speakingStyle,
        interests: snapshot.interests
    });
}

/** Initial village personalities. Edit the lists here; resident ids stay on the character catalog. */
export const INITIAL_PERSONALITIES: readonly PersonalityProfile[] = Object.freeze([
    freezeProfile({
        residentId: 'farmer',
        traits: ['friendly', 'optimistic', 'hardworking'],
        speakingStyle: ['warm', 'informal', 'encouraging'],
        interests: ['farming', 'crops', 'weather', 'helping neighbours']
    }),
    freezeProfile({
        residentId: 'blacksmith',
        traits: ['reserved', 'practical', 'dependable'],
        speakingStyle: ['brief', 'direct', 'matter-of-fact'],
        interests: ['tools', 'metalworking', 'craftsmanship']
    }),
    freezeProfile({
        residentId: 'merchant',
        traits: ['curious', 'sociable', 'ambitious'],
        speakingStyle: ['expressive', 'inquisitive', 'lively'],
        interests: ['trading', 'village news', 'opportunities']
    })
]);

export function personalityFor(residentId: string): PersonalityProfile | undefined {
    return INITIAL_PERSONALITIES.find((profile) => profile.residentId === residentId);
}

/** Frozen copy for a greeting request or inspector. Unknown ids receive the generic snapshot. */
export function personalitySnapshotFor(residentId: string): PersonalitySnapshot {
    const profile = personalityFor(residentId);
    return freezeSnapshot(profile ?? UNKNOWN_PERSONALITY);
}

export function formatPersonalityList(values: readonly string[]): string {
    return values.join(', ');
}
