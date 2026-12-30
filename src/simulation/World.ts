import {
    placeCharacters,
    INITIAL_CHARACTERS,
    type CharacterDefinition,
    type CharacterState,
    type SpawnMarker
} from './characters';
import { DEMO_ROUTES, DEMO_WAIT_TICKS } from './demoRoutes';
import {
    activeEncounters,
    encounterSettings,
    hasPairWithin,
    nearbyResidentIds as idsNear,
    stepEncounters,
    type EncounterContact,
    type EncounterNotice,
    type EncounterResident,
    type EncounterSettings
} from './encounters';
import { relationshipBand, Relationships, type Relationship } from './relationships';
import { IndividualMemories, type IndividualMemory } from './individualMemories';
import { DEFAULT_EVENT_HISTORY_LIMIT, EventHistory, type RouteCancelReason, type SimulationEvent, type SimulationEventInput } from './events';
import { advanceMovement, facingFor } from './navigation/movement';
import { findPath, type WorldPoint } from './navigation/pathfinding';
import type { PixelRect } from './navigation/footprints';
import { generateStandingSlots, type StandingSlot } from './navigation/standingSlots';
import type { WalkMap } from './navigation/walkability';
import { logicalLocationId } from './presence';
import { decideScheduleAction } from './scheduleExecution';
import {
    INITIAL_SCHEDULES,
    SCHEDULE_ACTIVITY_TYPES,
    scheduledActivityAtTick,
    type DailySchedule,
    type ScheduleActivityType,
    type ScheduleEntry
} from './schedules';
import {
    completionTick,
    conversationPermission,
    conversationReplyText,
    currentVisibleLine,
    DEFAULT_RETIRED_REQUEST_LIMIT,
    freezeConversationView,
    interruptionReason,
    listenerForTurn,
    nextTurnTick,
    replyRequestId,
    speakerForTurn,
    type ConversationActivePhase,
    type ConversationLine,
    type ConversationView,
    type DecisionRequest,
    type ReplyRequest
} from './conversations';
import {
    DEFAULT_GREETING_DEADLINE_TICKS,
    externalGreetingRequestId,
    greetingPermission,
    greetingRequestId,
    greetingText,
    GREETING_MODES,
    RULES_GREETING_PROVIDER,
    type GreetingMode,
    type GreetingRejectionReason,
    type GreetingRequest,
    type GreetingSubmission
} from './greetings';
import type { GreetingProposal, ReplyProposal, ReplyTone, ReplyTranscriptLine } from '../shared/decisions';
import { MAX_DECISION_SESSION_ID, parseConversationReply, parseGreetingReply } from '../shared/decisions';
import {
    copyEmotionalState,
    DEFAULT_EMOTIONAL_STATE,
    emotionalStatesEqual,
    parseEmotionalEdit,
    type EmotionalState
} from '../shared/emotions';
import { personalitySnapshotFor, type PersonalitySnapshot } from '../shared/personalities';
import { elapsedSecondsAtTick, formatTime, SimulationClock, type SimulationTime } from './SimulationClock';
import {
    CHECKPOINT_FORMAT, CHECKPOINT_VERSION, decodeWorldCheckpoint, IncompatibleCheckpointError,
    initializeCheckpointMemories, normalizeLegacyWorld,
    type WorldCheckpoint
} from './checkpointSchema';
import { validateWorldCheckpoint } from './validateWorldCheckpoint';
import { villageCompatibilityRevision } from './villageRevision';

/** Manual, Demo, and Schedule are mutually exclusive. Enabling one automatic mode clears the other. */
export const CONTROL_MODES = ['manual', 'demo', 'schedule'] as const;

export type ControlMode = (typeof CONTROL_MODES)[number];

/**
 * Construction inputs. Markers, collision, and the walk map come from the
 * Tiled export. Without them the world still runs the clock and the character
 * list is empty.
 */
export interface WorldOptions {
    markers: readonly SpawnMarker[];
    walk: WalkMap;
    collision?: readonly PixelRect[];
    characters?: readonly CharacterDefinition[];
    schedules?: readonly DailySchedule[];
    /** Incremented once per path request. Tests use it to catch repeated planning. */
    routeTrace?: { plans: number };
    /** Newest events kept in memory. Older ids are dropped and are not reused. */
    eventHistoryLimit?: number;
    /** World-pixel distance at which a new encounter may begin. Defaults to 32. */
    encounterEnterRadius?: number;
    /** World-pixel distance beyond which a confirmed encounter ends. Defaults to 40. */
    encounterExitRadius?: number;
    /** Consecutive ticks inside the enter radius before an encounter is confirmed. Defaults to 4. */
    encounterConfirmTicks?: number;
    /** `deterministic` speaks immediately. `external` waits for `submitGreeting`. Defaults to deterministic. */
    greetingMode?: GreetingMode;
    /**
     * Exclusive tick count for an external proposal. The deadline tick is the
     * opening tick plus this count. Defaults to 40. Zero falls back in the opening step.
     */
    greetingDeadlineTicks?: number;
}

export interface CommandResult {
    ok: boolean;
    message: string;
}

/**
 * Frozen presentation copy of the clock and residents. It does not include the
 * event log, encounter contacts, pending greeting or reply requests, accepted
 * drafts, or conversation views. Those are read through dedicated methods.
 */
export interface WorldSnapshot extends SimulationTime {
    readonly tick: number;
    readonly demo: boolean;
    readonly mode: ControlMode;
    readonly characters: readonly CharacterState[];
}

/**
 * The authoritative simulation state. Must stay free of rendering, browser,
 * and wall-clock dependencies so it can run headless or on a backend.
 */
export class World {
    private clock = new SimulationClock();
    private readonly markers: readonly SpawnMarker[];
    private readonly walk: WalkMap | undefined;
    private readonly collision: readonly PixelRect[];
    private readonly slotsByLocation: ReadonlyMap<string, readonly StandingSlot[]>;
    private readonly schedules: readonly DailySchedule[];
    private readonly eventHistoryLimit: number;
    private readonly routeTrace: { plans: number } | undefined;
    private characters: CharacterState[];
    private readonly initialCharacters: readonly CharacterState[];
    private readonly relationships: Relationships;
    private readonly memories: IndividualMemories;
    private readonly emotionalByResident = new Map<string, EmotionalState>();
    private readonly history: EventHistory;
    private readonly encounterRules: EncounterSettings;
    private contacts: readonly EncounterContact[] = [];
    private nextEncounterId = 1;
    private readonly consumedConversationEncounters = new Set<number>();
    private readonly greetingCases = new Map<string, GreetingCase>();
    private readonly replyCases = new Map<string, ReplyCase>();
    private readonly retiredRequests = new Map<string, RetiredRequest>();
    private readonly retiredOrder: string[] = [];
    private readonly conversationsById = new Map<number, ActiveConversation>();
    private readonly reservedByResident = new Map<string, number>();
    private nextConversationId = 1;
    private nextReplySerial = 1;
    private greetingsMode: GreetingMode;
    private readonly greetingDeadlineTicks: number;
    private sessionId = 1;
    private mode: ControlMode = 'manual';

    constructor(options?: WorldOptions) {
        this.markers = options?.markers ?? [];
        this.walk = options?.walk;
        this.collision = options?.collision ?? [];
        this.slotsByLocation = buildSlotMap(
            this.markers,
            this.walk,
            this.collision,
            (options?.characters ?? INITIAL_CHARACTERS).length
        );
        this.schedules = options?.schedules ?? INITIAL_SCHEDULES;
        this.routeTrace = options?.routeTrace;
        this.eventHistoryLimit = options?.eventHistoryLimit ?? DEFAULT_EVENT_HISTORY_LIMIT;
        this.history = new EventHistory(this.eventHistoryLimit);
        this.encounterRules = encounterSettings({
            enterRadius: options?.encounterEnterRadius,
            exitRadius: options?.encounterExitRadius,
            confirmTicks: options?.encounterConfirmTicks
        });
        this.greetingsMode = greetingModeSetting(options?.greetingMode);
        this.greetingDeadlineTicks = deadlineSetting(options?.greetingDeadlineTicks);
        const placed = options
            ? placeCharacters(options.characters ?? INITIAL_CHARACTERS, options.markers, options.walk)
            : [];
        this.initialCharacters = placed.map((character) => freezeCharacter(copyCharacter(character)));
        this.characters = this.initialCharacters.map((character) => copyCharacter(character));
        const residentIds = this.initialCharacters.map(({ id }) => id);
        this.relationships = new Relationships(residentIds);
        this.memories = new IndividualMemories(residentIds);
        this.restoreEmotionalDefaults();
    }

    relationshipSnapshot(): readonly Relationship[] {
        return this.relationships.snapshot();
    }

    relationshipScore(fromId: string, toId: string): number {
        return this.relationships.score(fromId, toId);
    }

    memorySnapshot(): readonly IndividualMemory[] {
        return this.memories.snapshot();
    }

    recentMemories(residentId: string): readonly IndividualMemory[] {
        return this.memories.recent(residentId, this.clock.tick);
    }

    /** Captures authoritative state as detached JSON data for the supplied village run. */
    exportCheckpoint(runId: string): WorldCheckpoint {
        const checkpoint = decodeWorldCheckpoint({
            format: CHECKPOINT_FORMAT,
            schemaVersion: CHECKPOINT_VERSION,
            villageRevision: this.compatibilityRevision(),
            runId,
            world: {
                tick: this.clock.tick,
                mode: this.mode,
                greetingMode: this.greetingsMode,
                decisionSession: this.sessionId,
                residents: this.characters.map(checkpointResident),
                relationships: this.relationshipSnapshot(),
                memories: this.memorySnapshot(),
                emotions: [...this.emotionalByResident].map(([residentId, state]) => ({ residentId, state })),
                contacts: this.contacts,
                consumedEncounterIds: [...this.consumedConversationEncounters],
                conversations: [...this.conversationsById.values()],
                greetingRequests: [...this.greetingCases.values()].map((item) => item.request),
                replies: [...this.replyCases.values()],
                retiredRequests: this.retiredOrder.map((requestId) => ({ requestId, ...this.retiredRequests.get(requestId)! })),
                nextEncounterId: this.nextEncounterId,
                nextConversationId: this.nextConversationId,
                nextReplySerial: this.nextReplySerial,
                journal: { events: this.history.snapshot(), nextEventId: this.history.sequence }
            }
        });
        if (checkpoint.schemaVersion !== CHECKPOINT_VERSION) {
            throw new Error('Expected current checkpoint schema.');
        }
        return checkpoint;
    }

