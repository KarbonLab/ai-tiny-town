import {
    DEFAULT_EMOTIONAL_STATE,
    emotionalStatesEqual,
    parseEmotionalEdit,
    type EmotionalState,
    type ResidentMood
} from '../../shared/emotions';

export interface EmotionalDraft {
    readonly residentId: string;
    readonly mood: ResidentMood;
    readonly intensity: number;
    readonly opinion: string;
    readonly dirty: boolean;
}

export interface EmotionalApplyIntent {
    readonly residentId: string;
    readonly edit: EmotionalState;
}

/** Starts a clean draft from the resident currently shown in the inspector. */
export function createEmotionalDraft(residentId: string, applied: EmotionalState = DEFAULT_EMOTIONAL_STATE): EmotionalDraft {
    return {
        residentId,
        mood: applied.mood,
        intensity: applied.intensity,
        opinion: applied.opinion,
        dirty: false
    };
}

/**
 * Ordinary inspector refreshes keep unfinished edits for the same resident.
 * Switching residents discards the previous draft and loads the newly selected state.
 */
export function refreshEmotionalDraft(
    draft: EmotionalDraft | null,
    residentId: string | null,
    applied: EmotionalState | null
): EmotionalDraft | null {
    if (residentId === null || applied === null) {
        return null;
    }
    if (draft && draft.residentId === residentId && draft.dirty) {
        return draft;
    }
    return createEmotionalDraft(residentId, applied);
}

export function editEmotionalDraft(
    draft: EmotionalDraft,
    patch: Partial<Pick<EmotionalDraft, 'mood' | 'intensity' | 'opinion'>>
): EmotionalDraft {
    return {
        residentId: draft.residentId,
        mood: patch.mood ?? draft.mood,
        intensity: patch.intensity ?? draft.intensity,
        opinion: patch.opinion ?? draft.opinion,
        dirty: true
    };
}

/** Apply always names the resident the draft was opened for, even if the selection has moved. */
export function emotionalApplyIntent(draft: EmotionalDraft): EmotionalApplyIntent | { readonly ok: false; readonly message: string } {
    const parsed = parseEmotionalEdit({
        mood: draft.mood,
        intensity: draft.intensity,
        opinion: draft.opinion
    });
    if (!parsed.ok) {
        return { ok: false, message: 'Emotional state edit is incomplete.' };
    }
    return {
        residentId: draft.residentId,
        edit: parsed.state
    };
}

/** Compare using the same normalization as Apply. An invalid draft is still unfinished. */
export function hasUnappliedEmotionalChanges(draft: EmotionalDraft, applied: EmotionalState): boolean {
    const intent = emotionalApplyIntent(draft);
    return 'ok' in intent || !emotionalStatesEqual(intent.edit, applied);
}

export function emotionalResetIntent(draft: EmotionalDraft): { readonly residentId: string } {
    return { residentId: draft.residentId };
}
