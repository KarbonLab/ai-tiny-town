import fs from 'fs';

const root = new URL('../', import.meta.url);
const { collisionRectFor } = await import(new URL('./src/simulation/navigation/footprints.ts', root).href);

const tmxPath = new URL('./maps/village.tmx', root);
let xml = fs.readFileSync(tmxPath, 'utf8');

const tilesets = [...xml.matchAll(/<tileset firstgid="(\d+)" source="tilesets\/([^"]+)"/g)].map((match) => ({
    firstgid: Number(match[1]),
    file: match[2]
}));

const imageByGid = new Map();
for (const tileset of tilesets) {
    const tsx = fs.readFileSync(new URL(`./maps/tilesets/${tileset.file}`, root), 'utf8');
    const tilecount = Number(tsx.match(/tilecount="(\d+)"/)?.[1] ?? 0);
    const sheet = tsx.match(/<tileset[^>]*>\s*<image source="([^"]+)"/);
    const collection = [...tsx.matchAll(/<tile id="(\d+)">\s*<image source="([^"]+)"/g)];
    if (sheet) {
        const filename = sheet[1].split('/').pop();
        for (let localId = 0; localId < tilecount; localId += 1) {
            imageByGid.set(tileset.firstgid + localId, filename);
        }
    }
    for (const tile of collection) {
        imageByGid.set(tileset.firstgid + Number(tile[1]), tile[2].split('/').pop());
    }
}

function layerObjects(layerName) {
    const match = xml.match(new RegExp(`<objectgroup id="\\d+" name="${layerName}">([\\s\\S]*?)</objectgroup>`));
    if (!match) {
        throw new Error(`Missing layer ${layerName}`);
    }
    return [...match[1].matchAll(/<object id="(\d+)"(?: name="([^"]*)")?(?: gid="(\d+)")? x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map(
        (object) => ({
            id: Number(object[1]),
            name: object[2] ?? '',
            gid: Number(object[3]),
            x: Number(object[4]),
            y: Number(object[5]),
            width: Number(object[6]),
            height: Number(object[7])
        })
    );
}

const sprites = [...layerObjects('above_ground'), ...layerObjects('animated_objects')];
const usedNames = new Set();
const collision = [];
for (const sprite of sprites) {
    const image = imageByGid.get(sprite.gid);
    if (!image) {
        throw new Error(`Object ${sprite.id} GID ${sprite.gid} has no image.`);
    }
    const rect = collisionRectFor({
        image,
        x: sprite.x,
        y: sprite.y,
        width: sprite.width,
        height: sprite.height
    });
    if (!rect) {
        continue;
    }
    const base = sprite.name || image.replace(/\.png$/, '');
    let name = base;
    if (usedNames.has(name)) {
        name = `${base}#${sprite.id}`;
    }
    usedNames.add(name);
    collision.push({ ...rect, name, sourceId: sprite.id, image });
}

const markers = [
    ['home_farmer', 'residential', 'Farmer home', 42, 296],
    ['home_villager', 'residential', 'Blue house', 106, 296],
    ['home_blacksmith', 'residential', 'Blacksmith home', 186, 376],
    ['home_merchant', 'residential', 'Merchant home', 250, 376],
    ['farm', 'workplace', 'Farm', 48, 136],
    ['barn', 'workplace', 'Barn', 603, 432],
    ['market', 'workplace', 'Market', 872, 296],
    ['smithy', 'workplace', 'Smithy', 896, 416],
    ['windmill', 'workplace', 'Windmill', 171, 128],
    ['woodland', 'workplace', 'Woodland', 736, 168],
    ['town_square', 'social', 'Town square', 411, 336],
    ['fountain', 'social', 'Fountain', 368, 312],
    ['inn', 'social', 'Inn', 591, 300],
    ['chapel', 'social', 'Chapel', 612, 160],
    ['pond', 'social', 'Pond', 200, 488],
    ['spawn_farmer', 'spawn', 'Farmer spawn', 42, 304],
    ['spawn_merchant', 'spawn', 'Merchant spawn', 266, 376],
    ['spawn_blacksmith', 'spawn', 'Blacksmith spawn', 202, 376]
];

let nextId = Math.max(...sprites.map((sprite) => sprite.id)) + 1;
const collisionXml = collision
    .map((rect) => {
        const id = nextId;
        nextId += 1;
        return `  <object id="${id}" name="${rect.name}" x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}"/>`;
    })
    .join('\n');
const markerXml = markers
    .map(([locationId, category, displayName, x, y]) => {
        const id = nextId;
        nextId += 1;
        return `  <object id="${id}" name="${locationId}" type="${category}" x="${x}" y="${y}">
   <properties>
    <property name="locationId" value="${locationId}"/>
    <property name="category" value="${category}"/>
    <property name="displayName" value="${displayName}"/>
   </properties>
   <point/>
  </object>`;
    })
    .join('\n');

xml = xml.replace(
    / <objectgroup id="4" name="collision">[\s\S]*?<\/objectgroup>\r?\n <objectgroup id="5" name="markers">[\s\S]*?<\/objectgroup>/,
    ` <objectgroup id="4" name="collision">\n${collisionXml}\n </objectgroup>\n <objectgroup id="5" name="markers">\n${markerXml}\n </objectgroup>`
);
xml = xml.replace(/nextobjectid="\d+"/, `nextobjectid="${nextId}"`);
fs.writeFileSync(tmxPath, xml);

const counts = new Map();
for (const rect of collision) {
    counts.set(rect.image, (counts.get(rect.image) ?? 0) + 1);
}
console.log(`collision ${collision.length}`);
for (const [image, count] of [...counts.entries()].sort()) {
    console.log(`  ${count} ${image}`);
}
console.log(`markers ${markers.length}`);
console.log(`nextobjectid ${nextId}`);
