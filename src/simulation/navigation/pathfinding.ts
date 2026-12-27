import type { PixelRect } from './footprints';
import type { WalkMap } from './walkability';

/** Ground box around a resident's feet. Wider than a point, narrower than the 24px sprite. */
export const CHARACTER_BODY_WIDTH = 12;
export const CHARACTER_BODY_HEIGHT = 8;

/** World pixels travelled during one simulation tick. Independent of simulated seconds per tick. */
export const MOVEMENT_SPEED = 4;

export interface WorldPoint {
    x: number;
    y: number;
}

export interface PathSuccess {
    ok: true;
    waypoints: WorldPoint[];
}

export interface PathFailure {
    ok: false;
    reason: string;
}

export type PathResult = PathSuccess | PathFailure;

/** Left, right, up, down. The order is part of the deterministic tie-break. */
const NEIGHBOURS = [
    { column: -1, row: 0 },
    { column: 1, row: 0 },
    { column: 0, row: -1 },
    { column: 0, row: 1 }
] as const;

const EDGE = 1e-4;

export function bodyRect(x: number, y: number): PixelRect {
    return {
        x: x - CHARACTER_BODY_WIDTH / 2,
        y: y - CHARACTER_BODY_HEIGHT,
        width: CHARACTER_BODY_WIDTH,
        height: CHARACTER_BODY_HEIGHT
    };
}

export function cellCenter(map: WalkMap, index: number): WorldPoint {
    const column = index % map.width;
    const row = Math.floor(index / map.width);
    return {
        x: column * map.tileWidth + map.tileWidth / 2,
        y: row * map.tileHeight + map.tileHeight / 2
    };
}

export function cellIndexAt(map: WalkMap, x: number, y: number): number | null {
    if (x < 0 || y < 0 || x >= map.width * map.tileWidth || y >= map.height * map.tileHeight) {
        return null;
    }
    const column = Math.floor(x / map.tileWidth);
    const row = Math.floor(y / map.tileHeight);
    if (column >= map.width || row >= map.height) {
        return null;
    }
    return row * map.width + column;
}

/**
 * Four-directional A* on the walkability grid.
 * Equal paths prefer the lower heuristic, then the lower cell index.
 * The final waypoint is the exact destination when the body can stand there.
 */
export function findPath(
    map: WalkMap,
    collision: readonly PixelRect[],
    from: WorldPoint,
    to: WorldPoint
): PathResult {
    const start = cellIndexAt(map, from.x, from.y);
    if (start === null) {
        return { ok: false, reason: 'Start is outside the map.' };
    }
    if (map.blocked[start]) {
        return { ok: false, reason: 'Start is blocked.' };
    }
    const goal = cellIndexAt(map, to.x, to.y);
    if (goal === null) {
        return { ok: false, reason: 'Destination is outside the map.' };
    }
    if (map.blocked[goal]) {
        return { ok: false, reason: 'Destination is blocked.' };
    }
    if (!bodyFits(map, collision, from.x, from.y)) {
        return { ok: false, reason: 'Start footprint is blocked.' };
    }
    if (!bodyFits(map, collision, to.x, to.y)) {
        return { ok: false, reason: 'Destination footprint is blocked.' };
    }
    if (from.x === to.x && from.y === to.y) {
        return { ok: true, waypoints: [] };
    }

    const cells = start === goal ? [start] : search(map, start, goal);
    if (!cells) {
        return { ok: false, reason: 'Destination is unreachable.' };
    }
    return waypointsFor(map, collision, from, to, cells);
}

export function segmentClear(
    map: WalkMap,
    collision: readonly PixelRect[],
    from: WorldPoint,
    to: WorldPoint
): boolean {
    return bodyFitsRect(map, collision, sweptBody(from, to));
}

export function bodyFits(map: WalkMap, collision: readonly PixelRect[], x: number, y: number): boolean {
    return bodyFitsRect(map, collision, bodyRect(x, y));
}

function waypointsFor(
    map: WalkMap,
    collision: readonly PixelRect[],
    from: WorldPoint,
    to: WorldPoint,
    cells: readonly number[]
): PathResult {
    const points: WorldPoint[] = [];
    const push = (point: WorldPoint) => {
        const previous = points.length === 0 ? from : points[points.length - 1];
        if (previous.x !== point.x || previous.y !== point.y) {
            points.push(point);
        }
    };

    for (const cell of cells) {
        push(cellCenter(map, cell));
    }
    push(to);

    let cursor = from;
    for (const point of points) {
        if (!segmentClear(map, collision, cursor, point)) {
            return { ok: false, reason: 'Approach to the destination is blocked.' };
        }
        cursor = point;
    }
    return { ok: true, waypoints: points };
}

