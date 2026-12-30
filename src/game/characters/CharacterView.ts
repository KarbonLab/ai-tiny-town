import { GameObjects, Input, Scene } from 'phaser';
import { DEFAULT_EMOTIONAL_STATE, type EmotionalState } from '../../shared/emotions';
import type { CharacterState } from '../../simulation/characters';
import {
    visibleSpeechFromConversations,
    type ConversationActivePhase,
    type ConversationView
} from '../../simulation/conversations';
import type { EncounterNotice } from '../../simulation/encounters';
import type { IndividualMemory } from '../../simulation/individualMemories';
import type { CommandResult, WorldSnapshot } from '../../simulation/World';
import { feetDepth } from '../map/depth';
import { keepInWorld, keepOnUi } from '../map/uiCamera';
import { characterHitArea, expressionForMood, resolveCharacterClip } from './activityAnimation';
import { isRequiredCharacterClip, validateCharacterStrip, type CharacterClip, type ExpressionRole } from './characterClips';
import {
    executedActivityLabel,
    inspectResident,
    inspectRelationships,
    inspectMemories,
    type InspectionPlace,
    type ResidentAwareness,
    type ResidentInspection
} from './residentInspector';
import { WORK_ANIMATIONS } from './workAnimations';

const HUD_DEPTH = 20_000_000;
const LABEL_OFFSET = 34;
const SPEECH_OFFSET = 36;
const SPEECH_WRAP = 148;

export interface CharacterDestination {
    id: string;
    name: string;
}

export interface CharacterCommands {
    goTo(characterId: string, locationId: string): CommandResult;
    stop(characterId: string): CommandResult;
}

interface ExpressionActivation {
    readonly role: ExpressionRole;
    played: boolean;
    playingKey?: string;
}

interface SpeechBubble {
    readonly actorId: string;
    readonly text: GameObjects.Text;
    spoken: string;
}

/**
 * Draws residents from a world snapshot. Sprite positions may be interpolated
 * for display; the snapshot positions stay authoritative.
 */
export class CharacterView {
    private readonly scene: Scene;
    private readonly sprites = new Map<string, GameObjects.Sprite>();
    private readonly expressions = new Map<string, ExpressionActivation>();
    private readonly activityLabels = new Map<string, GameObjects.Text>();
    private activitiesVisible = false;
    /** Authoritative position before the latest simulation step. */
    private readonly previous = new Map<string, { x: number; y: number }>();
    /** Authoritative position after the latest simulation step. */
    private readonly current = new Map<string, { x: number; y: number }>();
    private readonly presented = new Map<string, { x: number; y: number }>();
    private clips: readonly CharacterClip[] = [];
    private readonly indicator: GameObjects.Graphics;
    private readonly locationNames: ReadonlyMap<string, string>;
    private readonly places: readonly InspectionPlace[];
    private readonly destinations: readonly CharacterDestination[];
    private readonly commands: CharacterCommands;
    private selectedId: string | null = null;
    private awarenessEncounters: readonly EncounterNotice[] = [];
    private awarenessNearby: (residentId: string) => readonly string[] = () => [];
    private awarenessConversations: readonly ConversationView[] = [];
    private readonly speeches = new Map<string, SpeechBubble>();
    private destinationIndex = 0;
    private latest: WorldSnapshot | undefined;
    private emotionalLookup: (residentId: string) => EmotionalState = () => DEFAULT_EMOTIONAL_STATE;
    private selectionListener: (() => void) | undefined;
    private noticeListener: ((message: string) => void) | undefined;

    constructor(
        scene: Scene,
        locationNames: ReadonlyMap<string, string>,
        destinations: readonly CharacterDestination[],
        commands: CharacterCommands,
        places: readonly InspectionPlace[]
    ) {
        this.scene = scene;
        this.locationNames = locationNames;
        this.places = places;
        this.destinations = destinations;
        this.commands = commands;
        this.indicator = keepInWorld(scene, scene.add.graphics());

        scene.input.on('pointerdown', (pointer: Input.Pointer) => {
            if (pointer.button !== 0) {
                return;
            }
            const hits = scene.input.hitTestPointer(pointer);
            const character = hits.find((object) => typeof object.getData('characterId') === 'string');
            if (character) {
                this.select(String(character.getData('characterId')));
                return;
            }
            this.select(null);
        });
    }

