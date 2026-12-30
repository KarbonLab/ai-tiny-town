import {
    parseConversationReply,
    parseGreetingReply,
    type GreetingProposal,
    type ReplyProposal
} from '../shared/decisions';
import type { SimulationEvent } from '../simulation/events';
import type { DecisionRequest, ReplyRequest } from '../simulation/conversations';
import type { GreetingMode, GreetingRequest, GreetingSubmission } from '../simulation/greetings';
import type { AcceptedReplyDraft } from '../simulation/World';
import {
    OLLAMA_PROVIDER_ID,
    SIMULATED_PROVIDER_ID,
    type DecisionProvider,
    type ProviderDecisionRequest,
    type ProviderDecisionResult,
    type ProviderGreetingRequest
} from './DecisionProvider';

/** How many diagnostic rows are kept. Older rows are dropped. */
export const DEFAULT_DIAGNOSTIC_LIMIT = 8;

export const DECISION_OUTCOMES = ['accepted', 'rejected', 'cancelled', 'fallback'] as const;

export type DecisionOutcomeStatus = (typeof DECISION_OUTCOMES)[number];

export interface DecisionOutcome {
    readonly requestId: string;
    readonly status: DecisionOutcomeStatus;
    readonly reason: string | null;
    readonly latencyMs: number | null;
}

export interface DecisionDiagnostics {
    readonly providerId: string;
    readonly providerLabel: string;
    readonly pending: number;
    readonly inFlight: number;
    readonly buffered: number;
    readonly drafts: number;
    readonly last: DecisionOutcome | null;
    readonly history: readonly DecisionOutcome[];
}

/** The simulation surface the orchestrator is allowed to touch. Promises never call it. */
export interface GreetingDecisionWorld {
    greetingRequests(): readonly GreetingRequest[];
    replyRequests(): readonly ReplyRequest[];
    decisionRequests(): readonly DecisionRequest[];
    submitGreeting(proposal: GreetingProposal): GreetingSubmission;
    submitReply(proposal: ReplyProposal): GreetingSubmission;
    setGreetingMode(mode: GreetingMode): void;
    greetingMode(): GreetingMode;
    greetingSession(): number;
    reopenPendingReplies(): void;
    acceptedReplyDrafts(): readonly AcceptedReplyDraft[];
    events(): readonly SimulationEvent[];
}

export interface DecisionOrchestratorOptions {
    readonly provider?: DecisionProvider | null;
    readonly now?: () => number;
    readonly diagnosticLimit?: number;
}

interface Flight {
    readonly requestId: string;
    readonly sessionId: number;
    readonly epoch: number;
    readonly providerId: string;
    readonly model: string | null;
    readonly controller: AbortController;
    readonly startedAt: number;
}

interface BufferedReply {
    readonly requestId: string;
    readonly sessionId: number;
    readonly epoch: number;
    readonly providerId: string;
    readonly model: string | null;
    readonly result: ProviderDecisionResult;
    readonly latencyMs: number;
}

/**
 * Starts at most one decision request, stores the reply, and submits it only when the host asks.
 * A provider callback may append to the buffer. It must not call the world.
 */
export class DecisionOrchestrator {
    private readonly world: GreetingDecisionWorld;
    private readonly now: () => number;
    private readonly diagnosticLimit: number;
    private provider: DecisionProvider | null = null;
    private epoch = 1;
    private readonly flights = new Map<string, Flight>();
    private buffer: BufferedReply[] = [];
    private readonly started = new Set<string>();
    private readonly closed = new Set<string>();
    private readonly tracked = new Set<string>();
    private history: DecisionOutcome[] = [];
    private lastNotedEventId = 0;
    private awaitingRestoreAdvance = false;
    private disposed = false;

    constructor(world: GreetingDecisionWorld, options?: DecisionOrchestratorOptions) {
        this.world = world;
        this.now = options?.now ?? (() => performance.now());
        const limit = options?.diagnosticLimit ?? DEFAULT_DIAGNOSTIC_LIMIT;
        if (!Number.isSafeInteger(limit) || limit < 1) {
            throw new RangeError('Diagnostic limit must be a positive integer.');
        }
        this.diagnosticLimit = limit;
        if (options?.provider) {
            this.useProvider(options.provider);
        }
    }

