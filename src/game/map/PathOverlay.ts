import { GameObjects, Scene } from 'phaser';
import type { CharacterState } from '../../simulation/characters';
import type { WalkMap } from '../../simulation/navigation/walkability';
import type { WorldSnapshot } from '../../simulation/World';
import { keepInWorld } from './uiCamera';

const BLOCKED_DEPTH = 10_400_000;
const ROUTE_DEPTH = 10_500_000;

export interface PathPresenter {
    readonly selection: string | null;
    presentedPosition(id: string): { x: number; y: number } | undefined;
}

/**
 * Debug drawing for the selected resident's path. It is not interactive,
 * so clicks still reach the character sprites underneath.
 */
export class PathOverlay {
    private enabled = false;
    private zoom = 1;

    private readonly blocked: GameObjects.Graphics;
    private readonly route: GameObjects.Graphics;
    private readonly markers: ReadonlyMap<string, { x: number; y: number }>;

    constructor(scene: Scene, walk: WalkMap, markers: ReadonlyMap<string, { x: number; y: number }>) {
        this.markers = markers;
        this.blocked = keepInWorld(scene, scene.add.graphics()).setDepth(BLOCKED_DEPTH);
        this.route = keepInWorld(scene, scene.add.graphics()).setDepth(ROUTE_DEPTH);
        this.drawBlocked(walk);
        this.apply();
    }

    get visible(): boolean {
        return this.enabled;
    }

    toggle(): void {
        this.enabled = !this.enabled;
        this.apply();
    }

    syncZoom(zoom: number): void {
        if (zoom > 0) {
            this.zoom = zoom;
        }
    }

    redraw(snapshot: WorldSnapshot | undefined, presenter: PathPresenter | undefined): void {
        this.route.clear();
        if (!this.enabled || !snapshot || !presenter?.selection) {
            return;
        }
        const character = snapshot.characters.find((entry) => entry.id === presenter.selection);
        if (!character) {
            return;
        }
        const feet = presenter.presentedPosition(character.id) ?? { x: character.x, y: character.y };
        this.drawRoute(character, feet);
        this.drawDestination(character);
    }

    private apply(): void {
        this.blocked.setVisible(this.enabled);
        this.route.setVisible(this.enabled);
        if (!this.enabled) {
            this.route.clear();
        }
    }

    private drawBlocked(walk: WalkMap): void {
        this.blocked.fillStyle(0x1d4e89, 0.28);
        for (let index = 0; index < walk.blocked.length; index += 1) {
            if (!walk.blocked[index]) {
                continue;
            }
            const column = index % walk.width;
            const row = Math.floor(index / walk.width);
            this.blocked.fillRect(column * walk.tileWidth, row * walk.tileHeight, walk.tileWidth, walk.tileHeight);
        }
    }

    private drawRoute(character: CharacterState, feet: { x: number; y: number }): void {
        const remaining = character.path.slice(character.waypointIndex);
        if (remaining.length === 0) {
            return;
        }
        const zoom = this.zoom;
        const points = [feet, ...remaining];
        this.route.lineStyle(6 / zoom, 0x041820, 0.9);
        this.stroke(points);
        this.route.lineStyle(3 / zoom, 0x5ce1ff, 1);
        this.stroke(points);

        for (const point of remaining) {
            this.route.fillStyle(0x041820, 1);
            this.route.fillCircle(point.x, point.y, 5 / zoom);
            this.route.fillStyle(0xf4fbff, 1);
            this.route.fillCircle(point.x, point.y, 3 / zoom);
        }

        const current = remaining[0];
        this.route.lineStyle(2 / zoom, 0x041820, 1);
        this.route.strokeCircle(current.x, current.y, 8 / zoom);
        this.route.lineStyle(2 / zoom, 0xffe14a, 1);
        this.route.strokeCircle(current.x, current.y, 7 / zoom);
        this.route.fillStyle(0xffe14a, 1);
        this.route.fillCircle(current.x, current.y, 4.5 / zoom);
    }

    private drawDestination(character: CharacterState): void {
        if (!character.destinationId) {
            return;
        }
        const last = character.path[character.path.length - 1];
        const marker = this.markers.get(character.destinationId);
        const point = last ?? (character.arrived ? { x: character.x, y: character.y } : marker);
        if (!point) {
            return;
        }
        const arm = 9 / this.zoom;
        this.diamond(point.x, point.y, arm + 2 / this.zoom, 0x041820);
        this.diamond(point.x, point.y, arm, 0xff4fd8);
    }

    private stroke(points: readonly { x: number; y: number }[]): void {
        this.route.beginPath();
        this.route.moveTo(points[0].x, points[0].y);
        for (let index = 1; index < points.length; index += 1) {
            this.route.lineTo(points[index].x, points[index].y);
        }
        this.route.strokePath();
    }

    private diamond(x: number, y: number, arm: number, color: number): void {
        this.route.fillStyle(color, 1);
        this.route.fillTriangle(x, y - arm, x + arm, y, x, y + arm);
        this.route.fillTriangle(x, y - arm, x - arm, y, x, y + arm);
    }
}
