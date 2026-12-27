import { feetDepth } from './depth.ts';

export const VILLAGE_MAP_URL = 'assets/maps/village.json';
export const VILLAGE_MAP_KEY = 'village';

const FLIPPED_MASK = 0x80000000 | 0x40000000 | 0x20000000;
const GID_MASK = 0x1fffffff;
const SIZE_EPSILON = 0.01;

const REQUIRED_LAYERS = ['ground', 'water', 'above_ground', 'animated_objects'] as const;
const OPTIONAL_LAYERS = ['collision', 'markers'] as const;
const KNOWN_LAYERS = new Set<string>([...REQUIRED_LAYERS, ...OPTIONAL_LAYERS]);

export class MapDataError extends Error {
    readonly problems: readonly string[];

    constructor(problems: string[]) {
        super(problems.join('\n'));
        this.name = 'MapDataError';
        this.problems = problems;
    }
}

export interface MapFrame {
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface MapTexture {
    key: string;
    url: string;
    tilesetNames: string[];
    frames: MapFrame[];
}

export interface MapAnimation {
    key: string;
    frames: { frame: string; duration: number }[];
    /** Tiled tile animations always loop. The export has no loop flag. */
    loop: true;
}

export interface MapSprite {
    layer: 'above_ground' | 'animated_objects';
    id: number;
    name: string;
    textureKey: string;
    frame?: string;
    x: number;
    y: number;
    width: number;
    height: number;
    depth: number;
    alpha: number;
    visible: boolean;
    animation?: MapAnimation;
}

export interface MapRect {
    id: number;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface MapMarker {
    id: number;
    name: string;
    type: string;
    x: number;
    y: number;
    locationId: string;
    category: string;
    displayName: string;
}

export interface MapTileLayer {
    name: 'ground' | 'water';
    tilesets: string[];
    opacity: number;
    visible: boolean;
}

/**
 * Validated village export. Terrain stays in tile layers. Buildings, props,
 * and strip animations are sprites whose `x`/`y` are already converted to a
 * Phaser bottom-centre origin. Collision rectangles and markers feed the
 * walk map and resident placement; they are not drawn by this parser.
 */
export interface ParsedVillageMap {
    mapWidth: number;
    mapHeight: number;
    tileWidth: number;
    tileHeight: number;
    textures: MapTexture[];
    tileLayers: MapTileLayer[];
    sprites: MapSprite[];
    collision: MapRect[];
    markers: MapMarker[];
}

interface TiledTileset {
    name?: unknown;
    firstgid?: unknown;
    source?: unknown;
    image?: unknown;
    imagewidth?: unknown;
    imageheight?: unknown;
    tilewidth?: unknown;
    tileheight?: unknown;
    tilecount?: unknown;
    columns?: unknown;
    margin?: unknown;
    spacing?: unknown;
    objectalignment?: unknown;
    tiles?: unknown;
}

interface TiledTile {
    id?: unknown;
    image?: unknown;
    imagewidth?: unknown;
    imageheight?: unknown;
    animation?: unknown;
}

interface TiledLayer {
    name?: unknown;
    type?: unknown;
    data?: unknown;
    objects?: unknown;
    width?: unknown;
    height?: unknown;
    x?: unknown;
    y?: unknown;
    opacity?: unknown;
    visible?: unknown;
    encoding?: unknown;
    compression?: unknown;
}

interface TiledObject {
    id?: unknown;
    name?: unknown;
    type?: unknown;
    gid?: unknown;
    x?: unknown;
    y?: unknown;
    width?: unknown;
    height?: unknown;
    rotation?: unknown;
    visible?: unknown;
    opacity?: unknown;
    point?: unknown;
    ellipse?: unknown;
    polygon?: unknown;
    polyline?: unknown;
    text?: unknown;
    properties?: unknown;
}

export function resolveMapAssetUrl(mapUrl: string, assetPath: string): string {
    const normalized = assetPath.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(normalized)) {
        return normalized;
    }

