import { FACING_DIRECTIONS, type FacingDirection } from '../../simulation/characters';

export const CHARACTER_METADATA_URL = 'assets/village/characters/metadata.json';
export const CHARACTER_METADATA_KEY = 'character-metadata';

export const CHARACTER_BODY_WIDTH = 24;
export const CHARACTER_BODY_HEIGHT = 32;
const BASE_MOTIONS = ['idle', 'walk'] as const;
type BaseMotion = (typeof BASE_MOTIONS)[number];

export type WorkRole = `work:${string}`;
export type ExpressionRole = `expression:${string}`;
type OptionalRole = 'talk' | WorkRole | ExpressionRole;

export interface OptionalCharacterClip {
    readonly key: string;
    readonly artwork: string;
    readonly role: OptionalRole;
    readonly facing: FacingDirection | 'fixed';
    readonly origin: { readonly x: number; readonly y: number };
    readonly playOnce?: true;
}

export interface CharacterClip extends Omit<OptionalCharacterClip, 'role' | 'playOnce'> {
    readonly role: BaseMotion | OptionalRole;
    readonly url: string;
    readonly frameWidth: number;
    readonly frameHeight: number;
    readonly frames: number;
    readonly frameRate: number;
    readonly loop: boolean;
}

const RESIDENT_ARTWORK = ['farmer', 'blacksmith', 'merchant'] as const;
const FRONT_AND_SIDE_FACINGS = ['down', 'left', 'right'] as const;

export const TALK_CHARACTER_CLIPS: readonly OptionalCharacterClip[] = RESIDENT_ARTWORK.flatMap((artwork) =>
    FRONT_AND_SIDE_FACINGS.map((facing) => ({
        key: `${artwork}/${artwork}_talk_${facing}`,
        artwork,
        role: 'talk' as const,
        facing,
        origin: { x: CHARACTER_BODY_WIDTH / 2, y: CHARACTER_BODY_HEIGHT }
    }))
);

export const EXPRESSION_CHARACTER_CLIPS: readonly OptionalCharacterClip[] = RESIDENT_ARTWORK.flatMap((artwork) =>
    (['happy', 'angry'] as const).flatMap((mood) => FRONT_AND_SIDE_FACINGS.map((facing) => ({
        key: `${artwork}/${artwork}_${mood}_${facing}`,
        artwork,
        role: `expression:${mood}` as const,
        facing,
        origin: { x: CHARACTER_BODY_WIDTH / 2, y: 40 },
        playOnce: true as const
    })))
);

export function coreCharacterClipKey(artwork: string, motion: BaseMotion, facing: FacingDirection): string {
    return `${artwork}/${artwork}_${motion}_${facing}`;
}

export function isRequiredCharacterClip(clip: CharacterClip): boolean {
    return clip.role === 'idle' || clip.role === 'walk';
}