    /**
     * Constructs a headless candidate. The saved decision generation is kept
     * for exact offline continuation. A live host must rebind before using it.
     */
    static restoreCheckpoint(input: unknown, options?: WorldOptions): { world: World; runId: string } {
        const checkpoint = decodeWorldCheckpoint(input);
        const candidate = new World(options);
        const originalRules = checkpoint.schemaVersion === 1 ? 1 : checkpoint.schemaVersion === 2 ? 3 : undefined;
        if (checkpoint.villageRevision !== candidate.compatibilityRevision(originalRules)) {
            throw new IncompatibleCheckpointError('Invalid checkpoint at $.villageRevision: save is incompatible with this village configuration or simulation rules');
        }
        const village = {
            residents: candidate.initialCharacters,
            markers: candidate.markers,
            walk: candidate.walk,
            collision: candidate.collision,
            slots: candidate.slotsByLocation,
            schedules: candidate.schedules,
            eventHistoryLimit: candidate.eventHistoryLimit,
            encounterConfirmTicks: candidate.encounterRules.confirmTicks,
            greetingDeadlineTicks: candidate.greetingDeadlineTicks
        };
        let current = checkpoint;
        if (current.schemaVersion !== CHECKPOINT_VERSION) {
            // V1 semantic validation uses its established neutral normalization.
            const legacy = current.schemaVersion === 1 ? normalizeLegacyWorld(current) : current.world;
            validateWorldCheckpoint(legacy, village);
            current = decodeWorldCheckpoint({
                ...current,
                schemaVersion: CHECKPOINT_VERSION,
                villageRevision: candidate.compatibilityRevision(),
                world: initializeCheckpointMemories(legacy)
            });
            if (current.schemaVersion !== CHECKPOINT_VERSION) {
                throw new Error('Expected current checkpoint schema after migration.');
            }
        }
        validateWorldCheckpoint(current.world, village);
        candidate.installCheckpoint(current.world);
        return { world: candidate, runId: current.runId };
    }

    private compatibilityRevision(rulesRevision?: number): string {
        return villageCompatibilityRevision({
            markers: this.markers,
            walk: this.walk ?? null,
            collision: this.collision,
            roster: this.initialCharacters,
            personalities: this.initialCharacters.map(({ id }) => personalitySnapshotFor(id)),
            schedules: this.schedules,
            demoRoutes: DEMO_ROUTES,
            encounterRules: this.encounterRules,
            greetingDeadlineTicks: this.greetingDeadlineTicks,
            eventHistoryLimit: this.eventHistoryLimit
        }, rulesRevision);
    }

    private installCheckpoint(state: WorldCheckpoint['world']): void {
        this.relationships.restore(state.relationships, state.journal.nextEventId);
        this.memories.restore(state.memories, state.journal.nextEventId, state.tick);
        this.clock = new SimulationClock(state.tick);
        this.mode = state.mode;
        this.greetingsMode = state.greetingMode;
        this.sessionId = state.decisionSession;
        this.characters = state.residents.map((resident, index) => ({ ...this.initialCharacters[index], ...resident }));
        for (const { residentId, state: emotionalState } of state.emotions) {
            this.emotionalByResident.set(residentId, copyEmotionalState(emotionalState));
        }
        this.contacts = state.contacts;
        for (const id of state.consumedEncounterIds) {
            this.consumedConversationEncounters.add(id);
        }
        for (const conversation of state.conversations) {
            this.conversationsById.set(conversation.conversationId, conversation);
            for (const residentId of conversation.participantIds) {
                this.reservedByResident.set(residentId, conversation.conversationId);
            }
        }
        for (const request of state.greetingRequests) {
            this.greetingCases.set(request.requestId, { request });
        }
        for (const reply of state.replies) {
            const request = copyReplyRequest(reply.request);
            this.replyCases.set(request.requestId, { request, draft: reply.draft });
        }
        for (const { requestId, sessionId, reason } of state.retiredRequests) {
            this.retiredOrder.push(requestId);
            this.retiredRequests.set(requestId, { sessionId, reason });
        }
        this.nextEncounterId = state.nextEncounterId;
        this.nextConversationId = state.nextConversationId;
        this.nextReplySerial = state.nextReplySerial;
        this.history.restoreCheckpoint(state.journal.events, state.journal.nextEventId);
    }

    /** Prepare a detached candidate for a new live decision generation. */
    rebindDecisionSession(abandonedSession: number, providerMode: GreetingMode): void {
        const freshSession = nextDecisionSession(Math.max(this.sessionId, abandonedSession));
        this.sessionId = freshSession;
        // Existing turns keep their rules, drafts and deadlines. The runtime provider controls new opportunities.
        this.greetingsMode = providerMode;
        this.retiredRequests.clear();
        this.retiredOrder.length = 0;
        const greetings = [...this.greetingCases.values()];
        this.greetingCases.clear();
        for (const { request } of greetings) {
            const requestId = externalGreetingRequestId(freshSession, request.encounterId);
            this.greetingCases.set(requestId, { request: { ...request, sessionId: freshSession, requestId } });
            this.conversationForEncounter(request.encounterId)!.requestId = requestId;
        }
        const replies = [...this.replyCases.values()];
        this.replyCases.clear();
        for (const item of replies) {
            const { request } = item;
            if (item.draft !== null) {
                this.replyCases.set(request.requestId, item);
                continue;
            }
            const serial = Number(request.requestId.split(':')[4]);
            const requestId = replyRequestId(freshSession, request.conversationId, request.turn, serial);
            this.replyCases.set(requestId, { request: { ...request, sessionId: freshSession, requestId }, draft: null });
            this.conversationsById.get(request.conversationId)!.replyRequestId = requestId;
        }
    }

    /**
     * One tick, in order:
     * 1. The clock advances. That tick is the applied tick of every event recorded below.
     * 2. Schedules and movement run.
     * 3. Encounters are confirmed, reclassified, or ended from the positions after movement.
     * 4. Active conversations are resolved from that same state: eligibility, due replies,
     *    deadline fallback, and completion. Eligibility loss wins over a due line.
     * 5. Newly qualified encounters are admitted by ascending encounter id. Deterministic
     *    mode speaks turn 1 now. External mode stores a request. A request opened on its
     *    own deadline is resolved before this step returns.
     * `submitGreeting` is not called from here. It belongs between steps.
     */
    step(): void {
        this.clock.step();
        this.simulateTick();
    }

    /**
     * Advances several ticks. When Manual mode is idle and no encounter,
     * greeting, reply, or conversation is pending, only the clock moves.
     * Schedule mode, walking, and social work still step every tick so
     * `advance(n)` matches `n` calls to `step()`. Proposals are not accepted
     * between those internal steps.
     */
    advance(ticks: number): void {
        // Schedule mode can change an idle resident at the next boundary, so it cannot skip ticks.
        // A pending greeting must reach its deadline tick the same way under advance and step.
        if (
            !this.animating()
            && !this.encounterWorkPending()
            && !this.greetingWorkPending()
            && !this.conversationWorkPending()
        ) {
            this.clock.advance(ticks);
            return;
        }
        // Reject the whole batch before any step, so a too-large advance changes nothing.
        elapsedSecondsAtTick(this.clock.tick + ticks);
        for (let index = 0; index < ticks; index += 1) {
            this.step();
        }
    }

    /**
     * Restores Day 1, 08:00:00, Manual mode, spawn positions, and default moods.
     * Encounter, conversation, and request state are cleared. The greeting
     * session id increases so a late proposal from the previous session is
     * rejected. Greeting mode is left as it was.
     */
    reset(): void {
        const freshSession = nextDecisionSession(this.sessionId);
        this.clock.reset();
        this.mode = 'manual';
        this.history.reset();
        this.relationships.reset();
        this.memories.reset();
        this.contacts = [];
        this.nextEncounterId = 1;
        this.consumedConversationEncounters.clear();
        this.greetingCases.clear();
        this.replyCases.clear();
        this.retiredRequests.clear();
        this.retiredOrder.length = 0;
        this.conversationsById.clear();
        this.reservedByResident.clear();
        this.nextConversationId = 1;
        this.nextReplySerial = 1;
        this.sessionId = freshSession;
        this.characters = this.initialCharacters.map((character) => copyCharacter(character));
        this.restoreEmotionalDefaults();
    }

    /**
     * Manual destination command. Demo and Schedule refuse it. A standing slot
     * is reserved only after a path exists. Repeating the place a resident
     * already occupies keeps that reservation and does not start another walk.
     */
    goTo(characterId: string, locationId: string): CommandResult {
        if (this.demo) {
            return { ok: false, message: 'Demo routes are running. Turn them off to pick a destination.' };
        }
        if (this.mode === 'schedule') {
            return { ok: false, message: 'Schedule is running. Turn it off to pick a destination.' };
        }
        const character = this.characters.find((entry) => entry.id === characterId);
        if (!character) {
            return { ok: false, message: `No character ${characterId}.` };
        }
        const result = this.assignDestination(character, locationId);
        if (result.ok) {
            this.revalidateConversations();
        }
        return result;
    }

    /** Frozen copy of one resident's current emotional state. Unknown ids return undefined. */
    emotionalState(residentId: string): EmotionalState | undefined {
        const state = this.emotionalByResident.get(residentId);
        return state ? copyEmotionalState(state) : undefined;
    }

    /**
     * Validated emotional edit. Identical updates succeed without a new event.
     * The clock may be paused. Personality profiles are not changed.
     */
    setEmotionalState(residentId: string, edit: unknown): CommandResult {
        const character = this.characters.find((entry) => entry.id === residentId);
        if (!character) {
            return { ok: false, message: `No character ${residentId}.` };
        }
        const parsed = parseEmotionalEdit(edit);
        if (!parsed.ok) {
            return { ok: false, message: emotionalEditMessage(parsed.reason) };
        }
        const previous = this.emotionalByResident.get(residentId) ?? DEFAULT_EMOTIONAL_STATE;
        if (emotionalStatesEqual(previous, parsed.state)) {
            return { ok: true, message: `${character.name} emotional state unchanged.` };
        }
        this.emotionalByResident.set(residentId, parsed.state);
        this.record({
            type: 'emotional_state_changed',
            actorId: residentId,
            mood: parsed.state.mood,
            intensity: parsed.state.intensity,
            opinion: parsed.state.opinion,
            previousMood: previous.mood,
            previousIntensity: previous.intensity,
            previousOpinion: previous.opinion,
            relatedIds: [residentId]
        });
        return { ok: true, message: `${character.name} emotional state updated.` };
    }