    const baseParts = mapUrl.replace(/\\/g, '/').split('/');
    baseParts.pop();
    const parts = [...baseParts, ...normalized.split('/')];
    const stack: string[] = [];

    for (const part of parts) {
        if (part === '' || part === '.') {
            continue;
        }
        if (part === '..') {
            if (stack.length === 0) {
                throw new MapDataError([`Cannot resolve "${assetPath}" from "${mapUrl}".`]);
            }
            stack.pop();
            continue;
        }
        stack.push(part);
    }

    return stack.join('/');
}

export function decodeGid(raw: number): { gid: number; flipped: boolean } {
    const value = raw >>> 0;
    return {
        gid: value & GID_MASK,
        flipped: (value & FLIPPED_MASK) !== 0
    };
}

/** Frame sequence for one tile in a sheet tileset. Absent when that tile does not animate. */
export function readTilesetAnimation(
    tileset: { tiles?: unknown },
    localId: number
): { tileid: number; duration: number }[] | undefined {
    if (!Array.isArray(tileset.tiles)) {
        return undefined;
    }
    const tile = tileset.tiles.find((entry) => isRecord(entry) && entry.id === localId);
    if (!isRecord(tile) || !Array.isArray(tile.animation)) {
        return undefined;
    }
    const frames: { tileid: number; duration: number }[] = [];
    for (const frame of tile.animation) {
        if (!isRecord(frame) || !isSafeInteger(frame.tileid) || typeof frame.duration !== 'number') {
            return undefined;
        }
        frames.push({ tileid: frame.tileid, duration: frame.duration });
    }
    return frames;
}

/**
 * Validates a Tiled JSON export and converts it into renderer and walk-map
 * structures. Infinite, non-orthogonal, or compressed maps are rejected.
 * Tile objects must use bottom-left alignment. Rotated, flipped, or scaled
 * objects are rejected instead of being drawn wrong. Sprite `x` is shifted
 * from Tiled's bottom-left origin to Phaser's bottom-centre origin.
 *
 * @param data Parsed JSON from `assets/maps/village.json`.
 * @param mapUrl URL used to resolve relative image paths in the export.
 */
export function parseVillageMap(data: unknown, mapUrl = VILLAGE_MAP_URL): ParsedVillageMap {
    if (!isRecord(data)) {
        throw new MapDataError(['Map JSON is not an object.']);
    }

    const problems: string[] = [];
    const version = data.version;
    const numericVersion = typeof version === 'number' || typeof version === 'string' ? Number(version) : Number.NaN;
    if (!(numericVersion > 1)) {
        problems.push(
            `Map version ${JSON.stringify(version)} is unsupported. Export from Tiled 1.2 or newer so tile animations are included.`
        );
    }
    if (data.infinite === true) {
        problems.push('Infinite maps are unsupported. Export a finite map.');
    }
    if (data.orientation !== 'orthogonal') {
        problems.push(`Map orientation "${String(data.orientation)}" is unsupported. Use orthogonal.`);
    }
    if (data.objectalignment !== undefined && data.objectalignment !== 'bottomleft') {
        problems.push(
            `Map object alignment "${String(data.objectalignment)}" is unsupported. Use bottom-left for tile objects.`
        );
    }

    const tileWidth = data.tilewidth;
    const tileHeight = data.tileheight;
    const width = data.width;
    const height = data.height;
    if (!isPositiveInt(tileWidth) || !isPositiveInt(tileHeight) || !isPositiveInt(width) || !isPositiveInt(height)) {
        problems.push('Map width, height, tilewidth, and tileheight must be positive integers.');
    }

    const tilesets = Array.isArray(data.tilesets) ? data.tilesets : [];
    if (!Array.isArray(data.tilesets)) {
        problems.push('Map has no tilesets array.');
    }
    const parsedTilesets = parseTilesets(tilesets, problems);
    const layers = Array.isArray(data.layers) ? data.layers.filter(isRecord) : [];
    if (!Array.isArray(data.layers)) {
        problems.push('Map has no layers array.');
    }

    for (const layer of layers) {
        const name = typeof layer.name === 'string' ? layer.name : '';
        if (!KNOWN_LAYERS.has(name)) {
            problems.push(
                `Layer "${name || '(unnamed)'}" is not rendered. Supported layers: ${[...KNOWN_LAYERS].join(', ')}.`
            );
        }
    }

    const textures = new Map<string, MapTexture>();
    const tileLayers: MapTileLayer[] = [];
    const sprites: MapSprite[] = [];
    let collision: MapRect[] = [];
    let markers: MapMarker[] = [];

    if (isPositiveInt(tileWidth) && isPositiveInt(tileHeight) && isPositiveInt(width) && isPositiveInt(height)) {
        const ground = requireLayer(layers, 'ground', 'tilelayer', problems);
        const water = requireLayer(layers, 'water', 'tilelayer', problems);
        if (ground) {
            tileLayers.push(readTileLayer('ground', ground, width, height, parsedTilesets, textures, mapUrl, problems));
        }
        if (water) {
            tileLayers.push(readTileLayer('water', water, width, height, parsedTilesets, textures, mapUrl, problems));
        }

        const above = requireLayer(layers, 'above_ground', 'objectgroup', problems);
        const animated = requireLayer(layers, 'animated_objects', 'objectgroup', problems);
        if (above) {
            sprites.push(
                ...readSpriteLayer('above_ground', above, parsedTilesets, data.objectalignment, textures, mapUrl, problems)
            );
        }
        if (animated) {
            sprites.push(
                ...readSpriteLayer(
                    'animated_objects',
                    animated,
                    parsedTilesets,
                    data.objectalignment,
                    textures,
                    mapUrl,
                    problems
                )
            );
        }

        const collisionLayer = optionalLayer(layers, 'collision', 'objectgroup', problems);
        const markerLayer = optionalLayer(layers, 'markers', 'objectgroup', problems);
        if (collisionLayer) {
            collision = readCollision(collisionLayer, problems);
        }
        if (markerLayer) {
            markers = readMarkers(markerLayer, problems);
        }
    }

    if (problems.length > 0) {
        throw new MapDataError(problems);
    }

    return {
        mapWidth: (width as number) * (tileWidth as number),
        mapHeight: (height as number) * (tileHeight as number),
        tileWidth: tileWidth as number,
        tileHeight: tileHeight as number,
        textures: [...textures.values()],
        tileLayers,
        sprites,
        collision,
        markers
    };
}

interface ParsedTileset {
    name: string;
    firstgid: number;
    tilecount: number;
    columns: number;
    tileWidth: number;
    tileHeight: number;
    margin: number;
    spacing: number;
    image?: string;
    imageWidth?: number;
    imageHeight?: number;
    objectAlignment?: string;
    tiles: TiledTile[];
}

function parseTilesets(tilesets: unknown[], problems: string[]): ParsedTileset[] {
    const parsed: ParsedTileset[] = [];
    const names = new Set<string>();

    for (const entry of tilesets) {
        if (!isRecord(entry)) {
            problems.push('A tileset entry is not an object.');
            continue;
        }
        const tileset = entry as TiledTileset;
        if (typeof tileset.source === 'string') {
            problems.push(
                `Tileset "${String(tileset.name ?? tileset.source)}" is external (${tileset.source}). Export with embedded tilesets.`
            );
            continue;
        }
        if (typeof tileset.name !== 'string' || tileset.name === '') {
            problems.push('A tileset is missing a name.');
            continue;
        }
        if (names.has(tileset.name)) {
            problems.push(`Tileset name "${tileset.name}" is duplicated.`);
            continue;
        }
        names.add(tileset.name);
        if (!isPositiveInt(tileset.firstgid) || !isPositiveInt(tileset.tilewidth) || !isPositiveInt(tileset.tileheight)) {
            problems.push(`Tileset "${tileset.name}" needs a positive firstgid, tilewidth, and tileheight.`);
            continue;
        }
        if (!isSafeInteger(tileset.tilecount) || tileset.tilecount < 1) {
            problems.push(`Tileset "${tileset.name}" has no tiles.`);
            continue;
        }
        const tiles = Array.isArray(tileset.tiles) ? tileset.tiles.filter(isRecord) as TiledTile[] : [];
        parsed.push({
            name: tileset.name,
            firstgid: tileset.firstgid,
            tilecount: tileset.tilecount,
            columns: typeof tileset.columns === 'number' ? tileset.columns : 0,
            tileWidth: tileset.tilewidth,
            tileHeight: tileset.tileheight,
            margin: typeof tileset.margin === 'number' ? tileset.margin : 0,
            spacing: typeof tileset.spacing === 'number' ? tileset.spacing : 0,
            image: typeof tileset.image === 'string' ? tileset.image : undefined,
            imageWidth: typeof tileset.imagewidth === 'number' ? tileset.imagewidth : undefined,
            imageHeight: typeof tileset.imageheight === 'number' ? tileset.imageheight : undefined,
            objectAlignment: typeof tileset.objectalignment === 'string' ? tileset.objectalignment : undefined,
            tiles
        });
    }

    parsed.sort((a, b) => a.firstgid - b.firstgid);
    return parsed;
}

function readTileLayer(
    name: 'ground' | 'water',
    layer: TiledLayer,
    width: number,
    height: number,
    tilesets: ParsedTileset[],
    textures: Map<string, MapTexture>,
    mapUrl: string,
    problems: string[]
): MapTileLayer {
    const used = new Set<string>();
    if (typeof layer.encoding === 'string' || typeof layer.compression === 'string' || typeof layer.data === 'string') {
        problems.push(
            `Tile layer "${name}" is encoded or compressed. Export uncompressed tile layers (a JSON array of numbers).`
        );
    } else if (!Array.isArray(layer.data)) {
        problems.push(`Tile layer "${name}" has no tile data.`);
    } else if (layer.data.length !== width * height) {
        problems.push(
            `Tile layer "${name}" has ${layer.data.length} cells; a ${width}Ã—${height} map needs ${width * height}.`
        );
    } else {
        layer.data.forEach((value, index) => {
            if (value === 0) {
                return;
            }
            if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
                problems.push(`Tile layer "${name}" cell ${index} is not a GID.`);
                return;
            }
            const decoded = decodeGid(value);
            const tileset = findTileset(tilesets, decoded.gid);
            if (!tileset || !hasTile(tileset, decoded.gid - tileset.firstgid)) {
                problems.push(`Tile layer "${name}" GID ${decoded.gid} does not match an embedded tileset.`);
                return;
            }
            if (!tileset.image || tileset.objectAlignment) {
                const localId = decoded.gid - tileset.firstgid;
                const column = index % width;
                const row = Math.floor(index / width);
                const asset = terrainAssetName(tileset, localId);
                const destination = tileset.image ? 'animated_objects' : 'above_ground';
                const kind = tileset.image ? 'object' : 'collection';
                problems.push(
                    `Tile layer "${name}" at tile (${column}, ${row}) uses ${kind} GID ${decoded.gid} (${asset} from "${tileset.name}"). Place it as a tile object on "${destination}". Terrain layers only accept the ground and water sheets.`
                );
                return;
            }
            used.add(tileset.name);
            rememberSheet(textures, tileset, mapUrl, problems);
        });
    }

