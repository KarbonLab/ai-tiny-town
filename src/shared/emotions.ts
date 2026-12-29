/**
 * Resident emotional state is mutable World data. It informs spoken lines and presentation.
 * Personality profiles stay immutable and separate. Nothing here moves a
 * resident, changes a schedule, or authorizes a trade, promise, or other action.
 */

export const RESIDENT_MOODS = [
    'neutral',
    'happy',
    'sad',
    'angry',
    'irritated',
    'excited',
    'anxious',
    'tired',
    'gloomy'
] as const;

export type ResidentMood = (typeof RESIDENT_MOODS)[number];

export const MOOD_LABELS: { readonly [Mood in ResidentMood]: string } = {
    neutral: 'Neutral',
    happy: 'Happy',
    sad: 'Sad',
    angry: 'Angry',
    irritated: 'Irritated',
    excited: 'Excited',
    anxious: 'Anxious',
    tired: 'Tired',
    gloomy: 'Gloomy'
};

export const MOOD_INTENSITY_MIN = 0;

export const MOOD_INTENSITY_MAX = 100;

/** Personal opinions stay one short line so a prompt and the inspector stay compact. */
export const OPINION_TEXT_MAX = 160;

export interface EmotionalState {
    readonly mood: ResidentMood;
    readonly intensity: number;
    readonly opinion: string;
}

export const DEFAULT_EMOTIONAL_STATE: EmotionalState = freezeEmotionalState({
    mood: 'neutral',
    intensity: 0,
    opinion: ''
});

export const EMOTIONAL_EDIT_REASONS = ['not_object', 'bad_mood', 'bad_intensity', 'bad_opinion'] as const;

export type EmotionalEditReason = (typeof EMOTIONAL_EDIT_REASONS)[number];

export type EmotionalEditParse =
    | { readonly ok: true; readonly state: EmotionalState }
    | { readonly ok: false; readonly reason: EmotionalEditReason };

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

export function isResidentMood(value: unknown): value is ResidentMood {
    return typeof value === 'string' && (RESIDENT_MOODS as readonly string[]).includes(value);
}

export function freezeEmotionalState(state: EmotionalState): EmotionalState {
    return Object.freeze({
        mood: state.mood,
        intensity: state.intensity,
        opinion: state.opinion
    });
}

export function copyEmotionalState(state: EmotionalState): EmotionalState {
    return freezeEmotionalState(state);
}

export function emotionalStatesEqual(left: EmotionalState, right: EmotionalState): boolean {
    return left.mood === right.mood && left.intensity === right.intensity && left.opinion === right.opinion;
}

export function moodLabel(mood: ResidentMood): string {
    return MOOD_LABELS[mood];
}

/**
 * Accepts `{ mood, intensity, opinion }`. Opinion may be empty. Surrounding
 * whitespace is removed. Control characters, a second line, and text over 160
 * characters are rejected. Intensity must be an integer from 0 to 100.
 */
export function parseEmotionalEdit(raw: unknown): EmotionalEditParse {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, reason: 'not_object' };
    }
    const record = raw as Record<string, unknown>;
    if (!isResidentMood(record.mood)) {
        return { ok: false, reason: 'bad_mood' };
    }
    if (
        typeof record.intensity !== 'number'
        || !Number.isSafeInteger(record.intensity)
        || record.intensity < MOOD_INTENSITY_MIN
        || record.intensity > MOOD_INTENSITY_MAX
    ) {
        return { ok: false, reason: 'bad_intensity' };
    }
    if (typeof record.opinion !== 'string' || CONTROL_CHARACTERS.test(record.opinion)) {
        return { ok: false, reason: 'bad_opinion' };
    }
    const opinion = record.opinion.trim();
    if (opinion.length > OPINION_TEXT_MAX) {
        return { ok: false, reason: 'bad_opinion' };
    }
    return {
        ok: true,
        state: freezeEmotionalState({
            mood: record.mood,
            intensity: record.intensity,
            opinion
        })
    };
}