    /** Restores Neutral, intensity 0, and an empty opinion. Identical defaults record nothing. */
    resetEmotionalState(residentId: string): CommandResult {
        return this.setEmotionalState(residentId, DEFAULT_EMOTIONAL_STATE);
    }

    /**
     * Cancels the current route. A stationary occupant keeps the reserved slot.
     * A walking resident becomes absent from the destination.
     */
    stop(characterId: string): CommandResult {
        if (this.demo) {
            return { ok: false, message: 'Demo routes are running. Turn them off to stop a character.' };
        }
        if (this.mode === 'schedule') {
            return { ok: false, message: 'Schedule is running. Turn it off to stop a character.' };
        }
        const character = this.characters.find((entry) => entry.id === characterId);
        if (!character) {
            return { ok: false, message: `No character ${characterId}.` };
        }
        this.interruptPerformed(character);
        this.cancelActiveRoute(character, 'stopped');
        this.releaseTravel(character);
        this.revalidateConversations();
        return { ok: true, message: `${character.name} stopped.` };
    }

    /**
     * Temporary demonstration loop. Enabling it turns Schedule off. Each
     * resident waits `DEMO_WAIT_TICKS` on arrival, then takes the next stop.
     * That wait is a presentation pause, not a scheduled duration.
     */
    setDemo(enabled: boolean): CommandResult {
        if (!enabled) {
            if (this.mode === 'schedule') {
                return { ok: true, message: 'Demo routes off.' };
            }
            this.mode = 'manual';
            for (const character of this.characters) {
                this.interruptPerformed(character);
                this.cancelActiveRoute(character, 'demo_off');
                this.releaseTravel(character);
            }
            this.revalidateConversations();
            return { ok: true, message: 'Demo routes off.' };
        }
        const plans: { character: CharacterState; locationId: string; waypoints: WorldPoint[]; slotIndex: number }[] = [];
        const held = this.characters.map((character) => reservationOf(character));
        for (const route of DEMO_ROUTES) {
            const character = this.characters.find((entry) => entry.id === route.characterId);
            if (!character) {
                restoreReservations(this.characters, held);
                return { ok: false, message: `Demo route needs ${route.characterId}.` };
            }
            const plan = this.plan(character, route.stops[0]);
            if (!plan.ok) {
                restoreReservations(this.characters, held);
                return { ok: false, message: `${character.name}: ${plan.message}` };
            }
            plans.push({ character, locationId: route.stops[0], waypoints: plan.waypoints, slotIndex: plan.slotIndex });
        }
        if (this.mode === 'schedule') {
            for (const character of this.characters) {
                this.interruptPerformed(character);
                character.intendedActivity = null;
                character.scheduleEntryId = null;
                character.scheduleFault = null;
            }
            this.record({ type: 'schedule_control', enabled: false });
        }
        this.mode = 'demo';
        for (const plan of plans) {
            plan.character.routeIndex = 0;
            this.commitRoute(plan.character, plan.locationId, plan.waypoints, plan.slotIndex);
            this.holdIfAlreadyThere(plan.character);
        }
        this.revalidateConversations();
        return { ok: true, message: 'Demo routes on.' };
    }

    /**
     * Daily schedule control. Enabling it turns Demo off. Each resident walks
     * to the current entry's destination and performs that activity only after
     * arrival. Travelling is not itself the scheduled activity.
     */
    setSchedule(enabled: boolean): CommandResult {
        if (!enabled) {
            if (this.mode !== 'schedule') {
                return { ok: true, message: 'Schedule is already off.' };
            }
            for (const character of this.characters) {
                this.interruptPerformed(character);
                this.cancelActiveRoute(character, 'schedule_off');
            }
            this.record({ type: 'schedule_control', enabled: false });
            this.mode = 'manual';
            for (const character of this.characters) {
                this.releaseTravel(character);
                character.intendedActivity = null;
                character.scheduleEntryId = null;
                character.scheduleFault = null;
            }
            this.revalidateConversations();
            return { ok: true, message: 'Schedule off.' };
        }
        if (this.mode === 'schedule') {
            return { ok: true, message: 'Schedule is already on.' };
        }
        this.mode = 'schedule';
        this.record({ type: 'schedule_control', enabled: true });
        for (const character of this.characters) {
            this.releaseTravel(character);
            this.followSchedule(character);
        }
        this.revalidateConversations();
        return { ok: true, message: 'Schedule on.' };
    }

    /** Chronological frozen copy. The snapshot stays free of this log. */
    events(): readonly SimulationEvent[] {
        return this.history.snapshot();
    }

    /** Next event id. The journal uses it to skip copying an unchanged log. */
    eventSequence(): number {
        return this.history.sequence;
    }

    /** Confirmed encounters, in resident-pair order. Pending approaches are omitted. */
    encounters(): readonly EncounterNotice[] {
        return Object.freeze(activeEncounters(this.contacts));
    }

    /** Active conversations only. Terminal history lives in the event journal. */
    conversations(): readonly ConversationView[] {
        const views = [...this.conversationsById.values()]
            .sort((left, right) => left.conversationId - right.conversationId)
            .map((conversation) => freezeConversationView(this.viewOf(conversation)));
        return Object.freeze(views);
    }

    /** Other residents currently inside the enter radius, in resident-list order. */
    nearbyResidentIds(residentId: string): readonly string[] {
        return idsNear(this.encounterResidents(), residentId, this.encounterRules.enterRadius);
    }

    /** `deterministic` until changed. Reset does not change it. */
    greetingMode(): GreetingMode {
        return this.greetingsMode;
    }

    /**
     * Applies to opportunities that have not opened yet. A pending request keeps
     * the mode it was opened with, and a spoken line is left as it was recorded.
     */
    setGreetingMode(mode: GreetingMode): void {
        if (!GREETING_MODES.includes(mode)) {
            throw new RangeError(`Unknown greeting mode ${String(mode)}.`);
        }
        const previous = this.greetingsMode;
        this.greetingsMode = mode;
        if (previous === mode) {
            return;
        }
        if (mode === 'deterministic') {
            this.convertPendingRepliesToRules();
            return;
        }
        this.reopenRepliesForExternalMode();
    }

    /**
     * Provider identity changed while staying in external mode.
     * Unapplied reply drafts are dropped and each pending reply reopens with a fresh id.
     * Greeting requests keep their original ids.
     */
    reopenPendingReplies(): void {
        if (this.greetingsMode !== 'external') {
            return;
        }
        const pending = [...this.replyCases.values()];
        for (const item of pending) {
            if (this.isRestoredDraft(item)) {
                continue;
            }
            this.retireReply(item, 'unknown_request');
            const conversation = this.conversationsById.get(item.request.conversationId);
            if (!conversation || conversation.phase !== 'between_turns') {
                continue;
            }
            conversation.replyRequestId = null;
            conversation.usesRulesReplies = false;
            this.openReplyRequest(conversation, item.request.turn, item.request);
        }
    }

    /** Starts at 1 and increases by one on every reset. Encounter ids are not a session. */
    greetingSession(): number {
        return this.sessionId;
    }

    /** Pending external greeting requests, in encounter-id order. The snapshot does not include them. */
    greetingRequests(): readonly GreetingRequest[] {
        const pending = [...this.greetingCases.values()]
            .map((item) => copyGreetingRequest(item.request))
            .sort((left, right) => left.encounterId - right.encounterId);
        return Object.freeze(pending);
    }

    /** Pending external reply requests. The snapshot does not include them. */
    replyRequests(): readonly ReplyRequest[] {
        const pending = [...this.replyCases.values()]
            .map((item) => copyReplyRequest(item.request))
            .sort(compareDecisionRequests);
        return Object.freeze(pending);
    }

    /**
     * Pending greeting and reply requests, earliest deadline first, then
     * conversation id and turn. Greeting turns sort as turn 1.
     */
    decisionRequests(): readonly DecisionRequest[] {
        const pending: DecisionRequest[] = [
            ...this.greetingRequests(),
            ...this.replyRequests()
        ];
        pending.sort(compareDecisionRequests);
        return Object.freeze(pending);
    }

    /** Accepted reply drafts that have not been spoken. They are not part of the transcript. */
    acceptedReplyDrafts(): readonly AcceptedReplyDraft[] {
        const drafts = [...this.replyCases.values()]
            .filter((item) => item.draft !== null)
            .map((item) => Object.freeze({
                requestId: item.request.requestId,
                conversationId: item.request.conversationId,
                encounterId: item.request.encounterId,
                turn: item.request.turn,
                text: item.draft!.text,
                tone: item.draft!.tone,
                acceptedTick: item.draft!.acceptedTick,
                providerId: item.draft!.providerId,
                model: item.draft!.model
            }));
        return Object.freeze(drafts);
    }

    /** Bounded bookkeeping sizes for long-running sessions. */
    decisionBookkeeping(): DecisionBookkeeping {
        return Object.freeze({
            pendingGreetings: this.greetingCases.size,
            pendingReplies: this.replyCases.size,
            retiredRequests: this.retiredRequests.size,
            consumedEncounters: this.consumedConversationEncounters.size,
            activeConversations: this.conversationsById.size
        });
    }

