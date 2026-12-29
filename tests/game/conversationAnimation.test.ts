import type { Scene } from 'phaser';
import { describe, expect, it, vi } from 'vitest';
import { CharacterView } from '../../src/game/characters/CharacterView';
import { characterClips, TALK_CHARACTER_CLIPS } from '../../src/game/characters/characterClips';
import { parseVillageMap } from '../../src/game/map/parseTiledMap';
import { walkMapFromVillage } from '../../src/game/map/villageWalk';
import { currentVisibleLine, type ConversationLine, type ConversationView } from '../../src/simulation/conversations';
import { World, type WorldSnapshot } from '../../src/simulation/World';

const artworks = ['farmer', 'blacksmith', 'merchant'] as const;
const metadataSources = import.meta.glob<string>('../../public/assets/village/characters/metadata.json', {
    query: '?raw', import: 'default', eager: true
});
const mapSources = import.meta.glob<string>('../../public/assets/maps/village.json', {
    query: '?raw', import: 'default', eager: true
});
const clips = characterClips(JSON.parse(Object.values(metadataSources)[0]), artworks, TALK_CHARACTER_CLIPS);
const map = JSON.parse(Object.values(mapSources)[0]);
const parsed = parseVillageMap(map);

function makeWorld() {
    return new World({
        markers: parsed.markers,
        collision: parsed.collision,
        walk: walkMapFromVillage(map, parsed),
        greetingMode: 'deterministic'
    });
}

function makeSprite() {
    const anims = {
        currentAnim: { key: '' },
        isPaused: false,
        pause: vi.fn(() => { anims.isPaused = true; }),
        resume: vi.fn(() => { anims.isPaused = false; })
    };
    const sprite = {
        anims,
        input: { hitArea: {} },
        play: vi.fn((key: string) => {
            anims.currentAnim.key = key;
            anims.isPaused = false;
        }),
        setName: vi.fn(),
        setData: vi.fn(),
        setOrigin: vi.fn(),
        setInteractive: vi.fn(),
        setPosition: vi.fn(),
        setDepth: vi.fn()
    };
    return sprite;
}

function makeView(snapshot: WorldSnapshot) {
    const sprites = new Map<string, ReturnType<typeof makeSprite>>();
    const bubbles = new Map<string, { destroy: ReturnType<typeof vi.fn>; setPosition: ReturnType<typeof vi.fn> }>();
    const scene = {
        cameras: { getCamera: () => undefined, main: { ignore: vi.fn() } },
        input: { on: vi.fn() },
        add: {
            graphics: () => ({ clear: vi.fn() }),
            sprite: () => {
                const sprite = makeSprite();
                sprite.setName.mockImplementation((id: string) => { sprites.set(id, sprite); });
                return sprite;
            },
            text: (_x: number, _y: number, content: string) => {
                const text = {
                    setOrigin: vi.fn().mockReturnThis(),
                    setDepth: vi.fn().mockReturnThis(),
                    setData: vi.fn(),
                    setText: vi.fn(),
                    setPosition: vi.fn(),
                    setVisible: vi.fn(),
                    disableInteractive: vi.fn(),
                    destroy: vi.fn()
                };
                if (content) bubbles.set(content, text);
                return text;
            }
        }
    } as unknown as Scene;
    const view = new CharacterView(scene, new Map(), [], { goTo: vi.fn(), stop: vi.fn() }, []);
    view.createSprites(snapshot, clips, true);
    return {
        view,
        bubbles,
        sprites,
        key: (id: string) => sprites.get(id)?.anims.currentAnim.key,
        refresh: (snapshot: WorldSnapshot, conversations: readonly ConversationView[], running = true, reset = false) => {
            view.syncSpeech(conversations);
            view.sync(snapshot, running, reset);
        }
    };
}

const initial = makeWorld().snapshot();

function speakingSnapshot(tick: number, overrides: { facing?: 'down' | 'left' | 'right' | 'up'; walking?: boolean } = {}) {
    return {
        ...initial,
        tick,
        characters: initial.characters.map((actor) => actor.id === 'farmer' ? {
            ...actor,
            facing: overrides.facing ?? 'right',
            movement: overrides.walking ? 'walking' as const : actor.movement
        } : { ...actor, facing: 'left' as const })
    };
}

function line(turn: 1 | 2 | 3, speakerId: string, tick: number, source: ConversationLine['source'] = 'rules'): ConversationLine {
    return {
        turn, speakerId, listenerId: speakerId === 'blacksmith' ? 'farmer' : 'blacksmith',
        text: `Line ${turn}`, source, spokenTick: tick
    };
}

function conversation(transcript: readonly ConversationLine[], tick: number): ConversationView {
    const second = transcript[0].speakerId === 'blacksmith' ? 'farmer' : 'blacksmith';
    return {
        conversationId: 1, encounterId: 1, participantIds: [transcript[0].speakerId, second],
        locationId: 'inn', phase: 'between_turns', transcript,
        nextSpeakerId: second, currentLine: currentVisibleLine(transcript, tick)
    };
}