    setSelectionListener(listener: () => void): void {
        this.selectionListener = listener;
    }

    setNoticeListener(listener: (message: string) => void): void {
        this.noticeListener = listener;
    }

    setEmotionalLookup(lookup: (residentId: string) => EmotionalState): void {
        this.emotionalLookup = lookup;
    }

    destinationLabel(): string {
        const destination = this.destinations[this.destinationIndex];
        return destination ? `To: ${destination.name}` : 'To: —';
    }

    cycleDestination(): void {
        if (this.destinations.length === 0) {
            return;
        }
        this.destinationIndex = (this.destinationIndex + 1) % this.destinations.length;
        this.selectionListener?.();
    }

    go(): void {
        const destination = this.destinations[this.destinationIndex];
        if (!this.selectedId || !destination) {
            return;
        }
        this.showNotice(this.commands.goTo(this.selectedId, destination.id).message);
    }

    stop(): void {
        if (!this.selectedId) {
            return;
        }
        this.showNotice(this.commands.stop(this.selectedId).message);
    }

    currentInspection(
        score: (fromId: string, toId: string) => number,
        memoriesFor: (residentId: string) => readonly IndividualMemory[]
    ): ResidentInspection | null {
        const snapshot = this.latest;
        if (!snapshot || !this.selectedId) {
            return null;
        }
        const character = snapshot.characters.find((entry) => entry.id === this.selectedId);
        if (!character) {
            return null;
        }
        return inspectResident(
            character,
            snapshot.mode,
            snapshot.tick,
            this.locationNames,
            this.places,
            this.awarenessFor(character.id, snapshot),
            this.emotionalLookup(character.id),
            inspectRelationships(character.id, snapshot.characters, (toId) => score(character.id, toId)),
            inspectMemories(memoriesFor(character.id), snapshot.characters, snapshot.tick)
        );
    }

    get selection(): string | null {
        return this.selectedId;
    }

    setActivitiesVisible(visible: boolean): void {
        this.activitiesVisible = visible;
        if (this.latest) {
            this.placeActivityLabels(this.latest);
        }
    }

    presentedPosition(id: string): { x: number; y: number } | undefined {
        return this.presented.get(id);
    }

    createSprites(snapshot: WorldSnapshot, clips: readonly CharacterClip[], running: boolean): void {
        this.clips = clips;
        const scene = this.scene;
        snapshot.characters.forEach((character, index) => {
            if (this.sprites.has(character.id)) {
                return;
            }
            const clip = this.clipFor(character);
            const sprite = keepInWorld(scene, scene.add.sprite(character.x, character.y, clip.key, 0));
            sprite.setName(character.id);
            sprite.setData('characterId', character.id);
            sprite.on('animationcomplete', (animation: { key: string }) => {
                this.finishExpression(character.id, sprite, animation.key);
            });
            sprite.setInteractive({
                useHandCursor: true,
                hitArea: characterHitArea(clip.origin),
                hitAreaCallback: (area: ReturnType<typeof characterHitArea>, x: number, y: number) =>
                    x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height
            });
            sprite.setDepth(feetDepth(character.y, index));
            this.sprites.set(character.id, sprite);
            const label = keepOnUi(
                scene,
                scene.add
                    .text(0, 0, '', {
                        fontFamily: 'monospace',
                        fontSize: '12px',
                        color: '#fff6c2',
                        backgroundColor: 'rgba(20, 16, 12, 0.88)',
                        padding: { x: 4, y: 1 }
                    })
                    .setOrigin(0.5, 1)
                    .setDepth(HUD_DEPTH - 1)
            );
            label.setData('characterId', character.id);
            label.setVisible(false);
            label.disableInteractive();
            this.activityLabels.set(character.id, label);
            const point = { x: character.x, y: character.y };
            this.previous.set(character.id, point);
            this.current.set(character.id, point);
            this.presented.set(character.id, point);
        });
        this.sync(snapshot, running);
    }

    /** Nearby residents and conversation views come from the simulation, not from sprite overlap. */
    setAwareness(
        encounters: readonly EncounterNotice[],
        nearbyIds: (residentId: string) => readonly string[],
        conversations: readonly ConversationView[] = []
    ): void {
        this.awarenessEncounters = encounters;
        this.awarenessNearby = nearbyIds;
        this.awarenessConversations = conversations;
    }

