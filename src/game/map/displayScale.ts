/** Logical viewport. 16:9. The 960×544 village covers it at camera zoom 1×. */
export const LOGICAL_WIDTH = 960;
export const LOGICAL_HEIGHT = 540;

export interface CanvasCssBox {
    width: number;
    height: number;
    marginLeft: number;
    marginTop: number;
    /** CSS pixels per logical pixel. An integer when the window can hold the logical view. */
    scale: number;
}

/**
 * Size the canvas in whole CSS pixels.
 * Uses the largest integer multiple of the logical view that fits. Below 1×, uses the
 * largest 16:9 rectangle that fits, still in whole CSS pixels.
 */
export function canvasCssBox(
    parentWidth: number,
    parentHeight: number,
    gameWidth: number = LOGICAL_WIDTH,
    gameHeight: number = LOGICAL_HEIGHT
): CanvasCssBox {
    if (parentWidth <= 0 || parentHeight <= 0 || gameWidth <= 0 || gameHeight <= 0) {
        return { width: gameWidth, height: gameHeight, marginLeft: 0, marginTop: 0, scale: 1 };
    }

    const fit = Math.min(parentWidth / gameWidth, parentHeight / gameHeight);
    if (fit >= 1) {
        const scale = Math.floor(fit);
        const width = gameWidth * scale;
        const height = gameHeight * scale;
        return {
            width,
            height,
            marginLeft: Math.floor((parentWidth - width) / 2),
            marginTop: Math.floor((parentHeight - height) / 2),
            scale
        };
    }

    let width = Math.max(1, Math.floor(gameWidth * fit));
    let height = Math.max(1, Math.round((width * gameHeight) / gameWidth));
    if (height > parentHeight) {
        height = Math.max(1, Math.floor(parentHeight));
        width = Math.max(1, Math.round((height * gameWidth) / gameHeight));
    }
    if (width > parentWidth) {
        width = Math.max(1, Math.floor(parentWidth));
        height = Math.max(1, Math.round((width * gameHeight) / gameWidth));
    }

    return {
        width,
        height,
        marginLeft: Math.floor((parentWidth - width) / 2),
        marginTop: Math.floor((parentHeight - height) / 2),
        scale: width / gameWidth
    };
}
