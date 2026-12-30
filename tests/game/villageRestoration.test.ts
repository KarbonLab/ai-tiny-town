import { describe, expect, it } from 'vitest';
import type {
    DecisionProvider, ProviderDecisionRequest, ProviderDecisionResult, ProviderGreetingRequest
} from '../../src/agent/DecisionProvider';
import { VillageSession } from '../../src/game/VillageSession';
import { MAX_DECISION_SESSION_ID } from '../../src/shared/decisions';
import type { ReplyRequest } from '../../src/simulation/conversations';
import type { GreetingRequest } from '../../src/simulation/greetings';
import { World, type WorldOptions } from '../../src/simulation/World';

const options: WorldOptions = {
    markers: [
        { locationId: 'inn', x: 48, y: 32 },
        { locationId: 'gate', x: 200, y: 32 },
        { locationId: 'spawn_farmer', x: 48, y: 32, category: 'spawn' },
        { locationId: 'spawn_merchant', x: 52, y: 32, category: 'spawn' },
        { locationId: 'spawn_blacksmith', x: 56, y: 32, category: 'spawn' }
    ],
    walk: { width: 16, height: 6, tileWidth: 16, tileHeight: 16, blocked: Array<boolean>(96).fill(false) },
    greetingMode: 'external'
};
const msPerTick = 100;
const providerId = 'fixture';
const model = 'headless';

interface PendingCall {
    request: ProviderDecisionRequest;
    signal: AbortSignal;
    resolve(result: ProviderDecisionResult): void;
}

class ManualProvider implements DecisionProvider {
    readonly model = model;
    readonly calls: PendingCall[] = [];

    constructor(readonly id = providerId) {}

    requestGreeting(request: ProviderGreetingRequest, signal: AbortSignal): Promise<ProviderDecisionResult> {
        return this.requestDecision(request, signal);
    }

    requestDecision(request: ProviderDecisionRequest, signal: AbortSignal): Promise<ProviderDecisionResult> {
        // Deliberately ignores abort. Tests resolve abandoned calls after adoption.
        return new Promise((resolve) => this.calls.push({ request, signal, resolve }));
    }

    async succeed(index: number, text: string): Promise<void> {
        const call = this.calls[index];
        call.resolve({ status: 'success', reply: call.request.kind === 'greeting'
            ? { action: 'greet', text } : { action: 'reply', text, tone: 'neutral' } });
        await Promise.resolve();
    }
}

function village(): VillageSession {
    let id = 0;
    return new VillageSession(options, () => `village-run-${++id}`);
}

function openGreeting(session: VillageSession): GreetingRequest {
    expect(session.world.goTo('farmer', 'inn').ok).toBe(true);
    expect(session.world.goTo('merchant', 'inn').ok).toBe(true);
    for (let tick = 0; tick < 60 && session.world.greetingRequests().length === 0; tick += 1) {
        session.world.step();
    }
    expect(session.world.greetingRequests()).toHaveLength(1);
    return session.world.greetingRequests()[0];
}

function greet(request: GreetingRequest, text = 'Good to see you, Clara.') {
    return {
        requestId: request.requestId, sessionId: request.sessionId, encounterId: request.encounterId,
        actorId: request.actorId, targetId: request.targetId, action: 'greet' as const, text, providerId, model
    };
}

function reply(request: ReplyRequest, text = 'Good to see you too.') {
    return {
        requestId: request.requestId, sessionId: request.sessionId,
        encounterId: request.encounterId, conversationId: request.conversationId, turn: request.turn,
        actorId: request.actorId, targetId: request.targetId, action: 'reply' as const, tone: 'neutral' as const, text, providerId, model
    };
}

function openReply(session: VillageSession): ReplyRequest {
    expect(session.world.submitGreeting(greet(openGreeting(session)))).toEqual({ ok: true });
    return session.world.replyRequests()[0];
}

function openedSpeech(world: World) {
    return world.events().filter((event) => event.type === 'greeting_spoken' || event.type === 'conversation_reply_spoken');
}