    /** Prepares an inert binding. Changing provider through the normal controls can reopen turns. */
    prepareRestoredBinding(world: GreetingDecisionWorld & {
        rebindDecisionSession(abandonedSession: number, providerMode: GreetingMode): void;
    }): DecisionOrchestrator {
        if (this.disposed) {
            throw new Error('Cannot restore from a disposed decision host.');
        }
        const binding = new DecisionOrchestrator(world, { now: this.now, diagnosticLimit: this.diagnosticLimit });
        binding.provider = this.provider;
        binding.awaitingRestoreAdvance = true;
        const events = world.events();
        binding.lastNotedEventId = events[events.length - 1]?.id ?? 0;
        world.rebindDecisionSession(this.world.greetingSession(), binding.provider === null ? 'deterministic' : 'external');
        return binding;
    }

    /** Called by explicit Step and Resume. The ordinary paused frame never opens this gate. */
    releaseRestorePause(): boolean {
        const released = this.awaitingRestoreAdvance;
        this.awaitingRestoreAdvance = false;
        return released;
    }

    /** Permanently detaches this host and drops every uncommitted provider result. */
    dispose(): void {
        this.disposed = true;
        this.reset();
    }

    /** Future opportunities use the rules. In-flight work from a provider is cancelled. */
    useRules(): void {
        if (this.disposed) {
            return;
        }
        if (this.provider === null && this.flights.size === 0 && this.buffer.length === 0) {
            this.world.setGreetingMode('deterministic');
            return;
        }
        this.provider = null;
        this.epoch += 1;
        this.stopOutstanding(true);
        this.world.setGreetingMode('deterministic');
    }

    /**
     * Future opportunities ask this provider.
     * Selecting a different provider aborts the previous one and drops its buffered replies.
     * Selecting the same provider again leaves the current request alone.
     */
    useProvider(provider: DecisionProvider): void {
        if (this.disposed) {
            return;
        }
        if (this.provider === provider) {
            this.world.setGreetingMode('external');
            return;
        }
        const switching = this.provider !== null || this.world.greetingMode() === 'external';
        this.provider = provider;
        this.epoch += 1;
        this.stopOutstanding(true);
        this.world.setGreetingMode('external');
        if (switching) {
            this.world.reopenPendingReplies();
        }
        this.reconcile();
    }

    /**
     * Submits replies that are already buffered.
     * Call this only at a simulation boundary. Provider callbacks must not call it.
     */
    applyBuffered(): void {
        if (this.disposed || this.awaitingRestoreAdvance) {
            return;
        }
        const queued = this.buffer;
        this.buffer = [];
        for (const item of queued) {
            this.applyOne(item);
        }
    }

    /**
     * Aborts work whose request is gone, records fallback or cancellation, and starts at most one request.
     * This does not submit a proposal.
     */
    reconcile(): void {
        if (this.disposed || this.awaitingRestoreAdvance) {
            return;
        }
        const pending = this.pendingById();
        for (const request of pending.values()) {
            this.tracked.add(request.requestId);
        }
        for (const [requestId, flight] of this.flights) {
            if (!pending.has(requestId)) {
                flight.controller.abort();
                this.flights.delete(requestId);
            }
        }
        this.buffer = this.buffer.filter((item) => this.replyStillUsable(item));
        for (const requestId of [...this.tracked]) {
            if (!pending.has(requestId)) {
                this.noteDeparture(requestId);
            }
        }
        this.noteSpeechOutcomes();
        this.pruneSettled();
        if (this.provider === null || this.flights.size > 0) {
            return;
        }
        const drafts = new Set(this.world.acceptedReplyDrafts().map(({ requestId }) => requestId));
        const next = this.world.decisionRequests().find((request) => !this.started.has(request.requestId) && !drafts.has(request.requestId));
        if (next) {
            this.begin(next);
        }
    }

    /** Drops provider work and diagnostics. The selected provider and greeting mode stay as they are. */
    reset(): void {
        this.epoch += 1;
        this.awaitingRestoreAdvance = false;
        this.stopOutstanding(false);
        this.started.clear();
        this.closed.clear();
        this.tracked.clear();
        this.history = [];
        this.lastNotedEventId = 0;
    }

