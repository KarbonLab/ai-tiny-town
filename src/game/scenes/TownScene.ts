import { Scene } from 'phaser';
import { HttpGreetingProvider, readDecisionHealth, type DecisionHealth, type DecisionHealthStatus } from '../../agent/HttpGreetingProvider';
import { SimulatedGreetingProvider } from '../../agent/SimulatedGreetingProvider';
import { DEFAULT_EMOTIONAL_STATE } from '../../shared/emotions';
import { formatJournal, type JournalNames } from '../journal/formatJournal';
import { formatTime } from '../../simulation/SimulationClock';
import { VillageSession } from '../VillageSession';
import { IndexedDbSaveSlot } from '../persistence/IndexedDbSaveSlot';
import { PersistenceControls, type RestorePresentation } from '../persistence/PersistenceControls';
import { CharacterView, createCharacterAnimations, queueCharacterSheets } from '../characters/CharacterView';
import {
    CHARACTER_METADATA_KEY, CHARACTER_METADATA_URL, EXPRESSION_CHARACTER_CLIPS, TALK_CHARACTER_CLIPS,
    characterClips, type CharacterClip
} from '../characters/characterClips';
import { WORK_ANIMATIONS } from '../characters/workAnimations';
import { DomHud, isHudKeyboardTarget } from '../hud/DomHud';
import { MapCamera } from '../map/MapCamera';
import { MapDebug } from '../map/MapDebug';
import { PathOverlay } from '../map/PathOverlay';
import { parseVillageMap, VILLAGE_MAP_KEY, VILLAGE_MAP_URL, type ParsedVillageMap } from '../map/parseTiledMap';
import { addUiCamera, syncUiCamera } from '../map/uiCamera';
import { buildVillageMap, loadVillageTextures } from '../map/VillageMap';
import { walkMapFromVillage } from '../map/villageWalk';

const BASE_TICKS_PER_SECOND = 10;
const SPEEDS = [1, 2, 5, 10] as const;
type Speed = (typeof SPEEDS)[number];

/**
 * The only gameplay scene. It advances the village session and draws snapshots.
 * Phaser's frame loop is presentation only:
 * the simulation clock does not follow wall time, and sprite positions are
 * never written back into `World`.
 *
 * Map JSON is parsed in `create()`. Textures finish later, so village and
 * character sprites are created only after that load. A parse or texture
 * failure draws an error panel instead of leaving the canvas blank.
 *
 * Conversation proposals are submitted only at the session's tick boundaries.
 * A provider callback may buffer a reply; it must not call the world.
 */
export class TownScene extends Scene {
    private village?: VillageSession;
    private speed: Speed = 1;
    private hud?: DomHud;
    private persistence?: PersistenceControls;
    private journalNames?: JournalNames;
    private journalSequence = -1;
    private readonly simulatedProvider = new SimulatedGreetingProvider();
    private readonly httpProvider = new HttpGreetingProvider();
    private ollamaStatus: DecisionHealthStatus = 'checking';
    private nextHealthAt = 0;
    private healthInFlight = false;
    private healthAbort?: AbortController;
    private activitiesVisible = false;
    private notice = '';

    private map: ParsedVillageMap;
    private cameraControl: MapCamera;
    private debug: MapDebug;
    private paths?: PathOverlay;
    private pendingWalk?: ReturnType<typeof walkMapFromVillage>;
    private characters?: CharacterView;
    private characterClips: CharacterClip[] = [];

    constructor() {
        super('TownScene');
    }

    private get world() { return this.village?.world; }
    private get decisions() { return this.village?.decisions; }
    private get running() { return this.village?.running ?? true; }

    /** Storage and controls can use this scene boundary once the village is ready. */
    exportCheckpoint() {
        if (!this.village) {
            throw new Error('The village is not ready.');
        }
        return this.village.exportCheckpoint();
    }