    return {
        name,
        tilesets: [...used],
        opacity: typeof layer.opacity === 'number' ? layer.opacity : 1,
        visible: layer.visible !== false
    };
}

function readSpriteLayer(
    layerName: 'above_ground' | 'animated_objects',
    layer: TiledLayer,
    tilesets: ParsedTileset[],
    mapAlignment: unknown,
    textures: Map<string, MapTexture>,
    mapUrl: string,
    problems: string[]
): MapSprite[] {
    if (!Array.isArray(layer.objects)) {
        problems.push(`Object layer "${layerName}" has no objects array.`);
        return [];
    }

    const layerX = typeof layer.x === 'number' ? layer.x : 0;
    const layerY = typeof layer.y === 'number' ? layer.y : 0;
    const layerVisible = layer.visible !== false;
    const layerOpacity = typeof layer.opacity === 'number' ? layer.opacity : 1;
    const sprites: MapSprite[] = [];

    layer.objects.forEach((entry, index) => {
        if (!isRecord(entry)) {
            problems.push(`Object layer "${layerName}" contains a non-object at index ${index}.`);
            return;
        }
        const object = entry as TiledObject;
        const label = objectLabel(object, index);
        const kind = objectKind(object);
        if (kind !== 'tile') {
            problems.push(
                `${layerName} object ${label} is a ${kind}. Only tile objects are supported on this layer.`
            );
            return;
        }
        if (typeof object.gid !== 'number' || !Number.isInteger(object.gid)) {
            problems.push(`${layerName} object ${label} has an invalid gid.`);
            return;
        }

        const decoded = decodeGid(object.gid);
        if (decoded.flipped) {
            problems.push(`${layerName} object ${label} is flipped. Flipped tile objects are not supported.`);
            return;
        }
        if (typeof object.rotation === 'number' && Math.abs(object.rotation) > SIZE_EPSILON) {
            problems.push(
                `${layerName} object ${label} is rotated by ${object.rotation} degrees. Rotated tile objects are not supported.`
            );
            return;
        }
        if (!isFiniteNumber(object.x) || !isFiniteNumber(object.y) || !isFiniteNumber(object.width) || !isFiniteNumber(object.height)) {
            problems.push(`${layerName} object ${label} is missing a finite x, y, width, or height.`);
            return;
        }

        const tileset = findTileset(tilesets, decoded.gid);
        const localId = tileset ? decoded.gid - tileset.firstgid : -1;
        if (!tileset || !hasTile(tileset, localId)) {
            problems.push(`${layerName} object ${label} GID ${decoded.gid} does not match an embedded tileset.`);
            return;
        }

        const alignment = tileset.objectAlignment ?? (typeof mapAlignment === 'string' ? mapAlignment : undefined);
        if (alignment !== 'bottomleft') {
            problems.push(
                `${layerName} object ${label} uses tileset "${tileset.name}" with object alignment "${alignment ?? 'unspecified'}". Only bottom-left is supported.`
            );
            return;
        }

        const image = resolveObjectImage(tileset, localId, layerName, label, problems);
        if (!image) {
            return;
        }
        if (Math.abs(object.width - image.width) > SIZE_EPSILON || Math.abs(object.height - image.height) > SIZE_EPSILON) {
            problems.push(
                `${layerName} object ${label} is scaled to ${object.width}Ã—${object.height}; the image is ${image.width}Ã—${image.height}. Scaled tile objects are not supported.`
            );
            return;
        }

        const depthOffset = readDepthOffset(object, layerName, label, problems);
        const texture = rememberImage(textures, image.url, mapUrl, problems);
        if (!texture) {
            return;
        }
        if (image.tilesetName) {
            if (!texture.tilesetNames.includes(image.tilesetName)) {
                texture.tilesetNames.push(image.tilesetName);
            }
        }

        let frameName: string | undefined;
        let animation: MapAnimation | undefined;
        if (image.frames) {
            for (const frame of image.frames) {
                addFrame(texture, frame);
            }
            frameName = image.frames[0]?.name;
            if (image.animation) {
                animation = {
                    key: `anim:${texture.key}:${tileset.name}:${localId}`,
                    frames: image.animation.map((frame) => ({
                        frame: frameNameFor(tileset.name, frame.tileid),
                        duration: frame.duration
                    })),
                    loop: true
                };
                frameName = animation.frames[0]?.frame;
            }
        }

        const bottomY = object.y + layerY;
        const objectId = typeof object.id === 'number' ? object.id : index;
        sprites.push({
            layer: layerName,
            id: objectId,
            name: typeof object.name === 'string' ? object.name : '',
            textureKey: texture.key,
            frame: frameName,
            // Tiled stores a bottom-left origin. Phaser draws this sprite from bottom-centre.
            x: object.x + layerX + image.width / 2,
            y: bottomY,
            width: image.width,
            height: image.height,
            depth: feetDepth(bottomY, objectId, depthOffset),
            alpha: layerOpacity * (typeof object.opacity === 'number' ? object.opacity : 1),
            visible: layerVisible && object.visible !== false,
            animation
        });
    });

    return sprites;
}

