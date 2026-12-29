import type { GameObjects, Scene } from 'phaser';
import { describe, expect, it, vi } from 'vitest';
import { characterHitArea, resolveCharacterClip } from '../../src/game/characters/activityAnimation';
import {
    characterClips,
    validateCharacterStrip,
    type OptionalCharacterClip
} from '../../src/game/characters/characterClips';
import { applyCharacterClip, createCharacterAnimations } from '../../src/game/characters/CharacterView';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { walkMapFromVillage } from '../../src/game/map/villageWalk';
import { World } from '../../src/simulation/World';

const sources = import.meta.glob<string>('../../public/assets/village/characters/metadata.json', {
    query: '?raw', import: 'default', eager: true
});
const metadata = JSON.parse(Object.values(sources)[0]);
const baseStrip = { frame_w: 24, frame_h: 32, frames: 6, fps: 8, layout: 'horizontal strip', loop: true };
const optional = [
    { key: 'farmer/talk_down', artwork: 'farmer', role: 'talk', facing: 'down', origin: { x: 12, y: 32 } },
    { key: 'farmer/work', artwork: 'farmer', role: 'work:sample', facing: 'fixed', origin: { x: 32, y: 48 } },
    { key: 'farmer/expression_down', artwork: 'farmer', role: 'expression:sample', facing: 'down', origin: { x: 12, y: 40 } }
] as const satisfies readonly OptionalCharacterClip[];

const records = {
    ...metadata.animations,
    'farmer/talk_down': baseStrip,
    'farmer/work': { ...baseStrip, frame_w: 64, frame_h: 64, fps: 9 },
    'farmer/expression_down': { ...baseStrip, frame_h: 40, frames: 8, fps: 10, loop: false }
};
const clips = characterClips({ animations: records }, ['farmer'], optional);
const [talkClip, workClip, expressionClip] = clips.slice(-3);
const resident = { artwork: 'farmer', facing: 'down', activity: 'working', movement: 'idle', locationId: 'farm' } as const;
const work = [{ artwork: 'farmer', activity: 'working', locationId: 'farm', role: 'work:sample' }] as const;
const expression = 'expression:sample' as const;
const idleClip = resolveCharacterClip(resident, clips)!;
const walkClip = resolveCharacterClip({ ...resident, movement: 'walking' }, clips)!;

describe('optional character catalog', () => {
    it('loads only explicit clips, preserving source timing and authored footprints', () => {
        expect(characterClips({ animations: records }, ['farmer'])).toHaveLength(8);
        expect(workClip).toMatchObject({
            frameWidth: 64, frameHeight: 64, frames: 6, frameRate: 9, loop: true, origin: { x: 32, y: 48 }
        });
        expect(expressionClip).toMatchObject({
            frameWidth: 24, frameHeight: 40, frames: 8, frameRate: 10, loop: false
        });
        expect(() => validateCharacterStrip(workClip, 384, 64)).not.toThrow();
        expect(() => validateCharacterStrip(workClip, 385, 64)).toThrow(/expected a 384×64 strip/);
    });

    it.each([
        [{ frame_w: 0 }, /dimensions/],
        [{ frame_h: 24.5 }, /dimensions/],
        [{ frames: 1.5 }, /frame count/],
        [{ fps: Infinity }, /frame rate/],
        [{ fps: 0 }, /frame rate/],
        [{ layout: 'grid' }, /horizontal strip/],
        [{ loop: 'yes' }, /loop flag/]
    ] as const)('rejects invalid metadata %o', (override, message) => {
        expect(() => characterClips({
            animations: { ...records, 'farmer/work': { ...records['farmer/work'], ...override } }
        }, ['farmer'], optional)).toThrow(message);
    });

    it('rejects invalid anchors, unknown paths, and duplicate keys or directional bindings', () => {
        const build = (...definitions: OptionalCharacterClip[]) => characterClips({ animations: records }, ['farmer'], definitions);
        expect(() => build({ ...workClip, role: 'work:sample', origin: { x: 32, y: 65 } })).toThrow(/origin/);
        expect(() => build({ ...optional[0], key: 'farmer/../other' })).toThrow(/key/);
        expect(() => build(optional[0], optional[0])).toThrow(/Duplicate character clip key/);
        expect(() => build(optional[0], { ...optional[0], key: 'farmer/work' })).toThrow(/Duplicate character clip binding/);
    });

    it('registers native fps and authored repeat, diagnoses optional failures, and rejects bad core textures', () => {
        const texture = (width: number, height: number) => ({ getSourceImage: () => ({ width, height }) });
        const images = new Map([
            [idleClip.key, texture(96, 32)],
            [workClip.key, texture(383, 64)],
            [expressionClip.key, texture(192, 40)]
        ]);
        const create = vi.fn();
        const scene = {
            textures: { exists: (key: string) => images.has(key), get: (key: string) => images.get(key) },
            anims: {
                exists: () => false,
                generateFrameNumbers: (_key: string, range: { end: number }) => Array.from({ length: range.end + 1 }),
                create
            }
        } as unknown as Scene;
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(createCharacterAnimations(scene, [idleClip, talkClip, workClip, expressionClip])).toEqual([idleClip, expressionClip]);
            expect(warning).toHaveBeenCalledTimes(2);
            expect(create).toHaveBeenCalledWith(expect.objectContaining({ key: idleClip.key, frameRate: 6, repeat: -1 }));
            expect(create).toHaveBeenCalledWith(expect.objectContaining({ key: expressionClip.key, frameRate: 10, repeat: 0 }));
            expect(() => createCharacterAnimations(scene, [walkClip])).toThrow(/Could not load/);
        } finally {
            warning.mockRestore();
        }
    });
});