    /**
     * Accepts one model line at a tick boundary. The clock must still be before
     * the request deadline. This does not advance time, move residents, or run
     * from inside `step`. A rejected proposal changes nothing.
     */
    submitGreeting(proposal: GreetingProposal): GreetingSubmission {
        if (proposal.sessionId !== this.sessionId) {
            return { ok: false, reason: 'stale_session' };
        }
        const parsed = parseGreetingReply({ action: proposal.action, text: proposal.text });
        if (!parsed.ok) {
            return { ok: false, reason: parsed.reason === 'bad_action' ? 'bad_action' : 'bad_text' };
        }
        if (typeof proposal.providerId !== 'string' || proposal.providerId.length === 0) {
            return { ok: false, reason: 'bad_provider' };
        }
        if (proposal.model !== null && typeof proposal.model !== 'string') {
            return { ok: false, reason: 'bad_provider' };
        }
        const item = this.greetingCases.get(proposal.requestId);
        if (!item || item.request.sessionId !== proposal.sessionId) {
            return this.retiredSubmission(proposal.requestId, proposal.sessionId);
        }
        if (proposal.encounterId !== item.request.encounterId) {
            return { ok: false, reason: 'bad_encounter' };
        }
        if (proposal.actorId !== item.request.actorId) {
            return { ok: false, reason: 'bad_actor' };
        }
        if (proposal.targetId !== item.request.targetId) {
            return { ok: false, reason: 'bad_target' };
        }
        if (this.clock.tick >= item.request.deadlineTick) {
            return { ok: false, reason: 'deadline' };
        }
        const conversation = this.conversationForEncounter(item.request.encounterId);
        if (!conversation || conversation.phase !== 'awaiting_greeting') {
            return { ok: false, reason: 'unknown_request' };
        }
        const permission = this.conversationEligibility(conversation);
        if (!permission.ok) {
            this.interruptConversation(conversation, interruptionReason(permission));
            return { ok: false, reason: permission.reason };
        }
        if (permission.opportunity.locationId !== item.request.locationId) {
            this.interruptConversation(conversation, 'not_shared');
            return { ok: false, reason: 'not_shared' };
        }
        this.retireGreeting(item, 'duplicate');
        this.speakTurn(conversation, {
            turn: 1,
            text: parsed.text,
            source: 'model',
            providerId: proposal.providerId,
            model: proposal.model,
            requestId: item.request.requestId,
            requestedTick: item.request.openingTick
        });
        return { ok: true };
    }

    /**
     * Accepts one reply draft at a tick boundary. The clock must still be before
     * the exclusive deadline. Speech waits until the due tick. A rejected
     * proposal changes nothing.
     */
    submitReply(proposal: ReplyProposal): GreetingSubmission {
        if (proposal.sessionId !== this.sessionId) {
            return { ok: false, reason: 'stale_session' };
        }
        const { requestId, sessionId, conversationId, encounterId, turn, actorId, targetId, providerId, model, ...speech } = proposal;
        const parsed = parseConversationReply(speech);
        if (!parsed.ok) {
            return { ok: false, reason: parsed.reason === 'bad_action' ? 'bad_action' : 'bad_text' };
        }
        if (typeof providerId !== 'string' || providerId.length === 0) {
            return { ok: false, reason: 'bad_provider' };
        }
        if (model !== null && typeof model !== 'string') {
            return { ok: false, reason: 'bad_provider' };
        }
        const item = this.replyCases.get(requestId);
        if (!item || item.request.sessionId !== sessionId) {
            return this.retiredSubmission(requestId, sessionId);
        }
        if (conversationId !== item.request.conversationId) {
            return { ok: false, reason: 'bad_conversation' };
        }
        if (encounterId !== item.request.encounterId) {
            return { ok: false, reason: 'bad_encounter' };
        }
        if (turn !== item.request.turn) {
            return { ok: false, reason: 'bad_turn' };
        }
        if (actorId !== item.request.actorId) {
            return { ok: false, reason: 'bad_actor' };
        }
        if (targetId !== item.request.targetId) {
            return { ok: false, reason: 'bad_target' };
        }
        if (item.draft !== null) {
            return { ok: false, reason: 'duplicate' };
        }
        if (this.clock.tick >= item.request.deadlineTick) {
            return { ok: false, reason: 'deadline' };
        }
        const conversation = this.conversationsById.get(item.request.conversationId);
        if (!conversation || conversation.phase !== 'between_turns' || conversation.replyRequestId !== item.request.requestId) {
            return { ok: false, reason: 'unknown_request' };
        }
        const permission = this.conversationEligibility(conversation);
        if (!permission.ok) {
            this.interruptConversation(conversation, interruptionReason(permission));
            return { ok: false, reason: permission.reason };
        }
        if (permission.opportunity.locationId !== item.request.locationId) {
            this.interruptConversation(conversation, 'not_shared');
            return { ok: false, reason: 'not_shared' };
        }
        item.draft = {
            text: parsed.text,
            tone: parsed.tone,
            providerId,
            model,
            acceptedTick: this.clock.tick
        };
        return { ok: true };
    }

    /** Returns a frozen copy of the current state; later steps do not affect it. */
    snapshot(): WorldSnapshot {
        return Object.freeze({
            tick: this.clock.tick,
            ...this.clock.time,
            demo: this.demo,
            mode: this.mode,
            characters: Object.freeze(this.characters.map((character) => freezeCharacter(copyCharacter(character))))
        });
    }

    private get demo(): boolean {
        return this.mode === 'demo';
    }

    private animating(): boolean {
        return this.mode !== 'manual' || this.characters.some((character) => character.movement !== 'idle');
    }

    /**
     * Work after the clock has already advanced. Movement runs first so
     * encounters and conversations see the positions produced by this tick.
     * Facing is presentation-facing state owned by the simulation.
     */
    private simulateTick(): void {
        if (this.walk) {
            this.moveResidents(this.walk);
        }
        this.updateEncounters();
        this.faceSharedPartners();
    }

    private moveResidents(walk: WalkMap): void {
        for (const character of this.characters) {
            if (this.mode === 'schedule') {
                this.followSchedule(character);
            }
            if (character.movement === 'waiting') {
                character.waitTicks -= 1;
                if (character.waitTicks <= 0) {
                    this.departForNextStop(character);
                }
                continue;
            }
            if (character.movement !== 'walking') {
                continue;
            }
            const wasArrived = character.arrived;
            advanceMovement(character, walk, this.collision);
            if (!wasArrived && character.arrived && character.destinationId !== null) {
                character.locationId = character.destinationId;
                this.record({
                    type: 'arrived',
                    actorId: character.id,
                    locationId: character.destinationId
                });
            }
            if (this.demo && character.arrived) {
                character.movement = 'waiting';
                character.activity = 'idle';
                character.waitTicks = DEMO_WAIT_TICKS;
            } else if (this.mode === 'schedule' && character.arrived && character.scheduleFault === null) {
                this.performArrivedSchedule(character);
            }
        }
    }

    private encounterWorkPending(): boolean {
        return this.contacts.length > 0 || hasPairWithin(this.encounterResidents(), this.encounterRules.enterRadius);
    }

    private updateEncounters(): void {
        const step = stepEncounters(
            this.encounterResidents(),
            [],
            this.contacts,
            this.encounterRules
        );
        const contacts: EncounterContact[] = [];
        for (const contact of step.contacts) {
            if (contact.phase !== 'active' || contact.encounterId !== null) {
                contacts.push(contact);
                continue;
            }
            const encounterId = this.nextEncounterId;
            this.nextEncounterId += 1;
            const started = step.started.find((notice) =>
                notice.residentIds[0] === contact.residentIds[0] && notice.residentIds[1] === contact.residentIds[1]
            );
            if (!started) {
                throw new Error(`Encounter ${contact.residentIds.join(' and ')} was confirmed without a start notice.`);
            }
            contacts.push({ ...contact, encounterId });
            this.recordEncounter('encounter_started', { ...started, encounterId });
        }
        this.contacts = contacts;
        for (const notice of step.refined) {
            this.recordEncounter('encounter_updated', notice);
        }
        for (const notice of step.ended) {
            this.recordEncounter('encounter_ended', notice);
        }
        this.considerConversations();
        this.pruneConsumedEncounters();
    }

    /**
     * Active conversations resolve before new ones are admitted. Eligibility is
     * the live position, movement, activity, and pinned location.
     */
    private considerConversations(): void {
        this.resolveActiveConversations();
        this.admitConversations();
        this.resolveActiveConversations();
    }

    private resolveActiveConversations(): void {
        const active = [...this.conversationsById.values()].sort((left, right) => left.conversationId - right.conversationId);
        for (const conversation of active) {
            if (!this.conversationsById.has(conversation.conversationId)) {
                continue;
            }
            const permission = this.conversationEligibility(conversation);
            if (!permission.ok) {
                this.interruptConversation(conversation, interruptionReason(permission));
                continue;
            }
            if (conversation.phase === 'awaiting_greeting') {
                this.resolveAwaitingGreeting(conversation);
                continue;
            }
            if (conversation.phase === 'between_turns' && conversation.nextDueTick !== null && this.clock.tick >= conversation.nextDueTick) {
                this.speakDueReply(conversation);
                continue;
            }
            if (conversation.phase === 'closing' && conversation.completionTick !== null && this.clock.tick >= conversation.completionTick) {
                this.completeConversation(conversation);
            }
        }
    }

    private resolveAwaitingGreeting(conversation: ActiveConversation): void {
        const item = conversation.requestId === null ? undefined : this.greetingCases.get(conversation.requestId);
        if (!item) {
            return;
        }
        if (this.clock.tick < item.request.deadlineTick) {
            return;
        }
        const target = this.characters.find((character) => character.id === item.request.targetId);
        this.retireGreeting(item, 'deadline');
        this.speakTurn(conversation, {
            turn: 1,
            text: greetingText(target?.name ?? item.request.targetId, this.clock.time.hour),
            source: 'fallback',
            providerId: RULES_GREETING_PROVIDER,
            model: null,
            requestId: item.request.requestId,
            requestedTick: item.request.openingTick
        });
    }

    private admitConversations(): void {
        const candidates = this.contacts
            .filter((contact) => contact.encounterId !== null && !this.consumedConversationEncounters.has(contact.encounterId))
            .sort((left, right) => (left.encounterId ?? 0) - (right.encounterId ?? 0));
        for (const contact of candidates) {
            if (contact.encounterId === null) {
                continue;
            }
            const permission = this.permissionFor(contact.encounterId);
            if (!permission.ok) {
                continue;
            }
            const opportunity = permission.opportunity;
            if (this.reservedByResident.has(opportunity.actorId) || this.reservedByResident.has(opportunity.targetId)) {
                continue;
            }
            this.startConversation(contact.encounterId, opportunity);
        }
    }

