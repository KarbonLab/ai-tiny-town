import { describe, expect, it } from 'vitest';
import { animationKey } from '../../src/game/characters/CharacterView';
import type { CharacterState } from '../../src/simulation/characters';

function resident(overrides: Partial<CharacterState> = {}): CharacterState {
    return {
        id: 'farmer',
        name: 'Oliver',
        occupation: 'Farmer',
        x: 591,
        y: 300,
        facing: 'down',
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
        routeIndex: 0,
        ...overrides
    };
}

describe('character facing clips', () => {
    it('maps stationary facing onto the idle strip for that direction', () => {
        expect(animationKey(resident({ facing: 'down' }))).toBe('farmer/farmer_idle_down');
        expect(animationKey(resident({ facing: 'up' }))).toBe('farmer/farmer_idle_up');
        expect(animationKey(resident({ facing: 'left' }))).toBe('farmer/farmer_idle_left');
        expect(animationKey(resident({ facing: 'right' }))).toBe('farmer/farmer_idle_right');
    });

    it('changes the idle clip when a stationary resident turns', () => {
        const before = resident({ facing: 'down', activity: 'eating', movement: 'idle' });
        const after = resident({ facing: 'left', activity: 'eating', movement: 'idle' });
        expect(animationKey(before)).toBe('farmer/farmer_idle_down');
        expect(animationKey(after)).toBe('farmer/farmer_idle_left');
        expect(animationKey(after)).not.toBe(animationKey(before));
    });

    it('keeps walking clips on the walk strips', () => {
        expect(animationKey(resident({
            activity: 'walking',
            movement: 'walking',
            facing: 'right'
        }))).toBe('farmer/farmer_walk_right');
        expect(animationKey(resident({
            artwork: 'blacksmith',
            activity: 'walking',
            movement: 'walking',
            facing: 'up'
        }))).toBe('blacksmith/blacksmith_walk_up');
    });

    it('uses idle strips while sleeping', () => {
        expect(animationKey(resident({
            activity: 'sleeping',
            movement: 'idle',
            facing: 'down'
        }))).toBe('farmer/farmer_idle_down');
    });
});