    restoreCheckpoint(input: unknown): RestorePresentation {
        if (!this.village || !this.hud || !this.characters) {
            throw new Error('The village is not ready.');
        }
        const previous = this.village.world;
        try {
            this.village.restoreCheckpoint(input);
            this.journalSequence = -1;
            this.notice = 'Restored village.';
            this.hud.resetEmotionalEditor();
            this.characters.clearSpeech();
            this.characters.clearSelection();
            this.refreshHud(true);
            this.paths?.redraw(this.village.world.snapshot(), this.characters);
            return 'restored';
        } catch (error) {
            if (this.village.world === previous) {
                throw error;
            }
            console.error('Unable to refresh the restored village presentation.', error);
            return 'presentation-failed';
        }
    }

    private mapLoadFailure: string | undefined;

    preload() {
        this.load.json(VILLAGE_MAP_KEY, VILLAGE_MAP_URL);
        this.load.json(CHARACTER_METADATA_KEY, CHARACTER_METADATA_URL);
        this.load.on('loaderror', (file: { key: string; src?: string }) => {
            if (file.key === VILLAGE_MAP_KEY) {
                this.mapLoadFailure = `Could not load ${VILLAGE_MAP_URL} (${file.src || file.key}).`;
            } else if (file.key === CHARACTER_METADATA_KEY) {
                this.mapLoadFailure = `Could not load ${CHARACTER_METADATA_URL} (${file.src || file.key}).`;
            }
        });
    }

    create() {
        this.releaseHud();
        this.speed = 1;
        this.journalSequence = -1;
        this.notice = '';
        this.activitiesVisible = false;
        this.healthInFlight = false;
        this.nextHealthAt = 0;
        this.setDecisionHealth({ status: 'checking' });
        this.events.once('shutdown', () => this.releaseHud());

        let mapJson: unknown;
        try {
            if (this.mapLoadFailure) {
                throw new Error(this.mapLoadFailure);
            }
            mapJson = this.cache.json.get(VILLAGE_MAP_KEY);
            if (!mapJson) {
                throw new Error(`Map JSON failed to load from ${VILLAGE_MAP_URL}.`);
            }
            this.map = parseVillageMap(mapJson, VILLAGE_MAP_URL);
            const metadata = this.cache.json.get(CHARACTER_METADATA_KEY);
            if (!metadata) {
                throw new Error(`Character metadata failed to load from ${CHARACTER_METADATA_URL}.`);
            }
            const walk = walkMapFromVillage(mapJson, this.map);
            this.village = new VillageSession({
                markers: this.map.markers.map((marker) => ({
                    locationId: marker.locationId,
                    x: marker.x,
                    y: marker.y,
                    category: marker.category
                })),
                walk,
                collision: this.map.collision
            });
            this.pendingWalk = walk;
            const artworks = [...new Set(this.village.world.snapshot().characters.map((character) => character.artwork))];
            const optionalClips = [...TALK_CHARACTER_CLIPS, ...WORK_ANIMATIONS, ...EXPRESSION_CHARACTER_CLIPS];
            this.characterClips = characterClips(metadata, artworks,
                optionalClips.filter((clip) => artworks.includes(clip.artwork)));
        } catch (error) {
            this.presentMapError(error);
            return;
        }

        addUiCamera(this);
        if (this.pendingWalk) {
            this.paths = new PathOverlay(
                this,
                this.pendingWalk,
                new Map(this.map.markers.map((marker) => [marker.locationId, { x: marker.x, y: marker.y }]))
            );
        }
        this.debug = new MapDebug(this, this.map);
        this.cameraControl = new MapCamera(this, this.map.mapWidth, this.map.mapHeight);
        this.characters = new CharacterView(
            this,
            new Map(this.map.markers.map((marker) => [marker.locationId, marker.displayName])),
            this.map.markers
                .filter((marker) => marker.category !== 'spawn')
                .map((marker) => ({ id: marker.locationId, name: marker.displayName }))
                .sort((left, right) => left.id.localeCompare(right.id)),
            {
                goTo: (characterId, locationId) => this.command(() => this.world?.goTo(characterId, locationId)),
                stop: (characterId) => this.command(() => this.world?.stop(characterId))
            },
            this.map.markers.map((marker) => ({ id: marker.locationId, x: marker.x, y: marker.y }))
        );
        this.characters.setEmotionalLookup((id) => this.world?.emotionalState(id) ?? DEFAULT_EMOTIONAL_STATE);
        this.characters.setSelectionListener(() => this.refreshHud());
        this.characters.setNoticeListener((message) => {
            this.notice = message;
            this.refreshHud();
        });
        this.createHud();
        this.persistence = new PersistenceControls(
            new IndexedDbSaveSlot(), this, (message) => window.confirm(message),
            (view) => this.hud?.setPersistence(view)
        );
        void this.persistence.initialize();
        this.bindKeys();
        this.refreshHud();
        this.refreshOllamaHealth(true);

        // Map JSON is parsed in create(), but textures finish later. Sprites are created only after that load.
        queueCharacterSheets(this, this.characterClips);
        loadVillageTextures(this, this.map, () => {
            try {
                buildVillageMap(this, mapJson, this.map);
                const availableClips = createCharacterAnimations(this, this.characterClips);
                if (this.world) {
                    this.characters?.createSprites(this.world.snapshot(), availableClips, this.running);
                }
            } catch (error) {
                this.presentMapError(error);
            }
        }, (error) => this.presentMapError(error));
    }