    diagnostics(): DecisionDiagnostics {
        const providerId = this.provider?.id ?? 'rules';
        const last = this.history[this.history.length - 1] ?? null;
        return {
            providerId,
            providerLabel: providerLabel(providerId),
            pending: this.world.decisionRequests().length,
            inFlight: this.flights.size,
            buffered: this.buffer.length,
            drafts: this.world.acceptedReplyDrafts().length,
            last,
            history: Object.freeze([...this.history])
        };
    }

    private applyOne(item: BufferedReply): void {
        if (item.epoch !== this.epoch || item.sessionId !== this.world.greetingSession()) {
            return;
        }
        const live = this.pendingById().get(item.requestId);
        if (!live) {
            this.noteDeparture(item.requestId);
            return;
        }
        if (item.result.status === 'failure') {
            this.record({
                requestId: live.requestId,
                status: 'rejected',
                reason: 'provider failure',
                latencyMs: item.latencyMs
            });
            return;
        }
        if (live.kind === 'reply') {
            this.applyReply(live, item);
            return;
        }
        const parsed = parseGreetingReply(item.result.reply);
        if (!parsed.ok) {
            this.record({
                requestId: live.requestId,
                status: 'rejected',
                reason: parsed.reason,
                latencyMs: item.latencyMs
            });
            return;
        }
        const proposal: GreetingProposal = {
            requestId: live.requestId,
            sessionId: live.sessionId,
            encounterId: live.encounterId,
            actorId: live.actorId,
            targetId: live.targetId,
            action: 'greet',
            text: parsed.text,
            providerId: item.providerId,
            model: item.model
        };
        const submission = this.world.submitGreeting(proposal);
        this.noteSubmission(live.requestId, submission, item.latencyMs, false);
    }

    private applyReply(live: ReplyRequest, item: BufferedReply): void {
        if (item.result.status !== 'success') {
            return;
        }
        const parsed = parseConversationReply(item.result.reply);
        if (!parsed.ok) {
            this.record({
                requestId: live.requestId,
                status: 'rejected',
                reason: parsed.reason,
                latencyMs: item.latencyMs
            });
            return;
        }
        const proposal: ReplyProposal = {
            tone: parsed.tone,
            requestId: live.requestId,
            sessionId: live.sessionId,
            conversationId: live.conversationId,
            encounterId: live.encounterId,
            turn: live.turn,
            actorId: live.actorId,
            targetId: live.targetId,
            action: 'reply',
            text: parsed.text,
            providerId: item.providerId,
            model: item.model
        };
        const submission = this.world.submitReply(proposal);
        this.noteSubmission(live.requestId, submission, item.latencyMs, true);
    }

    private noteSubmission(
        requestId: string,
        submission: GreetingSubmission,
        latencyMs: number,
        draft: boolean
    ): void {
        if (submission.ok) {
            this.record({
                requestId,
                status: 'accepted',
                reason: draft ? 'draft' : null,
                latencyMs
            });
            if (!draft) {
                this.closed.add(requestId);
            }
            return;
        }
        this.record({
            requestId,
            status: 'rejected',
            reason: submission.reason,
            latencyMs
        });
        if (submission.reason === 'deadline' || submission.reason === 'duplicate' || submission.reason === 'stale_session') {
            this.closed.add(requestId);
        }
    }

    private begin(request: DecisionRequest): void {
        const provider = this.provider;
        if (!provider || this.flights.has(request.requestId) || this.started.has(request.requestId)) {
            return;
        }
        const controller = new AbortController();
        const flight: Flight = {
            requestId: request.requestId,
            sessionId: request.sessionId,
            epoch: this.epoch,
            providerId: provider.id,
            model: provider.model,
            controller,
            startedAt: this.now()
        };
        this.started.add(request.requestId);
        this.flights.set(request.requestId, flight);
        const input = providerRequest(request);
        let pending: Promise<ProviderDecisionResult>;
        try {
            pending = Promise.resolve(provider.requestDecision(input, controller.signal));
        } catch (error) {
            pending = Promise.resolve({
                status: 'failure',
                reason: error instanceof Error ? error.message : 'provider failure'
            });
        }
        void pending.then(
            (result) => this.settle(flight, result),
            (error: unknown) => this.settle(flight, {
                status: 'failure',
                reason: error instanceof Error ? error.message : 'provider failure'
            })
        );
    }