interface ResolvedImage {
    url: string;
    width: number;
    height: number;
    tilesetName?: string;
    frames?: MapFrame[];
    animation?: { tileid: number; duration: number }[];
}

function resolveObjectImage(
    tileset: ParsedTileset,
    localId: number,
    layerName: string,
    label: string,
    problems: string[]
): ResolvedImage | undefined {
    if (tileset.image) {
        if (tileset.columns < 1) {
            problems.push(`Tileset "${tileset.name}" has no columns, so its frames cannot be cut.`);
            return undefined;
        }
        const tile = tileset.tiles.find((entry) => entry.id === localId);
        const animation = readTilesetAnimation(tileset, localId);
        if (tile && Array.isArray(tile.animation) && !animation) {
            problems.push(`${layerName} object ${label} has an invalid tileset animation.`);
            return undefined;
        }
        const frameIds = animation ? animation.map((frame) => frame.tileid) : [localId];
        if (animation) {
            if (animation.length === 0 || animation.some((frame) => frame.duration <= 0 || !Number.isFinite(frame.duration))) {
                problems.push(`${layerName} object ${label} has an invalid tileset animation.`);
                return undefined;
            }
            for (const frame of animation) {
                if (frame.tileid < 0 || frame.tileid >= tileset.tilecount) {
                    problems.push(
                        `${layerName} object ${label} animation references tile ${frame.tileid}, which is outside "${tileset.name}".`
                    );
                    return undefined;
                }
            }
        }
        const frames: MapFrame[] = [];
        for (const tileId of frameIds) {
            const rect = tileFrameRect(tileset, tileId);
            if (!rect) {
                problems.push(`Tileset "${tileset.name}" tile ${tileId} falls outside its image.`);
                return undefined;
            }
            frames.push({ name: frameNameFor(tileset.name, tileId), ...rect });
        }
        return {
            url: tileset.image,
            width: tileset.tileWidth,
            height: tileset.tileHeight,
            tilesetName: tileset.name,
            frames,
            animation
        };
    }

    const tile = tileset.tiles.find((entry) => entry.id === localId);
    if (!tile || typeof tile.image !== 'string') {
        problems.push(`${layerName} object ${label} GID has no image in tileset "${tileset.name}".`);
        return undefined;
    }
    if (!isPositiveInt(tile.imagewidth) || !isPositiveInt(tile.imageheight)) {
        problems.push(`Collection image "${tile.image}" in "${tileset.name}" is missing a pixel size.`);
        return undefined;
    }
    if (Array.isArray(tile.animation)) {
        problems.push(
            `${layerName} object ${label} animates a collection image. Collection tiles are static; use a strip tileset for animation.`
        );
        return undefined;
    }
    return { url: tile.image, width: tile.imagewidth, height: tile.imageheight };
}

