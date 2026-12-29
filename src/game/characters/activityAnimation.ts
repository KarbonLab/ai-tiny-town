import type { EmotionalState } from '../../shared/emotions';
import type { CharacterState } from '../../simulation/characters';
import { logicalLocationId } from '../../simulation/presence';
import {
    CHARACTER_BODY_HEIGHT,
    CHARACTER_BODY_WIDTH,
    type CharacterClip,
    type ExpressionRole,
    type WorkRole
} from './characterClips';

export interface WorkAnimationBinding {
    readonly artwork: string;
    readonly activity: string;
    readonly locationId: string;
    readonly slotIndex?: number;
    readonly role: WorkRole;
}

/** Presentation cues supplied by the caller. */
export interface AnimationCues {
    readonly talking?: boolean;
    readonly work?: readonly WorkAnimationBinding[];
    readonly expression?: ExpressionRole;
}

export function expressionForMood({ mood, intensity }: EmotionalState): ExpressionRole | undefined {
    return intensity > 0 && (mood === 'happy' || mood === 'angry') ? `expression:${mood}` : undefined;
}

type AnimationResident = Pick<CharacterState, 'artwork' | 'facing' | 'movement' | 'activity' | 'locationId'>
    & Partial<Pick<CharacterState, 'slotIndex'>>;

/** Resolve only against usable clips. The selected pose never writes to the resident. */
export function resolveCharacterClip(
    resident: AnimationResident,
    available: readonly CharacterClip[],
    cues: AnimationCues = {}
): CharacterClip | undefined {
    const find = (role: CharacterClip['role'], facing: CharacterClip['facing'] = resident.facing) =>
        available.find((clip) => clip.artwork === resident.artwork && clip.role === role && clip.facing === facing);
    if (resident.movement === 'walking') {
        return find('walk') ?? find('idle');
    }
    if (cues.talking) {
        return find('talk') ?? find('idle');
    }
    const locationId = logicalLocationId(resident);
    const work = cues.work?.find((binding) => binding.artwork === resident.artwork
        && resident.movement === 'idle'
        && binding.activity === resident.activity && binding.locationId === locationId
        && (binding.slotIndex === undefined || binding.slotIndex === resident.slotIndex));
    const workClip = work && (find(work.role) ?? find(work.role, 'fixed'));
    return workClip ?? (cues.expression && find(cues.expression)) ?? find('idle');
}

/** Phaser hit tests add the display origin before checking local hit coordinates. */
export function characterHitArea(origin: CharacterClip['origin']) {
    return {
        x: origin.x - CHARACTER_BODY_WIDTH / 2,
        y: origin.y - CHARACTER_BODY_HEIGHT,
        width: CHARACTER_BODY_WIDTH,
        height: CHARACTER_BODY_HEIGHT
    };
}
