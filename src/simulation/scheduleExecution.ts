import type { MovementState } from './characters';

/**
 * Decides what schedule mode should do for one resident on one tick.
 * `travel` is the only decision that may call pathfinding.
 * A resident who is already walking to the right place, or already doing the entry there, is left alone.
 */

export type ScheduleAction = 'hold' | 'perform' | 'continue' | 'travel';

export interface ScheduleMoveInput {
    movement: MovementState;
    destinationId: string | null;
    locationId: string | null;
    arrived: boolean;
    pathLength: number;
    scheduleEntryId: string | null;
    scheduleFault: string | null;
    entryId: string;
    entryLocationId: string;
}

export function decideScheduleAction(input: ScheduleMoveInput): ScheduleAction {
    const idle = input.movement !== 'walking';
    const present = idle && input.locationId === input.entryLocationId;
    const atEntry = input.destinationId === input.entryLocationId;
    if (present || (input.arrived && atEntry && idle)) {
        const alreadyPerforming = input.scheduleFault === null
            && input.scheduleEntryId === input.entryId
            && atEntry
            && input.arrived;
        return alreadyPerforming ? 'hold' : 'perform';
    }
    if (input.scheduleFault !== null && input.scheduleEntryId === input.entryId && atEntry) {
        return 'hold';
    }
    if (input.movement === 'walking' && atEntry && input.pathLength > 0 && !input.arrived) {
        return 'continue';
    }
    return 'travel';
}
