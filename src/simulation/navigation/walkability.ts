import type { PixelRect } from './footprints';

export interface WalkMapInput {
    width: number;
    height: number;
    tileWidth: number;
    tileHeight: number;
    /** One GID per terrain cell. Zero is empty. Any other value is water or shore. */
    water: readonly number[];
    collision: readonly PixelRect[];
}

export interface WalkMap {
    width: number;
    height: number;
    tileWidth: number;
    tileHeight: number;
    blocked: boolean[];
}

export interface MapPoint {
    id: string;
    x: number;
    y: number;
}

export interface Reachability {
    /** Points whose tile is blocked or outside the map. */
    blocked: string[];
    /** Walkable points that cannot be reached from the anchor. */
    disconnected: string[];
}

/**
 * Builds a tile grid of blocked cells. Any painted water or shore GID is
 * blocked. A collision rectangle that overlaps a tile also blocks that tile.
 * Pathfinding later checks a 12×8 body, so a walkable tile is not enough
 * if the resident's feet cannot stand there.
 */
export function buildWalkMap(input: WalkMapInput): WalkMap {
    const count = input.width * input.height;
    if (input.water.length !== count) {
        throw new Error(`Water layer has ${input.water.length} cells; the map is ${count}.`);
    }
    // Any painted water or shore cell is blocked. Ground under a bridge is not modelled.
    const blocked = input.water.map((gid) => gid !== 0);
    for (let row = 0; row < input.height; row += 1) {
        for (let column = 0; column < input.width; column += 1) {
            const index = row * input.width + column;
            if (blocked[index]) {
                continue;
            }
            const tileX = column * input.tileWidth;
            const tileY = row * input.tileHeight;
            blocked[index] = input.collision.some((rect) =>
                overlaps(rect, tileX, tileY, input.tileWidth, input.tileHeight)
            );
        }
    }
    return {
        width: input.width,
        height: input.height,
        tileWidth: input.tileWidth,
        tileHeight: input.tileHeight,
        blocked
    };
}

export function tileIndexForPoint(map: WalkMap, x: number, y: number): number | null {
    const mapWidth = map.width * map.tileWidth;
    const mapHeight = map.height * map.tileHeight;
    if (x < 0 || y < 0 || x >= mapWidth || y >= mapHeight) {
        return null;
    }
    const column = Math.floor(x / map.tileWidth);
    const row = Math.floor(y / map.tileHeight);
    if (column >= map.width || row >= map.height) {
        return null;
    }
    return row * map.width + column;
}

/** Four-connected flood fill. A blocked or missing start reaches nothing. */
export function floodFill(map: WalkMap, start: number): boolean[] {
    const reached = map.blocked.map(() => false);
    if (start < 0 || start >= map.blocked.length || map.blocked[start]) {
        return reached;
    }
    const queue = [start];
    reached[start] = true;
    while (queue.length > 0) {
        const current = queue.pop() as number;
        const column = current % map.width;
        const row = Math.floor(current / map.width);
        const neighbours = [
            column > 0 ? current - 1 : -1,
            column + 1 < map.width ? current + 1 : -1,
            row > 0 ? current - map.width : -1,
            row + 1 < map.height ? current + map.width : -1
        ];
        for (const next of neighbours) {
            if (next < 0 || map.blocked[next] || reached[next]) {
                continue;
            }
            reached[next] = true;
            queue.push(next);
        }
    }
    return reached;
}

export function reachability(map: WalkMap, points: readonly MapPoint[], anchorId: string): Reachability {
    const anchor = points.find((point) => point.id === anchorId);
    if (!anchor) {
        throw new Error(`Anchor ${anchorId} is not in the point list.`);
    }
    const anchorTile = tileIndexForPoint(map, anchor.x, anchor.y);
    const reached = anchorTile === null ? map.blocked.map(() => false) : floodFill(map, anchorTile);
    const blocked: string[] = [];
    const disconnected: string[] = [];
    for (const point of points) {
        const tile = tileIndexForPoint(map, point.x, point.y);
        if (tile === null || map.blocked[tile]) {
            blocked.push(point.id);
            continue;
        }
        if (!reached[tile]) {
            disconnected.push(point.id);
        }
    }
    return { blocked, disconnected };
}

function overlaps(rect: PixelRect, tileX: number, tileY: number, tileWidth: number, tileHeight: number): boolean {
    return (
        rect.x < tileX + tileWidth &&
        rect.x + rect.width > tileX &&
        rect.y < tileY + tileHeight &&
        rect.y + rect.height > tileY
    );
}