    private settle(flight: Flight, result: ProviderDecisionResult): void {
        if (this.flights.get(flight.requestId) === flight) {
            this.flights.delete(flight.requestId);
        }
        if (this.disposed || flight.epoch !== this.epoch || flight.sessionId !== this.world.greetingSession() || flight.controller.signal.aborted) {
            return;
        }
        const latency = this.now() - flight.startedAt;
        const reportedModel = result.status === 'success' ? result.model : undefined;
        this.buffer.push({
            requestId: flight.requestId,
            sessionId: flight.sessionId,
            epoch: flight.epoch,
            providerId: flight.providerId,
            model: typeof reportedModel === 'string' && reportedModel.length > 0 ? reportedModel : flight.model,
            result,
            latencyMs: Number.isFinite(latency) ? Math.max(0, Math.round(latency)) : 0
        });
    }

    private stopOutstanding(recordCancellation: boolean): void {
        for (const flight of this.flights.values()) {
            flight.controller.abort();
            if (recordCancellation) {
                this.started.delete(flight.requestId);
                this.record({
                    requestId: flight.requestId,
                    status: 'cancelled',
                    reason: 'aborted',
                    latencyMs: null
                });
            }
        }
        this.flights.clear();
        if (recordCancellation) {
            for (const item of this.buffer) {
                this.started.delete(item.requestId);
                this.record({
                    requestId: item.requestId,
                    status: 'cancelled',
                    reason: 'aborted',
                    latencyMs: null
                });
            }
        }
        this.buffer = [];
    }

    private replyStillUsable(item: BufferedReply): boolean {
        if (item.epoch !== this.epoch || item.sessionId !== this.world.greetingSession()) {
            return false;
        }
        if (!this.pendingById().has(item.requestId)) {
            this.noteDeparture(item.requestId);
            return false;
        }
        return true;
    }

    private noteDeparture(requestId: string): void {
        if (this.closed.has(requestId)) {
            this.forget(requestId);
            return;
        }
        const spoken = [...this.world.events()].reverse().find((event) =>
            (event.type === 'greeting_spoken' || event.type === 'conversation_reply_spoken') && event.requestId === requestId
        );
        if (spoken && (spoken.type === 'greeting_spoken' || spoken.type === 'conversation_reply_spoken') && spoken.source === 'fallback') {
            this.record({ requestId, status: 'fallback', reason: null, latencyMs: null });
        } else if (spoken && (spoken.type === 'greeting_spoken' || spoken.type === 'conversation_reply_spoken') && spoken.source === 'model') {
            this.record({
                requestId,
                status: 'accepted',
                reason: spoken.type === 'conversation_reply_spoken' ? 'applied' : null,
                latencyMs: null
            });
        } else if (spoken && spoken.type === 'conversation_reply_spoken' && spoken.source === 'rules') {
            this.record({ requestId, status: 'cancelled', reason: 'rules', latencyMs: null });
        } else {
            this.record({ requestId, status: 'cancelled', reason: null, latencyMs: null });
        }
        this.closed.add(requestId);
        this.forget(requestId);
    }

    private noteSpeechOutcomes(): void {
        for (const event of this.world.events()) {
            if (event.id <= this.lastNotedEventId) {
                continue;
            }
            this.lastNotedEventId = event.id;
            if (event.type === 'greeting_spoken' && event.source === 'fallback' && !this.closed.has(event.requestId)) {
                this.record({
                    requestId: event.requestId,
                    status: 'fallback',
                    reason: null,
                    latencyMs: null
                });
                this.closed.add(event.requestId);
            }
            if (event.type === 'conversation_reply_spoken' && event.source === 'fallback' && !this.closed.has(event.requestId)) {
                this.record({
                    requestId: event.requestId,
                    status: 'fallback',
                    reason: null,
                    latencyMs: null
                });
                this.closed.add(event.requestId);
            }
            if (event.type === 'conversation_reply_spoken' && event.source === 'model') {
                this.record({
                    requestId: event.requestId,
                    status: 'accepted',
                    reason: 'applied',
                    latencyMs: null
                });
                this.closed.add(event.requestId);
            }
        }
    }

