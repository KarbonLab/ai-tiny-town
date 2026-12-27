export const CHARACTER_METADATA_URL = 'assets/village/characters/metadata.json';
export const CHARACTER_METADATA_KEY = 'character-metadata';

const FRAME_WIDTH = 24;
const FRAME_HEIGHT = 32;
const DIRECTIONS = ['down', 'up', 'left', 'right'] as const;
const MOTIONS = ['idle', 'walk'] as const;

export interface CharacterClip {
    key: string;
    url: string;
    frameWidth: number;
    frameHeight: number;
    frames: number;
    frameRate: number;
    loop: boolean;
}

/** Idle and walk clips for each artwork, using the pack metadata for frame counts and timing. */
export function characterClips(metadata: unknown, artworks: readonly string[]): CharacterClip[] {
    if (!isRecord(metadata) || !isRecord(metadata.animations)) {
        throw new Error('Character metadata has no animations.');
    }
    const animations = metadata.animations;
    const clips: CharacterClip[] = [];
    for (const artwork of artworks) {
        if (artwork.trim() === '') {
            throw new Error('Character artwork id is empty.');
        }
        for (const motion of MOTIONS) {
            for (const direction of DIRECTIONS) {
                const key = `${artwork}/${artwork}_${motion}_${direction}`;
                const entry = animations[key];
                if (!isRecord(entry)) {
                    throw new Error(`Character metadata is missing ${key}.`);
                }
                clips.push(readClip(key, entry));
            }
        }
    }
    return clips;
}

function readClip(key: string, entry: Record<string, unknown>): CharacterClip {
    const frameWidth = entry.frame_w;
    const frameHeight = entry.frame_h;
    const frames = entry.frames;
    const frameRate = entry.fps;
    if (frameWidth !== FRAME_WIDTH || frameHeight !== FRAME_HEIGHT) {
        throw new Error(`${key} is ${String(frameWidth)}×${String(frameHeight)}; characters use ${FRAME_WIDTH}×${FRAME_HEIGHT}.`);
    }
    if (typeof frames !== 'number' || !Number.isInteger(frames) || frames < 1) {
        throw new Error(`${key} has no frame count.`);
    }
    if (typeof frameRate !== 'number' || !(frameRate > 0)) {
        throw new Error(`${key} has no frame rate.`);
    }
    if (entry.layout !== 'horizontal strip') {
        throw new Error(`${key} is not a horizontal strip.`);
    }
    if (typeof entry.loop !== 'boolean') {
        throw new Error(`${key} has no loop flag.`);
    }
    return {
        key,
        url: `assets/village/characters/${key}.png`,
        frameWidth,
        frameHeight,
        frames,
        frameRate,
        loop: entry.loop
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