    /**
     * Draws only the authoritative current conversation line. Visibility is a
     * simulation interval, so pause freezes the bubble and a gap hides it.
     */
    syncSpeech(conversations: readonly ConversationView[]): void {
        this.awarenessConversations = conversations;
        const visible = visibleSpeechFromConversations(conversations);
        const keep = new Set(visible.map((line) => line.actorId));
        for (const [actorId, bubble] of this.speeches) {
            if (!keep.has(actorId)) {
                this.removeSpeech(actorId, bubble);
            }
        }
        for (const line of visible) {
            const existing = this.speeches.get(line.actorId);
            if (existing) {
                if (existing.spoken !== line.text) {
                    existing.text.setText(line.text);
                    existing.spoken = line.text;
                }
                continue;
            }
            const text = keepInWorld(
                this.scene,
                this.scene.add.text(0, 0, line.text, {
                    fontFamily: 'monospace',
                    fontSize: '12px',
                    color: '#1a140c',
                    backgroundColor: '#fff6c2',
                    padding: { x: 4, y: 3 },
                    align: 'center',
                    wordWrap: { width: SPEECH_WRAP }
                })
            );
            text.setOrigin(0.5, 1);
            text.disableInteractive();
            this.speeches.set(line.actorId, {
                actorId: line.actorId,
                text,
                spoken: line.text
            });
        }
        this.placeSpeech(this.latest);
    }

    clearSpeech(): void {
        for (const [actorId, bubble] of this.speeches) {
            this.removeSpeech(actorId, bubble);
        }
        this.awarenessConversations = [];
    }

    sync(snapshot: WorldSnapshot, running: boolean, reset = false): void {
        if (reset) {
            this.expressions.clear();
        }
        this.latest = snapshot;
        snapshot.characters.forEach((character) => {
            const sprite = this.sprites.get(character.id);
            if (!sprite) {
                return;
            }
            const next = { x: character.x, y: character.y };
            const shown = reset ? undefined : this.current.get(character.id);
            if (!shown || shown.x !== next.x || shown.y !== next.y) {
                this.previous.set(character.id, shown ?? next);
                this.current.set(character.id, next);
            } else {
                // A stopped character has no segment left. Replaying one would shuttle
                // the sprite every time the accumulator restarts.
                this.previous.set(character.id, next);
                this.current.set(character.id, next);
            }
            applyCharacterClip(sprite, this.clipFor(character), running, reset);
        });
        if (reset || !running) {
            this.present(1);
        }
    }

    /**
     * Draws sprites between the previous and current simulation positions.
     * Alpha 1 matches the current snapshot. Neither position is read back from the sprite.
     */
    present(alpha: number): void {
        const snapshot = this.latest;
        if (!snapshot) {
            return;
        }
        const blend = clamp01(alpha);
        snapshot.characters.forEach((character, index) => {
            const sprite = this.sprites.get(character.id);
            if (!sprite) {
                return;
            }
            const from = this.previous.get(character.id) ?? { x: character.x, y: character.y };
            const to = this.current.get(character.id) ?? { x: character.x, y: character.y };
            const x = from.x + (to.x - from.x) * blend;
            const y = from.y + (to.y - from.y) * blend;
            sprite.setPosition(x, y);
            sprite.setDepth(feetDepth(y, index));
            this.presented.set(character.id, { x, y });
        });
        this.drawSelection(snapshot);
        this.placeActivityLabels(snapshot);
        this.placeSpeech(snapshot);
    }

    showNotice(message: string): void {
        this.noticeListener?.(message);
    }

    clearSelection(): void {
        this.select(null);
    }

    private select(id: string | null): void {
        this.selectedId = id;
        if (this.latest) {
            this.drawSelection(this.latest);
        }
        this.selectionListener?.();
    }

    private drawSelection(snapshot: WorldSnapshot): void {
        this.indicator.clear();
        const index = snapshot.characters.findIndex((character) => character.id === this.selectedId);
        const character = index < 0 ? undefined : snapshot.characters[index];
        if (!character) {
            return;
        }
        const point = this.presented.get(character.id) ?? character;
        this.indicator.setDepth(feetDepth(point.y, index) - 0.0000005);
        this.indicator.fillStyle(0xffe08a, 0.85);
        this.indicator.fillRect(point.x - 6, point.y - 3, 12, 1);
        this.indicator.fillRect(point.x - 8, point.y - 2, 16, 2);
        this.indicator.fillRect(point.x - 6, point.y, 12, 1);
    }