describe('presentation resolution and playback', () => {
    it('uses priority, actual place and activity, fixed work poses, and exact-facing fallback', () => {
        const cues = { talking: true, work, expression };
        expect(resolveCharacterClip({ ...resident, movement: 'walking' }, clips, cues)).toBe(walkClip);
        expect(resolveCharacterClip(resident, clips, cues)).toBe(talkClip);
        expect(resolveCharacterClip({ ...resident, facing: 'up' }, clips, cues)?.key).toBe('farmer/farmer_idle_up');
        expect(resolveCharacterClip({ ...resident, facing: 'up' }, clips, { work, expression })).toBe(workClip);
        expect(resolveCharacterClip({ ...resident, locationId: null }, clips, { work, expression })).toBe(expressionClip);
        expect(resolveCharacterClip({ ...resident, activity: 'idle' }, clips, { work })).toBe(idleClip);
        expect(resolveCharacterClip(resident, clips.filter((clip) => clip !== workClip), { work, expression })).toBe(expressionClip);
        expect(resolveCharacterClip({ ...resident, movement: 'walking' }, [idleClip, talkClip], cues)).toBe(idleClip);
    });

    it('does not replay a steady or completed clip, and freezes, resumes and resets by selection', () => {
        const anims = {
            currentAnim: { key: '' },
            isPaused: false,
            pause: vi.fn(() => { anims.isPaused = true; }),
            resume: vi.fn(() => { anims.isPaused = false; })
        };
        const play = vi.fn((key: string) => {
            anims.currentAnim.key = key;
            anims.isPaused = false;
        });
        const hitArea = characterHitArea(idleClip.origin);
        const setOrigin = vi.fn();
        const sprite = { play, anims, setOrigin, input: { hitArea } } as unknown as GameObjects.Sprite;

        applyCharacterClip(sprite, idleClip, false);
        expect(anims.pause).not.toHaveBeenCalled();
        applyCharacterClip(sprite, walkClip, false);
        applyCharacterClip(sprite, walkClip, false);
        expect(play).toHaveBeenCalledTimes(2);
        expect(anims.pause).toHaveBeenCalledTimes(1);
        applyCharacterClip(sprite, walkClip, true);
        expect(anims.resume).toHaveBeenCalledOnce();
        expect(play).toHaveBeenCalledTimes(2);

        applyCharacterClip(sprite, workClip, true);
        expect(setOrigin).toHaveBeenLastCalledWith(0.5, 0.75);
        expect(hitArea).toEqual({ x: 20, y: 16, width: 24, height: 32 });
        applyCharacterClip(sprite, expressionClip, true);
        // Phaser retains the selected animation after a one-shot ends.
        applyCharacterClip(sprite, expressionClip, true);
        expect(play).toHaveBeenCalledTimes(4);
        expect(hitArea).toEqual({ x: 0, y: 8, width: 24, height: 32 });

        applyCharacterClip(sprite, idleClip, false, true);
        applyCharacterClip(sprite, idleClip, false, true);
        expect(play).toHaveBeenCalledTimes(6);
        expect(hitArea).toEqual({ x: 0, y: 0, width: 24, height: 32 });
    });

    it('leaves snapshots and ordered simulation events identical with and without pose resolution', () => {
        const maps = import.meta.glob<string>('../../public/assets/maps/village.json', {
            query: '?raw', import: 'default', eager: true
        });
        const map = JSON.parse(Object.values(maps)[0]);
        const parsed = parseVillageMap(map);
        const run = (presentation: boolean) => {
            const world = new World({ markers: parsed.markers, walk: walkMapFromVillage(map, parsed), collision: parsed.collision });
            const fullCatalog = characterClips({ animations: records }, ['farmer', 'merchant', 'blacksmith'], optional);
            const snapshots = [];
            expect(world.goTo('farmer', 'farm').ok).toBe(true);
            for (let tick = 0; tick < 100; tick++) {
                if (tick === 35) expect(world.setSchedule(true).ok).toBe(true);
                world.step();
                const snap = world.snapshot();
                if (presentation) {
                    for (const character of snap.characters) expect(resolveCharacterClip(character, fullCatalog, { work })).toBeDefined();
                }
                snapshots.push(snap);
            }
            return { snapshots, events: world.events() };
        };
        expect(run(true)).toEqual(run(false));
    });
});