function readCollision(layer: TiledLayer, problems: string[]): MapRect[] {
    return readPlainObjects(layer, 'collision', problems).flatMap((object, index) => {
        const label = objectLabel(object, index);
        const kind = objectKind(object);
        if (kind !== 'rectangle') {
            problems.push(`Collision object ${label} is a ${kind}. Collision debug only draws rectangles.`);
            return [];
        }
        if (typeof object.rotation === 'number' && Math.abs(object.rotation) > SIZE_EPSILON) {
            problems.push(`Collision object ${label} is rotated. Rotated collision shapes are not supported.`);
            return [];
        }
        if (!isFiniteNumber(object.x) || !isFiniteNumber(object.y) || !isFiniteNumber(object.width) || !isFiniteNumber(object.height) || object.width <= 0 || object.height <= 0) {
            problems.push(`Collision object ${label} needs a positive width and height.`);
            return [];
        }
        const layerX = typeof layer.x === 'number' ? layer.x : 0;
        const layerY = typeof layer.y === 'number' ? layer.y : 0;
        return [{
            id: typeof object.id === 'number' ? object.id : index,
            name: typeof object.name === 'string' ? object.name : '',
            x: object.x + layerX,
            y: object.y + layerY,
            width: object.width,
            height: object.height
        }];
    });
}