    private startConversation(
        encounterId: number,
        opportunity: { actorId: string; targetId: string; locationId: string }
    ): void {
        const conversationId = this.nextConversationId;
        this.nextConversationId += 1;
        const conversation: ActiveConversation = {
            conversationId,
            encounterId,
            participantIds: [opportunity.actorId, opportunity.targetId],
            locationId: opportunity.locationId,
            phase: 'awaiting_greeting',
            transcript: [],
            greetingTick: null,
            nextDueTick: null,
            completionTick: null,
            requestId: null,
            replyRequestId: null,
            usesRulesReplies: this.greetingsMode === 'deterministic',
            openingTick: this.clock.tick
        };
        this.conversationsById.set(conversationId, conversation);
        this.reservedByResident.set(opportunity.actorId, conversationId);
        this.reservedByResident.set(opportunity.targetId, conversationId);
        this.consumedConversationEncounters.add(encounterId);
        this.record({
            type: 'conversation_started',
            conversationId,
            encounterId,
            participantIds: conversation.participantIds,
            locationId: conversation.locationId,
            relatedIds: conversation.participantIds
        });
        if (this.greetingsMode === 'deterministic') {
            const target = this.characters.find((character) => character.id === opportunity.targetId);
            this.speakTurn(conversation, {
                turn: 1,
                text: greetingText(target?.name ?? opportunity.targetId, this.clock.time.hour),
                source: 'rules',
                providerId: RULES_GREETING_PROVIDER,
                model: null,
                requestId: greetingRequestId(encounterId),
                requestedTick: this.clock.tick
            });
            return;
        }
        const request = this.buildGreetingRequest(encounterId, opportunity);
        conversation.requestId = request.requestId;
        this.greetingCases.set(request.requestId, { request });
    }

    private speakDueReply(conversation: ActiveConversation): void {
        const turn = conversation.transcript.length + 1;
        if (turn !== 2 && turn !== 3) {
            return;
        }
        if (conversation.usesRulesReplies) {
            this.speakTurn(conversation, {
                turn,
                text: conversationReplyText(turn),
                source: 'rules',
                providerId: RULES_GREETING_PROVIDER,
                model: null,
                requestId: `rules-reply:${conversation.conversationId}:${turn}`,
                requestedTick: this.clock.tick
            });
            return;
        }
        const item = conversation.replyRequestId === null ? undefined : this.replyCases.get(conversation.replyRequestId);
        if (item?.draft) {
            const draft = item.draft;
            this.retireReply(item, 'duplicate');
            conversation.replyRequestId = null;
            this.speakTurn(conversation, {
                turn,
                text: draft.text,
                tone: draft.tone,
                source: 'model',
                providerId: draft.providerId,
                model: draft.model,
                requestId: item.request.requestId,
                requestedTick: item.request.openingTick
            });
            return;
        }
        const requestId = item?.request.requestId ?? `reply:${this.sessionId}:${conversation.conversationId}:${turn}:missed`;
        const requestedTick = item?.request.openingTick ?? conversation.transcript[conversation.transcript.length - 1]?.spokenTick ?? this.clock.tick;
        if (item) {
            this.retireReply(item, 'deadline');
        }
        conversation.replyRequestId = null;
        this.speakTurn(conversation, {
            turn,
            text: conversationReplyText(turn),
            source: 'fallback',
            providerId: RULES_GREETING_PROVIDER,
            model: null,
            requestId,
            requestedTick
        });
    }

    private speakTurn(
        conversation: ActiveConversation,
        input: {
            turn: 1 | 2 | 3;
            text: string;
            tone?: ReplyTone;
            source: 'rules' | 'model' | 'fallback';
            providerId: string;
            model: string | null;
            requestId: string;
            requestedTick: number;
        }
    ): void {
        const speakerId = speakerForTurn(conversation.participantIds, input.turn);
        const listenerId = listenerForTurn(conversation.participantIds, input.turn);
        const tone = input.turn === 1 ? null : input.tone ?? (input.source === 'rules' ? 'friendly' : 'neutral');
        const line: ConversationLine = {
            turn: input.turn,
            speakerId,
            listenerId,
            text: input.text,
            source: input.source,
            spokenTick: this.clock.tick,
            tone
        };
        conversation.transcript.push(line);
        conversation.greetingTick = conversation.greetingTick ?? this.clock.tick;
        if (input.turn === 1) {
            this.record({
                type: 'greeting_spoken',
                conversationId: conversation.conversationId,
                encounterId: conversation.encounterId,
                turn: 1,
                requestId: input.requestId,
                actorId: speakerId,
                targetId: listenerId,
                locationId: conversation.locationId,
                text: input.text,
                source: input.source,
                providerId: input.providerId,
                model: input.model,
                requestedTick: input.requestedTick,
                appliedTick: this.clock.tick,
                relatedIds: conversation.participantIds
            });
            conversation.phase = 'between_turns';
            conversation.nextDueTick = nextTurnTick(this.clock.tick);
            conversation.completionTick = null;
            this.openNextReplyIfNeeded(conversation, 2);
            return;
        }
        const spokenReply = {
            type: 'conversation_reply_spoken' as const,
            tone,
            conversationId: conversation.conversationId,
            encounterId: conversation.encounterId,
            turn: input.turn,
            requestId: input.requestId,
            actorId: speakerId,
            targetId: listenerId,
            locationId: conversation.locationId,
            text: input.text,
            source: input.source,
            providerId: input.providerId,
            model: input.model,
            requestedTick: input.requestedTick,
            appliedTick: this.clock.tick,
            relatedIds: conversation.participantIds
        };
        const spokenEventId = this.record(spokenReply);
        const change = this.relationships.applySpokenReply({
            type: 'conversation_reply_spoken', id: spokenEventId, actorId: speakerId, targetId: listenerId,
            tone: tone ?? 'neutral'
        });
        if (change) {
            this.record({
                type: 'relationship_changed',
                fromId: listenerId,
                toId: speakerId,
                ...change,
                spokenEventId,
                relatedIds: [listenerId, speakerId]
            });
        }
        this.memories.applySpokenReply({ ...spokenReply, id: spokenEventId, tick: spokenReply.appliedTick });
        if (input.turn === 3) {
            conversation.phase = 'closing';
            conversation.nextDueTick = null;
            conversation.completionTick = completionTick(this.clock.tick);
            conversation.replyRequestId = null;
            return;
        }
        conversation.phase = 'between_turns';
        conversation.nextDueTick = nextTurnTick(this.clock.tick);
        conversation.completionTick = null;
        this.openNextReplyIfNeeded(conversation, 3);
    }

    private completeConversation(conversation: ActiveConversation): void {
        this.record({
            type: 'conversation_completed',
            conversationId: conversation.conversationId,
            encounterId: conversation.encounterId,
            participantIds: conversation.participantIds,
            locationId: conversation.locationId,
            spokenCount: conversation.transcript.length,
            relatedIds: conversation.participantIds
        });
        this.releaseConversation(conversation);
    }

    private interruptConversation(
        conversation: ActiveConversation,
        reason: ReturnType<typeof interruptionReason>
    ): void {
        if (conversation.requestId !== null) {
            const item = this.greetingCases.get(conversation.requestId);
            if (item) {
                this.retireGreeting(item, reason);
            }
        }
        if (conversation.replyRequestId !== null) {
            const item = this.replyCases.get(conversation.replyRequestId);
            if (item) {
                this.retireReply(item, reason);
            }
            conversation.replyRequestId = null;
        }
        this.record({
            type: 'conversation_interrupted',
            conversationId: conversation.conversationId,
            encounterId: conversation.encounterId,
            participantIds: conversation.participantIds,
            locationId: conversation.locationId,
            reason,
            spokenCount: conversation.transcript.length,
            relatedIds: conversation.participantIds
        });
        this.releaseConversation(conversation);
    }

    private releaseConversation(conversation: ActiveConversation): void {
        this.conversationsById.delete(conversation.conversationId);
        for (const residentId of conversation.participantIds) {
            if (this.reservedByResident.get(residentId) === conversation.conversationId) {
                this.reservedByResident.delete(residentId);
            }
        }
    }

    private revalidateConversations(): void {
        const active = [...this.conversationsById.values()];
        for (const conversation of active) {
            if (!this.conversationsById.has(conversation.conversationId)) {
                continue;
            }
            const permission = this.conversationEligibility(conversation);
            if (!permission.ok) {
                this.interruptConversation(conversation, interruptionReason(permission));
            }
        }
    }

    private conversationEligibility(conversation: ActiveConversation) {
        const contact = this.contacts.find((entry) => entry.encounterId === conversation.encounterId);
        return conversationPermission(contact, this.encounterResidents(), conversation.locationId);
    }

    private conversationForEncounter(encounterId: number): ActiveConversation | undefined {
        for (const conversation of this.conversationsById.values()) {
            if (conversation.encounterId === encounterId) {
                return conversation;
            }
        }
        return undefined;
    }

    private openNextReplyIfNeeded(conversation: ActiveConversation, turn: 2 | 3): void {
        if (conversation.usesRulesReplies || this.greetingsMode !== 'external') {
            return;
        }
        this.openReplyRequest(conversation, turn);
    }

    private openReplyRequest(
        conversation: ActiveConversation,
        turn: 2 | 3,
        preserved?: ReplyRequest
    ): void {
        const spokenTick = conversation.transcript[conversation.transcript.length - 1]?.spokenTick ?? this.clock.tick;
        const openingTick = preserved?.openingTick ?? this.clock.tick;
        const earliestSpeechTick = preserved?.earliestSpeechTick ?? nextTurnTick(spokenTick);
        const deadlineTick = preserved?.deadlineTick ?? earliestSpeechTick;
        const serial = this.nextReplySerial;
        this.nextReplySerial += 1;
        const actorId = speakerForTurn(conversation.participantIds, turn);
        const targetId = listenerForTurn(conversation.participantIds, turn);
        const request = copyReplyRequest({
            kind: 'reply',
            requestId: replyRequestId(this.sessionId, conversation.conversationId, turn, serial),
            sessionId: this.sessionId,
            conversationId: conversation.conversationId,
            encounterId: conversation.encounterId,
            turn,
            actorId,
            targetId,
            locationId: conversation.locationId,
            openingTick,
            earliestSpeechTick,
            deadlineTick,
            context: preserved?.context ?? this.buildReplyContext(conversation, actorId, targetId)
        });
        conversation.replyRequestId = request.requestId;
        conversation.usesRulesReplies = false;
        this.replyCases.set(request.requestId, { request, draft: null });
    }

