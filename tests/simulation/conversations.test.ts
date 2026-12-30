import { describe, expect, it } from 'vitest';
import type { CharacterDefinition } from '../../src/simulation/characters';
import {
    CONVERSATION_GAP_TICKS,
    CONVERSATION_MAX_TURNS,
    CONVERSATION_SPEECH_TICKS,
    conversationReplyText,
    speechVisibleAt
} from '../../src/simulation/conversations';
import type { GreetingProposal } from '../../src/shared/decisions';
import { GREETING_TEXT_MAX } from '../../src/shared/decisions';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import { MINUTES_PER_DAY, MINUTES_PER_HOUR } from '../../src/simulation/SimulationClock';
import type { DailySchedule, ScheduleActivityType } from '../../src/simulation/schedules';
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

function schedule(
    characterId: string,
    activity: ScheduleActivityType,
    locationId: string,
    endMinute = MINUTES_PER_DAY
): DailySchedule {
    return {
        characterId,
        entries: [{
            id: `${characterId}-day`,
            startMinute: 0,
            endMinute,
            activity,
            locationId
        }, ...(endMinute < MINUTES_PER_DAY ? [{
            id: `${characterId}-leave`,
            startMinute: endMinute,
            endMinute: MINUTES_PER_DAY,
            activity: 'working' as const,
            locationId: 'gate'
        }] : [])]
    };
}

