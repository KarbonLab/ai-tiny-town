import { describe, expect, it } from 'vitest';
import { inspectResident } from '../../src/game/characters/residentInspector';
import type { CharacterState } from '../../src/simulation/characters';
import {
    visibleSpeechFromConversations,
    type ConversationView
} from '../../src/simulation/conversations';

const names = new Map([['inn', 'Inn']]);

function oliver(): CharacterState {
    return {
        id: 'farmer',
        name: 'Oliver',
        occupation: 'Farmer',
        x: 591,
        y: 300,
        facing: 'right',
        activity: 'eating',
        intendedActivity: 'eating',
        scheduleEntryId: 'farmer-eat',
        scheduleFault: null,
        homeId: 'home_farmer',
        workplaceId: 'farm',
        spawnId: 'spawn_farmer',
        artwork: 'farmer',
        destinationId: 'inn',
        locationId: 'inn',
        reservedLocationId: 'inn',
        slotIndex: 0,
        path: [],
        waypointIndex: 0,
        movement: 'idle',
        speed: 4,
        arrived: true,
        waitTicks: 0,
        routeIndex: 0
    };
}

function conversation(overrides: Partial<ConversationView> = {}): ConversationView {
    return {
        conversationId: 1,
        encounterId: 1,
        participantIds: ['farmer', 'blacksmith'],
        locationId: 'inn',
        phase: 'between_turns',
        transcript: [{
            turn: 1,
            speakerId: 'farmer',
            listenerId: 'blacksmith',
            text: 'Good afternoon, Arthur!',
            source: 'rules',
            spokenTick: 10, tone: null
        }],
        nextSpeakerId: 'blacksmith',
        currentLine: {
            turn: 1,
            speakerId: 'farmer',
            listenerId: 'blacksmith',
            text: 'Good afternoon, Arthur!',
            source: 'rules',
            spokenTick: 10, tone: null
        },
        ...overrides
    };
}

describe('conversation presentation', () => {
    it('shows only the current speaker bubble from the conversation view', () => {
        expect(visibleSpeechFromConversations([conversation()])).toEqual([
            { conversationId: 1, actorId: 'farmer', text: 'Good afternoon, Arthur!' }
        ]);
        expect(visibleSpeechFromConversations([conversation({ currentLine: null })])).toEqual([]);
        expect(visibleSpeechFromConversations([conversation({
            currentLine: {
                turn: 2,
                speakerId: 'blacksmith',
                listenerId: 'farmer',
                text: 'Good to see you.',
                source: 'rules',
                spokenTick: 33, tone: 'friendly'
            }
        })])).toEqual([
            { conversationId: 1, actorId: 'blacksmith', text: 'Good to see you.' }
        ]);
    });

    it('adds conversation partner, status, turns, and latest line to the inspector', () => {
        const view = inspectResident(oliver(), 'schedule', 1120, names, [], {
            nearbyNames: ['Arthur'],
            encounters: [{ name: 'Arthur', classification: 'shared_location', locationName: 'Inn', durationTicks: 12 }],
            greeting: 'said',
            conversation: {
                partnerName: 'Arthur',
                status: 'between turns',
                turnProgress: '1 / 3',
                latestLine: 'Good afternoon, Arthur!'
            }
        });
        expect(view.lines).toContain('Partner     Arthur');
        expect(view.lines).toContain('Talk        between turns');
        expect(view.lines).toContain('Turns       1 / 3');
        expect(view.lines).toContain('Last line   Good afternoon, Arthur!');
        expect(view.fields.map((field) => field.label)).toEqual(expect.arrayContaining([
            'Partner',
            'Talk',
            'Turns',
            'Last line'
        ]));
    });
});