    private presentMapError(error: unknown): void {
        const message = error instanceof Error ? error.message : String(error);
        console.error(error);
        const host = document.getElementById('game-container');
        if (!host) {
            return;
        }
        host.querySelector('#map-error')?.remove();
        const panel = document.createElement('div');
        panel.id = 'map-error';
        const title = document.createElement('h1');
        title.textContent = 'Map could not be loaded';
        const body = document.createElement('pre');
        body.textContent = message;
        panel.append(title, body);
        host.append(panel);
    }

    update(_time: number, delta: number) {
        syncUiCamera(this);
        this.cameraControl?.update(delta);
        const zoom = this.cameras.main.zoom;
        this.debug?.syncZoom(zoom);
        this.paths?.syncZoom(zoom);

        if (!this.hud || !this.village) {
            return;
        }
        this.refreshOllamaHealth();

        // One tick is 100 ms at 1x. Several ticks may run in one frame at higher speeds.
        const msPerTick = 1000 / (BASE_TICKS_PER_SECOND * this.speed);
        const sequence = this.village.world.eventSequence();
        const ticks = this.village.frame(delta, msPerTick);
        if (ticks > 0 || this.village.world.eventSequence() !== sequence) {
            this.refreshHud();
        } else {
            this.paintDecisions();
        }

        // Blend between the previous and current simulation positions. The sprite is never written back.
        this.characters?.present(this.running ? this.village.interpolation(msPerTick) : 1);
        if (this.paths?.visible) {
            this.paths.redraw(this.village.world.snapshot(), this.characters);
        }
    }

    private command(action: () => { ok: boolean; message: string } | undefined): { ok: boolean; message: string } {
        const result = action() ?? { ok: false, message: 'The world is not ready.' };
        this.refreshHud();
        return result;
    }

    private togglePlay() {
        this.village?.togglePlay();
        this.refreshHud();
    }

    private stepOnce() {
        if (this.village?.stepOnce()) {
            this.refreshHud();
        }
    }

    private setSpeed(speed: Speed) {
        this.speed = speed;
        this.refreshHud();
    }

    private resetWorld() {
        try {
            this.village?.reset();
        } catch (error) {
            this.notice = error instanceof Error ? error.message : String(error);
            this.refreshHud();
            return;
        }
        this.notice = 'Manual.';
        this.hud?.resetEmotionalEditor();
        this.characters?.clearSpeech();
        this.refreshHud(true);
    }

