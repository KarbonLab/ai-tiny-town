import { describe, expect, it } from 'vitest';
import { DecisionOrchestrator, formatDecisionDiagnostics } from '../../src/agent/DecisionOrchestrator';
import { HttpGreetingProvider } from '../../src/agent/HttpGreetingProvider';
import {
    SIMULATED_MODEL_ID,
    SIMULATED_PROVIDER_ID,
    type DecisionProvider,
    type ProviderDecisionRequest,
    type ProviderGreetingRequest,
    type ProviderGreetingResult
} from '../../src/agent/DecisionProvider';
import { advanceGreetingHost } from '../../src/agent/greetingHost';
import {
    SIMULATED_LATE_DELAY_MS,
    SIMULATED_SUCCESS_DELAY_MS,
    SimulatedGreetingProvider,
    simulatedGreetingText
} from '../../src/agent/SimulatedGreetingProvider';
import type { CharacterDefinition } from '../../src/simulation/characters';
import type { SimulationEvent } from '../../src/simulation/events';
import { buildWalkMap, type WalkMap } from '../../src/simulation/navigation/walkability';
import { World } from '../../src/simulation/World';
import { DEFAULT_EMOTIONAL_STATE } from '../../src/shared/emotions';
import { personalitySnapshotFor } from '../../src/shared/personalities';

const agentSources = import.meta.glob<string>('../../src/agent/**/*.ts', {
    query: '?raw',
    import: 'default',
    eager: true
});

function grid(width: number, height: number): WalkMap {
    return buildWalkMap({
        width,
        height,
        tileWidth: 16,
        tileHeight: 16,
        water: Array.from({ length: width * height }, () => 0),
        collision: []
    });
}

function resident(id: string, name: string): CharacterDefinition {
    return {
        id,
        name,
        occupation: 'Resident',
        homeId: 'home',
        workplaceId: 'work',
        spawnId: `spawn_${id}`,
        artwork: 'farmer',
        facing: 'down',
        activity: 'idle'
    };
}

function meeting(names: readonly { id: string; name: string }[] = [
    { id: 'farmer', name: 'Oliver' },
    { id: 'blacksmith', name: 'Arthur' }
], greetingMode: 'deterministic' | 'external' = 'external'): World {
    const world = new World({
        markers: [
            { locationId: 'inn', x: 8, y: 8, category: 'social' },
            { locationId: 'gate', x: 200, y: 8, category: 'social' },
            ...names.map((person) => ({ locationId: `spawn_${person.id}`, x: 8, y: 8, category: 'spawn' as const }))
        ],
        walk: grid(16, 2),
        characters: names.map((person) => resident(person.id, person.name)),
        greetingMode
    });
    for (const person of names) {
        const result = world.goTo(person.id, 'inn');
        if (!result.ok) {
            throw new Error(result.message);
        }
    }
    for (let guard = 0; guard < 400; guard += 1) {
        if (world.snapshot().characters.every((character) => character.locationId === 'inn' && character.movement !== 'walking')) {
            waitOpportunity(world, names.length);
            return world;
        }
        world.step();
    }
    throw new Error('Residents did not become present at the inn.');
}

function waitOpportunity(world: World, residents = 2): void {
    const needed = residents > 2 ? 2 : 1;
    for (let guard = 0; guard < 20; guard += 1) {
        if (world.greetingRequests().length >= needed || spoken(world.events()).length >= needed) {
            return;
        }
        world.step();
    }
    throw new Error('The inn meeting did not open a greeting opportunity.');
}

function occupyInn(world: World): void {
    for (const character of world.snapshot().characters) {
        if (character.locationId === 'inn' && character.movement !== 'walking') {
            continue;
        }
        const result = world.goTo(character.id, 'inn');
        if (!result.ok) {
            throw new Error(result.message);
        }
    }
    for (let guard = 0; guard < 400; guard += 1) {
        if (world.snapshot().characters.every((character) => character.locationId === 'inn' && character.movement !== 'walking')) {
            return;
        }
        world.step();
    }
    throw new Error('Residents did not become present at the inn.');
}

function spoken(events: readonly SimulationEvent[]) {
    return events.filter((event) => event.type === 'greeting_spoken');
}

function success(text = 'Simulated hello, Arthur!'): ProviderGreetingResult {
    return { status: 'success', reply: { action: 'greet', text } };
}