/** Required directional strips plus only the optional strips explicitly declared by the game. */
export function characterClips(
    metadata: unknown,
    artworks: readonly string[],
    optional: readonly OptionalCharacterClip[] = []
): CharacterClip[] {
    if (!isRecord(metadata) || !isRecord(metadata.animations)) {
        throw new Error('Character metadata has no animations.');
    }
    const animations = metadata.animations;
    const clips: CharacterClip[] = [];
    const keys = new Set<string>();
    const bindings = new Set<string>();

    const add = (definition: ClipDefinition) => {
        const { key, artwork, role, facing } = definition;
        const binding = JSON.stringify([artwork, role, facing]);
        if (keys.has(key)) {
            throw new Error(`Duplicate character clip key: ${key}.`);
        }
        if (bindings.has(binding)) {
            throw new Error(`Duplicate character clip binding: ${artwork}/${role}/${facing}.`);
        }
        const entry = animations[key];
        if (!isRecord(entry)) {
            throw new Error(`Character metadata is missing ${key}.`);
        }
        clips.push(readClip(definition, entry));
        keys.add(key);
        bindings.add(binding);
    };

    for (const artwork of new Set(artworks)) {
        if (!/^[\w-]+$/.test(artwork)) {
            throw new Error('Invalid character artwork id.');
        }
        for (const role of BASE_MOTIONS) {
            for (const facing of FACING_DIRECTIONS) {
                add({
                    key: coreCharacterClipKey(artwork, role, facing),
                    artwork,
                    role,
                    facing,
                    origin: { x: CHARACTER_BODY_WIDTH / 2, y: CHARACTER_BODY_HEIGHT }
                });
            }
        }
    }

    for (const definition of optional) {
        const { key, artwork, role, facing } = definition;
        const parts = key.split('/');
        if (!artworks.includes(artwork) || parts.length !== 2 || parts[0] !== artwork || !/^[\w-]+$/.test(parts[1])) {
            throw new Error(`Invalid optional character clip key: ${key}.`);
        }
        if (role !== 'talk' && !/^(work|expression):[\w-]+$/.test(role)) {
            throw new Error(`Invalid character clip role for ${key}.`);
        }
        if (facing === 'fixed' ? !role.startsWith('work:') : !FACING_DIRECTIONS.includes(facing)) {
            throw new Error(`Invalid character clip facing for ${key}.`);
        }
        add(definition);
    }
    return clips;
}

type ClipDefinition = Pick<CharacterClip, 'key' | 'artwork' | 'role' | 'facing' | 'origin'>
    & Pick<OptionalCharacterClip, 'playOnce'>;

function readClip(definition: ClipDefinition, entry: Record<string, unknown>): CharacterClip {
    const { playOnce, ...clip } = definition;
    const { key, role, origin } = clip;
    const frameWidth = entry.frame_w;
    const frameHeight = entry.frame_h;
    const frames = entry.frames;
    const frameRate = entry.fps;
    if (!positiveInteger(frameWidth) || !positiveInteger(frameHeight)) {
        throw new Error(`${key} has invalid frame dimensions.`);
    }
    if ((role === 'idle' || role === 'walk') && (frameWidth !== CHARACTER_BODY_WIDTH || frameHeight !== CHARACTER_BODY_HEIGHT)) {
        throw new Error(`${key} is ${frameWidth}×${frameHeight}; idle and walk use ${CHARACTER_BODY_WIDTH}×${CHARACTER_BODY_HEIGHT}.`);
    }
    if (!positiveInteger(frames) || !Number.isSafeInteger(frameWidth * frames)) {
        throw new Error(`${key} has an invalid frame count.`);
    }
    if (typeof frameRate !== 'number' || !Number.isFinite(frameRate) || frameRate <= 0) {
        throw new Error(`${key} has an invalid frame rate.`);
    }
    if (entry.layout !== 'horizontal strip') {
        throw new Error(`${key} is not a horizontal strip.`);
    }
    if (typeof entry.loop !== 'boolean') {
        throw new Error(`${key} has no loop flag.`);
    }
    if (!origin || !Number.isFinite(origin.x) || origin.x < 0 || origin.x > frameWidth
        || !Number.isFinite(origin.y) || origin.y < 0 || origin.y > frameHeight) {
        throw new Error(`${key} has an invalid origin.`);
    }
    return {
        ...clip,
        origin: { ...origin },
        url: `assets/village/characters/${key}.png`,
        frameWidth,
        frameHeight,
        frames,
        frameRate,
        loop: !playOnce && entry.loop
    };
}

export function validateCharacterStrip(clip: CharacterClip, width: number, height: number): void {
    const expectedWidth = clip.frameWidth * clip.frames;
    if (width !== expectedWidth || height !== clip.frameHeight) {
        throw new Error(`${clip.key} is ${width}×${height}; expected a ${expectedWidth}×${clip.frameHeight} strip.`);
    }
}

function positiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