    private pruneSettled(): void {
        const pending = this.pendingById();
        for (const requestId of [...this.started]) {
            if (!pending.has(requestId) && !this.flights.has(requestId)) {
                this.started.delete(requestId);
            }
        }
        for (const requestId of [...this.closed]) {
            if (!pending.has(requestId)) {
                this.closed.delete(requestId);
            }
        }
        for (const requestId of [...this.tracked]) {
            if (!pending.has(requestId)) {
                this.tracked.delete(requestId);
            }
        }
    }

    private forget(requestId: string): void {
        this.started.delete(requestId);
        this.tracked.delete(requestId);
    }

    private pendingById(): Map<string, DecisionRequest> {
        return new Map(this.world.decisionRequests().map((request) => [request.requestId, request]));
    }

    private record(outcome: DecisionOutcome): void {
        this.history.push(Object.freeze({ ...outcome }));
        if (this.history.length > this.diagnosticLimit) {
            this.history.splice(0, this.history.length - this.diagnosticLimit);
        }
    }
}

export function providerLabel(providerId: string): string {
    if (providerId === 'rules') {
        return 'Rules';
    }
    if (providerId === SIMULATED_PROVIDER_ID) {
        return 'Simulated';
    }
    if (providerId === OLLAMA_PROVIDER_ID) {
        return 'Ollama';
    }
    return providerId;
}

/** One compact HUD line. Latency is included when the outcome recorded it. */
export function formatDecisionDiagnostics(diagnostics: DecisionDiagnostics): string {
    const last = diagnostics.last;
    let lastText = 'none';
    if (last) {
        const reason = last.reason ? ` ${last.reason}` : '';
        const latency = last.latencyMs !== null ? ` ${last.latencyMs}ms` : '';
        lastText = `${last.status}${reason}${latency}`;
    }
    const activity = [
        diagnostics.inFlight > 0 ? `in flight ${diagnostics.inFlight}` : '',
        diagnostics.buffered > 0 ? `buffered ${diagnostics.buffered}` : '',
        diagnostics.drafts > 0 ? `drafts ${diagnostics.drafts}` : ''
    ].filter((part) => part.length > 0);
    const middle = activity.length > 0 ? `  ${activity.join('  ')}` : '';
    return `${diagnostics.providerLabel}  pending ${diagnostics.pending}${middle}  last ${lastText}`;
}

function providerRequest(request: DecisionRequest): ProviderDecisionRequest {
    if (request.kind === 'reply') {
        return {
            kind: 'reply',
            requestId: request.requestId,
            sessionId: request.sessionId,
            conversationId: request.conversationId,
            encounterId: request.encounterId,
            turn: request.turn,
            actorId: request.actorId,
            targetId: request.targetId,
            locationId: request.locationId,
            openingTick: request.openingTick,
            earliestSpeechTick: request.earliestSpeechTick,
            deadlineTick: request.deadlineTick,
            context: {
                day: request.context.day,
                time: request.context.time,
                locationId: request.context.locationId,
                locationName: request.context.locationName,
                actorAffinity: request.context.actorAffinity,
                actor: { ...request.context.actor },
                target: { ...request.context.target },
                transcript: request.context.transcript.map((line) => ({ ...line })),
                memories: request.context.memories.map(({ source, tone, text }) => ({ source, tone, text }))
            }
        };
    }
    return greetingProviderRequest(request);
}

function greetingProviderRequest(request: GreetingRequest): ProviderGreetingRequest {
    return {
        kind: 'greeting',
        requestId: request.requestId,
        sessionId: request.sessionId,
        encounterId: request.encounterId,
        actorId: request.actorId,
        targetId: request.targetId,
        locationId: request.locationId,
        openingTick: request.openingTick,
        deadlineTick: request.deadlineTick,
        context: {
            day: request.context.day,
            time: request.context.time,
            locationId: request.context.locationId,
            locationName: request.context.locationName,
            actorAffinity: request.context.actorAffinity,
            actor: { ...request.context.actor },
            target: { ...request.context.target }
        }
    };
}