    private buildReplyContext(
        conversation: ActiveConversation,
        actorId: string,
        targetId: string
    ): ReplyRequest['context'] {
        const actor = this.characters.find((character) => character.id === actorId);
        const target = this.characters.find((character) => character.id === targetId);
        const participant = (character: { id: string; name: string; occupation: string; activity: string } | undefined, id: string) => ({
            id,
            name: character?.name ?? id,
            occupation: character?.occupation ?? '',
            activity: character?.activity ?? '',
            personality: personalitySnapshotFor(id),
            emotionalState: this.emotionalSnapshot(id)
        });
        const transcript: ReplyTranscriptLine[] = conversation.transcript.map((line) => ({
            turn: line.turn,
            speakerId: line.speakerId,
            speakerName: this.characters.find((character) => character.id === line.speakerId)?.name ?? line.speakerId,
            listenerId: line.listenerId,
            text: line.text
        }));
        return {
            day: this.clock.time.day,
            time: formatTime(this.clock.time),
            locationId: conversation.locationId,
            locationName: conversation.locationId,
            actor: participant(actor, actorId),
            target: participant(target, targetId),
            actorAffinity: relationshipBand(this.relationshipScore(actorId, targetId)),
            transcript,
            memories: this.memories.recall(actorId, targetId, this.clock.tick, conversation.conversationId)
        };
    }

    private convertPendingRepliesToRules(): void {
        for (const item of [...this.replyCases.values()]) {
            if (!this.isRestoredDraft(item)) {
                this.retireReply(item, 'unknown_request');
            }
        }
        for (const conversation of this.conversationsById.values()) {
            const reply = conversation.replyRequestId === null ? undefined : this.replyCases.get(conversation.replyRequestId);
            if (reply && this.isRestoredDraft(reply)) {
                continue;
            }
            conversation.replyRequestId = null;
            if (conversation.phase === 'between_turns') {
                conversation.usesRulesReplies = true;
            }
        }
    }

    private isRestoredDraft(item: ReplyCase): boolean {
        return item.draft !== null && item.request.sessionId < this.sessionId;
    }

    private reopenRepliesForExternalMode(): void {
        for (const conversation of this.conversationsById.values()) {
            if (conversation.phase !== 'between_turns' || conversation.nextDueTick === null) {
                continue;
            }
            if (this.clock.tick >= conversation.nextDueTick) {
                continue;
            }
            const turn = (conversation.transcript.length + 1) as 2 | 3;
            if (turn !== 2 && turn !== 3) {
                continue;
            }
            conversation.usesRulesReplies = false;
            if (conversation.replyRequestId !== null && this.replyCases.has(conversation.replyRequestId)) {
                continue;
            }
            this.openReplyRequest(conversation, turn);
        }
    }

    private retireGreeting(item: GreetingCase, reason: GreetingRejectionReason): void {
        this.greetingCases.delete(item.request.requestId);
        this.rememberRetired(item.request.requestId, item.request.sessionId, reason);
    }

    private retireReply(item: ReplyCase, reason: GreetingRejectionReason): void {
        this.replyCases.delete(item.request.requestId);
        if (item.request.sessionId === this.sessionId) {
            this.rememberRetired(item.request.requestId, item.request.sessionId, reason);
        }
    }

    private rememberRetired(requestId: string, sessionId: number, reason: GreetingRejectionReason): void {
        if (this.retiredRequests.has(requestId)) {
            this.retiredRequests.set(requestId, { sessionId, reason });
            return;
        }
        this.retiredRequests.set(requestId, { sessionId, reason });
        this.retiredOrder.push(requestId);
        while (this.retiredOrder.length > DEFAULT_RETIRED_REQUEST_LIMIT) {
            const oldest = this.retiredOrder.shift();
            if (oldest !== undefined) {
                this.retiredRequests.delete(oldest);
            }
        }
    }

    private retiredSubmission(requestId: string, sessionId: number): GreetingSubmission {
        const retired = this.retiredRequests.get(requestId);
        if (!retired) {
            return { ok: false, reason: 'unknown_request' };
        }
        if (retired.sessionId !== sessionId) {
            return { ok: false, reason: 'stale_session' };
        }
        return { ok: false, reason: retired.reason };
    }

    private pruneConsumedEncounters(): void {
        if (this.consumedConversationEncounters.size === 0) {
            return;
        }
        const live = new Set<number>();
        for (const contact of this.contacts) {
            if (contact.encounterId !== null) {
                live.add(contact.encounterId);
            }
        }
        for (const conversation of this.conversationsById.values()) {
            live.add(conversation.encounterId);
        }
        for (const encounterId of [...this.consumedConversationEncounters]) {
            if (!live.has(encounterId)) {
                this.consumedConversationEncounters.delete(encounterId);
            }
        }
    }

    private viewOf(conversation: ActiveConversation): ConversationView {
        const nextSpeakerId = conversation.phase === 'awaiting_greeting'
            ? conversation.participantIds[0]
            : conversation.phase === 'between_turns'
                ? speakerForTurn(conversation.participantIds, (conversation.transcript.length + 1) as 2 | 3)
                : null;
        return {
            conversationId: conversation.conversationId,
            encounterId: conversation.encounterId,
            participantIds: conversation.participantIds,
            locationId: conversation.locationId,
            phase: conversation.phase,
            transcript: conversation.transcript,
            nextSpeakerId,
            currentLine: currentVisibleLine(conversation.transcript, this.clock.tick)
        };
    }

    private buildGreetingRequest(
        encounterId: number,
        opportunity: { actorId: string; targetId: string; locationId: string }
    ): GreetingRequest {
        const actor = this.characters.find((character) => character.id === opportunity.actorId);
        const target = this.characters.find((character) => character.id === opportunity.targetId);
        const openingTick = this.clock.tick;
        const participant = (character: { id: string; name: string; occupation: string; activity: string } | undefined, id: string) => ({
            id,
            name: character?.name ?? id,
            occupation: character?.occupation ?? '',
            activity: character?.activity ?? '',
            personality: personalitySnapshotFor(id),
            emotionalState: this.emotionalSnapshot(id)
        });
        return {
            kind: 'greeting',
            requestId: externalGreetingRequestId(this.sessionId, encounterId),
            sessionId: this.sessionId,
            encounterId,
            actorId: opportunity.actorId,
            targetId: opportunity.targetId,
            locationId: opportunity.locationId,
            openingTick,
            deadlineTick: openingTick + this.greetingDeadlineTicks,
            context: {
                day: this.clock.time.day,
                time: formatTime(this.clock.time),
                locationId: opportunity.locationId,
                locationName: opportunity.locationId,
                actor: participant(actor, opportunity.actorId),
                target: participant(target, opportunity.targetId),
                actorAffinity: relationshipBand(this.relationshipScore(opportunity.actorId, opportunity.targetId))
            }
        };
    }

    private permissionFor(encounterId: number) {
        const contact = this.contacts.find((entry) => entry.encounterId === encounterId);
        return greetingPermission(contact, this.encounterResidents());
    }

    private greetingWorkPending(): boolean {
        return this.greetingCases.size > 0 || this.replyCases.size > 0;
    }

    private conversationWorkPending(): boolean {
        return this.conversationsById.size > 0;
    }

    private recordEncounter(
        type: 'encounter_started' | 'encounter_updated' | 'encounter_ended',
        notice: EncounterNotice
    ): void {
        if (notice.encounterId === null) {
            throw new Error('An encounter event needs an id.');
        }
        if (type === 'encounter_updated') {
            if (notice.previousClassification === null || notice.previousClassification === notice.classification) {
                throw new Error('An encounter update needs a real classification change.');
            }
            this.record({
                type,
                encounterId: notice.encounterId,
                residentIds: notice.residentIds,
                classification: notice.classification,
                previousClassification: notice.previousClassification,
                locationId: notice.locationId,
                durationTicks: notice.durationTicks,
                relatedIds: notice.residentIds
            });
            return;
        }
        this.record({
            type,
            encounterId: notice.encounterId,
            residentIds: notice.residentIds,
            classification: notice.classification,
            locationId: notice.locationId,
            durationTicks: notice.durationTicks,
            relatedIds: notice.residentIds
        });
    }

    private encounterResidents(): readonly EncounterResident[] {
        return this.characters.map((character) => ({
            id: character.id,
            x: character.x,
            y: character.y,
            movement: character.movement,
            activity: character.activity,
            locationId: logicalLocationId(character)
        }));
    }

    private followSchedule(character: CharacterState): void {
        const schedule = this.schedules.find((entry) => entry.characterId === character.id);
        if (!schedule) {
            character.intendedActivity = null;
            this.interruptPerformed(character);
            this.failSchedule(character, null, null, `No schedule for ${character.id}.`);
            return;
        }
        let entry: ScheduleEntry;
        try {
            entry = scheduledActivityAtTick(schedule, this.clock.tick);
        } catch (error) {
            character.intendedActivity = null;
            this.interruptPerformed(character);
            const message = error instanceof Error ? error.message : 'Schedule could not be resolved.';
            this.failSchedule(character, null, null, message);
            return;
        }
        character.intendedActivity = entry.activity;
        const action = decideScheduleAction({
            movement: character.movement,
            destinationId: character.destinationId,
            locationId: logicalLocationId(character),
            arrived: character.arrived,
            pathLength: character.path.length,
            scheduleEntryId: character.scheduleEntryId,
            scheduleFault: character.scheduleFault,
            entryId: entry.id,
            entryLocationId: entry.locationId
        });
        if (action === 'hold') {
            return;
        }
        if (action === 'perform') {
            this.beginActivity(character, entry);
            return;
        }
        if (action === 'continue') {
            character.scheduleEntryId = entry.id;
            character.scheduleFault = null;
            return;
        }
        this.travelToSchedule(character, entry);
    }