describe('live village checkpoint adoption', () => {
    it('re-keys a greeting, adopts the saved tick, clears frame time, and waits for explicit Step', () => {
        const session = village();
        const provider = new ManualProvider();
        session.decisions.useProvider(provider);
        const original = openGreeting(session);
        const saved = session.exportCheckpoint();
        session.frame(75, msPerTick);
        expect(session.interpolation(msPerTick)).toBe(0.75);
        expect(provider.calls).toHaveLength(1);

        session.restoreCheckpoint(saved);
        const request = session.world.greetingRequests()[0];
        expect(request).toEqual({ ...original, requestId: expect.not.stringMatching(original.requestId), sessionId: original.sessionId + 1 });
        expect(session.runId).toBe(saved.runId);
        expect(session.running).toBe(false);
        expect(session.interpolation(msPerTick)).toBe(0);
        expect(session.world.snapshot().tick).toBe(saved.world.tick);
        expect(session.world.events()).toEqual(saved.world.journal.events);
        expect(session.decisions.diagnostics().providerId).toBe(provider.id);
        expect(provider.calls[0].signal.aborted).toBe(true);

        session.frame(10_000, msPerTick);
        session.frame(10_000, msPerTick);
        expect(session.world.snapshot().tick).toBe(saved.world.tick);
        expect(provider.calls).toHaveLength(1);
        expect(session.stepOnce()).toBe(true);
        expect(session.world.snapshot().tick).toBe(saved.world.tick + 1);
        expect(provider.calls).toHaveLength(2);
        expect(provider.calls[1].request).toEqual(request);
    });

    it('releases on Resume at the saved tick and ignores an old provider that completes after abort', async () => {
        const session = village();
        const provider = new ManualProvider();
        session.decisions.useProvider(provider);
        const request = openGreeting(session);
        session.frame(0, msPerTick);
        const oldHost = session.decisions;
        const saved = session.exportCheckpoint();
        session.restoreCheckpoint(saved);
        await provider.succeed(0, 'Abandoned greeting.');
        oldHost.reconcile();
        oldHost.applyBuffered();
        expect(oldHost.diagnostics().buffered).toBe(0);
        expect(session.world.submitGreeting(greet(request))).toEqual({ ok: false, reason: 'stale_session' });
        expect(openedSpeech(session.world)).toHaveLength(0);
        session.togglePlay();
        expect(session.running).toBe(true);
        expect(session.world.snapshot().tick).toBe(saved.world.tick);
        expect(provider.calls).toHaveLength(2);
        await provider.succeed(1, 'Restored greeting.');
        session.frame(40, msPerTick);
        expect(session.world.snapshot().tick).toBe(saved.world.tick);
        expect(openedSpeech(session.world)).toEqual([expect.objectContaining({ text: 'Restored greeting.', requestId: provider.calls[1].request.requestId })]);
    });

    it('drops a host-buffered reply while re-keying the unresolved authoritative request', async () => {
        const session = village();
        const provider = new ManualProvider();
        session.decisions.useProvider(provider);
        const request = openReply(session);
        session.frame(0, msPerTick);
        await provider.succeed(0, 'Previously buffered.');
        expect(session.decisions.diagnostics().buffered).toBe(1);
        const oldHost = session.decisions;
        const conversations = session.world.conversations();
        const saved = session.exportCheckpoint();

        session.restoreCheckpoint(saved);
        expect(oldHost.diagnostics().buffered).toBe(0);
        expect(session.world.submitReply(reply(request))).toEqual({ ok: false, reason: 'stale_session' });
        const rekeyed = session.world.replyRequests()[0];
        expect(rekeyed).toEqual({ ...request, requestId: expect.not.stringMatching(request.requestId), sessionId: request.sessionId + 1 });
        expect(session.world.acceptedReplyDrafts()).toEqual([]);
        expect(session.world.conversations()).toEqual(conversations);
        expect(session.world.events()).toEqual(saved.world.journal.events);
        session.togglePlay();
        const { memories, ...providerContext } = rekeyed.context;
        expect(memories).toEqual([]);
        expect(provider.calls[1].request).toEqual({ ...rekeyed, context: providerContext });
        await provider.succeed(1, 'New reply.');
        session.frame(0, msPerTick);
        expect(session.world.acceptedReplyDrafts()[0].text).toBe('New reply.');
        expect(openedSpeech(session.world)).toHaveLength(1);
    });


    it('keeps a nonempty recall internal across adoption and retires a late callback from an abandoned future', async () => {
        const session = village();
        const provider = new ManualProvider();
        session.decisions.useProvider(provider);
        openReply(session);
        session.frame(0, msPerTick);
        const historicalProjection = [{ source: 'model', tone: 'neutral', text: 'Previous market plans.' }] as const;
        const saved = session.exportCheckpoint();
        saved.world.replies[0].request.context.memories = historicalProjection.map(row => ({ ...row }));
        const abandonedHost = session.decisions;

        session.restoreCheckpoint(saved);
        expect(session.running).toBe(false);
        expect(session.world.replyRequests()[0].context.memories).toEqual(historicalProjection);
        expect(provider.calls).toHaveLength(1);
        expect(provider.calls[0].signal.aborted).toBe(true);
        await provider.succeed(0, 'Abandoned reply.');
        abandonedHost.reconcile();
        abandonedHost.applyBuffered();
        expect(session.world.acceptedReplyDrafts()).toEqual([]);
        expect(session.world.memorySnapshot()).toEqual([]);

        const firstContinuation = session.world.replyRequests()[0];
        session.togglePlay();
        expect(provider.calls).toHaveLength(2);
        const { memories, ...wireContext } = firstContinuation.context;
        expect(memories).toEqual(historicalProjection);
        expect(provider.calls[1].request).toEqual({ ...firstContinuation, context: wireContext });
        await provider.succeed(1, 'Reply from the first continuation.');
        session.frame(0, msPerTick);
        expect(session.world.memorySnapshot()).toEqual([]);
        session.world.advance(17);
        const [abandonedMemory] = session.world.memorySnapshot();
        expect(abandonedMemory.text).toBe('Reply from the first continuation.');

        session.restoreCheckpoint(saved);
        const resumed = session.world.replyRequests()[0];
        expect(resumed.sessionId).toBeGreaterThan(firstContinuation.sessionId);
        expect(resumed.context.memories).toEqual(historicalProjection);
        expect(session.world.memorySnapshot()).toEqual([]);
        expect(session.world.submitReply(reply(resumed, 'Reply from the resumed continuation.'))).toEqual({ ok: true });
        session.world.advance(17);
        expect(session.world.memorySnapshot()).toMatchObject([{
            id: abandonedMemory.id, text: 'Reply from the resumed continuation.'
        }]);
    });

    it('retains a restored draft and its request ID without reissuing it, then speaks it once', () => {
        const session = village();
        const provider = new ManualProvider();
        session.decisions.useProvider(provider);
        const request = openReply(session);
        expect(session.world.submitReply(reply(request))).toEqual({ ok: true });
        const saved = session.exportCheckpoint();
        const oldSpeech = openedSpeech(session.world);
        const draft = session.world.acceptedReplyDrafts()[0];

        session.restoreCheckpoint(saved);
        expect(session.world.acceptedReplyDrafts()).toEqual([draft]);
        expect(openedSpeech(session.world)).toEqual(oldSpeech);
        expect(session.world.submitReply(reply(request, 'Stale replacement.'))).toEqual({ ok: false, reason: 'stale_session' });
        const guessed = { ...reply(request, 'Guessed replacement.'), sessionId: session.world.greetingSession() };
        expect(session.world.submitReply(guessed)).toEqual({ ok: false, reason: 'unknown_request' });
        session.frame(250, msPerTick);
        session.togglePlay();
        expect(provider.calls).toHaveLength(0);
        while (session.world.snapshot().tick < request.earliestSpeechTick) {
            session.frame(msPerTick, msPerTick);
        }
        expect(openedSpeech(session.world)).toEqual([
            ...oldSpeech,
            expect.objectContaining({ turn: 2, text: draft.text, source: 'model', tick: request.earliestSpeechTick, requestId: request.requestId })
        ]);
        expect(provider.calls).toHaveLength(1);
        expect(provider.calls[0].request).toMatchObject({ kind: 'reply', turn: 3, sessionId: session.world.greetingSession() });
        session.frame(msPerTick, msPerTick);
        expect(openedSpeech(session.world).filter((event) => event.turn === 2)).toHaveLength(1);
        const after = session.exportCheckpoint();
        expect(World.restoreCheckpoint(after, options).world.exportCheckpoint(after.runId)).toEqual(after);
    });

    it('discards the restored draft when a participant leaves without adding journal speech', () => {
        const session = village();
        const request = openReply(session);
        expect(session.world.submitReply(reply(request))).toEqual({ ok: true });
        session.restoreCheckpoint(session.exportCheckpoint());
        expect(session.world.goTo('merchant', 'gate').ok).toBe(true);
        expect(session.world.acceptedReplyDrafts()).toEqual([]);
        session.togglePlay();
        session.world.advance(40);
        expect(openedSpeech(session.world).map((event) => event.turn)).toEqual([1]);
        expect(session.world.events().some((event) => event.type === 'conversation_interrupted')).toBe(true);
        expect(() => session.restoreCheckpoint(session.exportCheckpoint())).not.toThrow();
    });

    it('keeps the original external deadlines and falls back on those ticks with Rules selected', () => {
        const session = village();
        const pending = openGreeting(session);
        session.restoreCheckpoint(session.exportCheckpoint());
        expect(session.world.greetingMode()).toBe('deterministic');
        expect(session.decisions.diagnostics().providerId).toBe('rules');
        const greeting = session.world.greetingRequests()[0];
        expect(greeting.deadlineTick).toBe(pending.deadlineTick);
        while (session.world.snapshot().tick < pending.deadlineTick - 1) {
            session.stepOnce();
        }
        expect(openedSpeech(session.world)).toHaveLength(0);
        session.stepOnce();
        expect(openedSpeech(session.world)).toEqual([expect.objectContaining({
            source: 'fallback', tick: pending.deadlineTick, requestId: greeting.requestId
        })]);

        const savedReplySource = village();
        const oldReply = openReply(savedReplySource);
        session.restoreCheckpoint(savedReplySource.exportCheckpoint());
        const newReply = session.world.replyRequests()[0];
        expect(newReply.deadlineTick).toBe(oldReply.deadlineTick);
        expect(newReply.earliestSpeechTick).toBe(oldReply.earliestSpeechTick);
        while (session.world.snapshot().tick < oldReply.deadlineTick) {
            session.stepOnce();
        }
        expect(openedSpeech(session.world)[1]).toMatchObject({ source: 'fallback', requestId: newReply.requestId, tick: oldReply.deadlineTick });
    });

    it('keeps allocating larger generations across repeated loads, older checkpoints, and reset', () => {
        const session = village();
        const old = openGreeting(session);
        const earlier = session.exportCheckpoint();
        expect(session.world.submitGreeting(greet(old))).toEqual({ ok: true });
        const later = session.exportCheckpoint();
        const generations = new Set<number>();
        for (const save of [earlier, earlier, later, earlier, later]) {
            const previous = session.world.greetingSession();
            session.restoreCheckpoint(save);
            const current = session.world.greetingSession();
            expect(current).toBeGreaterThan(previous);
            expect(session.runId).toBe(save.runId);
            expect(session.world.events()).toEqual(save.world.journal.events);
            generations.add(current);
        }
        expect(generations.size).toBe(5);
        const previous = session.world.greetingSession();
        session.reset();
        expect(session.world.greetingSession()).toBe(previous + 1);
        expect(session.world.snapshot().tick).toBe(0);
        expect(session.world.events()).toEqual([]);
        expect(session.runId).not.toBe(earlier.runId);
        expect(session.running).toBe(false);
        session.restoreCheckpoint(earlier);
        expect(session.world.greetingSession()).toBe(previous + 2);
        expect(session.world.submitGreeting(greet(old))).toEqual({ ok: false, reason: 'stale_session' });
    });

    it('can switch providers under the restore gate without replacing a protected draft', () => {
        const session = village();
        const initial = new ManualProvider();
        const replacement = new ManualProvider('replacement');
        session.decisions.useProvider(initial);
        const request = openReply(session);
        expect(session.world.submitReply(reply(request))).toEqual({ ok: true });
        session.restoreCheckpoint(session.exportCheckpoint());
        session.decisions.useRules();
        session.decisions.useProvider(replacement);
        session.frame(300, msPerTick);
        expect(session.world.acceptedReplyDrafts()[0].requestId).toBe(request.requestId);
        expect(initial.calls).toHaveLength(0);
        expect(replacement.calls).toHaveLength(0);
        while (session.world.snapshot().tick < request.earliestSpeechTick) {
            session.stepOnce();
        }
        expect(openedSpeech(session.world)[1]).toMatchObject({ text: 'Good to see you too.', providerId, requestId: request.requestId });
        expect(replacement.calls).toHaveLength(1);
        expect(replacement.calls[0].request).toMatchObject({ turn: 3 });
    });

    it('retains the active world and outstanding request on validation or host preparation failure', async () => {
        const session = village();
        const provider = new ManualProvider();
        session.decisions.useProvider(provider);
        openGreeting(session);
        session.frame(45, msPerTick);
        const currentWorld = session.world;
        const currentHost = session.decisions;
        const original = session.exportCheckpoint();
        const exhausted = village().exportCheckpoint();
        exhausted.world.decisionSession = MAX_DECISION_SESSION_ID;
        const invalidMemory = structuredClone(original);
        invalidMemory.world.memories.push({
            id: 1, ownerId: 'unknown', counterpartId: 'farmer', text: 'Invalid evidence', source: 'model',
            tone: 'neutral', importance: 4, first: { eventId: 1, conversationId: 1, turn: 2, tick: 0 }, latestReinforcement: null
        });

        expect(() => session.restoreCheckpoint(invalidMemory)).toThrow(/distinct owner/);
        expect(() => session.restoreCheckpoint({ ...original, villageRevision: 'incompatible' })).toThrow(/incompatible/);
        expect(() => session.restoreCheckpoint(exhausted)).toThrow(/decision bridge limit/);
        expect(session.world).toBe(currentWorld);
        expect(session.decisions).toBe(currentHost);
        expect(session.running).toBe(true);
        expect(session.interpolation(msPerTick)).toBe(0.45);
        expect(session.exportCheckpoint()).toEqual(original);
        expect(provider.calls[0].signal.aborted).toBe(false);
        await provider.succeed(0, 'Still usable.');
        session.frame(0, msPerTick);
        expect(openedSpeech(session.world)[0].text).toBe('Still usable.');
    });

    it('matches uninterrupted evolution apart from active request IDs and the runtime generation', () => {
        const uninterrupted = village();
        uninterrupted.decisions.useProvider(new ManualProvider());
        openReply(uninterrupted);
        const saved = uninterrupted.exportCheckpoint();
        const candidate = village();
        candidate.decisions.useProvider(new ManualProvider());
        candidate.restoreCheckpoint(saved);

        const worlds = [uninterrupted.world, candidate.world];
        for (const world of worlds) {
            expect(world.submitReply(reply(world.replyRequests()[0]))).toEqual({ ok: true });
            world.advance(17);
            expect(world.submitReply(reply(world.replyRequests()[0], 'Enjoy your day.'))).toEqual({ ok: true });
            world.advance(40);
        }
        const [original, restored] = worlds;
        expect(restored.snapshot()).toEqual(original.snapshot());
        expect(restored.conversations()).toEqual(original.conversations());
        expect(restored.eventSequence()).toBe(original.eventSequence());
        const withoutGeneration = (world: World) => world.events().map((event) =>
            event.type === 'conversation_reply_spoken'
                ? { ...event, requestId: event.requestId.replace(/^reply:\d+:/, 'reply:GEN:') }
                : event
        );
        expect(withoutGeneration(restored)).toEqual(withoutGeneration(original));
        expect(openedSpeech(restored)[0]).toEqual(saved.world.journal.events.find((event) => event.type === 'greeting_spoken'));
        expect(restored.memorySnapshot()).toEqual(original.memorySnapshot());
        expect(restored.exportCheckpoint(saved.runId).world.nextReplySerial).toBe(original.exportCheckpoint(saved.runId).world.nextReplySerial);
    });
});
