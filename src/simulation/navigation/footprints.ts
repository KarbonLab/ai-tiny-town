/**
 * Solid base of a sprite, measured from its bottom-left corner.
 * Insets come from the opaque pixels of each image, not from the full frame.
 * A null entry is decoration and does not block movement.
 */
export interface Footprint {
    insetLeft: number;
    insetRight: number;
    /** Empty pixels under the wall, plus a clear step in front of a door. */
    insetBottom: number;
    height: number;
}

export interface PlacedSprite {
    image: string;
    /** Bottom-left of the image, in pixels. */
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface PixelRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

const building = (insetLeft: number, insetRight: number, insetBottom: number): Footprint => ({
    insetLeft,
    insetRight,
    insetBottom,
    height: 16
});

export const FOOTPRINTS: Readonly<Record<string, Footprint | null>> = {
    'house_small_red.png': building(2, 2, 8),
    'house_small_blue.png': building(2, 2, 8),
    'house_small_green.png': building(2, 2, 8),
    'house_night_red.png': building(2, 2, 8),
    'inn.png': building(4, 4, 13),
    'inn_night.png': building(4, 4, 13),
    'chapel.png': building(6, 6, 13),
    'barn.png': building(4, 4, 13),
    'market_stall_bread.png': building(2, 2, 10),
    'market_stall_green.png': building(2, 2, 10),
    'blacksmith_forge_anim.png': building(2, 2, 8),
    'windmill_anim.png': { insetLeft: 22, insetRight: 23, insetBottom: 13, height: 16 },
    'fountain_anim.png': { insetLeft: 4, insetRight: 4, insetBottom: 2, height: 14 },
    'tree_oak.png': { insetLeft: 16, insetRight: 16, insetBottom: 1, height: 8 },
    'tree_oak_small.png': { insetLeft: 13, insetRight: 13, insetBottom: 1, height: 8 },
    'tree_apple.png': { insetLeft: 18, insetRight: 18, insetBottom: 1, height: 8 },
    'rock_large.png': { insetLeft: 1, insetRight: 1, insetBottom: 0, height: 12 },
    'stump.png': { insetLeft: 1, insetRight: 1, insetBottom: 1, height: 8 },
    'bush_round.png': { insetLeft: 2, insetRight: 2, insetBottom: 0, height: 8 },
    'pot_blue.png': { insetLeft: 1, insetRight: 1, insetBottom: 1, height: 6 },
    'pot_clay.png': { insetLeft: 1, insetRight: 1, insetBottom: 1, height: 6 },
    'signpost.png': { insetLeft: 7, insetRight: 6, insetBottom: 0, height: 10 },
    'fence_h.png': { insetLeft: 0, insetRight: 0, insetBottom: 4, height: 8 },
    'lamp_post.png': { insetLeft: 2, insetRight: 2, insetBottom: 1, height: 6 },
    'flag_banner.png': { insetLeft: 2, insetRight: 14, insetBottom: 2, height: 8 },
    'dwarf_anvil.png': null,
    'chimney_smoke.png': null,
    'fireflies.png': null
};

export function collisionRectFor(sprite: PlacedSprite): PixelRect | null {
    const footprint = FOOTPRINTS[sprite.image];
    if (footprint === undefined) {
        throw new Error(`No footprint definition for ${sprite.image}.`);
    }
    if (footprint === null) {
        return null;
    }
    const width = sprite.width - footprint.insetLeft - footprint.insetRight;
    if (width <= 0 || footprint.height <= 0) {
        throw new Error(`Footprint for ${sprite.image} has no area.`);
    }
    const bottom = sprite.y - footprint.insetBottom;
    return {
        x: sprite.x + footprint.insetLeft,
        y: bottom - footprint.height,
        width,
        height: footprint.height
    };
}