    private performArrivedSchedule(character: CharacterState): void {
        const schedule = this.schedules.find((entry) => entry.characterId === character.id);
        if (!schedule) {
            return;
        }
        let entry: ScheduleEntry;
        try {
            entry = scheduledActivityAtTick(schedule, this.clock.tick);
        } catch {
            return;
        }
        if (character.destinationId !== entry.locationId) {
            return;
        }
        this.beginActivity(character, entry);
    }

    private travelToSchedule(character: CharacterState, entry: ScheduleEntry): void {
        const plan = this.plan(character, entry.locationId);
        if (!plan.ok) {
            this.finishPerformed(character);
            this.failSchedule(character, entry.id, entry.locationId, plan.message);
            character.intendedActivity = entry.activity;
            return;
        }
        this.finishPerformed(character);
        this.commitRoute(character, entry.locationId, plan.waypoints, plan.slotIndex);
        character.scheduleEntryId = entry.id;
        character.intendedActivity = entry.activity;
        character.scheduleFault = null;
        if (character.arrived) {
            this.beginActivity(character, entry);
        }
    }

    private beginActivity(character: CharacterState, entry: ScheduleEntry): void {
        const previousActivity = character.activity;
        const previousEntry = character.scheduleEntryId;
        const previousLocation = character.destinationId;
        const sameActivity = isScheduleActivity(previousActivity)
            && previousActivity === entry.activity
            && previousEntry === entry.id;
        if (isScheduleActivity(previousActivity) && !sameActivity) {
            this.record({
                type: 'activity_ended',
                actorId: character.id,
                locationId: previousLocation,
                activity: previousActivity,
                scheduleEntryId: previousEntry
            });
        }
        const destinationChanged = character.destinationId !== entry.locationId;
        character.scheduleEntryId = entry.id;
        character.intendedActivity = entry.activity;
        character.scheduleFault = null;
        character.destinationId = entry.locationId;
        character.locationId = entry.locationId;
        if (character.reservedLocationId !== entry.locationId || character.slotIndex === null) {
            const marker = this.markerAt(entry.locationId);
            if (marker) {
                const choice = this.chooseSlot(character, entry.locationId, marker);
                character.reservedLocationId = entry.locationId;
                character.slotIndex = choice.slot.index;
            }
        }
        character.activity = entry.activity;
        character.movement = 'idle';
        character.arrived = true;
        character.path = [];
        character.waypointIndex = 0;
        character.waitTicks = 0;
        if (destinationChanged) {
            this.record({
                type: 'destination_assigned',
                actorId: character.id,
                locationId: entry.locationId
            });
            this.record({
                type: 'arrived',
                actorId: character.id,
                locationId: entry.locationId
            });
        }
        if (!sameActivity) {
            this.record({
                type: 'activity_started',
                actorId: character.id,
                locationId: entry.locationId,
                activity: entry.activity,
                scheduleEntryId: entry.id
            });
        }
    }

    private failSchedule(
        character: CharacterState,
        entryId: string | null,
        locationId: string | null,
        message: string
    ): void {
        if (
            character.scheduleFault === message
            && character.scheduleEntryId === entryId
            && character.destinationId === locationId
            && character.movement === 'idle'
        ) {
            return;
        }
        character.scheduleEntryId = entryId;
        character.destinationId = locationId;
        character.scheduleFault = message;
        character.activity = 'idle';
        character.movement = 'idle';
        character.path = [];
        character.waypointIndex = 0;
        character.arrived = false;
        character.waitTicks = 0;
        character.routeIndex = 0;
        character.locationId = character.locationId === character.spawnId ? character.spawnId : character.locationId;
        if (!this.holdsReservedPlace(character)) {
            character.reservedLocationId = null;
            character.slotIndex = null;
        }
        this.record({
            type: 'destination_unreachable',
            actorId: character.id,
            locationId,
            scheduleEntryId: entryId,
            reason: message
        });
    }

    private finishPerformed(character: CharacterState): void {
        if (!isScheduleActivity(character.activity)) {
            return;
        }
        this.record({
            type: 'activity_ended',
            actorId: character.id,
            locationId: character.destinationId,
            activity: character.activity,
            scheduleEntryId: character.scheduleEntryId
        });
    }

    private cancelActiveRoute(character: CharacterState, reason: RouteCancelReason): void {
        const locationId = activeDestination(character);
        if (locationId === null) {
            return;
        }
        this.record({
            type: 'destination_cancelled',
            actorId: character.id,
            locationId,
            reason
        });
    }

    private interruptPerformed(character: CharacterState): void {
        if (!isScheduleActivity(character.activity)) {
            return;
        }
        this.record({
            type: 'activity_interrupted',
            actorId: character.id,
            locationId: character.destinationId,
            activity: character.activity,
            scheduleEntryId: character.scheduleEntryId
        });
    }

    private commitRoute(
        character: CharacterState,
        locationId: string,
        waypoints: readonly WorldPoint[],
        slotIndex: number
    ): void {
        const alreadyThere = waypoints.length === 0
            && character.destinationId === locationId
            && character.arrived;
        if (character.reservedLocationId !== null && character.reservedLocationId !== locationId) {
            character.locationId = character.arrived ? character.locationId : null;
        }
        if (waypoints.length > 0) {
            character.locationId = null;
        }
        character.reservedLocationId = locationId;
        character.slotIndex = slotIndex;
        applyWaypoints(character, locationId, waypoints);
        if (character.arrived) {
            character.locationId = locationId;
        }
        this.record({
            type: 'destination_assigned',
            actorId: character.id,
            locationId
        });
        if (waypoints.length === 0 && !alreadyThere) {
            this.record({
                type: 'arrived',
                actorId: character.id,
                locationId
            });
        }
    }

    private record(event: SimulationEventInput): number {
        return this.history.record(this.clock.tick, event);
    }

    private restoreEmotionalDefaults(): void {
        this.emotionalByResident.clear();
        for (const character of this.characters) {
            this.emotionalByResident.set(character.id, copyEmotionalState(DEFAULT_EMOTIONAL_STATE));
        }
    }

    private emotionalSnapshot(residentId: string): EmotionalState {
        return copyEmotionalState(this.emotionalByResident.get(residentId) ?? DEFAULT_EMOTIONAL_STATE);
    }

    private markerAt(locationId: string): SpawnMarker | undefined {
        const matches = this.markers.filter((marker) => marker.locationId === locationId);
        return matches.length === 1 ? matches[0] : undefined;
    }

    private departForNextStop(character: CharacterState): void {
        const route = DEMO_ROUTES.find((entry) => entry.characterId === character.id);
        if (!this.demo || !route) {
            character.movement = 'idle';
            character.waitTicks = 0;
            return;
        }
        character.routeIndex = (character.routeIndex + 1) % route.stops.length;
        const result = this.assignDestination(character, route.stops[character.routeIndex]);
        if (!result.ok) {
            this.releaseTravel(character);
            return;
        }
        this.holdIfAlreadyThere(character);
    }

    private holdIfAlreadyThere(character: CharacterState): void {
        if (!this.demo || !character.arrived) {
            return;
        }
        character.movement = 'waiting';
        character.activity = 'idle';
        character.waitTicks = DEMO_WAIT_TICKS;
    }

    private assignDestination(character: CharacterState, locationId: string): CommandResult {
        const plan = this.plan(character, locationId);
        if (!plan.ok) {
            return plan;
        }
        this.commitRoute(character, locationId, plan.waypoints, plan.slotIndex);
        if (plan.waypoints.length === 0) {
            return { ok: true, message: `${character.name} is already at ${locationId}.` };
        }
        return { ok: true, message: `${character.name} is walking to ${locationId}.` };
    }

    /**
     * Chooses a standing slot and a path to it. The reservation is written
     * only after a path exists, so a failed plan does not occupy a slot.
     */
    private plan(
        character: CharacterState,
        locationId: string
    ): { ok: true; waypoints: WorldPoint[]; slotIndex: number } | { ok: false; message: string } {
        if (this.routeTrace) {
            this.routeTrace.plans += 1;
        }
        if (!this.walk) {
            return { ok: false, message: 'The world has no walk map.' };
        }
        const matches = this.markers.filter((marker) => marker.locationId === locationId);
        if (matches.length === 0) {
            return { ok: false, message: `No location ${locationId}.` };
        }
        if (matches.length > 1) {
            return { ok: false, message: `Location ${locationId} is duplicated.` };
        }
        const marker = matches[0];
        if (marker.category === 'spawn') {
            return { ok: false, message: `${locationId} is a spawn marker, not a destination.` };
        }
        const choice = this.chooseSlot(character, locationId, marker);
        const path = findPath(this.walk, this.collision, character, choice.slot);
        if (!path.ok) {
            return { ok: false, message: `${locationId}: ${path.reason}` };
        }
        character.reservedLocationId = locationId;
        character.slotIndex = choice.slot.index;
        return { ok: true, waypoints: path.waypoints, slotIndex: choice.slot.index };
    }

    /**
     * Reuses a slot already reserved at this location. Otherwise picks the
     * first free reachable slot. If none remains, falls back to the marker,
     * which can overlap another resident.
     */
    private chooseSlot(
        character: CharacterState,
        locationId: string,
        marker: SpawnMarker
    ): { slot: StandingSlot } {
        const slots = this.slotsByLocation.get(locationId) ?? [{ index: 0, x: marker.x, y: marker.y }];
        if (character.reservedLocationId === locationId && character.slotIndex !== null) {
            const held = slots[character.slotIndex] ?? slots[0];
            if (held) {
                return { slot: held };
            }
        }
        const taken = new Set(
            this.characters
                .filter((other) => other.id !== character.id && other.reservedLocationId === locationId)
                .map((other) => other.slotIndex)
        );
        if (this.walk) {
            for (const slot of slots) {
                if (taken.has(slot.index)) {
                    continue;
                }
                const path = findPath(this.walk, this.collision, character, slot);
                if (path.ok) {
                    return { slot };
                }
            }
        }
        return { slot: slots[0] ?? { index: 0, x: marker.x, y: marker.y } };
    }

