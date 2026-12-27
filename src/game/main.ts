import { AUTO, Game, Scale, Types } from 'phaser';
import { applyCanvasDisplaySize } from './map/applyDisplayScale';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH } from './map/displayScale';
import { TownScene } from './scenes/TownScene';

const config: Types.Core.GameConfig = {
    type: AUTO,
    width: LOGICAL_WIDTH,
    height: LOGICAL_HEIGHT,
    backgroundColor: '#000000',
    pixelArt: true,
    antialias: false,
    roundPixels: true,
    scale: {
        // Phaser FIT would size the canvas to a fractional CSS box and smear pixel art.
        // Scale.NONE keeps a 960×540 buffer; applyCanvasDisplaySize sets the CSS size.
        mode: Scale.NONE,
        autoCenter: Scale.NO_CENTER,
        zoom: 1
    },
    scene: [TownScene]
};

/**
 * Starts Phaser at the logical 960×540 buffer. CSS display size is applied
 * separately so the bitmap stays one pixel per logical pixel.
 *
 * @param parent DOM id of the canvas host.
 */
const StartGame = (parent: string) => {
    const game = new Game({ ...config, parent });
    const apply = () => applyCanvasDisplaySize(game.scale);
    game.scale.on(Scale.Events.RESIZE, apply);
    game.events.once('ready', apply);
    const host = document.getElementById(parent);
    if (host && typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(() => apply());
        observer.observe(host);
    }
    window.addEventListener('resize', apply);
    return game;
};

export default StartGame;
