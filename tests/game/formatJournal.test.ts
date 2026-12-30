import { describe, expect, it } from 'vitest';
import { formatJournal, formatJournalLine, type JournalNames } from '../../src/game/journal/formatJournal';
import type { SimulationEvent } from '../../src/simulation/events';
import { World, type WorldOptions } from '../../src/simulation/World';
import { TICKS_PER_DAY } from '../../src/simulation/SimulationClock';

const names: JournalNames = {
    resident: (id) => (id === 'farmer' ? 'Oliver' : id),
    place: (id) => (id === 'farm' ? 'Farm' : id)
};

function event(event: SimulationEvent): SimulationEvent {
    return event;
}

describe('formatJournal', () => {
    it('formats the simulation clock, the resident, and the activity without reading a stored sentence', () => {
        const started = event({
            id: 4,
            tick: 0,
            type: 'activity_started',
            actorId: 'farmer',
            locationId: 'farm',
            activity: 'working',
            scheduleEntryId: 'farmer-work-morning',
            relatedIds: []
        });
        expect(formatJournalLine(started, names)).toBe('Day 1  08:00:00  Oliver started Farming at Farm');
        expect(Object.keys(started)).not.toContain('text');
        expect(started).not.toHaveProperty('message');

        const unreachable = event({
            id: 2,
            tick: TICKS_PER_DAY,
            type: 'destination_unreachable',
            actorId: 'farmer',
            locationId: 'farm',
            scheduleEntryId: 'stuck',
            reason: 'farm: Destination is blocked.',
            relatedIds: []
        });
        const line = formatJournalLine(unreachable, names);
        expect(line).toBe('Day 2  08:00:00  Oliver could not reach Farm');
        expect(line).not.toContain('blocked');

        const cancelled = event({
            id: 3,
            tick: 4,
            type: 'destination_cancelled',
            actorId: 'farmer',
            locationId: 'farm',
            reason: 'stopped',
            relatedIds: []
        });
        expect(formatJournalLine(cancelled, names)).toBe('Day 1  08:01:00  Oliver stopped going to Farm');

        const pairNames = {
            resident: (id: string) => (id === 'farmer' ? 'Oliver' : 'Arthur'),
            place: (id: string) => (id === 'inn' ? 'Inn' : id)
        };
        const meeting = event({
            id: 8,
            tick: 4,
            type: 'encounter_started',
            encounterId: 3,
            residentIds: ['farmer', 'blacksmith'],
            classification: 'shared_location',
            locationId: 'inn',
            durationTicks: 4,
            relatedIds: ['farmer', 'blacksmith']
        });
        expect(formatJournalLine(meeting, pairNames)).toBe('Day 1  08:01:00  Oliver and Arthur met at Inn');
        expect(formatJournalLine(event({
            id: 9,
            tick: 16,
            type: 'encounter_ended',
            encounterId: 3,
            residentIds: ['farmer', 'blacksmith'],
            classification: 'shared_location',
            locationId: 'inn',
            durationTicks: 12,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  08:04:00  Oliver and Arthur parted after 12 ticks');
        expect(formatJournalLine(event({
            id: 10,
            tick: 4,
            type: 'encounter_started',
            encounterId: 3,
            residentIds: ['farmer', 'blacksmith'],
            classification: 'passing',
            locationId: null,
            durationTicks: 4,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  08:01:00  Oliver and Arthur passed each other');
        expect(formatJournalLine(event({
            id: 12,
            tick: 8,
            type: 'encounter_updated',
            encounterId: 3,
            residentIds: ['farmer', 'blacksmith'],
            classification: 'shared_location',
            previousClassification: 'passing',
            locationId: 'inn',
            durationTicks: 6,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  08:02:00  Oliver and Arthur met at Inn');
        expect(formatJournalLine(event({
            id: 11,
            tick: 4,
            type: 'encounter_started',
            encounterId: 4,
            residentIds: ['farmer', 'blacksmith'],
            classification: 'nearby_stationary',
            locationId: null,
            durationTicks: 4,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  08:01:00  Oliver and Arthur stood near each other');
        expect(formatJournalLine(event({
            id: 13,
            tick: 1144,
            type: 'greeting_spoken',
            conversationId: 1,
            encounterId: 3,
            turn: 1,
            requestId: 'greeting:3',
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            text: 'Good afternoon, Arthur!',
            source: 'rules',
            providerId: 'rules',
            model: null,
            requestedTick: 1144,
            appliedTick: 1144,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  12:46:00  Oliver to Arthur (rules): "Good afternoon, Arthur!"');
        expect(formatJournalLine(event({
            id: 14,
            tick: 1148,
            type: 'greeting_spoken',
            conversationId: 1,
            encounterId: 3,
            turn: 1,
            requestId: 'greeting:1:3',
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            text: 'Simulated hello, Arthur!',
            source: 'model',
            providerId: 'simulated',
            model: 'simulated-greeting',
            requestedTick: 1144,
            appliedTick: 1148,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  12:47:00  Oliver to Arthur (simulated): "Simulated hello, Arthur!"');
        expect(formatJournalLine(event({
            id: 15,
            tick: 1184,
            type: 'greeting_spoken',
            conversationId: 1,
            encounterId: 3,
            turn: 1,
            requestId: 'greeting:1:3',
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            text: 'Good afternoon, Arthur!',
            source: 'fallback',
            providerId: 'rules',
            model: null,
            requestedTick: 1144,
            appliedTick: 1184,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  12:56:00  Oliver to Arthur (fallback): "Good afternoon, Arthur!"');
        expect(formatJournalLine(event({
            id: 16,
            tick: 1152,
            type: 'greeting_spoken',
            conversationId: 1,
            encounterId: 3,
            turn: 1,
            requestId: 'greeting:1:3',
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            text: 'Hello, Arthur!',
            source: 'model',
            providerId: 'ollama',
            model: 'qwen2.5:3b',
            requestedTick: 1144,
            appliedTick: 1152,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  12:48:00  Oliver to Arthur (ollama): "Hello, Arthur!"');
        expect(formatJournalLine(event({
            id: 17,
            tick: 1156,
            type: 'greeting_spoken',
            conversationId: 1,
            encounterId: 3,
            turn: 1,
            requestId: 'greeting:1:3',
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            text: 'Hello there.',
            source: 'model',
            providerId: 'other',
            model: 'other-model',
            requestedTick: 1144,
            appliedTick: 1156,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  12:49:00  Oliver to Arthur (model): "Hello there."');
        expect(formatJournalLine(event({
            id: 18,
            tick: 1144,
            type: 'conversation_started',
            conversationId: 1,
            encounterId: 3,
            participantIds: ['farmer', 'blacksmith'],
            locationId: 'inn',
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  12:46:00  Oliver and Arthur started talking at Inn');
        expect(formatJournalLine(event({
            id: 19,
            tick: 1167,
            type: 'conversation_reply_spoken',
            tone: 'friendly',
            conversationId: 1,
            encounterId: 3,
            turn: 2,
            requestId: 'rules-reply:1:2',
            actorId: 'blacksmith',
            targetId: 'farmer',
            locationId: 'inn',
            text: 'Good to see you.',
            source: 'rules',
            providerId: 'rules',
            model: null,
            requestedTick: 1167,
            appliedTick: 1167,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  12:51:45  Arthur replied to Oliver (Rules · Friendly): "Good to see you."');
        expect(formatJournalLine(event({
            id: 20,
            tick: 1210,
            type: 'conversation_completed',
            conversationId: 1,
            encounterId: 3,
            participantIds: ['farmer', 'blacksmith'],
            locationId: 'inn',
            spokenCount: 3,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  13:02:30  Oliver and Arthur finished talking at Inn');
        expect(formatJournalLine(event({
            id: 22,
            tick: 12,
            type: 'emotional_state_changed',
            actorId: 'farmer',
            mood: 'happy',
            intensity: 40,
            opinion: 'The harvest looks good.',
            previousMood: 'neutral',
            previousIntensity: 0,
            previousOpinion: '',
            relatedIds: ['farmer']
        }), pairNames)).toBe('Day 1  08:03:00  Oliver is now happy (40): "The harvest looks good."');
        expect(formatJournalLine(event({
            id: 23,
            tick: 12,
            type: 'emotional_state_changed',
            actorId: 'blacksmith',
            mood: 'neutral',
            intensity: 0,
            opinion: '',
            previousMood: 'angry',
            previousIntensity: 90,
            previousOpinion: 'I dislike AI-generated tools.',
            relatedIds: ['blacksmith']
        }), pairNames)).toBe('Day 1  08:03:00  Arthur is now neutral (0)');
        expect(formatJournalLine(event({
            id: 21,
            tick: 1180,
            type: 'conversation_interrupted',
            conversationId: 1,
            encounterId: 3,
            participantIds: ['farmer', 'blacksmith'],
            locationId: 'inn',
            reason: 'not_stationary',
            spokenCount: 2,
            relatedIds: ['farmer', 'blacksmith']
        }), pairNames)).toBe('Day 1  12:55:00  Oliver and Arthur stopped talking at Inn');
    });

    it('lists the newest event first', () => {
        const lines = formatJournal([
            {
                id: 1,
                tick: 0,
                type: 'schedule_control',
                enabled: true,
                relatedIds: []
            },
            {
                id: 2,
                tick: 4,
                type: 'arrived',
                actorId: 'farmer',
                locationId: 'farm',
                relatedIds: []
            }
        ], names);
        expect(lines).toEqual([
            'Day 1  08:01:00  Oliver arrived at Farm',
            'Day 1  08:00:00  Schedule on'
        ]);
    });
});

describe('committed reply and relationship journal entries', () => {
    const residents: Record<string, string> = { farmer: 'Oliver', merchant: 'Clara', blacksmith: 'Arthur' };
    const journalNames = { ...names, resident: (id: string) => residents[id] ?? id };
    const reply = {
        id: 7,
        tick: 30,
        type: 'conversation_reply_spoken',
        tone: 'neutral',
        conversationId: 1,
        encounterId: 3,
        turn: 2,
        requestId: 'reply:1:1:2:1',
        actorId: 'blacksmith',
        targetId: 'farmer',
        locationId: 'inn',
        text: "I don't have time for pleasantries, Oliver.",
        source: 'model',
        providerId: 'ollama',
        model: 'qwen2.5:3b',
        requestedTick: 13,
        appliedTick: 30,
        relatedIds: ['farmer', 'blacksmith']
    } satisfies SimulationEvent;

    it.each([
        ['friendly', 'Friendly'], ['neutral', 'Neutral'], ['unpleasant', 'Unpleasant']
    ] as const)('shows the stored %s tone with the same spoken words', (tone, label) => {
        expect(formatJournalLine({ ...reply, tone }, journalNames))
            .toBe(`Day 1  08:07:30  Arthur replied to Oliver (Ollama · ${label}): "${reply.text}"`);
    });

    it('labels fallback by the committed source even though the provider is Rules', () => {
        const fallback = { ...reply, source: 'fallback', providerId: 'rules', model: null, text: 'Good to see you.' } as const;
        expect(formatJournalLine(fallback, journalNames))
            .toBe('Day 1  08:07:30  Arthur replied to Oliver (Fallback · Neutral): "Good to see you."');
    });

    it('leaves historical replies readable without adding a tone label', () => {
        expect(formatJournalLine({ ...reply, tone: null }, journalNames))
            .toBe(`Day 1  08:07:30  Arthur replied to Oliver (Ollama): "${reply.text}"`);
    });

    it.each([
        [0, 1, 'friendly', 'Friendly', '0 → +1 (change +1)'],
        [1, 0, 'unpleasant', 'Unpleasant', '+1 → 0 (change -1)']
    ] as const)('formats the change from %i to %i separately from the spoken direction', (previousScore, score, tone, label, summary) => {
        const change: SimulationEvent = {
            id: 8, tick: 30, type: 'relationship_changed', fromId: 'farmer', toId: 'blacksmith',
            previousScore, score, spokenEventId: reply.id, relatedIds: ['farmer', 'blacksmith']
        };
        expect(formatJournal([{ ...reply, tone }, change], journalNames)).toEqual([
            `Day 1  08:07:30  Relationship from Oliver toward Arthur: ${summary}`,
            `Day 1  08:07:30  Arthur replied to Oliver (Ollama · ${label}): "${reply.text}"`
        ]);
    });

    const options: WorldOptions = {
        markers: [
            { locationId: 'inn', x: 48, y: 32 },
            { locationId: 'gate', x: 200, y: 32 },
            { locationId: 'spawn_farmer', x: 48, y: 32, category: 'spawn' },
            { locationId: 'spawn_merchant', x: 52, y: 32, category: 'spawn' },
            { locationId: 'spawn_blacksmith', x: 56, y: 32, category: 'spawn' }
        ],
        walk: { width: 16, height: 6, tileWidth: 16, tileHeight: 16, blocked: Array<boolean>(96).fill(false) }
    };
    const fixtures = import.meta.glob<string>('../simulation/fixtures/m012-*.json', {
        query: '?raw', import: 'default', eager: true
    });

    it('renders a restored v1 Rules reply with its source and no added tone', () => {
        const { world } = World.restoreCheckpoint(fixtures['../simulation/fixtures/m012-rules-spoken.json'], options);
        expect(formatJournal(world.events(), journalNames))
            .toContain('Day 1  08:07:30  Clara replied to Oliver (Rules): "Good to see you."');
    });

    it('preserves a committed tone and exactly one directed change in the restored v2 journal', () => {
        const external = { ...options, greetingMode: 'external' } satisfies WorldOptions;
        const { world, runId } = World.restoreCheckpoint(fixtures['../simulation/fixtures/m012-pending-reply.json'], external);
        const { requestId, sessionId, conversationId, encounterId, turn, actorId, targetId } = world.replyRequests()[0];
        expect(world.submitReply({
            requestId, sessionId, conversationId, encounterId, turn, actorId, targetId,
            action: 'reply', text: 'Please leave me alone.', tone: 'unpleasant', providerId: 'ollama', model: 'qwen2.5:3b'
        }).ok).toBe(true);
        world.advance(17);
        const restored = World.restoreCheckpoint(world.exportCheckpoint(runId), external).world;
        expect(formatJournal(restored.events(), journalNames)).toEqual(formatJournal(world.events(), journalNames));
        expect(formatJournal(restored.events(), journalNames).slice(0, 2)).toEqual([
            'Day 1  08:07:30  Relationship from Oliver toward Clara: 0 → -1 (change -1)',
            'Day 1  08:07:30  Clara replied to Oliver (Ollama · Unpleasant): "Please leave me alone."'
        ]);
        expect(restored.events().filter(event => event.type === 'relationship_changed')).toHaveLength(1);
    });
});
