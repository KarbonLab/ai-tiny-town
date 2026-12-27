import type { MovementState } from './characters';

/**
 * Authoritative logical presence. Physical coordinates are not consulted.
 * A walking resident is not present anywhere, even if a previous location
 * is still stored on the snapshot during the departure tick.
 */
export function logicalLocationId(resident: {
    readonly locationId: string | null;
    readonly movement: MovementState;
}): string | null {
    if (resident.movement === 'walking') {
        return null;
    }
    return resident.locationId;
}

/** True when the resident is stationary and logically present at `locationId`. */
export function isPresentAt(
    resident: {
        readonly locationId: string | null;
        readonly movement: MovementState;
    },
    locationId: string
): boolean {
    return logicalLocationId(resident) === locationId;
}