    private releaseTravel(character: CharacterState): void {
        const occupying = this.holdsReservedPlace(character);
        character.path = [];
        character.waypointIndex = 0;
        character.waitTicks = 0;
        character.routeIndex = 0;
        if (occupying) {
            character.destinationId = null;
            character.movement = 'idle';
            character.activity = 'idle';
            character.arrived = true;
            return;
        }
        character.destinationId = null;
        character.locationId = character.locationId === character.spawnId ? character.spawnId : null;
        character.reservedLocationId = null;
        character.slotIndex = null;
        character.movement = 'idle';
        character.activity = 'idle';
        character.arrived = false;
    }

    /** Stationary occupant of the slot they reserved. Walking residents do not hold a place. */
    private holdsReservedPlace(character: CharacterState): boolean {
        return character.movement !== 'walking'
            && character.locationId !== null
            && character.reservedLocationId === character.locationId
            && character.slotIndex !== null;
    }

    /**
     * A resident in an active conversation faces that partner. Otherwise
     * shared-location partners face each other. When several partners share
     * the place, each resident faces the partner with the lowest list index.
     */
    private faceSharedPartners(): void {
        for (let index = 0; index < this.characters.length; index += 1) {
            const character = this.characters[index];
            if (character.movement === 'walking' || character.activity === 'sleeping') {
                continue;
            }
            const selfPlace = logicalLocationId(character);
            if (selfPlace === null) {
                continue;
            }
            const conversationId = this.reservedByResident.get(character.id);
            const conversation = conversationId === undefined ? undefined : this.conversationsById.get(conversationId);
            let partner: CharacterState | undefined;
            if (conversation) {
                const otherId = conversation.participantIds[0] === character.id
                    ? conversation.participantIds[1]
                    : conversation.participantIds[0];
                const other = this.characters.find((entry) => entry.id === otherId);
                if (
                    other
                    && other.movement !== 'walking'
                    && other.activity !== 'sleeping'
                    && logicalLocationId(other) === selfPlace
                ) {
                    partner = other;
                }
            }
            if (!partner) {
                for (const contact of this.contacts) {
                    if (contact.phase !== 'active' || contact.classification !== 'shared_location') {
                        continue;
                    }
                    if (contact.residentIds[0] !== character.id && contact.residentIds[1] !== character.id) {
                        continue;
                    }
                    const otherId = contact.residentIds[0] === character.id ? contact.residentIds[1] : contact.residentIds[0];
                    const other = this.characters.find((entry) => entry.id === otherId);
                    if (!other || other.movement === 'walking' || other.activity === 'sleeping') {
                        continue;
                    }
                    if (logicalLocationId(other) !== selfPlace) {
                        continue;
                    }
                    if (!partner || this.characters.indexOf(other) < this.characters.indexOf(partner)) {
                        partner = other;
                    }
                }
            }
            if (!partner) {
                continue;
            }
            character.facing = facingFor(partner.x - character.x, partner.y - character.y, character.facing);
        }
    }
}

/** A route is active while its destination has been assigned and the resident has not arrived. */
function activeDestination(character: CharacterState): string | null {
    if (character.destinationId === null || character.arrived) {
        return null;
    }
    if (character.movement !== 'walking' && character.path.length === 0) {
        return null;
    }
    return character.destinationId;
}

function isScheduleActivity(activity: string): activity is ScheduleActivityType {
    return (SCHEDULE_ACTIVITY_TYPES as readonly string[]).includes(activity);
}

function applyWaypoints(character: CharacterState, locationId: string, waypoints: readonly WorldPoint[]): void {
    character.destinationId = locationId;
    character.path = waypoints.map((point) => ({ x: point.x, y: point.y }));
    character.waypointIndex = 0;
    character.waitTicks = 0;
    character.arrived = waypoints.length === 0;
    character.movement = waypoints.length === 0 ? 'idle' : 'walking';
    character.activity = waypoints.length === 0 ? 'idle' : 'walking';
    if (character.arrived) {
        character.locationId = locationId;
    }
}

function reservationOf(character: CharacterState): {
    id: string;
    reservedLocationId: string | null;
    slotIndex: number | null;
} {
    return {
        id: character.id,
        reservedLocationId: character.reservedLocationId,
        slotIndex: character.slotIndex
    };
}

function restoreReservations(
    characters: CharacterState[],
    held: readonly { id: string; reservedLocationId: string | null; slotIndex: number | null }[]
): void {
    for (const entry of held) {
        const character = characters.find((item) => item.id === entry.id);
        if (!character) {
            continue;
        }
        character.reservedLocationId = entry.reservedLocationId;
        character.slotIndex = entry.slotIndex;
    }
}

function buildSlotMap(
    markers: readonly SpawnMarker[],
    walk: WalkMap | undefined,
    collision: readonly PixelRect[],
    slotCount: number
): ReadonlyMap<string, readonly StandingSlot[]> {
    const slots = new Map<string, readonly StandingSlot[]>();
    if (!walk) {
        return slots;
    }
    for (const marker of markers) {
        if (marker.category === 'spawn') {
            continue;
        }
        slots.set(marker.locationId, generateStandingSlots(marker, walk, collision, slotCount));
    }
    return slots;
}

function copyCharacter(source: CharacterState): CharacterState {
    return {
        ...source,
        path: source.path.map((point) => ({ x: point.x, y: point.y }))
    };
}

function checkpointResident(character: CharacterState) {
    const { name, occupation, homeId, workplaceId, spawnId, artwork, ...state } = character;
    return state;
}

function nextDecisionSession(previous: number): number {
    if (!Number.isSafeInteger(previous) || previous < 1 || previous >= MAX_DECISION_SESSION_ID) {
        throw new RangeError('No fresh decision session is available within the decision bridge limit.');
    }
    return previous + 1;
}

interface GreetingCase {
    readonly request: GreetingRequest;
}

interface ReplyDraft {
    readonly text: string;
    readonly tone: ReplyTone;
    readonly providerId: string;
    readonly model: string | null;
    readonly acceptedTick: number;
}

interface ReplyCase {
    readonly request: ReplyRequest;
    draft: ReplyDraft | null;
}

interface RetiredRequest {
    readonly sessionId: number;
    readonly reason: GreetingRejectionReason;
}

export interface AcceptedReplyDraft {
    readonly tone: ReplyTone;
    readonly requestId: string;
    readonly conversationId: number;
    readonly encounterId: number;
    readonly turn: 2 | 3;
    readonly text: string;
    readonly acceptedTick: number;
    readonly providerId: string;
    readonly model: string | null;
}

export interface DecisionBookkeeping {
    readonly pendingGreetings: number;
    readonly pendingReplies: number;
    readonly retiredRequests: number;
    readonly consumedEncounters: number;
    readonly activeConversations: number;
}

interface ActiveConversation {
    readonly conversationId: number;
    readonly encounterId: number;
    readonly participantIds: readonly [string, string];
    readonly locationId: string;
    phase: ConversationActivePhase;
    transcript: ConversationLine[];
    greetingTick: number | null;
    nextDueTick: number | null;
    completionTick: number | null;
    requestId: string | null;
    replyRequestId: string | null;
    usesRulesReplies: boolean;
    readonly openingTick: number;
}

function greetingModeSetting(mode: GreetingMode | undefined): GreetingMode {
    if (mode === undefined) {
        return 'deterministic';
    }
    if (!GREETING_MODES.includes(mode)) {
        throw new RangeError(`Unknown greeting mode ${String(mode)}.`);
    }
    return mode;
}

function deadlineSetting(ticks: number | undefined): number {
    if (ticks === undefined) {
        return DEFAULT_GREETING_DEADLINE_TICKS;
    }
    if (!Number.isSafeInteger(ticks) || ticks < 0) {
        throw new RangeError('Greeting deadline must be a non-negative integer tick count.');
    }
    return ticks;
}

function copyGreetingRequest(request: GreetingRequest): GreetingRequest {
    return Object.freeze({
        ...request,
        context: Object.freeze({
            ...request.context,
            actor: copyGreetingParticipant(request.context.actor),
            target: copyGreetingParticipant(request.context.target)
        })
    });
}

function copyReplyRequest(request: ReplyRequest): ReplyRequest {
    return Object.freeze({
        ...request,
        context: Object.freeze({
            ...request.context,
            actor: copyGreetingParticipant(request.context.actor),
            target: copyGreetingParticipant(request.context.target),
            transcript: Object.freeze(request.context.transcript.map((line) => Object.freeze({ ...line }))),
            memories: Object.freeze(request.context.memories.map(memory => Object.freeze({ ...memory })))
        })
    });
}

function compareDecisionRequests(left: DecisionRequest, right: DecisionRequest): number {
    if (left.deadlineTick !== right.deadlineTick) {
        return left.deadlineTick - right.deadlineTick;
    }
    const leftConversation = left.kind === 'reply' ? left.conversationId : left.encounterId;
    const rightConversation = right.kind === 'reply' ? right.conversationId : right.encounterId;
    if (leftConversation !== rightConversation) {
        return leftConversation - rightConversation;
    }
    const leftTurn = left.kind === 'reply' ? left.turn : 1;
    const rightTurn = right.kind === 'reply' ? right.turn : 1;
    return leftTurn - rightTurn;
}

function copyGreetingParticipant(participant: GreetingRequest['context']['actor']): GreetingRequest['context']['actor'] {
    return Object.freeze({
        ...participant,
        personality: copyPersonality(participant.personality),
        emotionalState: copyEmotionalState(participant.emotionalState)
    });
}

function emotionalEditMessage(reason: 'not_object' | 'bad_mood' | 'bad_intensity' | 'bad_opinion'): string {
    if (reason === 'bad_mood') {
        return 'Mood must be one of the supported resident moods.';
    }
    if (reason === 'bad_intensity') {
        return 'Mood intensity must be an integer from 0 to 100.';
    }
    if (reason === 'bad_opinion') {
        return 'Opinion must be a single line of at most 160 characters.';
    }
    return 'Emotional state edit is incomplete.';
}

function copyPersonality(personality: PersonalitySnapshot): PersonalitySnapshot {
    return Object.freeze({
        traits: Object.freeze([...personality.traits]),
        speakingStyle: Object.freeze([...personality.speakingStyle]),
        interests: Object.freeze([...personality.interests])
    });
}

function freezeCharacter(character: CharacterState): CharacterState {
    const frozen = Object.freeze({
        ...character,
        path: Object.freeze(character.path.map((point) => Object.freeze({ x: point.x, y: point.y })))
    });
    return frozen as CharacterState;
}