function search(map: WalkMap, start: number, goal: number): number[] | null {
    const heuristic = new Array<number>(map.blocked.length);
    const cost = new Array<number>(map.blocked.length).fill(Number.POSITIVE_INFINITY);
    const closed = new Array<boolean>(map.blocked.length).fill(false);
    const parent = new Array<number>(map.blocked.length).fill(-1);
    const score = (index: number) => cost[index] + heuristic[index];
    const preferred = (candidate: number, incumbent: number) => {
        const candidateScore = score(candidate);
        const incumbentScore = score(incumbent);
        if (candidateScore !== incumbentScore) {
            return candidateScore < incumbentScore;
        }
        if (heuristic[candidate] !== heuristic[incumbent]) {
            return heuristic[candidate] < heuristic[incumbent];
        }
        return candidate < incumbent;
    };

    for (let index = 0; index < heuristic.length; index += 1) {
        heuristic[index] = manhattan(map.width, index, goal);
    }
    cost[start] = 0;
    const open = [start];

    while (open.length > 0) {
        let best = 0;
        for (let index = 1; index < open.length; index += 1) {
            if (preferred(open[index], open[best])) {
                best = index;
            }
        }
        const current = open.splice(best, 1)[0];
        if (closed[current]) {
            continue;
        }
        if (current === goal) {
            return reconstruct(parent, start, goal);
        }
        closed[current] = true;
        const column = current % map.width;
        const row = Math.floor(current / map.width);
        for (const step of NEIGHBOURS) {
            const nextColumn = column + step.column;
            const nextRow = row + step.row;
            if (nextColumn < 0 || nextRow < 0 || nextColumn >= map.width || nextRow >= map.height) {
                continue;
            }
            const next = nextRow * map.width + nextColumn;
            if (closed[next] || map.blocked[next]) {
                continue;
            }
            const nextCost = cost[current] + 1;
            if (nextCost < cost[next]) {
                cost[next] = nextCost;
                parent[next] = current;
                open.push(next);
            }
        }
    }
    return null;
}

function reconstruct(parent: readonly number[], start: number, goal: number): number[] {
    const cells = [goal];
    let cursor = goal;
    while (cursor !== start) {
        cursor = parent[cursor];
        if (cursor < 0) {
            return [];
        }
        cells.push(cursor);
    }
    cells.reverse();
    return cells;
}

function manhattan(width: number, from: number, to: number): number {
    const fromColumn = from % width;
    const fromRow = Math.floor(from / width);
    const toColumn = to % width;
    const toRow = Math.floor(to / width);
    return Math.abs(fromColumn - toColumn) + Math.abs(fromRow - toRow);
}

function sweptBody(from: WorldPoint, to: WorldPoint): PixelRect {
    const left = Math.min(from.x, to.x) - CHARACTER_BODY_WIDTH / 2;
    const right = Math.max(from.x, to.x) + CHARACTER_BODY_WIDTH / 2;
    const top = Math.min(from.y, to.y) - CHARACTER_BODY_HEIGHT;
    const bottom = Math.max(from.y, to.y);
    return { x: left, y: top, width: right - left, height: bottom - top };
}

function bodyFitsRect(map: WalkMap, collision: readonly PixelRect[], rect: PixelRect): boolean {
    const mapWidth = map.width * map.tileWidth;
    const mapHeight = map.height * map.tileHeight;
    if (rect.x < -EDGE || rect.y < -EDGE || rect.x + rect.width > mapWidth + EDGE || rect.y + rect.height > mapHeight + EDGE) {
        return false;
    }
    const firstColumn = Math.max(0, Math.floor(rect.x / map.tileWidth));
    const firstRow = Math.max(0, Math.floor(rect.y / map.tileHeight));
    const lastColumn = Math.min(map.width - 1, Math.floor((rect.x + rect.width - EDGE) / map.tileWidth));
    const lastRow = Math.min(map.height - 1, Math.floor((rect.y + rect.height - EDGE) / map.tileHeight));
    for (let row = firstRow; row <= lastRow; row += 1) {
        for (let column = firstColumn; column <= lastColumn; column += 1) {
            if (map.blocked[row * map.width + column]) {
                return false;
            }
        }
    }
    return !collision.some((obstacle) => overlaps(rect, obstacle));
}

function overlaps(a: PixelRect, b: PixelRect): boolean {
    return (
        a.x + a.width > b.x + EDGE &&
        b.x + b.width > a.x + EDGE &&
        a.y + a.height > b.y + EDGE &&
        b.y + b.height > a.y + EDGE
    );
}
