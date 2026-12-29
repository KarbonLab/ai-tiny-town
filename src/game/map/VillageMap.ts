import { Scene, Tilemaps } from 'phaser';
import { MapDataError, type MapTexture, type ParsedVillageMap } from './parseTiledMap';
import { keepInWorld } from './uiCamera';

interface LoadFile {
    key: string;
    src?: string;
}

/** Queue every texture the parsed map references, then build layers and sprites. */
export function loadVillageTextures(
    scene: Scene,
    parsed: ParsedVillageMap,
    onReady: () => void,
    onFailure: (error: MapDataError) => void
): void {
    const missing: string[] = [];
    const pending = parsed.textures.filter((texture) => !scene.textures.exists(texture.key));

    if (pending.length === 0 && scene.load.list.size === 0) {
        onReady();
        return;
    }

    for (const texture of pending) {
        scene.load.image(texture.key, texture.url);
    }

    const mapKeys = new Set(pending.map((texture) => texture.key));
    const onError = (file: LoadFile) => {
        if (mapKeys.has(file.key)) {
            missing.push(`${file.key} (${file.src || 'unresolved url'})`);
        }
    };

    scene.load.on('loaderror', onError);
    scene.load.once('complete', () => {
        scene.load.off('loaderror', onError);
        if (missing.length > 0) {
            onFailure(new MapDataError(missing.map((line) => `Missing map texture: ${line}`)));
            return;
        }
        onReady();
    });
    scene.load.start();
}

/**
 * Draws terrain through Phaser's tilemap and places parsed tile objects as
 * sprites. Water sits above ground. Object depth uses the converted feet
 * position so a larger bottom Y draws in front. Map animations never call
 * `World`.
 */
export function buildVillageMap(scene: Scene, mapData: unknown, parsed: ParsedVillageMap): void {
    for (const texture of parsed.textures) {
        addFrames(scene, texture);
    }

    const createdAnimations = new Set<string>();
    for (const spec of parsed.sprites) {
        if (!spec.animation || createdAnimations.has(spec.animation.key)) {
            continue;
        }
        // Tiled's sequence is the playback order. Sorting by frame name would scramble it.
        scene.anims.create({
            key: spec.animation.key,
            frames: spec.animation.frames.map((frame) => ({
                key: spec.textureKey,
                frame: frame.frame,
                duration: frame.duration
            })),
            repeat: spec.animation.loop ? -1 : 0,
            sortFrames: false
        });
        createdAnimations.add(spec.animation.key);
    }

    if (scene.cache.tilemap.exists('village')) {
        scene.cache.tilemap.remove('village');
    }
    scene.cache.tilemap.add('village', {
        format: Tilemaps.Formats.TILED_JSON,
        data: mapData
    });

    const map = scene.make.tilemap({ key: 'village' });
    const tilesetNames = [...new Set(parsed.tileLayers.flatMap((layer) => layer.tilesets))];
    const tilesets = tilesetNames.map((name) => {
        const texture = parsed.textures.find((entry) => entry.tilesetNames.includes(name));
        if (!texture) {
            throw new MapDataError([`Tileset "${name}" has no loaded texture.`]);
        }
        const tileset = map.addTilesetImage(name, texture.key);
        if (!tileset) {
            throw new MapDataError([`Tileset "${name}" was not applied. Its image may be missing from the export.`]);
        }
        return tileset;
    });

    for (const layer of parsed.tileLayers) {
        const created = map.createLayer(layer.name, tilesets);
        if (!created) {
            throw new MapDataError([`Tile layer "${layer.name}" could not be created.`]);
        }
        keepInWorld(scene, created);
        created.setDepth(layer.name === 'water' ? -999_999 : -1_000_000);
        created.setAlpha(layer.opacity);
        created.setVisible(layer.visible);
    }

    for (const spec of parsed.sprites) {
        const sprite = keepInWorld(scene, scene.add.sprite(spec.x, spec.y, spec.textureKey, spec.frame));
        // Origin is the feet, matching the converted Tiled bottom-centre point and the depth sort.
        sprite.setOrigin(0.5, 1);
        sprite.setDepth(spec.depth);
        sprite.setAlpha(spec.alpha);
        sprite.setVisible(spec.visible);
        sprite.setName(spec.name);
        if (spec.animation) {
            sprite.play(spec.animation.key);
        }
    }
}

function addFrames(scene: Scene, texture: MapTexture): void {
    const phaserTexture = scene.textures.get(texture.key);
    for (const frame of texture.frames) {
        if (!phaserTexture.has(frame.name)) {
            phaserTexture.add(frame.name, 0, frame.x, frame.y, frame.width, frame.height);
        }
    }
}
