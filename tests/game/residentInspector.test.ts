import { describe, expect, it } from 'vitest';
import type { CharacterState } from '../../src/simulation/characters';
import { INITIAL_SCHEDULES } from '../../src/simulation/schedules';
import { SECONDS_PER_DAY, SECONDS_PER_TICK, TICKS_PER_DAY, TICKS_PER_HOUR, TICKS_PER_MINUTE } from '../../src/simulation/SimulationClock';
import { IndividualMemories } from '../../src/simulation/individualMemories';
import {
    executedActivityLabel,
    inspectResident,
    inspectMemories,
    timelineSegments
} from '../../src/game/characters/residentInspector';

const names = new Map([
    ['inn', 'Inn'],
    ['farm', 'Farm'],
    ['town_square', 'Town square'],
    ['fountain', 'Fountain'],
    ['home_farmer', 'Farmer home']
]);

function oliver(overrides: Partial<CharacterState> = {}): CharacterState {
    return {
        id: 'farmer',
        name: 'Oliver',
        occupation: 'Farmer',
        x: 120,
        y: 136,
        facing: 'right',
        activity: 'walking',
        intendedActivity: 'eating',
        scheduleEntryId: 'farmer-eat',
        scheduleFault: null,
        homeId: 'home_farmer',
        workplaceId: 'farm',
        spawnId: 'spawn_farmer',
        artwork: 'farmer',
        destinationId: 'inn',
        locationId: null,
        reservedLocationId: 'inn',
        slotIndex: 0,
        path: [{ x: 200, y: 136 }],
        waypointIndex: 0,
        movement: 'walking',
        speed: 4,
        arrived: false,
        waitTicks: 0,
        routeIndex: 0,
        ...overrides
    };
}


describe('recent live memories for inspection', () => {
    it('shows at most three recent observations for a dynamic resident, with lazy expiry and eviction', () => {
        const roster = [{ id: 'speaker-4', name: 'New Neighbor' }, { id: 'listener-5', name: 'Listener' }];
        const memoryStore = new IndividualMemories([...roster.map(({ id }) => id), 'other-owner']);
        const recordReply = (id: number, text: string, tick: number) => memoryStore.applySpokenReply({
            type: 'conversation_reply_spoken', id, conversationId: id, turn: 2, tick,
            actorId: 'speaker-4', targetId: 'listener-5', text, source: 'model', tone: 'unpleasant'
        });
        const live = (tick: number) => inspectMemories(memoryStore.recent('listener-5', tick), roster, tick);
        for (let id = 1; id <= 5; id++) recordReply(id, 'Quote ' + id, 0);
        expect(memoryStore.recent('other-owner', 0)).toEqual([]);
        const before = live(0);
        expect(before.map(row => row.quote)).toEqual(['Quote 4', 'Quote 3', 'Quote 2']);

        recordReply(6, 'Replacement quote', TICKS_PER_MINUTE);
        expect(live(TICKS_PER_MINUTE).map(row => row.quote)).toEqual(['Replacement quote', 'Quote 3', 'Quote 2']);
        expect(before[0].quote).toBe('Quote 4');
        expect(live(TICKS_PER_MINUTE)[1].firstHeardAge).toBe('1 min ago');

        recordReply(7, 'Quote 1', TICKS_PER_HOUR);
        expect(live(TICKS_PER_HOUR)[0]).toEqual({
            counterpartName: 'New Neighbor', quote: 'Quote 1', firstHeardAge: '1 h ago',
            latestHeardAge: 'just now', tone: 'unpleasant', source: 'Model'
        });
        expect(live(TICKS_PER_DAY)[0].firstHeardAge).toBe('1 day ago');
        expect(live(5 * TICKS_PER_DAY + TICKS_PER_HOUR - 1)).toHaveLength(1);
        expect(live(5 * TICKS_PER_DAY + TICKS_PER_HOUR)).toEqual([]);
        expect(memoryStore.snapshot()).toHaveLength(4);
    });
});