    private awarenessFor(residentId: string, snapshot: WorldSnapshot): ResidentAwareness {
        const nameOf = (id: string) => snapshot.characters.find((entry) => entry.id === id)?.name ?? id;
        return {
            nearbyNames: this.awarenessNearby(residentId).map(nameOf),
            encounters: this.awarenessEncounters
                .filter((encounter) => encounter.residentIds[0] === residentId || encounter.residentIds[1] === residentId)
                .map((encounter) => {
                    const otherId = encounter.residentIds[0] === residentId ? encounter.residentIds[1] : encounter.residentIds[0];
                    return {
                        name: nameOf(otherId),
                        classification: encounter.classification,
                        locationName: encounter.locationId === null
                            ? null
                            : (this.locationNames.get(encounter.locationId) ?? encounter.locationId),
                        durationTicks: encounter.durationTicks
                    };
                }),
            greeting: this.speakerHasActiveGreeting(residentId) ? 'said' : 'none',
            conversation: this.conversationFor(residentId, snapshot)
        };
    }

    private speakerHasActiveGreeting(residentId: string): boolean {
        return this.awarenessConversations.some((conversation) =>
            conversation.transcript.some((line) => line.turn === 1 && line.speakerId === residentId)
        );
    }

    private conversationFor(residentId: string, snapshot: WorldSnapshot): ResidentAwareness['conversation'] {
        const conversation = this.awarenessConversations.find((entry) =>
            entry.participantIds[0] === residentId || entry.participantIds[1] === residentId
        );
        if (!conversation) {
            return null;
        }
        const partnerId = conversation.participantIds[0] === residentId
            ? conversation.participantIds[1]
            : conversation.participantIds[0];
        const partnerName = snapshot.characters.find((entry) => entry.id === partnerId)?.name ?? partnerId;
        const latest = conversation.transcript[conversation.transcript.length - 1];
        return {
            partnerName,
            status: conversationStatusLabel(conversation.phase),
            turnProgress: `${conversation.transcript.length} / 3`,
            latestLine: latest?.text ?? null
        };
    }

    private placeSpeech(snapshot: WorldSnapshot | undefined): void {
        if (!snapshot) {
            return;
        }
        for (const bubble of this.speeches.values()) {
            const index = snapshot.characters.findIndex((character) => character.id === bubble.actorId);
            const point = this.presented.get(bubble.actorId);
            if (index < 0 || !point) {
                bubble.text.setVisible(false);
                continue;
            }
            bubble.text.setPosition(Math.round(point.x), Math.round(point.y - SPEECH_OFFSET));
            bubble.text.setDepth(feetDepth(point.y, index, 2));
            bubble.text.setVisible(true);
        }
    }

    private removeSpeech(actorId: string, bubble: SpeechBubble): void {
        bubble.text.destroy();
        this.speeches.delete(actorId);
    }

    private placeActivityLabels(snapshot: WorldSnapshot): void {
        const camera = this.scene.cameras.main;
        const placed: { x: number; y: number }[] = [];
        for (const character of snapshot.characters) {
            const label = this.activityLabels.get(character.id);
            if (!label) {
                continue;
            }
            if (!this.activitiesVisible) {
                label.setVisible(false);
                label.disableInteractive();
                continue;
            }
            const point = this.presented.get(character.id) ?? character;
            const screenX = (point.x - camera.scrollX) * camera.zoom + camera.x;
            let screenY = (point.y - camera.scrollY) * camera.zoom + camera.y - LABEL_OFFSET * camera.zoom;
            while (placed.some((other) => Math.abs(other.x - screenX) < 72 && Math.abs(other.y - screenY) < 16)) {
                screenY -= 16;
            }
            placed.push({ x: screenX, y: screenY });
            label.setText(executedActivityLabel(character));
            label.setPosition(screenX, screenY);
            label.setVisible(true);
            if (!label.input?.enabled) {
                label.setInteractive({ useHandCursor: true });
            }
        }
    }

