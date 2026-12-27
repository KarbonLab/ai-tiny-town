import { describe, expect, it } from 'vitest';
import { characterClips } from '../../src/game/characters/characterClips';

const sources = import.meta.glob<string>('../../public/assets/village/characters/metadata.json', {
    query: '?raw',
    import: 'default',
    eager: true
});
const metadata = JSON.parse(Object.values(sources)[0]) as {
    animations: Record<string, { frame_w: number; frame_h: number; frames: number; fps: number; loop: boolean }>;
};

describe('character clips', () => {
    it('reads idle and walk strips from the pack metadata', () => {
        const clips = characterClips(metadata, ['farmer', 'merchant', 'blacksmith']);
        expect(clips).toHaveLength(3 * 2 * 4);

        for (const clip of clips) {
            const source = metadata.animations[clip.key];
            expect(source.frame_w).toBe(24);
            expect(source.frame_h).toBe(32);
            expect(clip).toMatchObject({
                frameWidth: source.frame_w,
                frameHeight: source.frame_h,
                frames: source.frames,
                frameRate: source.fps,
                loop: source.loop,
                url: `assets/village/characters/${clip.key}.png`
            });
        }
    });

    it('rejects an artwork the metadata does not define', () => {
        expect(() => characterClips(metadata, ['unknown'])).toThrow(/unknown_idle_down/);
    });
});