describe('resident inspector', () => {
    it('names executed work and treats walking as travelling', () => {
        expect(executedActivityLabel({ id: 'farmer', activity: 'working' })).toBe('Farming');
        expect(executedActivityLabel({ id: 'merchant', activity: 'working' })).toBe('Trading');
        expect(executedActivityLabel({ id: 'blacksmith', activity: 'working' })).toBe('Blacksmithing');
        expect(executedActivityLabel({ id: 'farmer', activity: 'walking' })).toBe('Travelling');
        expect(executedActivityLabel({ id: 'merchant', activity: 'home_routine' })).toBe('Home');
        expect(executedActivityLabel({ id: 'blacksmith', activity: 'sleeping' })).toBe('Sleeping');
    });

    it('separates the intended meal from travelling and estimates the remaining walk', () => {
        const tick = 1104;
        const view = inspectResident(oliver(), 'schedule', tick, names, [{ id: 'inn', x: 591, y: 300 }]);
        expect(view.lines).toEqual([
            'Oliver',
            'Farmer',
            'Mode        Schedule',
            'Intended    Eating',
            'Actual      Travelling',
            'Movement    walking',
            'Destination Inn',
            'Next        Working',
            'Next stop   Farm',
            'Transition  13:00:00',
            'Remaining   24 min',
            'Distance    80 px',
            'Travel      20 ticks',
            'Duration    5 min',
            'Before next yes',
            'Nearby      none',
            'Encounter   none',
            'Greeting    none',
            'Partner     none',
            'Talk        none',
            'Turns       none',
            'Last line   none'
        ]);
        expect(view.cursor).toBe((12 * 60 * 60 + 36 * 60) / SECONDS_PER_DAY);
        const active = view.timeline.filter((segment) => segment.active);
        expect(active).toEqual([expect.objectContaining({ id: 'farmer-eat', activity: 'eating' })]);

        const later = inspectResident(oliver(), 'schedule', tick + 1, names, []);
        expect(Math.round((later.cursor - view.cursor) * SECONDS_PER_DAY)).toBe(SECONDS_PER_TICK);
        expect(later.timeline.filter((segment) => segment.active).map((segment) => segment.id)).toEqual(['farmer-eat']);
    });

    it('reports a walk that would finish on the transition tick as late', () => {
        const view = inspectResident(
            oliver({ path: [{ x: 120 + 96 * 4, y: 136 }] }),
            'schedule',
            1104,
            names,
            []
        );
        expect(view.lines).toContain('Travel      96 ticks');
        expect(view.lines).toContain('Duration    24 min');
        expect(view.lines).toContain('Remaining   24 min');
        expect(view.lines).toContain('Before next no');
    });

    it('names the marker under a resident who has arrived', () => {
        const view = inspectResident(
            oliver({
                x: 591,
                y: 300,
                activity: 'eating',
                movement: 'idle',
                arrived: true,
                locationId: 'inn',
                reservedLocationId: 'inn',
                slotIndex: 1,
                path: [],
                waypointIndex: 0
            }),
            'schedule',
            1120,
            names,
            [
                { id: 'inn', x: 591, y: 300 },
                { id: 'farm', x: 48, y: 136 }
            ]
        );
        expect(view.lines).toContain('Location    Inn');
        expect(view.lines).toContain('Actual      Eating');
        const aware = inspectResident(
            oliver({
                x: 591,
                y: 300,
                activity: 'eating',
                movement: 'idle',
                arrived: true,
                locationId: 'inn',
                reservedLocationId: 'inn',
                slotIndex: 1,
                path: [],
                waypointIndex: 0
            }),
            'schedule',
            1120,
            names,
            [{ id: 'inn', x: 591, y: 300 }],
            {
                nearbyNames: ['Arthur', 'Clara'],
                encounters: [
                    { name: 'Arthur', classification: 'shared_location', locationName: 'Inn', durationTicks: 12 },
                    { name: 'Clara', classification: 'passing', locationName: null, durationTicks: 4 }
                ]
            }
        );
        expect(aware.lines).toContain('Nearby      Arthur, Clara');
        expect(aware.lines).toContain('Encounter   Arthur, at Inn, 12 ticks');
        expect(aware.lines).toContain('Encounter   Clara, passing, 4 ticks');
        expect(view.lines).toContain('Before next yes');
    });

    it('shows manual mode without an intended activity', () => {
        const view = inspectResident(
            oliver({
                activity: 'idle',
                movement: 'idle',
                intendedActivity: null,
                scheduleEntryId: null,
                destinationId: null,
                path: [],
                arrived: false
            }),
            'manual',
            0,
            names,
            []
        );
        expect(view.lines).toContain('Mode        Manual');
        expect(view.lines).toContain('Intended    none');
        expect(view.lines).toContain('Actual      Idle');
        expect(view.lines).toContain('Before next —');
        expect(view.lines.some((line) => line.startsWith('Location'))).toBe(false);
        expect(view.personality).toEqual({
            traits: 'friendly, optimistic, hardworking',
            speakingStyle: 'warm, informal, encouraging',
            interests: 'farming, crops, weather, helping neighbours'
        });
    });

    it('shows each resident personality without adding it to the schedule fields', () => {
        expect(inspectResident(oliver({ id: 'blacksmith', name: 'Arthur', occupation: 'Blacksmith' }), 'manual', 0, names, []).personality).toEqual({
            traits: 'reserved, practical, dependable',
            speakingStyle: 'brief, direct, matter-of-fact',
            interests: 'tools, metalworking, craftsmanship'
        });
        expect(inspectResident(oliver({ id: 'merchant', name: 'Clara', occupation: 'Merchant' }), 'manual', 0, names, []).personality).toEqual({
            traits: 'curious, sociable, ambitious',
            speakingStyle: 'expressive, inquisitive, lively',
            interests: 'trading, village news, opportunities'
        });
        expect(inspectResident(oliver({ id: 'stranger', name: 'Pat', occupation: 'Visitor' }), 'manual', 0, names, []).personality).toBeNull();
        expect(inspectResident(oliver(), 'schedule', 1104, names, []).lines.join('\n')).not.toContain('friendly');
    });

    it('shows default emotional state without adding it to the schedule fields', () => {
        const view = inspectResident(oliver(), 'manual', 0, names, []);
        expect(view.residentId).toBe('farmer');
        expect(view.emotionalState).toEqual({
            mood: 'neutral',
            moodLabel: 'Neutral',
            intensity: 0,
            opinion: ''
        });
        expect(view.lines.join('\n')).not.toContain('Neutral');
        const angry = inspectResident(oliver(), 'manual', 0, names, [], undefined, {
            mood: 'angry',
            intensity: 90,
            opinion: 'I dislike AI-generated tools.'
        });
        expect(angry.emotionalState).toEqual({
            mood: 'angry',
            moodLabel: 'Angry',
            intensity: 90,
            opinion: 'I dislike AI-generated tools.'
        });
    });

    it('covers the day and highlights only the active entry', () => {
        const oliverSchedule = INITIAL_SCHEDULES.find((schedule) => schedule.characterId === 'farmer');
        const segments = timelineSegments(oliverSchedule?.entries ?? [], 17 * 60 + 30);
        expect(segments.reduce((sum, segment) => sum + (segment.end - segment.start), 0)).toBe(1);
        expect(segments.filter((segment) => segment.active).map((segment) => segment.id)).toEqual(['farmer-socialize']);
    });
});
