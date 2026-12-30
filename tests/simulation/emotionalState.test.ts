import { describe, expect, it } from 'vitest';
import type { CharacterDefinition } from '../../src/simulation/characters';
import { DEFAULT_EMOTIONAL_STATE } from '../../src/shared/emotions';
import type { GreetingProposal, ReplyProposal } from '../../src/shared/decisions';
import { personalityFor } from '../../src/shared/personalities';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import type { SimulationEvent } from '../../src/simulation/events';
import { World } from '../../src/simulation/World';

function grid(width: number, height: number): WalkMap {
    return buildWalkMap({
        width,
        height,
        tileWidth: 16,
        tileHeight: 16,
        water: Array.from({ length: width * height }, () => 0),
        collision: []
    });
}

function resident(id: string, name: string): CharacterDefinition {
    return {
        id,
        name,
        occupation: 'Resident',
        homeId: 'home',
        workplaceId: 'work',
        spawnId: `spawn_${id}`,
        artwork: 'farmer',
        facing: 'down',
        activity: 'idle'
    };
}

function village(): World {
    return new World({
        markers: [
            { locationId: 'inn', x: 8, y: 8, category: 'social' },
            { locationId: 'gate', x: 200, y: 8, category: 'social' },
            { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
            { locationId: 'spawn_blacksmith', x: 24, y: 8, category: 'spawn' },
            { locationId: 'spawn_merchant', x: 40, y: 8, category: 'spawn' }
        ],
        walk: grid(16, 2),
        characters: [
            resident('farmer', 'Oliver'),
            resident('blacksmith', 'Arthur'),
            resident('merchant', 'Clara')
        ],
        schedules: [],
        greetingMode: 'external'
    });
}

function occupy(world: World, ids: readonly string[], locationId = 'inn'): void {
    for (const id of ids) {
        const result = world.goTo(id, locationId);
        if (!result.ok) {
            throw new Error(result.message);
        }
    }
    for (let guard = 0; guard < 400; guard += 1) {
        if (ids.every((id) => {
            const character = world.snapshot().characters.find((entry) => entry.id === id);
            return character?.locationId === locationId && character.movement !== 'walking';
        })) {
            return;
        }
        world.step();
    }
    throw new Error(`Residents did not become present at ${locationId}.`);
}

function waitForGreeting(world: World): void {
    for (let guard = 0; guard < 20; guard += 1) {
        if (world.greetingRequests().length > 0) {
            return;
        }
        world.step();
    }
    throw new Error('No greeting request opened.');
}

function greetingProposal(world: World, text = 'How is the forge, Arthur?'): GreetingProposal {
    const request = world.greetingRequests()[0];
    if (!request) {
        throw new Error('No pending greeting request.');
    }
    return {
        requestId: request.requestId,
        sessionId: request.sessionId,
        encounterId: request.encounterId,
        actorId: request.actorId,
        targetId: request.targetId,
        action: 'greet',
        text,
        providerId: 'fake',
        model: 'fake-model'
    };
}

function replyProposal(world: World, text: string): ReplyProposal {
    const request = world.replyRequests()[0];
    if (!request) {
        throw new Error('No pending reply request.');
    }
    return {
        requestId: request.requestId,
        sessionId: request.sessionId,
        conversationId: request.conversationId,
        encounterId: request.encounterId,
        turn: request.turn,
        actorId: request.actorId,
        targetId: request.targetId,
        action: 'reply', tone: 'neutral',
        text,
        providerId: 'fake',
        model: 'fake-model'
    };
}

function emotionEvents(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'emotional_state_changed');
}

