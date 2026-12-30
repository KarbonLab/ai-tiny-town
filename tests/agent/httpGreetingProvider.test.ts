import { describe, expect, it } from 'vitest';
import { OLLAMA_PROVIDER_ID } from '../../src/agent/DecisionProvider';
import { HttpGreetingProvider, readDecisionHealth } from '../../src/agent/HttpGreetingProvider';
import type { ProviderGreetingRequest } from '../../src/agent/DecisionProvider';
import { DECISION_PROTOCOL_VERSION } from '../../src/shared/decisions';
import { formatProviderStatus } from '../../src/game/hud/DomHud';
import { DEFAULT_EMOTIONAL_STATE } from '../../src/shared/emotions';
import { personalitySnapshotFor } from '../../src/shared/personalities';

const sources = import.meta.glob<string>('../../src/**/*.ts', { query: '?raw', import: 'default', eager: true });

function request(): ProviderGreetingRequest {
    return {
        kind: 'greeting',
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
            time: '12:46:00',
            locationId: 'inn',
            locationName: 'Inn',
            actorAffinity: 'neutral',
            actor: {
                id: 'farmer',
                name: 'Oliver',
                occupation: 'Farmer',
                activity: 'eating',
                personality: personalitySnapshotFor('farmer'),
                emotionalState: DEFAULT_EMOTIONAL_STATE
            },
            target: {
                id: 'blacksmith',
                name: 'Arthur',
                occupation: 'Blacksmith',
                activity: 'eating',
                personality: personalitySnapshotFor('blacksmith'),
                emotionalState: DEFAULT_EMOTIONAL_STATE
            }
        }
    };
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' }
    });
}


function readyProvider(options?: ConstructorParameters<typeof HttpGreetingProvider>[0]): HttpGreetingProvider {
    const provider = new HttpGreetingProvider(options);
    provider.noteHealth({ status: 'ready', model: 'health-model' });
    return provider;
}
describe('HTTP greeting provider', () => {
    it('calls only the local decisions path and keeps the Ollama address out of the client', async () => {
        for (const [path, source] of Object.entries(sources)) {
            expect(source, path).not.toMatch(/11435|11434|OLLAMA_BASE_URL|OLLAMA_MODEL|qwen2\.5/);
        }
        const calls: Array<{ url: string; body: string; signal: AbortSignal }> = [];
        const signal = new AbortController().signal;
        const provider = readyProvider({
            fetchImpl: async (input, init) => {
                calls.push({ url: String(input), body: String(init?.body), signal: init?.signal as AbortSignal });
                const posted = JSON.parse(String(init?.body)) as { requestId: string };
                return json({
                    ok: true,
                    requestId: posted.requestId,
                    providerId: 'ollama',
                    model: 'qwen2.5:3b',
                    reply: { action: 'greet', text: 'Hello, Arthur!' }
                });
            }
        });
        expect(provider.id).toBe(OLLAMA_PROVIDER_ID);
        expect(provider.model).toBe('health-model');
        provider.noteModel('qwen2.5:3b');
        expect(provider.model).toBe('qwen2.5:3b');
        provider.noteModel('not a model');
        expect(provider.model).toBe('qwen2.5:3b');
        provider.noteModel(null);
        expect(provider.model).toBeNull();
        const result = await provider.requestGreeting(request(), signal);
        expect(result).toEqual({
            status: 'success',
            model: 'qwen2.5:3b',
            reply: { action: 'greet', text: 'Hello, Arthur!' }
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('/api/decisions');
        expect(calls[0].signal).toBe(signal);
        expect(calls[0].body).not.toContain('11435');
        expect(() => readyProvider({ endpoint: 'http://127.0.0.1:11435/api/chat' })).toThrow(/local application path/);
        expect(() => readyProvider({ endpoint: '//127.0.0.1/api/decisions' })).toThrow(/local application path/);
    });

    it('calls the page fetch as a function so the browser does not reject an unbound fetch', async () => {
        const previous = globalThis.fetch;
        let called = false;
        globalThis.fetch = (async () => {
            called = true;
            return json({
                ok: true,
                requestId: 'greeting:1:1',
                providerId: 'ollama',
                model: 'town-model',
                reply: { action: 'greet', text: 'Hello there.' }
            });
        }) as typeof fetch;
        try {
            const result = await readyProvider().requestGreeting(request(), new AbortController().signal);
            expect(called).toBe(true);
            expect(result).toEqual({
                status: 'success',
                model: 'town-model',
                reply: { action: 'greet', text: 'Hello there.' }
            });
        } finally {
            globalThis.fetch = previous;
        }
    });

    it('checks the request identity and returns structured failures', async () => {
        const greeting = request();
        const mismatch = readyProvider({
            fetchImpl: async () => json({
                ok: true,
                requestId: 'greeting:other',
                providerId: 'ollama',
                model: 'qwen2.5:3b',
                reply: { action: 'greet', text: 'Hello, Arthur!' }
            })
        });
        expect(await mismatch.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'request mismatch'
        });

        const wrongProvider = readyProvider({
            fetchImpl: async () => json({
                ok: true,
                requestId: greeting.requestId,
                providerId: 'simulated',
                model: 'qwen2.5:3b',
                reply: { action: 'greet', text: 'Hello, Arthur!' }
            })
        });
        expect(await wrongProvider.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'provider mismatch'
        });

        const untouched = readyProvider({
            fetchImpl: async () => json({
                ok: true,
                requestId: greeting.requestId,
                providerId: 'ollama',
                model: 'qwen2.5:3b',
                reply: { action: 'greet', text: 'Hello', aside: 'narration' }
            })
        });
        expect(await untouched.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'success',
            model: 'qwen2.5:3b',
            reply: { action: 'greet', text: 'Hello', aside: 'narration' }
        });

        for (const reason of ['busy', 'timeout', 'upstream', 'invalid', 'oversized']) {
            const provider = readyProvider({
                fetchImpl: async () => json({ ok: false, reason, requestId: greeting.requestId }, reason === 'timeout' ? 504 : 503)
            });
            expect(await provider.requestGreeting(greeting, new AbortController().signal)).toEqual({ status: 'failure', reason });
        }

        const offline = readyProvider({
            fetchImpl: async () => {
                throw new Error('Failed to fetch');
            }
        });
        expect(await offline.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'connection failure'
        });

        const garbage = readyProvider({
            fetchImpl: async () => new Response('nope', { status: 200 })
        });
        expect(await garbage.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'invalid response'
        });

        const oversized = readyProvider({
            fetchImpl: async () => new Response('x'.repeat(8193), { status: 200 })
        });
        expect(await oversized.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'oversized'
        });

        const controller = new AbortController();
        const cancelled = readyProvider({
            fetchImpl: async (_input, init) => {
                expect(init?.signal).toBe(controller.signal);
                controller.abort();
                throw new Error('aborted');
            }
        });
        expect(await cancelled.requestGreeting(greeting, controller.signal)).toEqual({
            status: 'failure',
            reason: 'cancelled'
        });
    });
});