describe('conversation animation through CharacterView', () => {
    it.each(['rules', 'model', 'fallback'] as const)('uses only the visible speaker for %s lines', (source) => {
        const snapshot = speakingSnapshot(10);
        const render = makeView(snapshot);
        const visible = conversation([line(1, 'farmer', 10, source)], 10);
        render.refresh(snapshot, [visible]);
        expect(render.key('farmer')).toBe('farmer/farmer_talk_right');
        expect(render.key('blacksmith')).toBe('blacksmith/blacksmith_idle_left');
        expect(render.key('merchant')).toBe('merchant/merchant_idle_left');
        expect(render.bubbles.get('Line 1')?.setPosition).toHaveBeenLastCalledWith(
            Math.round(snapshot.characters[0].x), Math.round(snapshot.characters[0].y - 36)
        );
        const play = render.sprites.get('farmer')?.play;
        render.refresh(snapshot, [visible]);
        render.view.present(1);
        expect(play).toHaveBeenCalledTimes(2);
    });

    it('selects each of the nine approved clips using authoritative facing', () => {
        expect(clips.filter((clip) => clip.role === 'talk')).toHaveLength(9);
        for (const id of artworks) {
            for (const facing of ['down', 'left', 'right'] as const) {
                const snapshot = speakingSnapshot(10);
                const viewSnapshot = { ...snapshot, characters: snapshot.characters.map((actor) =>
                    actor.id === id ? { ...actor, facing } : actor) };
                const render = makeView(viewSnapshot);
                render.refresh(viewSnapshot, [conversation([line(1, id, 10)], 10)]);
                expect(render.key(id)).toBe(`${id}/${id}_talk_${facing}`);
            }
        }
    });

    it('keeps the bubble for up-facing fallback and prioritizes walking over a visible line', () => {
        const snapshot = speakingSnapshot(10, { facing: 'up' });
        const render = makeView(snapshot);
        const visible = conversation([line(1, 'farmer', 10)], 10);
        render.refresh(snapshot, [visible]);
        expect(render.key('farmer')).toBe('farmer/farmer_idle_up');
        const bubble = render.bubbles.get('Line 1');
        expect(bubble?.destroy).not.toHaveBeenCalled();
        render.refresh(speakingSnapshot(11, { facing: 'up', walking: true }), [visible]);
        expect(render.key('farmer')).toBe('farmer/farmer_walk_up');
        render.refresh(speakingSnapshot(12, { facing: 'up', walking: true }), []);
        expect(bubble?.destroy).toHaveBeenCalledOnce();
        expect(render.key('farmer')).toBe('farmer/farmer_walk_up');
    });

    it('applies pause, single-tick expiry, turn changes, interruption and reset without replaying stale speech', () => {
        const initial = speakingSnapshot(24);
        const render = makeView(initial);
        const transcript = [line(1, 'farmer', 10), line(2, 'blacksmith', 27), line(3, 'farmer', 44)];
        const show = (tick: number, running = false) =>
            render.refresh(speakingSnapshot(tick), [conversation(transcript.filter((spoken) => spoken.spokenTick <= tick), tick)], running);
        show(24, true);
        show(24);
        expect(render.sprites.get('farmer')?.anims.isPaused).toBe(true);
        show(25);
        expect(render.key('farmer')).toBe('farmer/farmer_idle_right');
        expect(render.bubbles.get('Line 1')?.destroy).toHaveBeenCalledOnce();
        show(26);
        expect(render.key('blacksmith')).toBe('blacksmith/blacksmith_idle_left');
        show(27);
        expect(render.key('blacksmith')).toBe('blacksmith/blacksmith_talk_left');
        expect(render.sprites.get('blacksmith')?.anims.isPaused).toBe(true);
        show(27, true);
        expect(render.sprites.get('blacksmith')?.anims.resume).toHaveBeenCalledOnce();
        show(44, true); // A high-speed refresh can skip the intervening gap.
        expect(render.key('blacksmith')).toBe('blacksmith/blacksmith_idle_left');
        expect(render.bubbles.get('Line 2')?.destroy).toHaveBeenCalledOnce();
        expect(render.key('farmer')).toBe('farmer/farmer_talk_right');
        render.refresh(speakingSnapshot(45), []);
        expect(render.bubbles.get('Line 3')?.destroy).toHaveBeenCalledOnce();
        expect(render.key('farmer')).toBe('farmer/farmer_idle_right');
        show(46, true);
        render.view.clearSpeech();
        render.refresh(speakingSnapshot(0), [], false, true);
        expect(render.key('farmer')).toBe('farmer/farmer_idle_right');
        expect(render.bubbles.get('Line 3')?.destroy).toHaveBeenCalledOnce();
        expect(render.view.presentedPosition('farmer')).toMatchObject({
            x: initial.characters[0].x, y: initial.characters[0].y
        });
    });

    it('leaves the real scheduled conversation, snapshots and ordered events identical with or without presentation', () => {
        const run = (withView: boolean) => {
            const world = makeWorld();
            expect(world.setSchedule(true).ok).toBe(true);
            world.advance(1100); // Just before the scheduled lunch conversation.
            const render = withView ? makeView(world.snapshot()) : undefined;
            const observations = [];
            const speakers = new Set<string>();
            for (let i = 0; i < 145; i++) {
                world.step();
                const snapshot = world.snapshot();
                const conversations = world.conversations();
                render?.refresh(snapshot, conversations);
                observations.push({ snapshot: world.snapshot(), conversations: world.conversations() });
                for (const active of conversations) {
                    if (active.currentLine && active.participantIds.includes('farmer') && active.participantIds.includes('blacksmith')) {
                        speakers.add(`${active.currentLine.turn}:${active.currentLine.speakerId}`);
                    }
                }
            }
            return { observations, events: world.events(), speakers: [...speakers] };
        };
        const shown = run(true);
        expect(shown.speakers).toHaveLength(3);
        expect(shown).toEqual(run(false));
    });
});