function readMarkers(layer: TiledLayer, problems: string[]): MapMarker[] {
    return readPlainObjects(layer, 'markers', problems).flatMap((object, index) => {
        const label = objectLabel(object, index);
        if (objectKind(object) !== 'point') {
            problems.push(`Marker ${label} is not a point.`);
            return [];
        }
        if (typeof object.name !== 'string' || object.name === '') {
            problems.push(`Marker ${label} has no name.`);
            return [];
        }
        if (!isFiniteNumber(object.x) || !isFiniteNumber(object.y)) {
            problems.push(`Marker ${label} is missing a finite position.`);
            return [];
        }
        const layerX = typeof layer.x === 'number' ? layer.x : 0;
        const layerY = typeof layer.y === 'number' ? layer.y : 0;
        return [{
            id: typeof object.id === 'number' ? object.id : index,
            name: object.name,
            type: typeof object.type === 'string' ? object.type : '',
            x: object.x + layerX,
            y: object.y + layerY,
            locationId: readMarkerText(object, label, 'locationId', problems),
            category: readMarkerText(object, label, 'category', problems),
            displayName: readMarkerText(object, label, 'displayName', problems)
        }];
    });
}

function readMarkerText(object: TiledObject, label: string, propertyName: string, problems: string[]): string {
    if (!Array.isArray(object.properties)) {
        return '';
    }
    const property = object.properties.find((entry) => isRecord(entry) && entry.name === propertyName);
    if (!isRecord(property)) {
        return '';
    }
    if (typeof property.value !== 'string') {
        problems.push(`Marker ${label} property ${propertyName} must be text.`);
        return '';
    }
    return property.value;
}

