import { GameObjects, Scene } from 'phaser';

export const UI_CAMERA_NAME = 'ui';

/**
 * A second camera that never zooms or scrolls.
 * scrollFactor does not cancel world-camera zoom, so HUD-like objects cannot stay on the main camera.
 */
export function addUiCamera(scene: Scene): void {
    scene.cameras.add(0, 0, scene.scale.width, scene.scale.height, false, UI_CAMERA_NAME);
    syncUiCamera(scene);
}

/** Keep the HUD camera covering the logical viewport at 1×. World zoom must not resize it. */
export function syncUiCamera(scene: Scene): void {
    const camera = scene.cameras.getCamera(UI_CAMERA_NAME);
    if (!camera) {
        return;
    }
    camera.setZoom(1);
    camera.setScroll(0, 0);
    camera.setPosition(0, 0);
    if (camera.width !== scene.scale.width || camera.height !== scene.scale.height) {
        camera.setSize(scene.scale.width, scene.scale.height);
    }
}

/** HUD-like objects stay on the UI camera so world zoom does not resize them. */
export function keepOnUi<T extends GameObjects.GameObject>(scene: Scene, object: T): T {
    scene.cameras.main.ignore(object);
    return object;
}

/** World objects are ignored by the UI camera so they pan and zoom with the map. */
export function keepInWorld<T extends GameObjects.GameObject>(scene: Scene, object: T): T {
    scene.cameras.getCamera(UI_CAMERA_NAME)?.ignore(object);
    return object;
}