    private createHud() {
        const residents = new Map(this.world?.snapshot().characters.map((character) => [character.id, character.name]) ?? []);
        const places = new Map(this.map.markers.map((marker) => [marker.locationId, marker.displayName]));
        this.journalNames = {
            resident: (id) => residents.get(id) ?? id,
            place: (id) => places.get(id) ?? id
        };
        this.hud = new DomHud({
            play: () => this.togglePlay(),
            step: () => this.stepOnce(),
            setSpeed: (speed) => {
                if ((SPEEDS as readonly number[]).includes(speed)) {
                    this.setSpeed(speed as Speed);
                }
            },
            reset: () => this.resetWorld(),
            saveVillage: () => { void this.persistence?.save(); },
            loadVillage: () => { void this.persistence?.load(); },
            deleteSave: () => { void this.persistence?.remove(); },
            resetCamera: () => this.cameraControl.reset(),
            fitMap: () => this.cameraControl.fit(),
            toggleGrid: () => {
                this.debug.toggleGrid();
                this.refreshHud();
            },
            toggleCollision: () => {
                this.debug.toggleCollision();
                this.refreshHud();
            },
            toggleMarkers: () => {
                this.debug.toggleMarkers();
                this.refreshHud();
            },
            togglePath: () => {
                this.paths?.toggle();
                this.refreshHud();
            },
            toggleDemo: () => this.toggleDemo(),
            toggleSchedule: () => this.toggleSchedule(),
            toggleActivities: () => this.toggleActivities(),
            useRules: () => {
                this.decisions?.useRules();
                this.refreshHud();
            },
            useSimulated: () => {
                this.decisions?.useProvider(this.simulatedProvider);
                this.refreshHud();
            },
            useOllama: () => {
                this.refreshOllamaHealth(true);
                this.decisions?.useProvider(this.httpProvider);
                this.refreshHud();
            },
            cycleDestination: () => this.characters?.cycleDestination(),
            go: () => this.characters?.go(),
            stop: () => this.characters?.stop(),
            applyEmotionalState: (residentId, edit) => {
                const result = this.command(() => this.world?.setEmotionalState(residentId, edit));
                this.notice = result.message;
                this.refreshHud();
                return result.ok;
            },
            resetEmotionalState: (residentId) => {
                const result = this.command(() => this.world?.resetEmotionalState(residentId));
                this.notice = result.message;
                this.refreshHud();
                return result.ok;
            }
        });
    }