function readPlainObjects(layer: TiledLayer, layerName: string, problems: string[]): TiledObject[] {
    if (!Array.isArray(layer.objects)) {
        problems.push(`Object layer "${layerName}" has no objects array.`);
        return [];
    }
    return layer.objects.filter((entry, index) => {
        if (isRecord(entry)) {
            return true;
        }
        problems.push(`Object layer "${layerName}" contains a non-object at index ${index}.`);
        return false;
    }) as TiledObject[];
}

function readDepthOffset(object: TiledObject, layerName: string, label: string, problems: string[]): number {
    if (!Array.isArray(object.properties)) {
        return 0;
    }
    const property = object.properties.find((entry) => isRecord(entry) && entry.name === 'depthOffset');
    if (!isRecord(property)) {
        return 0;
    }
    if (typeof property.value !== 'number' || !Number.isFinite(property.value)) {
        problems.push(`${layerName} object ${label} has a non-numeric depthOffset property.`);
        return 0;
    }
    return property.value;
}

function tileFrameRect(tileset: ParsedTileset, localId: number): { x: number; y: number; width: number; height: number } | undefined {
    const column = localId % tileset.columns;
    const row = Math.floor(localId / tileset.columns);
    const x = tileset.margin + column * (tileset.tileWidth + tileset.spacing);
    const y = tileset.margin + row * (tileset.tileHeight + tileset.spacing);
    if (
        tileset.imageWidth === undefined ||
        tileset.imageHeight === undefined ||
        x + tileset.tileWidth > tileset.imageWidth + SIZE_EPSILON ||
        y + tileset.tileHeight > tileset.imageHeight + SIZE_EPSILON
    ) {
        return undefined;
    }
    return { x, y, width: tileset.tileWidth, height: tileset.tileHeight };
}

