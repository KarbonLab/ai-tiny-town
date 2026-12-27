import { buildWalkMap, type WalkMap } from '../../simulation/navigation/walkability';
import type { ParsedVillageMap } from './parseTiledMap';

/**
 * Walkability grid for a parsed village. Water cells come from the exported
 * tile layer; collision rectangles come from the parser. The simulation
 * receives this grid and does not read Tiled JSON itself.
 */
export function walkMapFromVillage(mapJson: unknown, parsed: ParsedVillageMap): WalkMap {
    if (!isRecord(mapJson) || !Array.isArray(mapJson.layers)) {
        throw new Error('Village export has no layers.');
    }
    const waterLayer = mapJson.layers.find((layer) => isRecord(layer) && layer.name === 'water');
    if (!isRecord(waterLayer) || !Array.isArray(waterLayer.data) || waterLayer.data.some((cell) => typeof cell !== 'number')) {
        throw new Error('Village export has no water layer.');
    }
    return buildWalkMap({
        width: parsed.mapWidth / parsed.tileWidth,
        height: parsed.mapHeight / parsed.tileHeight,
        tileWidth: parsed.tileWidth,
        tileHeight: parsed.tileHeight,
        water: waterLayer.data as number[],
        collision: parsed.collision
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