function pairWorld(options?: {
    greetingMode?: 'deterministic' | 'external';
    greetingDeadlineTicks?: number;
    eventHistoryLimit?: number;
    schedules?: readonly DailySchedule[];
}): World {
    return new World({
        markers: [
            { locationId: 'inn', x: 8, y: 8, category: 'social' },
            { locationId: 'gate', x: 200, y: 8, category: 'social' },
            { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
            { locationId: 'spawn_blacksmith', x: 8, y: 8, category: 'spawn' }
        ],
        walk: grid(16, 2),
        characters: [resident('farmer', 'Oliver'), resident('blacksmith', 'Arthur')],
        schedules: options?.schedules ?? [],
        greetingMode: options?.greetingMode,
        greetingDeadlineTicks: options?.greetingDeadlineTicks,
        eventHistoryLimit: options?.eventHistoryLimit
    });
}

function trioWorld(): World {
    return new World({
        markers: [
            { locationId: 'inn', x: 40, y: 24, category: 'social' },
            { locationId: 'spawn_farmer', x: 8, y: 8, category: 'spawn' },
            { locationId: 'spawn_blacksmith', x: 8, y: 40, category: 'spawn' },
            { locationId: 'spawn_merchant', x: 24, y: 8, category: 'spawn' }
        ],
        walk: grid(8, 4),
        characters: [
            resident('farmer', 'Oliver'),
            resident('blacksmith', 'Arthur'),
            resident('merchant', 'Clara')
        ],
        schedules: []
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

function waitForConversation(world: World): number {
    for (let guard = 0; guard < 20; guard += 1) {
        if (world.conversations().length > 0 || spoken(world.events()).length > 0) {
            return world.snapshot().tick;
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

function started(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'conversation_started');
}

function completed(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'conversation_completed');
}

function interrupted(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'conversation_interrupted');
}

function proposalFrom(world: World, text = 'Hello, Arthur.'): GreetingProposal {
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

describe('conversation timing constants', () => {
    it('keeps named speech and gap lengths and a three-line cap', () => {
        expect(CONVERSATION_SPEECH_TICKS).toBe(15);
        expect(CONVERSATION_GAP_TICKS).toBe(2);
        expect(CONVERSATION_MAX_TURNS).toBe(3);
        expect(conversationReplyText(2)).toBe('Good to see you.');
        expect(conversationReplyText(3)).toBe('Likewise. Enjoy your day!');
        expect(conversationReplyText(2).length).toBeLessThanOrEqual(GREETING_TEXT_MAX);
        expect(conversationReplyText(3).length).toBeLessThanOrEqual(GREETING_TEXT_MAX);
        expect(speechVisibleAt(10, 10)).toBe(true);
        expect(speechVisibleAt(10, 24)).toBe(true);
        expect(speechVisibleAt(10, 25)).toBe(false);
        expect(speechVisibleAt(10, 9)).toBe(false);
    });
});

describe('deterministic conversations', () => {
    it('admits one conversation per eligible encounter and speaks A then B then A', () => {
        const world = pairWorld();
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        const greeting = spoken(world.events())[0];
        expect(greeting).toMatchObject({
            conversationId: 1,
            encounterId: 1,
            turn: 1,
            actorId: 'farmer',
            targetId: 'blacksmith',
            text: 'Good morning, Arthur!',
            source: 'rules'
        });
        expect(started(world.events())).toHaveLength(1);
        const opening = world.conversations()[0];
        expect(opening).toMatchObject({
            conversationId: 1,
            encounterId: 1,
            participantIds: ['farmer', 'blacksmith'],
            locationId: 'inn',
            phase: 'between_turns',
            nextSpeakerId: 'blacksmith'
        });
        expect(opening?.transcript).toHaveLength(1);
        expect(opening?.currentLine?.text).toBe('Good morning, Arthur!');
        const tick = greeting && 'tick' in greeting ? greeting.tick : world.snapshot().tick;

        world.advance(14);
        expect(world.snapshot().tick).toBe(tick + 14);
        expect(world.conversations()[0]?.currentLine?.text).toBe('Good morning, Arthur!');
        world.step();
        expect(world.snapshot().tick).toBe(tick + 15);
        expect(world.conversations()[0]?.currentLine).toBeNull();
        expect(replies(world.events())).toEqual([]);

        world.advance(1);
        expect(world.snapshot().tick).toBe(tick + 16);
        expect(replies(world.events())).toEqual([]);
        world.step();
        expect(world.snapshot().tick).toBe(tick + 17);
        expect(replies(world.events())[0]).toMatchObject({
            turn: 2,
            actorId: 'blacksmith',
            targetId: 'farmer',
            text: 'Good to see you.',
            source: 'rules',
            tick: tick + 17
        });
        expect(world.conversations()[0]).toMatchObject({
            phase: 'between_turns',
            nextSpeakerId: 'farmer'
        });

        world.advance(17);
        expect(world.snapshot().tick).toBe(tick + 34);
        expect(replies(world.events())[1]).toMatchObject({
            turn: 3,
            actorId: 'farmer',
            targetId: 'blacksmith',
            text: 'Likewise. Enjoy your day!',
            source: 'rules',
            tick: tick + 34
        });
        expect(world.conversations()[0]).toMatchObject({
            phase: 'closing',
            nextSpeakerId: null
        });
        expect(spoken(world.events())).toHaveLength(1);
        expect(replies(world.events())).toHaveLength(2);

        world.advance(14);
        expect(world.conversations()[0]?.currentLine?.text).toBe('Likewise. Enjoy your day!');
        expect(completed(world.events())).toEqual([]);
        world.step();
        expect(world.snapshot().tick).toBe(tick + 49);
        expect(world.conversations()).toEqual([]);
        expect(completed(world.events())).toEqual([expect.objectContaining({
            conversationId: 1,
            spokenCount: 3,
            tick: tick + 49
        })]);
        expect(interrupted(world.events())).toEqual([]);
        world.advance(8);
        expect(started(world.events())).toHaveLength(1);
        expect(spoken(world.events())).toHaveLength(1);
    });

    it('keeps a busy encounter unconsumed until both residents are free', () => {
        const world = trioWorld();
        occupy(world, ['farmer', 'blacksmith', 'merchant']);
        waitForConversation(world);
        expect(world.conversations()).toHaveLength(1);
        expect(world.conversations()[0]?.participantIds).toEqual(['farmer', 'blacksmith']);
        const firstId = world.conversations()[0]?.encounterId;
        expect(firstId).toBe(1);
        world.advance(49);
        expect(completed(world.events()).length).toBeGreaterThanOrEqual(1);
        for (let guard = 0; guard < 12 && world.conversations().length === 0; guard += 1) {
            world.step();
        }
        expect(world.conversations().length).toBeGreaterThan(0);
        const later = world.conversations()[0];
        expect(later?.encounterId).toBeGreaterThan(1);
        expect(later?.participantIds.includes('merchant')).toBe(true);
        expect(started(world.events()).map((event) => event.type === 'conversation_started' && event.encounterId)).toEqual(
            expect.arrayContaining([1])
        );
    });

    it('lets a lower encounter id win when two pairs become eligible together', () => {
        const world = trioWorld();
        occupy(world, ['farmer', 'blacksmith', 'merchant']);
        waitForConversation(world);
        const admitted = started(world.events());
        expect(admitted).toHaveLength(1);
        expect(admitted[0]).toMatchObject({ encounterId: 1, participantIds: ['farmer', 'blacksmith'] });
        expect(world.conversations()).toHaveLength(1);
    });

    it('interrupts when a schedule departure coincides with a due reply', () => {
        const world = pairWorld({
            schedules: [
                schedule('farmer', 'eating', 'inn', 8 * MINUTES_PER_HOUR + 6),
                schedule('blacksmith', 'eating', 'inn', 8 * MINUTES_PER_HOUR + 6)
            ]
        });
        expect(world.setSchedule(true).ok).toBe(true);
        waitForConversation(world);
        const tick = spoken(world.events())[0]?.tick ?? world.snapshot().tick;
        while (world.snapshot().tick < tick + 17) {
            world.step();
            if (interrupted(world.events()).length > 0) {
                break;
            }
        }
        expect(interrupted(world.events())).toHaveLength(1);
        expect(replies(world.events()).some((event) => event.type === 'conversation_reply_spoken' && event.tick === tick + 17)).toBe(false);
        expect(completed(world.events())).toEqual([]);
        expect(world.conversations()).toEqual([]);
    });

    it('treats a departure during the final speech as an interruption', () => {
        const world = pairWorld();
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        const tick = spoken(world.events())[0]?.tick ?? world.snapshot().tick;
        world.advance(34);
        expect(world.snapshot().tick).toBe(tick + 34);
        expect(world.conversations()[0]?.phase).toBe('closing');
        expect(world.goTo('blacksmith', 'gate').ok).toBe(true);
        expect(interrupted(world.events())).toEqual([expect.objectContaining({
            conversationId: 1,
            reason: 'not_stationary',
            spokenCount: 3
        })]);
        expect(completed(world.events())).toEqual([]);
        expect(world.conversations()).toEqual([]);
        world.advance(20);
        expect(completed(world.events())).toEqual([]);
        expect(interrupted(world.events())).toHaveLength(1);
    });

    it('revalidates a manual command while the clock is paused', () => {
        const world = pairWorld();
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        const pausedTick = world.snapshot().tick;
        expect(world.conversations()).toHaveLength(1);
        expect(world.goTo('farmer', 'gate').ok).toBe(true);
        expect(world.snapshot().tick).toBe(pausedTick);
        expect(world.conversations()).toEqual([]);
        expect(interrupted(world.events())).toEqual([expect.objectContaining({
            reason: 'not_stationary',
            tick: pausedTick
        })]);
        expect(world.conversations()[0]?.currentLine ?? null).toBeNull();
    });

    it('matches advance to repeated steps through completion', () => {
        const stepped = pairWorld();
        const jumped = pairWorld();
        occupy(stepped, ['farmer', 'blacksmith']);
        occupy(jumped, ['farmer', 'blacksmith']);
        waitForConversation(stepped);
        waitForConversation(jumped);
        for (let tick = 0; tick < 70; tick += 1) {
            stepped.step();
        }
        jumped.advance(70);
        expect(jumped.events()).toEqual(stepped.events());
        expect(jumped.conversations()).toEqual(stepped.conversations());
        expect(completed(jumped.events())).toHaveLength(1);
    });

    it('exposes deeply immutable conversation views that survive journal eviction', () => {
        const world = pairWorld({ eventHistoryLimit: 1 });
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        world.advance(17);
        const view = world.conversations()[0];
        expect(view).toBeDefined();
        expect(Object.isFrozen(view)).toBe(true);
        expect(Object.isFrozen(view?.participantIds)).toBe(true);
        expect(Object.isFrozen(view?.transcript)).toBe(true);
        expect(Object.isFrozen(view?.transcript[0])).toBe(true);
        expect(Object.isFrozen(view?.currentLine)).toBe(true);
        expect(() => {
            (view?.transcript as ConversationLineMutable[]).push({
                turn: 3,
                speakerId: 'farmer',
                listenerId: 'blacksmith',
                text: 'nope',
                source: 'rules',
                spokenTick: 0,
                tone: null
            });
        }).toThrow(TypeError);
        for (let guard = 0; guard < 20 && world.events().some((event) => event.type === 'greeting_spoken'); guard += 1) {
            world.step();
        }
        expect(world.events().some((event) => event.type === 'greeting_spoken')).toBe(false);
        expect(world.conversations()[0]?.transcript.map((line) => line.text)).toEqual([
            'Good morning, Arthur!',
            'Good to see you.'
        ]);
    });

    it('clears conversation state on reset and can start again', () => {
        const world = pairWorld();
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        expect(world.conversations()).toHaveLength(1);
        world.reset();
        expect(world.conversations()).toEqual([]);
        expect(world.events()).toEqual([]);
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        expect(world.conversations()[0]).toMatchObject({ conversationId: 1, encounterId: 1 });
        expect(spoken(world.events())[0]).toMatchObject({ conversationId: 1, turn: 1 });
    });
});

interface ConversationLineMutable {
    turn: 1 | 2 | 3;
    speakerId: string;
    listenerId: string;
    text: string;
    source: 'rules' | 'model' | 'fallback';
    spokenTick: number;
    tone: null | 'friendly' | 'neutral' | 'unpleasant';
}

describe('external greeting conversations', () => {
    it('reserves both residents while the greeting is pending', () => {
        const world = pairWorld({ greetingMode: 'external' });
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        expect(world.conversations()[0]).toMatchObject({
            phase: 'awaiting_greeting',
            nextSpeakerId: 'farmer',
            currentLine: null
        });
        expect(world.greetingRequests()).toHaveLength(1);
        expect(spoken(world.events())).toEqual([]);
        expect(world.submitGreeting(proposalFrom(world, 'Hello, Arthur.')).ok).toBe(true);
        expect(world.conversations()[0]).toMatchObject({
            phase: 'between_turns',
            nextSpeakerId: 'blacksmith'
        });
        expect(world.conversations()[0]?.currentLine?.text).toBe('Hello, Arthur.');
        const tick = world.snapshot().tick;
        expect(world.replyRequests()).toHaveLength(1);
        world.advance(17);
        expect(replies(world.events())[0]).toMatchObject({
            turn: 2,
            text: 'Good to see you.',
            source: 'fallback',
            tick: tick + 17
        });
    });

    it('falls back at the deadline and still uses fallback replies when none arrive', () => {
        const world = pairWorld({ greetingMode: 'external' });
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        const opened = world.greetingRequests()[0]?.openingTick ?? world.snapshot().tick;
        world.advance(40);
        expect(spoken(world.events())[0]).toMatchObject({
            source: 'fallback',
            appliedTick: opened + 40,
            turn: 1
        });
        world.advance(17);
        expect(replies(world.events())[0]).toMatchObject({ source: 'fallback', turn: 2 });
    });

    it('rejects a stale proposal after reset and keeps a pending request across a mode switch', () => {
        const world = pairWorld({ greetingMode: 'external' });
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        const stale = proposalFrom(world, 'Old line.');
        world.setGreetingMode('deterministic');
        expect(world.greetingRequests()).toHaveLength(1);
        expect(world.submitGreeting(proposalFrom(world, 'Still external.')).ok).toBe(true);

        world.reset();
        expect(world.greetingMode()).toBe('deterministic');
        world.setGreetingMode('external');
        occupy(world, ['farmer', 'blacksmith']);
        waitForConversation(world);
        expect(world.submitGreeting(stale)).toEqual({ ok: false, reason: 'stale_session' });
        expect(world.submitGreeting({ ...proposalFrom(world), text: '' })).toEqual({ ok: false, reason: 'bad_text' });
        expect(world.greetingRequests()).toHaveLength(1);
    });
});