function frameNameFor(tilesetName: string, localId: number): string {
    return `${tilesetName}:${localId}`;
}

function rememberSheet(textures: Map<string, MapTexture>, tileset: ParsedTileset, mapUrl: string, problems: string[]): void {
    if (!tileset.image) {
        return;
    }
    const texture = rememberImage(textures, tileset.image, mapUrl, problems);
    if (texture && !texture.tilesetNames.includes(tileset.name)) {
        texture.tilesetNames.push(tileset.name);
    }
}

function rememberImage(textures: Map<string, MapTexture>, relativePath: string, mapUrl: string, problems: string[]): MapTexture | undefined {
    let url: string;
    try {
        url = resolveMapAssetUrl(mapUrl, relativePath);
    } catch (error) {
        problems.push(error instanceof Error ? error.message : `Cannot resolve "${relativePath}".`);
        return undefined;
    }
    let texture = textures.get(url);
    if (!texture) {
        texture = { key: url, url, tilesetNames: [], frames: [] };
        textures.set(url, texture);
    }
    return texture;
}

function addFrame(texture: MapTexture, frame: MapFrame): void {
    if (!texture.frames.some((existing) => existing.name === frame.name)) {
        texture.frames.push(frame);
    }
}

function terrainAssetName(tileset: ParsedTileset, localId: number): string {
    const path = tileset.image ?? tileset.tiles.find((tile) => tile.id === localId)?.image;
    if (typeof path !== 'string' || path === '') {
        return 'unknown image';
    }
    const name = path.split('/').pop();
    return name && name !== '' ? name : path;
}

function hasTile(tileset: ParsedTileset, localId: number): boolean {
    // Tiled keeps original local IDs when an image collection is pruned.
    return tileset.image
        ? localId >= 0 && localId < tileset.tilecount
        : tileset.tiles.some((tile) => tile.id === localId);
}

function findTileset(tilesets: ParsedTileset[], gid: number): ParsedTileset | undefined {
    let found: ParsedTileset | undefined;
    for (const tileset of tilesets) {
        if (tileset.firstgid <= gid && (!found || tileset.firstgid > found.firstgid)) {
            found = tileset;
        }
    }
    return found;
}

function requireLayer(layers: Record<string, unknown>[], name: string, type: string, problems: string[]): TiledLayer | undefined {
    const layer = layers.find((entry) => entry.name === name);
    if (!layer) {
        problems.push(`Required layer "${name}" is missing.`);
        return undefined;
    }
    if (layer.type !== type) {
        problems.push(`Layer "${name}" is a ${String(layer.type)}, not a ${type}.`);
        return undefined;
    }
    return layer as TiledLayer;
}

function optionalLayer(layers: Record<string, unknown>[], name: string, type: string, problems: string[]): TiledLayer | undefined {
    const layer = layers.find((entry) => entry.name === name);
    if (!layer) {
        return undefined;
    }
    if (layer.type !== type) {
        problems.push(`Layer "${name}" is a ${String(layer.type)}, not a ${type}.`);
        return undefined;
    }
    return layer as TiledLayer;
}

function objectKind(object: TiledObject): 'tile' | 'point' | 'ellipse' | 'polygon' | 'polyline' | 'text' | 'rectangle' {
    if (typeof object.gid === 'number') {
        return 'tile';
    }
    if (object.point === true) {
        return 'point';
    }
    if (object.ellipse === true) {
        return 'ellipse';
    }
    if (object.polygon) {
        return 'polygon';
    }
    if (object.polyline) {
        return 'polyline';
    }
    if (object.text) {
        return 'text';
    }
    return 'rectangle';
}

function objectLabel(object: TiledObject, index: number): string {
    const name = typeof object.name === 'string' && object.name !== '' ? `"${object.name}"` : 'unnamed';
    const id = typeof object.id === 'number' ? object.id : index;
    return `${name} (id ${id})`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isSafeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}
