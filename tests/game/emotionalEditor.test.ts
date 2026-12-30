import { describe, expect, it } from 'vitest';
import {
    createEmotionalDraft,
    editEmotionalDraft,
    emotionalApplyIntent,
    emotionalResetIntent,
    hasUnappliedEmotionalChanges,
    refreshEmotionalDraft
} from '../../src/game/characters/emotionalEditor';

const happy = { mood: 'happy' as const, intensity: 40, opinion: 'The harvest looks good.' };
const angry = { mood: 'angry' as const, intensity: 90, opinion: 'I dislike AI-generated tools.' };

describe('emotional inspector drafts', () => {
    it('keeps unfinished edits for the same resident during ordinary refreshes', () => {
        const draft = editEmotionalDraft(createEmotionalDraft('farmer', happy), {
            opinion: 'Still typing'
        });
        const refreshed = refreshEmotionalDraft(draft, 'farmer', happy);
        expect(refreshed).toEqual(draft);
        expect(refreshed?.opinion).toBe('Still typing');
        expect(refreshed?.dirty).toBe(true);
    });

    it('loads the newly selected resident and does not apply the previous draft', () => {
        const draft = editEmotionalDraft(createEmotionalDraft('farmer', happy), {
            mood: 'excited',
            intensity: 70,
            opinion: 'Unfinished Oliver note'
        });
        const switched = refreshEmotionalDraft(draft, 'blacksmith', angry);
        expect(switched).toEqual(createEmotionalDraft('blacksmith', angry));
        const intent = emotionalApplyIntent(switched!);
        expect(intent).toEqual({
            residentId: 'blacksmith',
            edit: angry
        });
        expect(emotionalResetIntent(switched!)).toEqual({ residentId: 'blacksmith' });
    });

    it('applies only to the resident the draft was opened for', () => {
        const draft = editEmotionalDraft(createEmotionalDraft('farmer', happy), {
            mood: 'sad',
            intensity: 25,
            opinion: 'Rain again.'
        });
        expect(emotionalApplyIntent(draft)).toEqual({
            residentId: 'farmer',
            edit: { mood: 'sad', intensity: 25, opinion: 'Rain again.' }
        });
    });

    it('clears the draft when no resident is selected', () => {
        expect(refreshEmotionalDraft(createEmotionalDraft('farmer', happy), null, null)).toBeNull();
    });

    it('compares all draft fields against current authoritative state with Apply normalization', () => {
        const draft = createEmotionalDraft('farmer', happy);
        expect(hasUnappliedEmotionalChanges(editEmotionalDraft(draft, { mood: 'sad' }), happy)).toBe(true);
        expect(hasUnappliedEmotionalChanges(editEmotionalDraft(draft, { intensity: 41 }), happy)).toBe(true);
        expect(hasUnappliedEmotionalChanges(editEmotionalDraft(draft, { opinion: 'Different opinion' }), happy)).toBe(true);
        expect(hasUnappliedEmotionalChanges(editEmotionalDraft(draft, { opinion: ` ${happy.opinion} ` }), happy)).toBe(false);
        expect(hasUnappliedEmotionalChanges(draft, angry)).toBe(true);
    });
});