    private clipFor(character: CharacterState): CharacterClip {
        // The same current-line entries drive bubbles and talk poses, regardless of provider.
        const mood = expressionForMood(this.emotionalLookup(character.id));
        let activation = this.expressions.get(character.id);
        if (!mood) {
            if (activation) this.expressions.delete(character.id);
            activation = undefined;
        } else if (activation?.role !== mood) {
            activation = { role: mood, played: false };
            this.expressions.set(character.id, activation);
        }

        const cues = { talking: this.speeches.has(character.id), work: WORK_ANIMATIONS };
        const expression = activation && (!activation.played || activation.playingKey !== undefined)
            ? activation.role : undefined;
        let clip = resolveCharacterClip(character, this.clips, { ...cues, expression });
        if (activation) {
            if (clip?.role !== activation.role) {
                // Movement, speech, work or an unsupported direction can interrupt the one-shot.
                activation.playingKey = undefined;
            } else if (activation.playingKey && activation.playingKey !== clip.key) {
                activation.playingKey = undefined;
                clip = resolveCharacterClip(character, this.clips, cues);
            } else {
                activation.played = true;
                activation.playingKey = clip.key;
            }
        }
        if (!clip) {
            throw new Error(`Missing idle clip for ${character.artwork} facing ${character.facing}.`);
        }
        return clip;
    }

    private finishExpression(id: string, sprite: GameObjects.Sprite, key: string): void {
        const activation = this.expressions.get(id);
        if (!activation || activation.playingKey !== key || sprite.anims.currentAnim?.key !== key) {
            return;
        }
        activation.playingKey = undefined;
        const character = this.latest?.characters.find((resident) => resident.id === id);
        if (character) {
            applyCharacterClip(sprite, this.clipFor(character), true);
        }
    }
}

export function applyCharacterClip(
    sprite: GameObjects.Sprite,
    clip: CharacterClip,
    running: boolean,
    restart = false
): void {
    if (restart || sprite.anims.currentAnim?.key !== clip.key) {
        sprite.play(clip.key);
        sprite.setOrigin(clip.origin.x / clip.frameWidth, clip.origin.y / clip.frameHeight);
        if (sprite.input) {
            Object.assign(sprite.input.hitArea, characterHitArea(clip.origin));
        }
    }
    if (!running && clip.role !== 'idle') {
        if (!sprite.anims.isPaused) {
            sprite.anims.pause();
        }
    } else if (sprite.anims.isPaused) {
        sprite.anims.resume();
    }
}

export function queueCharacterSheets(scene: Scene, clips: readonly CharacterClip[]): void {
    for (const clip of clips) {
        if (!scene.textures.exists(clip.key)) {
            scene.load.spritesheet(clip.key, clip.url, {
                frameWidth: clip.frameWidth,
                frameHeight: clip.frameHeight
            });
        }
    }
}

/** Register only successfully loaded strips and keep malformed optional clips out of resolution. */
export function createCharacterAnimations(scene: Scene, clips: readonly CharacterClip[]): CharacterClip[] {
    const available: CharacterClip[] = [];
    for (const clip of clips) {
        try {
            if (!scene.textures.exists(clip.key)) {
                throw new Error(`Could not load ${clip.url}.`);
            }
            const texture = scene.textures.get(clip.key);
            const image = texture.getSourceImage();
            validateCharacterStrip(clip, image.width, image.height);
            const frames = scene.anims.generateFrameNumbers(clip.key, { start: 0, end: clip.frames - 1 });
            if (frames.length !== clip.frames) {
                throw new Error(`${clip.key} has ${frames.length} loaded frames; expected ${clip.frames}.`);
            }
            if (!scene.anims.exists(clip.key)) {
                scene.anims.create({
                    key: clip.key,
                    frames,
                    frameRate: clip.frameRate,
                    repeat: clip.loop ? -1 : 0
                });
            }
            available.push(clip);
        } catch (error) {
            if (isRequiredCharacterClip(clip)) {
                throw error;
            }
            console.warn('Optional character animation unavailable:', error);
        }
    }
    return available;
}

function conversationStatusLabel(phase: ConversationActivePhase): string {
    if (phase === 'awaiting_greeting') {
        return 'awaiting greeting';
    }
    if (phase === 'between_turns') {
        return 'between turns';
    }
    return 'closing';
}

function clamp01(value: number): number {
    if (value < 0) {
        return 0;
    }
    if (value > 1) {
        return 1;
    }
    return value;
}