describe('decision protocol health', () => {
    const legacy = { ok: true, providerId: 'ollama', model: 'test-model', ollama: 'reachable' };
    const current = { ...legacy, protocolVersion: DECISION_PROTOCOL_VERSION };

    it.each([
        [current, 'ready'],
        [{ ...legacy, protocolVersion: 1 }, 'incompatible'],
        [{ ...current, ollama: 'unreachable' }, 'ollama-unavailable'],
        [{ ...current, protocolVersion: DECISION_PROTOCOL_VERSION + 1 }, 'incompatible'],
        [legacy, 'legacy'],
        [{ ...current, protocolVersion: String(DECISION_PROTOCOL_VERSION) }, 'invalid'],
        [{ ...current, protocolVersion: null }, 'invalid'],
        [{ ...current, ollama: 'unknown' }, 'invalid'],
        [null, 'invalid']
    ] as const)('classifies health %j as %s', (body, status) => {
        expect(readDecisionHealth(body).status).toBe(status);
    });

    it('suppresses incompatible and unavailable network requests and recovers on matching health', async () => {
        const greeting = request();
        let count = 0;
        const provider = new HttpGreetingProvider({ fetchImpl: async () => {
            count++;
            return json({ ...legacy, requestId: greeting.requestId, reply: { action: 'greet', text: 'Hello!' } });
        } });
        const signal = new AbortController().signal;
        expect((await provider.requestGreeting(greeting, signal)).status).toBe('failure');
        provider.noteHealth(readDecisionHealth({ ...legacy, protocolVersion: 1 }));
        expect(await provider.requestGreeting(greeting, signal)).toEqual({ status: 'failure', reason: 'decision protocol incompatible' });
        for (const status of ['legacy', 'incompatible', 'invalid', 'unreachable'] as const) {
            provider.noteHealth({ status });
            expect((await provider.requestGreeting(greeting, signal)).status).toBe('failure');
        }
        provider.noteHealth(readDecisionHealth({ ...current, ollama: 'unreachable' }));
        expect((await provider.requestGreeting(greeting, signal)).status).toBe('failure');
        expect(count).toBe(0);
        provider.noteHealth(readDecisionHealth(current));
        expect((await provider.requestGreeting(greeting, signal)).status).toBe('success');
        expect(count).toBe(1);
    });

    it.each([
        ['legacy', 'Decision server outdated'],
        ['incompatible', 'Decision server outdated'],
        ['unreachable', 'decision server unreachable'],
        ['ollama-unavailable', 'Ollama unavailable'],
        ['invalid', 'health invalid'],
        ['ready', 'Ollama ready']
    ] as const)('preserves diagnostics with the %s HUD status', (status, label) => {
        const diagnostics = {
            providerId: OLLAMA_PROVIDER_ID, providerLabel: 'Ollama', pending: 1, inFlight: 0,
            buffered: 0, drafts: 0, last: null, history: []
        };
        const line = formatProviderStatus(diagnostics, status);
        expect(line).toContain(label);
        expect(line).toContain('pending 1');
    });
});
