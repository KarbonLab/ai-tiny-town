import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parseVillageMap, VILLAGE_MAP_URL } from '../src/game/map/parseTiledMap.ts';

const defaultWindowsPath = 'C:\\Program Files\\Tiled\\tiled.exe';
const tiled = process.env.TILED || (existsSync(defaultWindowsPath) ? defaultWindowsPath : 'tiled');

const result = spawnSync(
    tiled,
    [
        '--new-instance',
        '--embed-tilesets',
        '--export-map',
        'json',
        'maps/village.tmx',
        'public/assets/maps/village.json'
    ],
    { stdio: 'inherit' }
);

if (result.error) {
    console.error(`Could not run Tiled at "${tiled}". Set the TILED environment variable to the tiled executable.`);
    console.error(result.error.message);
    process.exit(1);
}

if (result.status !== 0) {
    process.exit(result.status ?? 1);
}

const exported = JSON.parse(readFileSync('public/assets/maps/village.json', 'utf8'));
try {
    parseVillageMap(exported, VILLAGE_MAP_URL);
} catch (error) {
    console.error('Exported map failed validation.');
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
}

console.log('Map export validated.');
