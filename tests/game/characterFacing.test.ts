import { describe, expect, it } from 'vitest';
import { resolveCharacterClip } from '../../src/game/characters/activityAnimation';
import { characterClips } from '../../src/game/characters/characterClips';
import { FACING_DIRECTIONS } from '../../src/simulation/characters';

const sources = import.meta.glob<string>('../../public/assets/village/characters/metadata.json', {
    query: '?raw',
    import: 'default',
    eager: true
});
const clips = characterClips(JSON.parse(Object.values(sources)[0]), ['farmer', 'merchant', 'blacksmith']);

describe('shipped facing clips', () => {
    it.each(FACING_DIRECTIONS)('preserves exact %s idle and walk for every resident', (facing) => {
        for (const artwork of ['farmer', 'blacksmith', 'merchant']) {
            for (const movement of ['idle', 'waiting', 'walking'] as const) {
                const clip = resolveCharacterClip({
                    artwork, facing, movement, activity: 'sleeping', locationId: 'home'
                }, clips);
                const motion = movement === 'walking' ? 'walk' : 'idle';
                expect(clip?.key).toBe(`${artwork}/${artwork}_${motion}_${facing}`);
            }
        }
    });
});