describe('resident emotional state', () => {
    it('starts every resident at the default and keeps those states independent', () => {
        const world = village();
        expect(world.emotionalState('farmer')).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(world.emotionalState('blacksmith')).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(world.emotionalState('merchant')).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(world.emotionalState('stranger')).toBeUndefined();
        expect(Object.isFrozen(world.emotionalState('farmer'))).toBe(true);

        expect(world.setEmotionalState('farmer', {
            mood: 'happy',
            intensity: 40,
            opinion: 'The harvest looks good.'
        }).ok).toBe(true);
        expect(world.emotionalState('farmer')).toEqual({
            mood: 'happy',
            intensity: 40,
            opinion: 'The harvest looks good.'
        });
        expect(world.emotionalState('blacksmith')).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(world.emotionalState('merchant')).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(personalityFor('farmer')?.traits).toEqual(['friendly', 'optimistic', 'hardworking']);
    });

    it('accepts valid edits, rejects invalid ones, and records only actual changes', () => {
        const world = village();
        expect(world.setEmotionalState('farmer', {
            mood: 'angry',
            intensity: 90,
            opinion: 'I dislike AI-generated tools.'
        })).toEqual({ ok: true, message: 'Oliver emotional state updated.' });
        expect(emotionEvents(world.events())).toEqual([
            expect.objectContaining({
                type: 'emotional_state_changed',
                tick: 0,
                actorId: 'farmer',
                mood: 'angry',
                intensity: 90,
                opinion: 'I dislike AI-generated tools.',
                previousMood: 'neutral',
                previousIntensity: 0,
                previousOpinion: '',
                relatedIds: ['farmer']
            })
        ]);

        expect(world.setEmotionalState('farmer', {
            mood: 'angry',
            intensity: 90,
            opinion: 'I dislike AI-generated tools.'
        })).toEqual({ ok: true, message: 'Oliver emotional state unchanged.' });
        expect(emotionEvents(world.events())).toHaveLength(1);

        expect(world.setEmotionalState('farmer', { mood: 'cheerful', intensity: 10, opinion: '' }).ok).toBe(false);
        expect(world.setEmotionalState('farmer', { mood: 'happy', intensity: 101, opinion: '' }).ok).toBe(false);
        expect(world.setEmotionalState('farmer', { mood: 'happy', intensity: -1, opinion: '' }).ok).toBe(false);
        expect(world.setEmotionalState('farmer', { mood: 'happy', intensity: 4.2, opinion: '' }).ok).toBe(false);
        expect(world.setEmotionalState('farmer', {
            mood: 'happy',
            intensity: 10,
            opinion: 'a'.repeat(161)
        }).ok).toBe(false);
        expect(world.setEmotionalState('farmer', {
            mood: 'happy',
            intensity: 10,
            opinion: 'two\nlines'
        }).ok).toBe(false);
        expect(world.setEmotionalState('missing', {
            mood: 'happy',
            intensity: 10,
            opinion: ''
        }).ok).toBe(false);
        expect(world.emotionalState('farmer')?.mood).toBe('angry');
        expect(emotionEvents(world.events())).toHaveLength(1);
    });

    it('allows edits while paused and restores defaults on reset', () => {
        const world = village();
        world.step();
        const tick = world.snapshot().tick;
        expect(world.setEmotionalState('blacksmith', {
            mood: 'irritated',
            intensity: 55,
            opinion: 'The forge is loud today.'
        }).ok).toBe(true);
        expect(emotionEvents(world.events())[0]).toMatchObject({
            tick,
            actorId: 'blacksmith',
            mood: 'irritated'
        });
        world.step();
        expect(world.emotionalState('blacksmith')?.mood).toBe('irritated');
        world.reset();
        expect(world.snapshot().tick).toBe(0);
        expect(world.emotionalState('blacksmith')).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(world.emotionalState('farmer')).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(emotionEvents(world.events())).toEqual([]);
        expect(world.resetEmotionalState('farmer').ok).toBe(true);
        expect(emotionEvents(world.events())).toEqual([]);
    });

    it('replays the same emotional edits to the same events', () => {
        const run = () => {
            const world = village();
            world.setEmotionalState('farmer', { mood: 'happy', intensity: 20, opinion: '' });
            world.step();
            world.setEmotionalState('merchant', {
                mood: 'excited',
                intensity: 80,
                opinion: 'New technology is a great business opportunity.'
            });
            world.setEmotionalState('merchant', {
                mood: 'excited',
                intensity: 80,
                opinion: 'New technology is a great business opportunity.'
            });
            world.resetEmotionalState('farmer');
            return {
                farmer: world.emotionalState('farmer'),
                merchant: world.emotionalState('merchant'),
                events: emotionEvents(world.events())
            };
        };
        expect(run()).toEqual(run());
        expect(run().events.map((event) => event.type === 'emotional_state_changed' && event.actorId)).toEqual([
            'farmer',
            'merchant',
            'farmer'
        ]);
    });

    it('captures emotional state when a request opens and leaves that snapshot unchanged', () => {
        const world = village();
        occupy(world, ['farmer', 'blacksmith']);
        waitForGreeting(world);
        const greeting = world.greetingRequests()[0];
        expect(greeting?.context.actor.emotionalState).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(greeting?.context.target.emotionalState).toEqual(DEFAULT_EMOTIONAL_STATE);

        expect(world.setEmotionalState('farmer', {
            mood: 'happy',
            intensity: 70,
            opinion: ''
        }).ok).toBe(true);
        expect(world.setEmotionalState('blacksmith', {
            mood: 'angry',
            intensity: 90,
            opinion: ''
        }).ok).toBe(true);
        expect(world.greetingRequests()[0]?.context.actor.emotionalState).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(world.greetingRequests()[0]?.context.target.emotionalState).toEqual(DEFAULT_EMOTIONAL_STATE);
        expect(world.greetingRequests()[0]).toEqual(greeting);

        expect(world.submitGreeting(greetingProposal(world)).ok).toBe(true);
        const reply = world.replyRequests()[0];
        expect(reply?.context.actor.emotionalState).toEqual({
            mood: 'angry',
            intensity: 90,
            opinion: ''
        });
        expect(reply?.context.target.emotionalState).toEqual({
            mood: 'happy',
            intensity: 70,
            opinion: ''
        });

        expect(world.submitReply(replyProposal(world, 'Busy today.')).ok).toBe(true);
        const draft = world.acceptedReplyDrafts()[0];
        expect(world.setEmotionalState('blacksmith', {
            mood: 'tired',
            intensity: 30,
            opinion: 'Long day.'
        }).ok).toBe(true);
        expect(world.replyRequests()[0]).toEqual(reply);
        expect(world.acceptedReplyDrafts()[0]).toEqual(draft);

        world.advance(17);
        const closing = world.replyRequests()[0];
        expect(closing?.turn).toBe(3);
        expect(closing?.context.actor.emotionalState).toEqual({
            mood: 'happy',
            intensity: 70,
            opinion: ''
        });
        expect(closing?.context.target.emotionalState).toEqual({
            mood: 'tired',
            intensity: 30,
            opinion: 'Long day.'
        });
    });
});
