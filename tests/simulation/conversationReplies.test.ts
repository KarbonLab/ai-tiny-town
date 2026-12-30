import { describe, expect, it } from 'vitest';
import type { CharacterDefinition } from '../../src/simulation/characters';
import { DEFAULT_RETIRED_REQUEST_LIMIT } from '../../src/simulation/conversations';
import type { GreetingProposal, ReplyProposal } from '../../src/shared/decisions';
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

function pairWorld(greetingMode: 'deterministic' | 'external' = 'external'): World {
    return new World({
        markers: [
            { locationId: 'inn', x: 8, y: 8, category: 'social' },
            { locationId: 'gate', x: 200, y: 8, category: 'social' },
            { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
            { locationId: 'spawn_blacksmith', x: 8, y: 8, category: 'spawn' }
        ],
        walk: grid(16, 2),
        characters: [resident('farmer', 'Oliver'), resident('blacksmith', 'Arthur')],
        schedules: [],
        greetingMode
    });
}

function occupy(world: World, ids: readonly string[], locationId = 'inn'): void {
    for (const id of ids) {
        const here = world.snapshot().characters.find((entry) => entry.id === id);
        if (here?.locationId === locationId && here.movement !== 'walking') {
            continue;
        }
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

function waitForConversation(world: World): void {
    for (let guard = 0; guard < 20; guard += 1) {
        if (world.conversations().length > 0 || spoken(world.events()).length > 0) {
            return;
        }
        world.step();
    }
    throw new Error('No conversation started.');
}

function spoken(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'greeting_spoken');
}

function replies(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'conversation_reply_spoken');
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

function openExternalGreeting(world: World): number {
    occupy(world, ['farmer', 'blacksmith']);
    waitForConversation(world);
    return world.greetingRequests()[0]?.openingTick ?? world.snapshot().tick;
}

describe('external conversation replies', () => {
    it('opens a turn-2 request from the spoken greeting and holds an early draft until the due tick', () => {
        const world = pairWorld();
        openExternalGreeting(world);
        expect(world.submitGreeting(greetingProposal(world, 'How is the forge, Arthur?')).ok).toBe(true);
        const tick = world.snapshot().tick;
        const request = world.replyRequests()[0];
        expect(request).toMatchObject({
            kind: 'reply',
            conversationId: 1,
            encounterId: 1,
            turn: 2,
            actorId: 'blacksmith',
            targetId: 'farmer',
            locationId: 'inn',
            openingTick: tick,
            earliestSpeechTick: tick + 17,
            deadlineTick: tick + 17
        });
        expect(request?.context.transcript).toEqual([
            expect.objectContaining({ turn: 1, speakerId: 'farmer', text: 'How is the forge, Arthur?' })
        ]);
        expect(Object.isFrozen(request)).toBe(true);
        expect(Object.isFrozen(request?.context)).toBe(true);
        expect(Object.isFrozen(request?.context.transcript)).toBe(true);
        expect(Object.isFrozen(request?.context.transcript[0])).toBe(true);
        expect(Object.isFrozen(request?.context.actor.personality.traits)).toBe(true);
        expect(() => {
            (request?.context.transcript as unknown as { text: string }[]).push({ text: 'mutated' });
        }).toThrow(TypeError);

        expect(world.submitReply(replyProposal(world, 'Busy. Three horseshoes left.')).ok).toBe(true);
        expect(world.acceptedReplyDrafts()).toEqual([expect.objectContaining({
            turn: 2,
            text: 'Busy. Three horseshoes left.',
            acceptedTick: tick
        })]);
        expect(world.conversations()[0]?.transcript.map((line) => line.text)).toEqual(['How is the forge, Arthur?']);
        expect(replies(world.events())).toEqual([]);

        world.advance(16);
        expect(world.snapshot().tick).toBe(tick + 16);
        expect(replies(world.events())).toEqual([]);
        world.step();
        expect(world.snapshot().tick).toBe(tick + 17);
        expect(replies(world.events())[0]).toMatchObject({
            turn: 2,
            text: 'Busy. Three horseshoes left.',
            source: 'model',
            providerId: 'fake',
            model: 'fake-model',
            requestedTick: tick,
            appliedTick: tick + 17
        });
        expect(world.acceptedReplyDrafts()).toEqual([]);
        expect(world.replyRequests()[0]).toMatchObject({
            turn: 3,
            actorId: 'farmer',
            targetId: 'blacksmith',
            openingTick: tick + 17,
            earliestSpeechTick: tick + 34,
            deadlineTick: tick + 34
        });
        expect(world.replyRequests()[0]?.context.transcript.map((line) => line.text)).toEqual([
            'How is the forge, Arthur?',
            'Busy. Three horseshoes left.'
        ]);
    });

    it('accepts a draft at due-1 and rejects a submission at the due tick', () => {
        const early = pairWorld();
        openExternalGreeting(early);
        expect(early.submitGreeting(greetingProposal(early)).ok).toBe(true);
        const tick = early.snapshot().tick;
        early.advance(16);
        expect(early.snapshot().tick).toBe(tick + 16);
        expect(early.submitReply(replyProposal(early, 'On time.')).ok).toBe(true);
        early.step();
        expect(replies(early.events())[0]).toMatchObject({ source: 'model', text: 'On time.', tick: tick + 17 });

        const late = pairWorld();
        openExternalGreeting(late);
        expect(late.submitGreeting(greetingProposal(late)).ok).toBe(true);
        const lateTick = late.snapshot().tick;
        const pending: ReplyProposal = { ...replyProposal(late, 'Too late.'), tone: 'unpleasant' };
        late.advance(17);
        expect(late.snapshot().tick).toBe(lateTick + 17);
        expect(replies(late.events())[0]).toMatchObject({
            source: 'fallback',
            tone: 'neutral',
            text: 'Good to see you.',
            tick: lateTick + 17
        });
        expect(late.submitReply(pending)).toEqual({ ok: false, reason: 'deadline' });
        expect(replies(late.events())).toHaveLength(1);
        expect(late.relationshipSnapshot()).toEqual([]);
    });

    it('uses exactly one fallback and feeds the actual fallback text into turn 3', () => {
        const world = pairWorld();
        openExternalGreeting(world);
        expect(world.submitGreeting(greetingProposal(world, 'How is the forge, Arthur?')).ok).toBe(true);
        const tick = world.snapshot().tick;
        world.advance(17);
        expect(replies(world.events())).toEqual([expect.objectContaining({
            turn: 2,
            source: 'fallback',
            text: 'Good to see you.'
        })]);
        expect(world.replyRequests()[0]?.context.transcript.map((line) => line.text)).toEqual([
            'How is the forge, Arthur?',
            'Good to see you.'
        ]);
        world.advance(17);
        expect(replies(world.events())[1]).toMatchObject({
            turn: 3,
            source: 'fallback',
            text: 'Likewise. Enjoy your day!',
            tick: tick + 34
        });
        expect(replies(world.events())).toHaveLength(2);
    });

    it('rejects invalid, duplicate, and mismatched reply proposals', () => {
        const world = pairWorld();
        openExternalGreeting(world);
        expect(world.submitGreeting(greetingProposal(world)).ok).toBe(true);
        const proposed = replyProposal(world, 'Busy today.');
        const before = world.events();
        expect(world.submitReply({ ...proposed, conversationId: 9 })).toEqual({ ok: false, reason: 'bad_conversation' });
        expect(world.submitReply({ ...proposed, encounterId: 9 })).toEqual({ ok: false, reason: 'bad_encounter' });
        expect(world.submitReply({ ...proposed, turn: 3 })).toEqual({ ok: false, reason: 'bad_turn' });
        expect(world.submitReply({ ...proposed, actorId: 'farmer' })).toEqual({ ok: false, reason: 'bad_actor' });
        expect(world.submitReply({ ...proposed, targetId: 'blacksmith' })).toEqual({ ok: false, reason: 'bad_target' });
        expect(world.submitReply({ ...proposed, action: 'greet' as 'reply' })).toEqual({ ok: false, reason: 'bad_action' });
        expect(world.submitReply({ ...proposed, text: '' })).toEqual({ ok: false, reason: 'bad_text' });
        const unauthorized = { ...proposed, tone: 'friendly' as const, delta: 9 };
        expect(world.submitReply(unauthorized)).toEqual({ ok: false, reason: 'bad_text' });
        expect(world.relationshipSnapshot()).toEqual([]);
        expect(world.submitReply({ ...proposed, providerId: '' })).toEqual({ ok: false, reason: 'bad_provider' });
        expect(world.events()).toEqual(before);
        expect(world.submitReply(proposed).ok).toBe(true);
        expect(world.submitReply(proposed)).toEqual({ ok: false, reason: 'duplicate' });
        expect(world.conversations()[0]?.transcript).toHaveLength(1);
    });

    it('discards pending replies and accepted drafts when the conversation is interrupted', () => {
        const pending = pairWorld();
        openExternalGreeting(pending);
        expect(pending.submitGreeting(greetingProposal(pending)).ok).toBe(true);
        expect(pending.replyRequests()).toHaveLength(1);
        expect(pending.goTo('blacksmith', 'gate').ok).toBe(true);
        expect(pending.conversations()).toEqual([]);
        expect(pending.replyRequests()).toEqual([]);
        expect(pending.acceptedReplyDrafts()).toEqual([]);

        const drafted = pairWorld();
        openExternalGreeting(drafted);
        expect(drafted.submitGreeting(greetingProposal(drafted, 'How is the forge, Arthur?')).ok).toBe(true);
        expect(drafted.submitReply(replyProposal(drafted, 'Should not be spoken.')).ok).toBe(true);
        expect(drafted.acceptedReplyDrafts()).toHaveLength(1);
        expect(drafted.goTo('farmer', 'gate').ok).toBe(true);
        expect(drafted.conversations()).toEqual([]);
        expect(drafted.acceptedReplyDrafts()).toEqual([]);
        expect(drafted.conversations()[0]?.transcript ?? []).toEqual([]);
        drafted.advance(20);
        expect(replies(drafted.events())).toEqual([]);
        expect(drafted.events().some((event) => event.type === 'conversation_interrupted')).toBe(true);
    });

    it('lets a departure win over due speech even when a draft is ready', () => {
        const world = pairWorld();
        openExternalGreeting(world);
        expect(world.submitGreeting(greetingProposal(world)).ok).toBe(true);
        const tick = world.snapshot().tick;
        expect(world.submitReply(replyProposal(world, 'Ready draft.')).ok).toBe(true);
        world.advance(16);
        expect(world.snapshot().tick).toBe(tick + 16);
        expect(world.goTo('blacksmith', 'gate').ok).toBe(true);
        world.step();
        expect(replies(world.events())).toEqual([]);
        expect(world.events().some((event) => event.type === 'conversation_interrupted')).toBe(true);
    });

    it('rejects stale reply callbacks after reset', () => {
        const world = pairWorld();
        openExternalGreeting(world);
        expect(world.submitGreeting(greetingProposal(world)).ok).toBe(true);
        const stale = replyProposal(world, 'Old reply.');
        world.reset();
        world.setGreetingMode('external');
        openExternalGreeting(world);
        expect(world.submitGreeting(greetingProposal(world, 'New greeting.')).ok).toBe(true);
        expect(world.submitReply(stale)).toEqual({ ok: false, reason: 'stale_session' });
        expect(world.replyRequests()).toHaveLength(1);
    });

    it('switches providers by reopening replies with a fresh id and the original deadline', () => {
        const world = pairWorld();
        openExternalGreeting(world);
        expect(world.submitGreeting(greetingProposal(world)).ok).toBe(true);
        const first = world.replyRequests()[0];
        expect(first).toBeDefined();
        expect(world.submitReply(replyProposal(world, 'Old provider draft.')).ok).toBe(true);
        world.reopenPendingReplies();
        const second = world.replyRequests()[0];
        expect(second?.requestId).not.toBe(first?.requestId);
        expect(second).toMatchObject({
            turn: 2,
            openingTick: first?.openingTick,
            deadlineTick: first?.deadlineTick,
            earliestSpeechTick: first?.earliestSpeechTick
        });
        expect(world.acceptedReplyDrafts()).toEqual([]);
        expect(world.submitReply({
            requestId: first!.requestId,
            sessionId: first!.sessionId,
            conversationId: first!.conversationId,
            encounterId: first!.encounterId,
            turn: first!.turn,
            actorId: first!.actorId,
            targetId: first!.targetId,
            action: 'reply', tone: 'neutral',
            text: 'Stale.',
            providerId: 'fake',
            model: null
        })).toEqual({ ok: false, reason: 'unknown_request' });
        expect(world.submitReply(replyProposal(world, 'New provider draft.')).ok).toBe(true);
        world.advance(17);
        expect(replies(world.events())[0]).toMatchObject({ source: 'model', text: 'New provider draft.' });
    });

    it('speaks a deterministic reply at the due tick after switching to Rules', () => {
        const world = pairWorld();
        openExternalGreeting(world);
        expect(world.submitGreeting(greetingProposal(world)).ok).toBe(true);
        const tick = world.snapshot().tick;
        expect(world.submitReply(replyProposal(world, 'Should be discarded.')).ok).toBe(true);
        world.setGreetingMode('deterministic');
        expect(world.replyRequests()).toEqual([]);
        expect(world.acceptedReplyDrafts()).toEqual([]);
        world.advance(17);
        expect(replies(world.events())[0]).toMatchObject({
            source: 'rules',
            text: 'Good to see you.',
            tick: tick + 17
        });
    });

    it('replays ordered reply submissions at the same tick boundaries', () => {
        const run = () => {
            const world = pairWorld();
            openExternalGreeting(world);
            world.submitGreeting(greetingProposal(world, 'How is the forge, Arthur?'));
            world.advance(4);
            world.submitReply(replyProposal(world, 'Busy today.'));
            world.advance(13);
            world.advance(5);
            world.submitReply(replyProposal(world, 'Long day ahead.'));
            world.advance(12);
            return world.events();
        };
        expect(run()).toEqual(run());
    });

    it('keeps rules conversations unchanged', () => {
        const world = pairWorld('deterministic');
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        const tick = spoken(world.events())[0]?.tick ?? world.snapshot().tick;
        expect(world.replyRequests()).toEqual([]);
        world.advance(17);
        expect(replies(world.events())[0]).toMatchObject({
            source: 'rules',
            text: 'Good to see you.',
            tick: tick + 17
        });
    });

    it('bounds retired requests and prunes consumed encounters after they end', () => {
        const world = pairWorld();
        for (let round = 0; round < 20; round += 1) {
            occupy(world, ['farmer', 'blacksmith']);
            waitForConversation(world);
            if (world.greetingRequests().length > 0) {
                world.submitGreeting(greetingProposal(world, `Hello ${round}.`));
            }
            world.advance(50);
            expect(world.goTo('farmer', 'gate').ok).toBe(true);
            for (let guard = 0; guard < 80 && world.encounters().length > 0; guard += 1) {
                world.step();
            }
            expect(world.decisionBookkeeping().consumedEncounters).toBe(0);
            expect(world.decisionBookkeeping().pendingGreetings).toBe(0);
            expect(world.decisionBookkeeping().pendingReplies).toBe(0);
            expect(world.decisionBookkeeping().retiredRequests).toBeLessThanOrEqual(DEFAULT_RETIRED_REQUEST_LIMIT);
            expect(world.decisionBookkeeping().activeConversations).toBe(0);
        }
        expect(world.submitGreeting({
            requestId: 'greeting:1:1',
            sessionId: 1,
            encounterId: 1,
            actorId: 'farmer',
            targetId: 'blacksmith',
            action: 'greet',
            text: 'Too old.',
            providerId: 'fake',
            model: null
        }).ok).toBe(false);
    });
});