async function flush(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

class QueueProvider implements DecisionProvider {
    readonly id: string;
    readonly model: string | null;
    readonly calls: ProviderDecisionRequest[] = [];
    private readonly waiters: Array<(result: ProviderGreetingResult) => void> = [];

    constructor(id = SIMULATED_PROVIDER_ID, model: string | null = SIMULATED_MODEL_ID) {
        this.id = id;
        this.model = model;
    }

    requestGreeting(request: ProviderGreetingRequest): Promise<ProviderGreetingResult> {
        return this.requestDecision(request);
    }

    requestDecision(request: ProviderDecisionRequest): Promise<ProviderGreetingResult> {
        this.calls.push(request);
        return new Promise((resolve) => {
            this.waiters.push(resolve);
        });
    }

    resolveNext(result: ProviderGreetingResult): void {
        const resolve = this.waiters.shift();
        if (!resolve) {
            throw new Error('No greeting request is waiting.');
        }
        resolve(result);
    }
}

function hosted(world: World, provider: DecisionProvider, now = () => 0): DecisionOrchestrator {
    return new DecisionOrchestrator(world, { provider, now });
}


function readyProvider(options?: ConstructorParameters<typeof HttpGreetingProvider>[0]): HttpGreetingProvider {
    const provider = new HttpGreetingProvider(options);
    provider.noteHealth({ status: 'ready', model: 'health-model' });
    return provider;
}
describe('decision orchestration', () => {
    it('keeps the agent layer off Phaser and the simulated provider off the simulation', () => {
        const provider = agentSources['../../src/agent/DecisionProvider.ts'];
        const simulated = agentSources['../../src/agent/SimulatedGreetingProvider.ts'];
        const http = agentSources['../../src/agent/HttpGreetingProvider.ts'];
        const orchestrator = agentSources['../../src/agent/DecisionOrchestrator.ts'];
        expect(provider).toBeTruthy();
        expect(http).toBeTruthy();
        expect(simulated).not.toMatch(/phaser|from '\.\.\/simulation/);
        expect(provider).not.toMatch(/phaser|from '\.\.\/simulation\/World/);
        expect(http).not.toMatch(/11435|11434|OLLAMA_BASE_URL|OLLAMA_MODEL|phaser|from '\.\.\/simulation/);
        expect(http).toContain("'/api/decisions'");
        expect(orchestrator).not.toMatch(/phaser|setTimeout|setInterval/);
        expect(simulated).not.toMatch(/World/);
    });

    it('names the development double and keeps its line fixed', async () => {
        expect(SIMULATED_SUCCESS_DELAY_MS).toBe(2000);
        expect(SIMULATED_LATE_DELAY_MS).toBeGreaterThan(40 * 100);
        expect(SIMULATED_SUCCESS_DELAY_MS).toBeLessThan(40 * 100);
        expect(SIMULATED_SUCCESS_DELAY_MS).toBeGreaterThan(40 * 10);
        const provider = new SimulatedGreetingProvider({ wait: async () => undefined });
        expect(provider.id).toBe('simulated');
        expect(provider.model).toBe('simulated-greeting');
        const request = {
            kind: 'greeting' as const,
            requestId: 'greeting:1:1',
            sessionId: 1,
            encounterId: 1,
            actorId: 'farmer',
            targetId: 'blacksmith',
            locationId: 'inn',
            openingTick: 4,
            deadlineTick: 44,
            context: {
                day: 1,
                time: '08:01:00',
                locationId: 'inn',
                locationName: 'inn',
                actorAffinity: 'neutral' as const,
                actor: {
                    id: 'farmer',
                    name: 'Oliver',
                    occupation: 'Farmer',
                    activity: 'idle',
                    personality: personalitySnapshotFor('farmer'),
                    emotionalState: DEFAULT_EMOTIONAL_STATE
                },
                target: {
                    id: 'blacksmith',
                    name: 'Arthur',
                    occupation: 'Blacksmith',
                    activity: 'idle',
                    personality: personalitySnapshotFor('blacksmith'),
                    emotionalState: DEFAULT_EMOTIONAL_STATE
                }
            }
        };
        const first = await provider.requestGreeting(request, new AbortController().signal);
        const second = await provider.requestGreeting(request, new AbortController().signal);
        expect(first).toEqual({ status: 'success', reply: { action: 'greet', text: 'Simulated hello, Arthur!' } });
        expect(second).toEqual(first);
        expect(simulatedGreetingText('Arthur')).toContain('Simulated');
        expect(provider.model).not.toMatch(/qwen|llama|gpt/i);

        const invalid = new SimulatedGreetingProvider({ scenario: 'invalid', wait: async () => undefined });
        expect(await invalid.requestGreeting(request, new AbortController().signal)).toEqual({
            status: 'success',
            reply: { action: 'talk', text: 'not a greeting' }
        });
        const failure = new SimulatedGreetingProvider({ scenario: 'failure', wait: async () => undefined });
        expect(await failure.requestGreeting(request, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'Simulated provider failure'
        });
        const late = new SimulatedGreetingProvider({ scenario: 'late', wait: async () => undefined });
        expect(late.delayMs).toBe(SIMULATED_LATE_DELAY_MS);
        expect(await late.requestGreeting(request, new AbortController().signal)).toEqual(first);

        const controller = new AbortController();
        const aborted = new SimulatedGreetingProvider({
            wait: (_delay, signal) => new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
            })
        });
        const pending = aborted.requestGreeting(request, controller.signal);
        controller.abort();
        await expect(pending).rejects.toThrow(/aborted/);
    });

    it('starts one request and applies a buffered reply only at a host boundary', async () => {
        const world = meeting();
        const opened = world.greetingRequests()[0]?.openingTick ?? world.snapshot().tick;
        const provider = new QueueProvider();
        let now = 0;
        const orchestrator = hosted(world, provider, () => now);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(world.snapshot().tick).toBe(opened);
        expect(world.greetingRequests()).toHaveLength(1);
        expect(provider.calls).toHaveLength(1);
        expect(provider.calls[0].requestId).toBe(world.greetingRequests()[0].requestId);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(provider.calls).toHaveLength(1);

        now = 2000;
        provider.resolveNext(success());
        expect(spoken(world.events())).toEqual([]);
        await flush();
        expect(spoken(world.events())).toEqual([]);
        expect(orchestrator.diagnostics().buffered).toBe(1);

        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: false, ticks: 9 });
        expect(world.snapshot().tick).toBe(opened);
        expect(spoken(world.events())).toEqual([]);

        advanceGreetingHost(world, orchestrator, { kind: 'resume' });
        expect(world.snapshot().tick).toBe(opened);
        expect(spoken(world.events())).toEqual([expect.objectContaining({
            source: 'model',
            text: 'Simulated hello, Arthur!',
            providerId: 'simulated',
            model: 'simulated-greeting',
            actorId: 'farmer',
            targetId: 'blacksmith',
            encounterId: 1,
            requestedTick: opened,
            appliedTick: opened,
            tick: opened
        })]);
        expect(orchestrator.diagnostics().last).toMatchObject({ status: 'accepted', latencyMs: 2000 });
        expect(formatDecisionDiagnostics(orchestrator.diagnostics())).toBe('Simulated  pending 1  last accepted 2000ms');
        expect(world.replyRequests()).toHaveLength(1);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(provider.calls).toHaveLength(2);
        expect(provider.calls[1].kind).toBe('reply');
        expect(spoken(world.events())).toHaveLength(1);
    });

    it('applies on Step before the clock moves and still reconciles the resulting tick', async () => {
        const world = meeting();
        const opened = world.greetingRequests()[0]?.openingTick ?? world.snapshot().tick;
        const provider = new QueueProvider();
        const orchestrator = hosted(world, provider);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        provider.resolveNext(success());
        await flush();
        advanceGreetingHost(world, orchestrator, { kind: 'step' });
        expect(world.snapshot().tick).toBe(opened + 1);
        expect(spoken(world.events())[0]).toMatchObject({ appliedTick: opened, tick: opened, source: 'model' });
    });

    it('applies a ready reply before a multi-tick batch and does not revive one that missed the deadline', async () => {
        const ready = meeting();
        const readyOpened = ready.greetingRequests()[0]?.openingTick ?? ready.snapshot().tick;
        const readyProvider = new QueueProvider();
        const readyHost = hosted(ready, readyProvider);
        advanceGreetingHost(ready, readyHost, { kind: 'frame', running: true, ticks: 0 });
        readyProvider.resolveNext(success());
        await flush();
        advanceGreetingHost(ready, readyHost, { kind: 'frame', running: true, ticks: 40 });
        expect(ready.snapshot().tick).toBe(readyOpened + 40);
        expect(spoken(ready.events()).map((event) => event.type === 'greeting_spoken' && event.source)).toEqual(['model']);
        expect(spoken(ready.events())[0]).toMatchObject({ appliedTick: readyOpened });

        const late = meeting();
        const lateProvider = new QueueProvider();
        const lateHost = hosted(late, lateProvider);
        advanceGreetingHost(late, lateHost, { kind: 'frame', running: true, ticks: 0 });
        advanceGreetingHost(late, lateHost, { kind: 'frame', running: true, ticks: 40 });
        expect(spoken(late.events()).map((event) => event.type === 'greeting_spoken' && event.source)).toEqual(['fallback']);
        expect(lateHost.diagnostics().last).toMatchObject({ status: 'fallback' });
        lateProvider.resolveNext(success('Too late.'));
        await flush();
        advanceGreetingHost(late, lateHost, { kind: 'frame', running: true, ticks: 0 });
        expect(spoken(late.events())).toHaveLength(1);
        expect(lateHost.diagnostics().last?.status).toBe('fallback');
    });

    it('rejects invalid output and a provider failure, then keeps the rules fallback', async () => {
        const invalid = meeting();
        const invalidProvider = new QueueProvider();
        const invalidHost = hosted(invalid, invalidProvider);
        advanceGreetingHost(invalid, invalidHost, { kind: 'frame', running: true, ticks: 0 });
        invalidProvider.resolveNext({ status: 'success', reply: { action: 'greet', text: 'Hello', extra: true } });
        await flush();
        advanceGreetingHost(invalid, invalidHost, { kind: 'resume' });
        expect(spoken(invalid.events())).toEqual([]);
        expect(invalidHost.diagnostics().last).toMatchObject({ status: 'rejected', reason: 'extra_fields' });
        advanceGreetingHost(invalid, invalidHost, { kind: 'frame', running: true, ticks: 0 });
        expect(invalidProvider.calls).toHaveLength(1);
        advanceGreetingHost(invalid, invalidHost, { kind: 'frame', running: true, ticks: 40 });
        expect(spoken(invalid.events()).map((event) => event.type === 'greeting_spoken' && event.source)).toEqual(['fallback']);

        const failed = meeting();
        const failedProvider = new QueueProvider();
        const failedHost = hosted(failed, failedProvider);
        advanceGreetingHost(failed, failedHost, { kind: 'frame', running: true, ticks: 0 });
        failedProvider.resolveNext({ status: 'failure', reason: 'Simulated provider failure' });
        await flush();
        advanceGreetingHost(failed, failedHost, { kind: 'frame', running: true, ticks: 0 });
        expect(spoken(failed.events())).toEqual([]);
        expect(failedHost.diagnostics().last).toMatchObject({ status: 'rejected', reason: 'provider failure' });
        advanceGreetingHost(failed, failedHost, { kind: 'frame', running: true, ticks: 40 });
        expect(spoken(failed.events()).map((event) => event.type === 'greeting_spoken' && event.source)).toEqual(['fallback']);
    });

    it('cancels work when the meeting ends, on reset, and when the provider changes', async () => {
        const travelling = meeting();
        const travelProvider = new QueueProvider();
        const travelHost = hosted(travelling, travelProvider);
        advanceGreetingHost(travelling, travelHost, { kind: 'frame', running: true, ticks: 0 });
        expect(travelling.goTo('blacksmith', 'gate').ok).toBe(true);
        advanceGreetingHost(travelling, travelHost, { kind: 'frame', running: true, ticks: 1 });
        expect(travelling.greetingRequests()).toEqual([]);
        expect(spoken(travelling.events())).toEqual([]);
        travelProvider.resolveNext(success());
        await flush();
        advanceGreetingHost(travelling, travelHost, { kind: 'resume' });
        expect(spoken(travelling.events())).toEqual([]);
        expect(travelHost.diagnostics().last).toMatchObject({ status: 'cancelled' });

        const world = meeting();
        const provider = new QueueProvider();
        const orchestrator = hosted(world, provider);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        const staleSession = world.greetingSession();
        world.reset();
        orchestrator.reset();
        provider.resolveNext(success('From the old session.'));
        await flush();
        advanceGreetingHost(world, orchestrator, { kind: 'resume' });
        expect(world.greetingSession()).toBe(staleSession + 1);
        expect(spoken(world.events())).toEqual([]);
        expect(orchestrator.diagnostics().history).toEqual([]);
        occupyInn(world);
        waitOpportunity(world);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(provider.calls).toHaveLength(2);
        expect(provider.calls[1].sessionId).toBe(2);
        expect(spoken(world.events())).toEqual([]);
        provider.resolveNext(success('After reset.'));
        await flush();
        advanceGreetingHost(world, orchestrator, { kind: 'resume' });
        expect(spoken(world.events())).toEqual([expect.objectContaining({ text: 'After reset.', source: 'model' })]);

        const switching = meeting();
        const first = new QueueProvider('simulated', 'simulated-greeting');
        const second = new QueueProvider('simulated', 'simulated-greeting');
        const host = hosted(switching, first);
        advanceGreetingHost(switching, host, { kind: 'frame', running: true, ticks: 0 });
        host.useProvider(second);
        expect(second.calls).toHaveLength(1);
        first.resolveNext(success('From the previous provider.'));
        await flush();
        advanceGreetingHost(switching, host, { kind: 'resume' });
        expect(spoken(switching.events())).toEqual([]);
        second.resolveNext(success('From the current provider.'));
        await flush();
        advanceGreetingHost(switching, host, { kind: 'resume' });
        expect(spoken(switching.events())).toEqual([expect.objectContaining({
            text: 'From the current provider.',
            providerId: 'simulated',
            model: 'simulated-greeting'
        })]);
    });

    it('asks one provider at a time and keeps diagnostics bounded', async () => {
        const world = meeting([
            { id: 'farmer', name: 'Oliver' },
            { id: 'blacksmith', name: 'Arthur' },
            { id: 'merchant', name: 'Clara' },
            { id: 'baker', name: 'Mira' }
        ]);
        const provider = new QueueProvider();
        const orchestrator = hosted(world, provider);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(world.greetingRequests().length).toBeGreaterThan(1);
        expect(provider.calls).toHaveLength(1);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(provider.calls).toHaveLength(1);
        provider.resolveNext(success('First.'));
        await flush();
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: false, ticks: 0 });
        expect(provider.calls).toHaveLength(2);
        expect(spoken(world.events())).toEqual([]);

        const limited = meeting([
            { id: 'farmer', name: 'Oliver' },
            { id: 'blacksmith', name: 'Arthur' },
            { id: 'merchant', name: 'Clara' },
            { id: 'baker', name: 'Mira' }
        ]);
        let calls = 0;
        const failing: DecisionProvider = {
            id: 'simulated',
            model: 'simulated-greeting',
            requestGreeting: () => {
                calls += 1;
                return Promise.resolve({ status: 'failure', reason: 'no' });
            },
            requestDecision: () => {
                calls += 1;
                return Promise.resolve({ status: 'failure', reason: 'no' });
            }
        };
        const bounded = new DecisionOrchestrator(limited, { provider: failing, diagnosticLimit: 2, now: () => 0 });
        advanceGreetingHost(limited, bounded, { kind: 'frame', running: true, ticks: 0 });
        await flush();
        advanceGreetingHost(limited, bounded, { kind: 'frame', running: true, ticks: 0 });
        await flush();
        advanceGreetingHost(limited, bounded, { kind: 'frame', running: true, ticks: 0 });
        await flush();
        advanceGreetingHost(limited, bounded, { kind: 'frame', running: true, ticks: 0 });
        expect(calls).toBe(2);
        expect(bounded.diagnostics().history).toHaveLength(2);
        expect(bounded.diagnostics().history.every((entry) => entry.status === 'rejected')).toBe(true);
    });

    it('leaves a rules run identical to the simulation on its own', () => {
        const plain = meeting(undefined, 'deterministic');
        plain.advance(20);
        const world = meeting(undefined, 'deterministic');
        const orchestrator = new DecisionOrchestrator(world, { now: () => 0 });
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 20 });
        expect(world.events()).toEqual(plain.events());
        expect(world.greetingMode()).toBe('deterministic');
        expect(orchestrator.diagnostics().providerLabel).toBe('Rules');
        expect(spoken(world.events())[0]).toMatchObject({ source: 'rules', text: 'Good morning, Arthur!' });
    });

    it('submits an Ollama line through the host and keeps the model name from the response', async () => {
        const world = meeting();
        const provider = readyProvider({
            fetchImpl: async (_input, init) => {
                const request = JSON.parse(String(init?.body)) as { requestId: string; kind?: string };
                expect(String(_input)).toBe('/api/decisions');
                expect(init?.signal).toBeInstanceOf(AbortSignal);
                return new Response(JSON.stringify({
                    ok: true,
                    requestId: request.requestId,
                    providerId: 'ollama',
                    model: 'qwen2.5:3b',
                    reply: request.kind === 'reply'
                        ? { action: 'reply', tone: 'neutral', text: 'Busy today.' }
                        : { action: 'greet', text: 'Good morning, Arthur!' }
                }));
            }
        });
        expect(provider.model).toBe('health-model');
        const orchestrator = hosted(world, provider);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        await wait(0);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(spoken(world.events())).toEqual([expect.objectContaining({
            source: 'model',
            providerId: 'ollama',
            model: 'qwen2.5:3b',
            text: 'Good morning, Arthur!',
            actorId: 'farmer',
            targetId: 'blacksmith',
            appliedTick: world.snapshot().tick
        })]);
        expect(orchestrator.diagnostics().last).toMatchObject({ status: 'accepted', latencyMs: 0 });
        expect(formatDecisionDiagnostics(orchestrator.diagnostics())).toBe('Ollama  pending 1  in flight 1  last accepted 0ms');
        expect(world.snapshot().characters.map((character) => character.activity)).not.toContain('talking');
    });

    it('discards a mismatched or unusable Ollama reply and still uses the rules fallback', async () => {
        const mismatched = meeting();
        const mismatchedHost = hosted(mismatched, readyProvider({
            fetchImpl: async () => new Response(JSON.stringify({
                ok: true,
                requestId: 'greeting:other',
                providerId: 'ollama',
                model: 'qwen2.5:3b',
                reply: { action: 'greet', text: 'Should not be spoken.' }
            }))
        }));
        advanceGreetingHost(mismatched, mismatchedHost, { kind: 'frame', running: true, ticks: 0 });
        await wait(0);
        advanceGreetingHost(mismatched, mismatchedHost, { kind: 'frame', running: true, ticks: 0 });
        expect(spoken(mismatched.events())).toEqual([]);
        expect(mismatchedHost.diagnostics().last).toMatchObject({ status: 'rejected', reason: 'provider failure' });
        advanceGreetingHost(mismatched, mismatchedHost, { kind: 'frame', running: true, ticks: 40 });
        expect(spoken(mismatched.events())).toEqual([expect.objectContaining({
            source: 'fallback',
            text: 'Good morning, Arthur!'
        })]);

        const invalid = meeting();
        const invalidHost = hosted(invalid, readyProvider({
            fetchImpl: async (_input, init) => {
                const request = JSON.parse(String(init?.body)) as { requestId: string };
                return new Response(JSON.stringify({
                    ok: true,
                    requestId: request.requestId,
                    providerId: 'ollama',
                    model: 'qwen2.5:3b',
                    reply: { action: 'greet', text: 'Hello', aside: 'narration' }
                }));
            }
        }));
        advanceGreetingHost(invalid, invalidHost, { kind: 'frame', running: true, ticks: 0 });
        await wait(0);
        advanceGreetingHost(invalid, invalidHost, { kind: 'frame', running: true, ticks: 0 });
        expect(invalidHost.diagnostics().last).toMatchObject({ status: 'rejected', reason: 'extra_fields' });
        expect(spoken(invalid.events())).toEqual([]);
        advanceGreetingHost(invalid, invalidHost, { kind: 'frame', running: true, ticks: 40 });
        expect(spoken(invalid.events())).toEqual([expect.objectContaining({ source: 'fallback' })]);
    });

    it('suppresses network calls on a legacy bridge and commits neutral fallback on schedule', async () => {
        const world = meeting();
        let posts = 0;
        const provider = new HttpGreetingProvider({ fetchImpl: async () => {
            posts++;
            throw new Error('The incompatible bridge must not be called.');
        } });
        provider.noteHealth({ status: 'legacy' });
        const orchestrator = hosted(world, provider);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        await wait(0);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 40 });
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 17 });
        expect(posts).toBe(0);
        expect(spoken(world.events())[0]).toMatchObject({ source: 'fallback' });
        expect(world.events().find(event => event.type === 'conversation_reply_spoken'))
            .toMatchObject({ source: 'fallback', tone: 'neutral' });
        expect(world.relationshipSnapshot()).toEqual([]);
    });

    it('runs an A/B/A model conversation and holds reply drafts until the due tick', async () => {
        const world = meeting();
        const provider = new QueueProvider();
        const orchestrator = hosted(world, provider);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        provider.resolveNext(success('How is the forge, Arthur?'));
        await flush();
        advanceGreetingHost(world, orchestrator, { kind: 'resume' });
        const tick = world.snapshot().tick;
        expect(spoken(world.events())[0]).toMatchObject({ text: 'How is the forge, Arthur?', source: 'model' });
        expect(world.replyRequests()[0]).toMatchObject({ turn: 2, actorId: 'blacksmith', targetId: 'farmer' });
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(provider.calls).toHaveLength(2);
        expect(provider.calls[1]).toMatchObject({ kind: 'reply', turn: 2 });
        provider.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'Busy. Three horseshoes left.' } });
        await flush();
        advanceGreetingHost(world, orchestrator, { kind: 'resume' });
        expect(world.acceptedReplyDrafts()).toEqual([expect.objectContaining({ text: 'Busy. Three horseshoes left.' })]);
        expect(world.events().some((event) => event.type === 'conversation_reply_spoken')).toBe(false);
        expect(orchestrator.diagnostics().last).toMatchObject({ status: 'accepted', reason: 'draft' });
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 17 });
        expect(world.snapshot().tick).toBe(tick + 17);
        expect(world.events().filter((event) => event.type === 'conversation_reply_spoken')[0]).toMatchObject({
            turn: 2,
            text: 'Busy. Three horseshoes left.',
            source: 'model'
        });
        expect(provider.calls).toHaveLength(3);
        expect(provider.calls[2]).toMatchObject({ kind: 'reply', turn: 3 });
        provider.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'Sounds like a long day ahead!' } });
        await flush();
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 17 });
        expect(world.events().filter((event) => event.type === 'conversation_reply_spoken').map((event) =>
            event.type === 'conversation_reply_spoken' ? event.text : ''
        )).toEqual(['Busy. Three horseshoes left.', 'Sounds like a long day ahead!']);
    });

    it('keeps one in-flight request and discards reply work on pause, interruption, and provider switch', async () => {
        const world = meeting();
        const first = new QueueProvider('simulated', 'simulated-greeting');
        const orchestrator = hosted(world, first);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        first.resolveNext(success('Hello, Arthur.'));
        await flush();
        advanceGreetingHost(world, orchestrator, { kind: 'resume' });
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: true, ticks: 0 });
        expect(first.calls).toHaveLength(2);
        expect(orchestrator.diagnostics().inFlight).toBe(1);
        advanceGreetingHost(world, orchestrator, { kind: 'frame', running: false, ticks: 0 });
        first.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'Held while paused.' } });
        await flush();
        expect(orchestrator.diagnostics().buffered).toBe(1);
        expect(world.acceptedReplyDrafts()).toEqual([]);
        advanceGreetingHost(world, orchestrator, { kind: 'step' });
        expect(world.acceptedReplyDrafts()).toEqual([expect.objectContaining({ text: 'Held while paused.' })]);

        const switching = meeting();
        const oldProvider = new QueueProvider('simulated', 'simulated-greeting');
        const newProvider = new QueueProvider('simulated', 'simulated-greeting');
        const host = hosted(switching, oldProvider);
        advanceGreetingHost(switching, host, { kind: 'frame', running: true, ticks: 0 });
        oldProvider.resolveNext(success('Hello, Arthur.'));
        await flush();
        advanceGreetingHost(switching, host, { kind: 'resume' });
        advanceGreetingHost(switching, host, { kind: 'frame', running: true, ticks: 0 });
        const original = switching.replyRequests()[0];
        host.useProvider(newProvider);
        expect(switching.replyRequests()[0]?.requestId).not.toBe(original?.requestId);
        expect(switching.replyRequests()[0]?.deadlineTick).toBe(original?.deadlineTick);
        oldProvider.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'From the old provider.' } });
        await flush();
        advanceGreetingHost(switching, host, { kind: 'resume' });
        expect(switching.acceptedReplyDrafts()).toEqual([]);
        newProvider.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'From the new provider.' } });
        await flush();
        advanceGreetingHost(switching, host, { kind: 'resume' });
        expect(switching.acceptedReplyDrafts()).toEqual([expect.objectContaining({ text: 'From the new provider.' })]);

        const leaving = meeting();
        const leaveProvider = new QueueProvider();
        const leaveHost = hosted(leaving, leaveProvider);
        advanceGreetingHost(leaving, leaveHost, { kind: 'frame', running: true, ticks: 0 });
        leaveProvider.resolveNext(success('Hello, Arthur.'));
        await flush();
        advanceGreetingHost(leaving, leaveHost, { kind: 'resume' });
        advanceGreetingHost(leaving, leaveHost, { kind: 'frame', running: true, ticks: 0 });
        expect(leaving.goTo('blacksmith', 'gate').ok).toBe(true);
        advanceGreetingHost(leaving, leaveHost, { kind: 'frame', running: true, ticks: 1 });
        leaveProvider.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'unpleasant', text: 'Too late to speak.' } });
        await flush();
        advanceGreetingHost(leaving, leaveHost, { kind: 'resume' });
        expect(leaving.acceptedReplyDrafts()).toEqual([]);
        expect(leaving.relationshipSnapshot()).toEqual([]);
        expect(leaving.events().some((event) => event.type === 'conversation_reply_spoken')).toBe(false);
    });

    it('discards buffered and accepted reply work when the provider changes', async () => {
        const bufferedWorld = meeting();
        const bufferedOld = new QueueProvider('simulated', 'simulated-greeting');
        const bufferedNew = new QueueProvider('simulated', 'simulated-greeting');
        const bufferedHost = hosted(bufferedWorld, bufferedOld);
        advanceGreetingHost(bufferedWorld, bufferedHost, { kind: 'frame', running: true, ticks: 0 });
        bufferedOld.resolveNext(success('Hello, Arthur.'));
        await flush();
        advanceGreetingHost(bufferedWorld, bufferedHost, { kind: 'resume' });
        advanceGreetingHost(bufferedWorld, bufferedHost, { kind: 'frame', running: true, ticks: 0 });
        const bufferedOriginal = bufferedWorld.replyRequests()[0];
        bufferedOld.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'Buffered old reply.' } });
        await flush();
        expect(bufferedHost.diagnostics().buffered).toBe(1);
        bufferedHost.useProvider(bufferedNew);
        expect(bufferedHost.diagnostics().buffered).toBe(0);
        expect(bufferedWorld.replyRequests()[0]?.requestId).not.toBe(bufferedOriginal?.requestId);
        expect(bufferedWorld.replyRequests()[0]?.deadlineTick).toBe(bufferedOriginal?.deadlineTick);
        expect(bufferedWorld.replyRequests()[0]?.openingTick).toBe(bufferedOriginal?.openingTick);
        advanceGreetingHost(bufferedWorld, bufferedHost, { kind: 'resume' });
        expect(bufferedWorld.acceptedReplyDrafts()).toEqual([]);
        bufferedNew.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'Buffered new reply.' } });
        await flush();
        advanceGreetingHost(bufferedWorld, bufferedHost, { kind: 'resume' });
        expect(bufferedWorld.acceptedReplyDrafts()).toEqual([expect.objectContaining({ text: 'Buffered new reply.' })]);

        const draftWorld = meeting();
        const draftOld = new QueueProvider('simulated', 'simulated-greeting');
        const draftNew = new QueueProvider('simulated', 'simulated-greeting');
        const draftHost = hosted(draftWorld, draftOld);
        advanceGreetingHost(draftWorld, draftHost, { kind: 'frame', running: true, ticks: 0 });
        draftOld.resolveNext(success('Hello, Arthur.'));
        await flush();
        advanceGreetingHost(draftWorld, draftHost, { kind: 'resume' });
        advanceGreetingHost(draftWorld, draftHost, { kind: 'frame', running: true, ticks: 0 });
        const draftOriginal = draftWorld.replyRequests()[0];
        draftOld.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'Accepted old draft.' } });
        await flush();
        advanceGreetingHost(draftWorld, draftHost, { kind: 'resume' });
        expect(draftWorld.acceptedReplyDrafts()).toEqual([expect.objectContaining({ text: 'Accepted old draft.' })]);
        draftHost.useProvider(draftNew);
        expect(draftWorld.acceptedReplyDrafts()).toEqual([]);
        expect(draftWorld.replyRequests()[0]?.requestId).not.toBe(draftOriginal?.requestId);
        expect(draftWorld.replyRequests()[0]?.deadlineTick).toBe(draftOriginal?.deadlineTick);
        draftNew.resolveNext({ status: 'success', reply: { action: 'reply', tone: 'neutral', text: 'Accepted new draft.' } });
        await flush();
        advanceGreetingHost(draftWorld, draftHost, { kind: 'resume' });
        expect(draftWorld.acceptedReplyDrafts()).toEqual([expect.objectContaining({ text: 'Accepted new draft.' })]);
        expect(draftHost.diagnostics().history.length).toBeLessThanOrEqual(8);
    });
});

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}