    /** Asks the local decision server whether Ollama can be reached. A failure leaves Rules mode usable. */
    private refreshOllamaHealth(force = false): void {
        const now = performance.now();
        if (this.healthInFlight || (!force && now < this.nextHealthAt)) {
            return;
        }
        this.nextHealthAt = now + 5000;
        this.healthInFlight = true;
        const controller = new AbortController();
        this.healthAbort = controller;
        const timer = window.setTimeout(() => controller.abort(), 1500);
        const apply = (health: DecisionHealth) => {
            if (this.healthAbort === controller) {
                this.setDecisionHealth(health);
            }
        };
        void fetch('/api/health', { cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) {
                    apply({ status: 'unreachable' });
                    return;
                }
                const body: unknown = await response.json().catch(() => null);
                apply(readDecisionHealth(body));
            })
            .catch(() => {
                apply({ status: 'unreachable' });
            })
            .finally(() => {
                window.clearTimeout(timer);
                if (this.healthAbort === controller) {
                    this.healthAbort = undefined;
                    this.healthInFlight = false;
                    this.paintDecisions();
                }
            });
    }

    private setDecisionHealth(health: DecisionHealth): void {
        this.ollamaStatus = health.status;
        this.httpProvider.noteHealth(health);
    }

    private releaseHud(): void {
        this.persistence?.dispose();
        this.persistence = undefined;
        this.village?.dispose();
        this.village = undefined;
        this.healthAbort?.abort();
        this.healthAbort = undefined;
        this.healthInFlight = false;
        this.hud?.destroy();
        this.hud = undefined;
    }

    private syncJournal(): void {
        if (!this.hud || !this.world || !this.journalNames) {
            return;
        }
        const sequence = this.world.eventSequence();
        if (sequence === this.journalSequence) {
            return;
        }
        this.journalSequence = sequence;
        this.hud.setJournal(formatJournal(this.world.events(), this.journalNames));
    }

    private toggleActivities(): void {
        this.activitiesVisible = !this.activitiesVisible;
        this.characters?.setActivitiesVisible(this.activitiesVisible);
        this.refreshHud();
    }

    private toggleDemo(): void {
        if (!this.world) {
            return;
        }
        const result = this.world.setDemo(!this.world.snapshot().demo);
        this.notice = result.message;
        this.refreshHud();
    }

    private toggleSchedule(): void {
        if (!this.world) {
            return;
        }
        const result = this.world.setSchedule(this.world.snapshot().mode !== 'schedule');
        this.notice = result.message;
        this.refreshHud();
    }

    private bindKeys() {
        const keyboard = this.input.keyboard;
        if (!keyboard) {
            return;
        }

        keyboard.removeCapture('SPACE');
        keyboard.addCapture(['F', 'G', 'H', 'M', 'P', 'HOME', 'ESC']);
        keyboard.on('keydown-ESC', (event: KeyboardEvent) => {
            if (isHudKeyboardTarget(event.target)) {
                return;
            }
            this.characters?.clearSelection();
        });
        keyboard.on('keydown-SPACE', (event: KeyboardEvent) => {
            if (isHudKeyboardTarget(event.target)) {
                return;
            }
            event.preventDefault();
            this.togglePlay();
        });
        keyboard.on('keydown-N', (event: KeyboardEvent) => {
            if (!isHudKeyboardTarget(event.target)) {
                this.stepOnce();
            }
        });
        keyboard.on('keydown-R', (event: KeyboardEvent) => {
            if (!isHudKeyboardTarget(event.target)) {
                this.resetWorld();
            }
        });
        keyboard.on('keydown-HOME', (event: KeyboardEvent) => {
            if (!isHudKeyboardTarget(event.target)) {
                this.cameraControl.reset();
            }
        });
        keyboard.on('keydown-F', (event: KeyboardEvent) => {
            if (!isHudKeyboardTarget(event.target)) {
                this.cameraControl.fit();
            }
        });
        keyboard.on('keydown-G', (event: KeyboardEvent) => {
            if (isHudKeyboardTarget(event.target)) {
                return;
            }
            this.debug.toggleGrid();
            this.refreshHud();
        });
        keyboard.on('keydown-H', (event: KeyboardEvent) => {
            if (isHudKeyboardTarget(event.target)) {
                return;
            }
            this.debug.toggleCollision();
            this.refreshHud();
        });
        keyboard.on('keydown-M', (event: KeyboardEvent) => {
            if (isHudKeyboardTarget(event.target)) {
                return;
            }
            this.debug.toggleMarkers();
            this.refreshHud();
        });
        keyboard.on('keydown-P', (event: KeyboardEvent) => {
            if (isHudKeyboardTarget(event.target)) {
                return;
            }
            this.paths?.toggle();
            this.refreshHud();
        });
        (['ONE', 'TWO', 'THREE', 'FOUR'] as const).forEach((key, index) => {
            keyboard.on(`keydown-${key}`, (event: KeyboardEvent) => {
                if (!isHudKeyboardTarget(event.target)) {
                    this.setSpeed(SPEEDS[index]);
                }
            });
        });
    }

    private refreshHud(resetPresentation = false) {
        if (!this.world || !this.hud) {
            return;
        }
        const snapshot = this.world.snapshot();
        const conversations = this.world.conversations();
        this.characters?.setAwareness(
            this.world.encounters(),
            (id) => this.world?.nearbyResidentIds(id) ?? [],
            conversations
        );
        this.characters?.syncSpeech(conversations);
        this.characters?.sync(snapshot, this.running, resetPresentation);

        this.hud.setClock({
            day: snapshot.day,
            time: formatTime(snapshot),
            tick: snapshot.tick,
            running: this.running,
            speed: this.speed,
            mode: snapshot.mode
        });
        this.hud.setNotice(this.notice);
        this.hud.setFlags({
            grid: this.debug.gridVisible,
            collision: this.debug.collisionVisible,
            markers: this.debug.markersVisible,
            path: this.paths?.visible === true,
            demo: snapshot.demo,
            schedule: snapshot.mode === 'schedule',
            activities: this.activitiesVisible
        });
        const world = this.world;
        this.hud.setInspector({
            inspection: this.characters?.currentInspection(
                (from, to) => world.relationshipScore(from, to),
                id => world.recentMemories(id)
            ) ?? null,
            destinationLabel: this.characters?.destinationLabel() ?? 'To: —',
            commandsEnabled: snapshot.mode === 'manual' && this.characters?.selection !== null
        });
        this.syncJournal();
        this.paintDecisions();
    }

    private paintDecisions(): void {
        if (!this.decisions || !this.hud) {
            return;
        }
        this.hud.setProvider(this.decisions.diagnostics(), this.ollamaStatus);
    }
}
