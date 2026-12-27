import type { Scale } from 'phaser';
import { canvasCssBox } from './displayScale';

/**
 * Apply the CSS size for the logical canvas.
 * Width and height are set directly. A CSS transform would place the canvas on a fractional
 * pixel and blur the nearest-neighbour art. Device pixel ratio is not baked into the bitmap:
 * the canvas buffer stays at the logical resolution, and the browser maps CSS pixels onward.
 */
export function applyCanvasDisplaySize(scale: Scale.ScaleManager): void {
    scale.getParentBounds();
    const box = canvasCssBox(
        scale.parentSize.width,
        scale.parentSize.height,
        scale.gameSize.width,
        scale.gameSize.height
    );
    const style = scale.canvas.style;
    style.width = `${box.width}px`;
    style.height = `${box.height}px`;
    style.marginLeft = `${box.marginLeft}px`;
    style.marginTop = `${box.marginTop}px`;
    style.transform = 'none';

    scale.updateBounds();
    const bounds = scale.canvasBounds;
    if (bounds.width > 0 && bounds.height > 0) {
        scale.displayScale.set(scale.gameSize.width / bounds.width, scale.gameSize.height / bounds.height);
    }
}
