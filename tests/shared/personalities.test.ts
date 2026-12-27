import { describe, expect, it } from 'vitest';
import { INITIAL_CHARACTERS } from '../../src/simulation/characters';
import {
    INITIAL_PERSONALITIES,
    UNKNOWN_PERSONALITY,
    formatPersonalityList,
    personalityFor,
    personalitySnapshotFor
} from '../../src/shared/personalities';

describe('personality profiles', () => {
    it('looks up a frozen profile for every resident', () => {
        expect(INITIAL_CHARACTERS.map((character) => character.id)).toEqual(['farmer', 'merchant', 'blacksmith']);
        expect(personalityFor('farmer')).toMatchObject({
            residentId: 'farmer',
            traits: ['friendly', 'optimistic', 'hardworking'],
            speakingStyle: ['warm', 'informal', 'encouraging'],
            interests: ['farming', 'crops', 'weather', 'helping neighbours']
        });
        expect(personalityFor('blacksmith')).toMatchObject({
            residentId: 'blacksmith',
            traits: ['reserved', 'practical', 'dependable'],
            speakingStyle: ['brief', 'direct', 'matter-of-fact'],
            interests: ['tools', 'metalworking', 'craftsmanship']
        });
        expect(personalityFor('merchant')).toMatchObject({
            residentId: 'merchant',
            traits: ['curious', 'sociable', 'ambitious'],
            speakingStyle: ['expressive', 'inquisitive', 'lively'],
            interests: ['trading', 'village news', 'opportunities']
        });
        for (const character of INITIAL_CHARACTERS) {
            expect(personalityFor(character.id)?.residentId).toBe(character.id);
        }
        expect(personalityFor('stranger')).toBeUndefined();
        expect(personalitySnapshotFor('stranger')).toEqual(UNKNOWN_PERSONALITY);
        expect(formatPersonalityList(personalityFor('farmer')?.traits ?? [])).toBe('friendly, optimistic, hardworking');
    });

    it('keeps catalog profiles and snapshots immutable', () => {
        expect(Object.isFrozen(INITIAL_PERSONALITIES)).toBe(true);
        const profile = personalityFor('farmer');
        expect(profile).toBeDefined();
        if (!profile) {
            return;
        }
        expect(Object.isFrozen(profile)).toBe(true);
        expect(Object.isFrozen(profile.traits)).toBe(true);
        expect(Object.isFrozen(profile.speakingStyle)).toBe(true);
        expect(Object.isFrozen(profile.interests)).toBe(true);
        expect(() => {
            (profile as { residentId: string }).residentId = 'other';
        }).toThrow(TypeError);
        expect(() => {
            (profile.traits as string[]).push('rude');
        }).toThrow(TypeError);
        expect(personalityFor('farmer')?.traits).toEqual(['friendly', 'optimistic', 'hardworking']);

        const snapshot = personalitySnapshotFor('blacksmith');
        expect(Object.isFrozen(snapshot)).toBe(true);
        expect(Object.isFrozen(snapshot.traits)).toBe(true);
        expect(() => {
            (snapshot.interests as string[]).push('gossip');
        }).toThrow(TypeError);
        expect(personalityFor('blacksmith')?.interests).toEqual(['tools', 'metalworking', 'craftsmanship']);
        expect(snapshot).not.toBe(personalityFor('blacksmith'));
    });
});
