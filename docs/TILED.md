# Village map workflow

The editable village is a Tiled map. Phaser renders the exported JSON: `ground` and `water` as tile layers, `above_ground` and `animated_objects` as sprites. This document covers the artwork, how to edit the map, and how to preview it.

## Artwork

**Art by TheTogi.** The artwork used by the game lives in
`public/assets/village/`. Most map images and the resident idle and walk strips use Starter Village
2.0.1. The talk, work and expression strips and the smithy anvil use Starter Village 4.1.
Map images are referenced relative to the tileset or exported JSON.
Character strips are loaded separately using `characters/metadata.json`. Vite serves `public/` as the site root and copies
it into `dist/` when building.

TheTogi's project-specific permission covers the artwork used by AI Tiny
Town. See the [artwork and third-party notices](ASSETS.md) before changing
the shipped asset set.

## Editing the map

Open `maps/AI-Tiny-Town.tiled-project` in [Tiled](https://www.mapeditor.org/) 1.10 or newer, then open `maps/village.tmx`. The project indexes `maps/` and `public/assets/village/`. This workspace was checked with Tiled 1.12.2. The map is orthogonal, finite, 60Ã—34 tiles of 16Ã—16 pixels (960Ã—544 pixels). Tiled writes `AI-Tiny-Town.tiled-session` beside the project; that file is gitignored because it records the local window layout.

Tilesets, in `maps/tilesets/`, reference the artwork with paths relative to that folder:

| Tileset | Kind | Images |
|---------|------|--------|
| `ground.tsx` | 16Ã—16 sheet, 96 tiles | 1 |
| `water.tsx` | 16Ã—16 sheet, 64 tiles, 16 animated | 1 |
| `buildings.tsx` | Collection of images, bottom-left | 10 |
| `nature.tsx` | Collection of images, bottom-left | 6 |
| `props.tsx` | Collection of images, bottom-left | 4 |
| `fences.tsx` | Collection of images, bottom-left | 1 |
| `anim_fountain.tsx`, `anim_windmill.tsx`, `anim_forge.tsx` | Horizontal strip, one looping tile | 1 each |
| `anim_chimney_smoke.tsx`, `anim_lamp_post.tsx` | Horizontal strip, one looping tile | 1 each |
| `anim_flag_banner.tsx`, `anim_fireflies.tsx` | Horizontal strip, one looping tile | 1 each |

Each animation tileset uses the frame size from the pack metadata. Frame duration is `1000 / fps`, rounded to the nearest millisecond (125 ms at 8 fps, 100 ms at 10 fps, 167 ms at 6 fps). Only the first tile is animated; place that tile. Tiled loops these, and Phaser plays that loop. Character clips are not Tiled tilesets. The game loads those strips separately and draws the residents from simulation snapshots.

Tile objects use bottom-left alignment. Phaser places them with a bottom-centre origin, so the picture stays where Tiled put it. Static objects and animated objects sort by that same bottom edge. When two bottoms match, the higher object id draws in front. An optional numeric property `depthOffset` on an object changes the sort without moving it. A negative value draws the object behind neighbours with the same feet. Rotated, flipped, or scaled tile objects are rejected instead of being drawn wrong.

Layers:

| Layer | Type | Use |
|-------|------|-----|
| `ground` | Tile | Grass, dirt, paths, and farmland. |
| `water` | Tile | Animated water and shores. Any non-zero cell is non-walkable. The village pond is painted here. |
| `above_ground` | Object | Buildings, trees, props, and fences, placed as tile objects. |
| `animated_objects` | Object | Looping props such as the fountain, windmill, flag, smoke, and fireflies. |
| `collision` | Object | Rectangles in top-left coordinates. `scripts/generate-navigation.mjs` fills this from the footprint catalog. Building rectangles cover the ground floor and leave the south door step open. Tree rectangles cover the trunk. Smoke, fireflies, and the non-blocking smithy anvil are omitted. |
| `markers` | Object | Named points for homes, workplaces, social spots, and NPC spawns. |

Place buildings, trees, props, and fences on `above_ground` with the Insert Tile tool. Place fountains, windmills, and the other strips on `animated_objects`. Their origin is the bottom-left of the image, so the base sits on the tile you click. Do not scale objects.

`ground` and `water` accept the 16Ã—16 ground and water sheets. Stamping a building, tree, prop, fence, or animation strip onto those layers stores one GID in a cell and does not place the sprite. `npm run map:export` rejects that map, and the game shows the same message instead of a blank view. The message names the layer, tile coordinate, GID, image, and the object layer that should receive it.

Save the `.tmx` when you finish an editing session. The `.tsx` files only need to change if images are added or removed.

## Export

Phaser 4 reads Tiled **JSON** with tilesets embedded. It rejects external `.tsx` references and skips compressed layers. Export after every map edit that should reach the game.

**Command line** (from the repository root):

```text
npm run map:export
```

That runs Tiled 1.12 with `--new-instance --embed-tilesets --export-map json`, writing `public/assets/maps/village.json`, then checks the export with the same rules the game uses. A collection image on `ground` or `water` fails the command and prints the correction. The command uses the standard Windows Tiled installation or `tiled` on your PATH. Set the `TILED` environment variable to use a different executable. `--new-instance` avoids handing the job to a Tiled window that is already open. The command exits on its own.

**From the Tiled window:** File â†’ Export As, choose JSON, and turn on **Embed tilesets**. Save to `public/assets/maps/village.json`. Leave layer data uncompressed.

The export used by this project has:

- No external `source` tilesets.
- Tile layers stored as number arrays, not base64 or zlib.
- Image paths relative to the JSON file, such as `../village/tilesets/ground_tileset.png`.
- Tile objects on `above_ground`, with name, gid, and size.
- Water animations: 16 tiles, four frames of 200 ms each.

Tiled embeds the pruned image collections. Collection tile IDs can be sparse because the editor preserves IDs when images are removed. The game resolves each collection object by its explicit local ID.

## Preview

From the repository root, with the dev server running (`npm run dev`):

1. Edit `maps/village.tmx` in Tiled. Paint terrain on `ground` or `water`. Place buildings, trees, props, and fences as tile objects on `above_ground`. Place a fountain, windmill, forge, or another shipped strip on `animated_objects`.
2. Run `npm run map:export`.
3. Reload the browser.

A newly placed object from those tilesets appears without a TypeScript change. The game reads image paths from the export.

The logical view is 960Ã—540. At 1Ã— the 960Ã—544 map covers that canvas; two pixels are cropped at the top and two at the bottom. The mouse wheel steps the world camera through 1Ã—, 2Ã—, 3Ã— and 4Ã—. Fit zooms out just enough to show the full height. The clock and buttons stay on screen when the view moves or zooms.

| Action | Button | Key |
|--------|--------|-----|
| Pan | | Arrow keys or `W` `A` `S` `D` |
| Pan | Middle-mouse drag | |
| Zoom 1Ã— / 2Ã— / 3Ã— / 4Ã— toward the pointer | | Mouse wheel |
| Reset to 1Ã—, centred | `Reset cam` | `Home` |
| Fit the whole map | `Fit map` | `F` |
| Tile grid | `Grid` | `G` |
| Collision rectangles | `Collision` | `H` |
| Location markers | `Markers` | `M` |
| Selected path and blocked cells | `Path` | `P` |
| Demonstration routes | `Demo` | |

The grid, collision rectangles, markers, and path overlay are hidden until toggled. The overlays are drawings. Marker labels show the location id at 13 logical pixels, in light yellow on a dark chip, and stay that size at every camera zoom. A circle marks the point: blue for residential, orange for workplace, purple for social, and green for spawn. Pathfinding in `src/simulation/navigation/` reads the same rectangles, the water layer, and the marker points. The path overlay draws the selected resident's route on top and does not take clicks.

## Location markers

Each point on `markers` has a unique `name`, a `type`, and three text properties:

| Property | Meaning |
|----------|---------|
| `locationId` | Stable id, the same as the object name. Examples: `home_farmer`, `smithy`, `spawn_merchant`. |
| `category` | `residential`, `workplace`, `social`, or `spawn`. This is also the object type. |
| `displayName` | Short label for people reading the map. |

Place the point on open ground beside the entrance or destination, not inside a collision rectangle. Building roles in the current layout are provisional: the western red house is the farmer, the blue house beside it is an extra home, the southern red house is the blacksmith, and the southern green house is the merchant. The day inn is the inn. The night-coloured inn has collision and no destination yet. `scripts/generate-navigation.mjs` rewrites collision and markers from the footprint catalog and this location list. Review the result in Tiled before relying on it.
