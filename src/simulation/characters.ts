import { MOVEMENT_SPEED, type WorldPoint } from './navigation/pathfinding';
import { tileIndexForPoint, type WalkMap } from './navigation/walkability';

export const FACING_DIRECTIONS = ['down', 'up', 'left', 'right'] as const;

export type FacingDirection = (typeof FACING_DIRECTIONS)[number];

export type MovementState = 'idle' | 'walking' | 'waiting';

/** Configurable identity. Positions come from map markers, not from this record. */
export interface CharacterDefinition {
    id: string;
    name: string;
    occupation: string;
    homeId: string;
    workplaceId: string;
    spawnId: string;
    artwork: string;
    facing: FacingDirection;
    activity: string;
}

export interface CharacterState {
    id: string;
    name: string;
    occupation: string;
    x: number;
    y: number;
    facing: FacingDirection;
    /** What the resident is doing now. `walking` while travelling; a schedule activity only after arrival. */
    activity: string;
    /** Schedule activity they are trying to carry out. Null outside schedule mode. */
    intendedActivity: string | null;
    /** Active schedule entry. Null outside schedule mode. */
    scheduleEntryId: string | null;
    /** Stable reason the current entry could not be reached. Null when the route is fine. */
    scheduleFault: string | null;
    homeId: string;
    workplaceId: string;
    spawnId: string;
    artwork: string;
    destinationId: string | null;
    /**
     * Logical place the resident currently occupies. Null while travelling or
     * standing away from a known place. Independent of physical coordinates.
     */
    locationId: string | null;
    /** Location whose standing slot is reserved, including while walking there. */
    reservedLocationId: string | null;
    /** Reserved slot index at `reservedLocationId`. Null when nothing is reserved. */
    slotIndex: number | null;
    path: WorldPoint[];
    waypointIndex: number;
    movement: MovementState;
    speed: number;
    arrived: boolean;
    waitTicks: number;
    routeIndex: number;
}

export interface SpawnMarker {
    locationId: string;
    x: number;
    y: number;
    category?: string;
}

/** Provisional residents. Edit names here; spawn points stay on the map. */
export const INITIAL_CHARACTERS: readonly CharacterDefinition[] = [
    {
        id: 'farmer',
        name: 'Oliver',
        occupation: 'Farmer',
        homeId: 'home_farmer',
        workplaceId: 'farm',
        spawnId: 'spawn_farmer',
        artwork: 'farmer',
        facing: 'down',
        activity: 'idle'
    },
    {
        id: 'merchant',
        name: 'Clara',
        occupation: 'Merchant',
        homeId: 'home_merchant',
        workplaceId: 'market',
        spawnId: 'spawn_merchant',
        artwork: 'merchant',
        facing: 'down',
        activity: 'idle'
    },
    {
        id: 'blacksmith',
        name: 'Arthur',
        occupation: 'Blacksmith',
        homeId: 'home_blacksmith',
        workplaceId: 'smithy',
        spawnId: 'spawn_blacksmith',
        artwork: 'blacksmith',
        facing: 'down',
        activity: 'idle'
    }
];

/**
 * Places each definition on its spawn marker. Coordinates come from the map,
 * not from the catalog. A missing, duplicated, or blocked spawn fails the
 * whole placement so the world does not start with an unreachable resident.
 */
export function placeCharacters(
    definitions: readonly CharacterDefinition[],
    markers: readonly SpawnMarker[],
    walk: WalkMap
): CharacterState[] {
    const seen = new Set<string>();
    return definitions.map((definition) => {
        if (definition.id.trim() === '') {
            throw new Error('Character id is empty.');
        }
        if (seen.has(definition.id)) {
            throw new Error(`Character id ${definition.id} is duplicated.`);
        }
        seen.add(definition.id);
        if (!FACING_DIRECTIONS.includes(definition.facing)) {
            throw new Error(`Character ${definition.id} has facing "${definition.facing}".`);
        }
        const matches = markers.filter((marker) => marker.locationId === definition.spawnId);
        if (matches.length === 0) {
            throw new Error(`Spawn marker ${definition.spawnId} is missing.`);
        }
        if (matches.length > 1) {
            throw new Error(`Spawn marker ${definition.spawnId} is duplicated.`);
        }
        const marker = matches[0];
        const tile = tileIndexForPoint(walk, marker.x, marker.y);
        if (tile === null || walk.blocked[tile]) {
            throw new Error(`Spawn marker ${definition.spawnId} is not walkable.`);
        }
        return {
            id: definition.id,
            name: definition.name,
            occupation: definition.occupation,
            x: marker.x,
            y: marker.y,
            facing: definition.facing,
            activity: definition.activity,
            intendedActivity: null,
            scheduleEntryId: null,
            scheduleFault: null,
            homeId: definition.homeId,
            workplaceId: definition.workplaceId,
            spawnId: definition.spawnId,
            artwork: definition.artwork,
            destinationId: null,
            locationId: definition.spawnId,
            reservedLocationId: null,
            slotIndex: null,
            path: [],
            waypointIndex: 0,
            movement: 'idle',
            speed: MOVEMENT_SPEED,
            arrived: false,
            waitTicks: 0,
            routeIndex: 0
        };
    });
}
