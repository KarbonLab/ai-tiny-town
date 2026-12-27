import { Input, Scene, type Types } from 'phaser';
import { hudHasKeyboardFocus } from '../hud/DomHud';
import {
    alignCameraScroll,
    cameraBounds,
    centeredScroll,
    fitZoom,
    nextCameraZoom,
    scrollToHoldPoint,
    worldPoint
} from './cameraMath';

const PAN_SPEED = 200;

/** Observer camera. Scroll and zoom affect the world only. The HUD uses a second camera. */
export class MapCamera {
    private readonly cursors: Types.Input.Keyboard.CursorKeys | undefined;
    private readonly left: Input.Keyboard.Key | undefined;
    private readonly right: Input.Keyboard.Key | undefined;
    private readonly up: Input.Keyboard.Key | undefined;
    private readonly down: Input.Keyboard.Key | undefined;
    private dragging = false;
    private dragX = 0;
    private dragY = 0;
    private remainderX = 0;
    private remainderY = 0;

    constructor(
        private readonly scene: Scene,
        private readonly mapWidth: number,
        private readonly mapHeight: number
    ) {
        const keyboard = scene.input.keyboard;
        this.cursors = keyboard?.createCursorKeys();
        this.left = keyboard?.addKey(Input.Keyboard.KeyCodes.A);
        this.right = keyboard?.addKey(Input.Keyboard.KeyCodes.D);
        this.up = keyboard?.addKey(Input.Keyboard.KeyCodes.W);
        this.down = keyboard?.addKey(Input.Keyboard.KeyCodes.S);
        keyboard?.addCapture([
            Input.Keyboard.KeyCodes.W,
            Input.Keyboard.KeyCodes.A,
            Input.Keyboard.KeyCodes.S,
            Input.Keyboard.KeyCodes.D,
            Input.Keyboard.KeyCodes.UP,
            Input.Keyboard.KeyCodes.DOWN,
            Input.Keyboard.KeyCodes.LEFT,
            Input.Keyboard.KeyCodes.RIGHT
        ]);
        this.bindPointer();
        this.reset();
    }

    update(delta: number): void {
        if (hudHasKeyboardFocus()) {
            return;
        }
        let dx = 0;
        let dy = 0;
        if (this.cursors?.left.isDown || this.left?.isDown) {
            dx -= 1;
        }
        if (this.cursors?.right.isDown || this.right?.isDown) {
            dx += 1;
        }
        if (this.cursors?.up.isDown || this.up?.isDown) {
            dy -= 1;
        }
        if (this.cursors?.down.isDown || this.down?.isDown) {
            dy += 1;
        }
        if (dx === 0 && dy === 0) {
            return;
        }
        const step = (PAN_SPEED * delta) / 1000;
        this.moveBy(dx * step, dy * step);
    }

    reset(): void {
        this.place(1, centeredScroll(this.cameraWidth(), this.cameraHeight(), 1, this.mapWidth, this.mapHeight));
    }

    fit(): void {
        const zoom = fitZoom(this.cameraWidth(), this.cameraHeight(), this.mapWidth, this.mapHeight);
        this.place(zoom, centeredScroll(this.cameraWidth(), this.cameraHeight(), zoom, this.mapWidth, this.mapHeight));
    }

    private cameraWidth(): number {
        return this.scene.cameras.main.width;
    }

    private cameraHeight(): number {
        return this.scene.cameras.main.height;
    }

    private place(zoom: number, scroll: { scrollX: number; scrollY: number }): void {
        const camera = this.scene.cameras.main;
        camera.setZoom(zoom);
        this.applyBounds();
        const aligned = alignCameraScroll(
            scroll.scrollX,
            scroll.scrollY,
            camera.width,
            camera.height,
            zoom,
            this.mapWidth,
            this.mapHeight
        );
        camera.scrollX = aligned.scrollX;
        camera.scrollY = aligned.scrollY;
        this.remainderX = 0;
        this.remainderY = 0;
    }

    /** Lets the view include the whole map when it is larger than the map, and stops at the edges when zoomed in. */
    private applyBounds(): void {
        const camera = this.scene.cameras.main;
        const bounds = cameraBounds(camera.width, camera.height, camera.zoom, this.mapWidth, this.mapHeight);
        camera.setBounds(bounds.x, bounds.y, bounds.width, bounds.height);
    }

    /** Move by world pixels, keeping the visible origin on a whole pixel. */
    private moveBy(worldX: number, worldY: number): void {
        this.remainderX += worldX;
        this.remainderY += worldY;
        const stepX = Math.trunc(this.remainderX);
        const stepY = Math.trunc(this.remainderY);
        this.remainderX -= stepX;
        this.remainderY -= stepY;
        if (stepX === 0 && stepY === 0) {
            return;
        }
        const camera = this.scene.cameras.main;
        const aligned = alignCameraScroll(
            camera.scrollX + stepX,
            camera.scrollY + stepY,
            camera.width,
            camera.height,
            camera.zoom,
            this.mapWidth,
            this.mapHeight
        );
        camera.scrollX = aligned.scrollX;
        camera.scrollY = aligned.scrollY;
    }

    private bindPointer(): void {
        const camera = this.scene.cameras.main;

        this.scene.input.on('pointerdown', (pointer: Input.Pointer) => {
            if (!pointer.middleButtonDown()) {
                return;
            }
            this.dragging = true;
            this.dragX = pointer.x;
            this.dragY = pointer.y;
            pointer.event.preventDefault();
        });

        const stop = () => {
            this.dragging = false;
        };
        this.scene.input.on('pointerup', stop);
        this.scene.input.on('pointerupoutside', stop);

        this.scene.input.on('pointermove', (pointer: Input.Pointer) => {
            if (!this.dragging || !pointer.middleButtonDown()) {
                return;
            }
            const worldX = (pointer.x - this.dragX) / camera.zoom;
            const worldY = (pointer.y - this.dragY) / camera.zoom;
            this.dragX = pointer.x;
            this.dragY = pointer.y;
            this.moveBy(-worldX, -worldY);
        });

        this.scene.input.on(
            'wheel',
            (pointer: Input.Pointer, _over: unknown, _deltaX: number, deltaY: number) => {
                pointer.event.preventDefault();
                const next = nextCameraZoom(camera.zoom, deltaY > 0 ? 'out' : 'in');
                if (next === camera.zoom) {
                    return;
                }
                const anchor = worldPoint(
                    camera.scrollX,
                    camera.scrollY,
                    camera.width,
                    camera.height,
                    camera.zoom,
                    pointer.x,
                    pointer.y
                );
                const held = scrollToHoldPoint(
                    anchor.x,
                    anchor.y,
                    pointer.x,
                    pointer.y,
                    camera.width,
                    camera.height,
                    next
                );
                this.place(next, held);
            }
        );
    }
}
