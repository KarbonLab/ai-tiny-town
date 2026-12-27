import { describe, expect, it } from 'vitest';
import {
    DEFAULT_EMOTIONAL_STATE,
    OPINION_TEXT_MAX,
    parseEmotionalEdit,
    RESIDENT_MOODS
} from '../../src/shared/emotions';

describe('emotional state edits', () => {
    it('defaults to neutral, intensity 0, and an empty opinion', () => {
        expect(DEFAULT_EMOTIONAL_STATE).toEqual({
            mood: 'neutral',
            intensity: 0,
            opinion: ''
        });
        expect(Object.isFrozen(DEFAULT_EMOTIONAL_STATE)).toBe(true);
        expect(RESIDENT_MOODS).toEqual([
            'neutral',
            'happy',
            'sad',
            'angry',
            'irritated',
            'excited',
            'anxious',
            'tired',
            'gloomy'
        ]);
    });

    it('accepts a supported mood, intensity bounds, and a single-line opinion', () => {
        expect(parseEmotionalEdit({
            mood: 'happy',
            intensity: 0,
            opinion: '  The harvest looks good.  '
        })).toEqual({
            ok: true,
            state: { mood: 'happy', intensity: 0, opinion: 'The harvest looks good.' }
        });
        expect(parseEmotionalEdit({
            mood: 'angry',
            intensity: 100,
            opinion: 'a'.repeat(OPINION_TEXT_MAX)
        }).ok).toBe(true);
        expect(parseEmotionalEdit({
            mood: 'irritated',
            intensity: 90,
            opinion: ''
        }).ok).toBe(true);
    });

    it('rejects invalid moods, intensity, and opinion text', () => {
        expect(parseEmotionalEdit(null)).toMatchObject({ reason: 'not_object' });
        expect(parseEmotionalEdit({ mood: 'cheerful', intensity: 10, opinion: '' })).toMatchObject({ reason: 'bad_mood' });
        expect(parseEmotionalEdit({ mood: 'happy', intensity: -1, opinion: '' })).toMatchObject({ reason: 'bad_intensity' });
        expect(parseEmotionalEdit({ mood: 'happy', intensity: 101, opinion: '' })).toMatchObject({ reason: 'bad_intensity' });
        expect(parseEmotionalEdit({ mood: 'happy', intensity: 10.5, opinion: '' })).toMatchObject({ reason: 'bad_intensity' });
        expect(parseEmotionalEdit({ mood: 'happy', intensity: 10, opinion: 'a'.repeat(OPINION_TEXT_MAX + 1) })).toMatchObject({
            reason: 'bad_opinion'
        });
        expect(parseEmotionalEdit({ mood: 'happy', intensity: 10, opinion: 'two\nlines' })).toMatchObject({
            reason: 'bad_opinion'
        });
        expect(parseEmotionalEdit({ mood: 'happy', intensity: 10, opinion: 'bad\u0000text' })).toMatchObject({
            reason: 'bad_opinion'
        });
    });
});
