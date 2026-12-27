import { GameObjects, Scene } from 'phaser';
import {
    MARKER_LABEL_FONT_SIZE,
    markerCategoryColor,
    markerDebugLabel,
    placeMarkerLabels
} from './markerLabels';
import type { MapMarker, ParsedVillageMap } from './parseTiledMap';
import { keepInWorld } from './uiCamera';

const DEBUG_DEPTH = 10_000_000;
const CIRCLE_SCREEN_RADIUS = 5;

/** Visualization only. Hidden until toggled. Does not affect collision or the simulation. */
export class MapDebug {
    private gridOn = false;
    private collisionOn = false;
    private markersOn = false;

    private readonly grid: GameObjects.Graphics;
    private readonly collision: GameObjects.Graphics;
    private readonly markerGraphics: GameObjects.Graphics;
    private readonly markerLabels: { marker: MapMarker; text: GameObjects.Text }[];
    private readonly mapWidth: number;
    private placedZoom = 0;

    constructor(scene: Scene, map: ParsedVillageMap) {
        this.mapWidth = map.mapWidth;
        this.grid = keepInWorld(scene, scene.add.graphics()).setDepth(DEBUG_DEPTH);
        this.collision = keepInWorld(scene, scene.add.graphics()).setDepth(DEBUG_DEPTH);
        this.markerGraphics = keepInWorld(scene, scene.add.graphics()).setDepth(DEBUG_DEPTH);
        this.drawGrid(map);
        this.drawCollision(map);
        this.markerLabels = map.markers.map((marker) => ({
            marker,
            text: keepInWorld(
                scene,
                scene.add
                    .text(marker.x, marker.y, markerDebugLabel(marker), {
                        fontFamily: 'monospace',
                        fontSize: `${MARKER_LABEL_FONT_SIZE}px`,
                        color: '#fff6c2',
                        backgroundColor: '#1a140c',
                        padding: { x: 4, y: 2 }
                    })
                    .setOrigin(0.5, 1)
                    .setDepth(DEBUG_DEPTH)
            )
        }));
        this.syncZoom(scene.cameras.main.zoom);
        this.apply();
    }

    get gridVisible(): boolean {
        return this.gridOn;
    }

    get collisionVisible(): boolean {
        return this.collisionOn;
    }

    get markersVisible(): boolean {
        return this.markersOn;
    }

    toggleGrid(): void {
        this.gridOn = !this.gridOn;
        this.apply();
    }

    toggleCollision(): void {
        this.collisionOn = !this.collisionOn;
        this.apply();
    }

    toggleMarkers(): void {
        this.markersOn = !this.markersOn;
        this.apply();
    }

    /** Keeps circles and labels at a constant logical size as the world camera zooms. */
    syncZoom(zoom: number): void {
        if (!(zoom > 0) || Math.abs(zoom - this.placedZoom) < 1e-6) {
            return;
        }
        this.placedZoom = zoom;
        this.drawMarkers(zoom);
        const placements = placeMarkerLabels(
            this.markerLabels.map(({ marker, text }) => ({
                id: String(marker.id),
                x: marker.x,
                y: marker.y,
                category: marker.category,
                width: text.width,
                height: text.height
            })),
            zoom,
            this.mapWidth
        );
        const byId = new Map(placements.map((placement) => [placement.id, placement]));
        for (const entry of this.markerLabels) {
            const placement = byId.get(String(entry.marker.id));
            if (!placement) {
                continue;
            }
            entry.text.setOrigin(0.5, placement.originY);
            entry.text.setScale(1 / zoom);
            entry.text.setPosition(
                entry.marker.x + placement.offsetX / zoom,
                entry.marker.y + placement.offsetY / zoom
            );
        }
    }

    private apply(): void {
        this.grid.setVisible(this.gridOn);
        this.collision.setVisible(this.collisionOn);
        this.markerGraphics.setVisible(this.markersOn);
        for (const entry of this.markerLabels) {
            entry.text.setVisible(this.markersOn);
        }
    }

    private drawGrid(map: ParsedVillageMap): void {
        this.grid.fillStyle(0xffffff, 0.45);
        for (let x = 0; x < map.mapWidth; x += map.tileWidth) {
            this.grid.fillRect(x, 0, 1, map.mapHeight);
        }
        for (let y = 0; y < map.mapHeight; y += map.tileHeight) {
            this.grid.fillRect(0, y, map.mapWidth, 1);
        }
    }

    private drawCollision(map: ParsedVillageMap): void {
        this.collision.fillStyle(0xff5555, 0.25);
        for (const rect of map.collision) {
            this.collision.fillRect(rect.x, rect.y, rect.width, rect.height);
        }
        this.collision.fillStyle(0xff5555, 0.95);
        for (const rect of map.collision) {
            this.collision.fillRect(rect.x, rect.y, rect.width, 1);
            this.collision.fillRect(rect.x, rect.y + rect.height - 1, rect.width, 1);
            this.collision.fillRect(rect.x, rect.y, 1, rect.height);
            this.collision.fillRect(rect.x + rect.width - 1, rect.y, 1, rect.height);
        }
    }

    private drawMarkers(zoom: number): void {
        this.markerGraphics.clear();
        const radius = CIRCLE_SCREEN_RADIUS / zoom;
        const outline = (CIRCLE_SCREEN_RADIUS + 1.5) / zoom;
        for (const entry of this.markerLabels) {
            this.markerGraphics.fillStyle(0x140e08, 1);
            this.markerGraphics.fillCircle(entry.marker.x, entry.marker.y, outline);
            this.markerGraphics.fillStyle(markerCategoryColor(entry.marker.category), 1);
            this.markerGraphics.fillCircle(entry.marker.x, entry.marker.y, radius);
        }
    }
}
