import { describe, expect, it } from 'vitest';
import { OLLAMA_PROVIDER_ID } from '../../src/agent/DecisionProvider';
import { HttpGreetingProvider } from '../../src/agent/HttpGreetingProvider';
import type { ProviderGreetingRequest } from '../../src/agent/DecisionProvider';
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

describe('HTTP greeting provider', () => {
    it('calls only the local decisions path and keeps the Ollama address out of the client', async () => {
        for (const [path, source] of Object.entries(sources)) {
            expect(source, path).not.toMatch(/11435|11434|OLLAMA_BASE_URL|OLLAMA_MODEL|qwen2\.5/);
        }
        const calls: Array<{ url: string; body: string; signal: AbortSignal }> = [];
        const signal = new AbortController().signal;
        const provider = new HttpGreetingProvider({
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
        expect(provider.model).toBeNull();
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
        expect(() => new HttpGreetingProvider({ endpoint: 'http://127.0.0.1:11435/api/chat' })).toThrow(/local application path/);
        expect(() => new HttpGreetingProvider({ endpoint: '//127.0.0.1/api/decisions' })).toThrow(/local application path/);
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
            const result = await new HttpGreetingProvider().requestGreeting(request(), new AbortController().signal);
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
        const mismatch = new HttpGreetingProvider({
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

        const wrongProvider = new HttpGreetingProvider({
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

        const untouched = new HttpGreetingProvider({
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
            const provider = new HttpGreetingProvider({
                fetchImpl: async () => json({ ok: false, reason, requestId: greeting.requestId }, reason === 'timeout' ? 504 : 503)
            });
            expect(await provider.requestGreeting(greeting, new AbortController().signal)).toEqual({ status: 'failure', reason });
        }

        const offline = new HttpGreetingProvider({
            fetchImpl: async () => {
                throw new Error('Failed to fetch');
            }
        });
        expect(await offline.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'connection failure'
        });

        const garbage = new HttpGreetingProvider({
            fetchImpl: async () => new Response('nope', { status: 200 })
        });
        expect(await garbage.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'invalid response'
        });

        const oversized = new HttpGreetingProvider({
            fetchImpl: async () => new Response('x'.repeat(8193), { status: 200 })
        });
        expect(await oversized.requestGreeting(greeting, new AbortController().signal)).toEqual({
            status: 'failure',
            reason: 'oversized'
        });

        const controller = new AbortController();
        const cancelled = new HttpGreetingProvider({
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
