/** Same tie-break the map parser uses when two sprites share a bottom edge. */
export const DEPTH_ORDER_EPSILON = 1e-6;

/** Larger bottom Y draws in front. The tie-break keeps equal feet in a stable order. */
export function feetDepth(bottomY: number, tieBreak: number, depthOffset = 0): number {
    return bottomY + depthOffset + tieBreak * DEPTH_ORDER_EPSILON;
}
