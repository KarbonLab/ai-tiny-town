import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { DECISION_PROTOCOL_VERSION } from '../src/shared/decisions.ts';
import {
    DEFAULT_DECISION_TIMEOUT_MS,
    MAX_DECISION_BODY_BYTES,
    MAX_UPSTREAM_BODY_CHARS,
    decisionPrompt,
    ollamaChatBody,
    ollamaEndpoint,
    readModelDecision,
    validateDecisionRequest,
    type DecisionRequest,
    type OllamaConfig
} from './ollamaGreeting.ts';

/** Loopback only. This process is not a LAN or public service. */
export const DECISION_HOST = '127.0.0.1';

export const DECISION_PORT = 8787;

const PROBE_TIMEOUT_MS = 1000;

export interface UpstreamRequest {
    readonly method: 'GET' | 'POST';
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly signal: AbortSignal;
    readonly redirect: 'error';
}

export interface UpstreamResponse {
    readonly ok: boolean;
    readonly status: number;
    text(): Promise<string>;
}

export type UpstreamFetch = (url: string, init: UpstreamRequest) => Promise<UpstreamResponse>;

export interface DecisionHandlerOptions {
    readonly config: OllamaConfig;
    readonly timeoutMs?: number;
    readonly fetchImpl?: UpstreamFetch;
}

export type DecisionListener = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

interface ListenTarget {
    listen(port: number, hostname: string, callback?: () => void): unknown;
    on?(event: 'error', listener: (error: Error) => void): unknown;
}

export function environment(): Record<string, string | undefined> {
    const host = globalThis as { process?: { env?: Record<string, string | undefined> } };
    return host.process?.env ?? {};
}

/**
 * Loopback request handler. `GET /api/health` probes Ollama. `POST /api/decisions`
 * accepts one tagged greeting or reply, builds a server-owned prompt, and
 * returns a parsed line or a failure. The browser cannot supply a prompt or
 * a destination URL. One upstream generation runs at a time.
 */
export function createDecisionHandler(options: DecisionHandlerOptions): DecisionListener {
    const fetchImpl = options.fetchImpl ?? nodeFetch;
    const timeoutMs = options.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS;
    let slotHeld = false;

    return async (req, res) => {
        const route = routeOf(req);
        if (route.kind === 'invalid') {
            writeJson(res, 400, { ok: false, reason: 'invalid' });
            return;
        }
        if (route.kind === 'missing') {
            writeJson(res, 404, { ok: false, reason: 'not_found' });
            return;
        }
        if (route.kind === 'method') {
            writeJson(res, 405, { ok: false, reason: 'method' }, { allow: route.allow });
            return;
        }
        if (route.kind === 'health') {
            const ollama = await probeOllama(fetchImpl, options.config);
            writeJson(res, 200, {
                ok: true,
                providerId: 'ollama',
                protocolVersion: DECISION_PROTOCOL_VERSION,
                model: options.config.model,
                ollamaBaseUrl: options.config.baseUrl,
                ollama
            });
            return;
        }

        const type = header(req, 'content-type');
        if (!type || type.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
            writeJson(res, 415, { ok: false, reason: 'invalid' });
            req.destroy();
            return;
        }
        const declared = contentLength(req);
        if (declared === 'invalid') {
            writeJson(res, 400, { ok: false, reason: 'invalid' });
            req.destroy();
            return;
        }
        if (declared !== null && declared > MAX_DECISION_BODY_BYTES) {
            writeJson(res, 413, { ok: false, reason: 'oversized' });
            req.destroy();
            return;
        }
        const body = await readBody(req, MAX_DECISION_BODY_BYTES);
        if (!body.ok) {
            writeJson(res, body.reason === 'oversized' ? 413 : 400, {
                ok: false,
                reason: body.reason === 'oversized' ? 'oversized' : 'invalid'
            });
            return;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(body.text);
        } catch {
            writeJson(res, 400, { ok: false, reason: 'invalid' });
            return;
        }
        const decision = validateDecisionRequest(parsed);
        if (!decision.ok) {
            writeJson(res, 400, { ok: false, reason: 'invalid' });
            return;
        }
        if (slotHeld) {
            writeJson(res, 503, { ok: false, reason: 'busy', requestId: decision.request.requestId });
            return;
        }

        slotHeld = true;
        const upstream = new AbortController();
        let timedOut = false;
        let clientClosed = false;
        const timer = setTimeout(() => {
            timedOut = true;
            upstream.abort();
        }, timeoutMs);
        const onClose = () => {
            if (!res.writableEnded) {
                clientClosed = true;
                upstream.abort();
            }
        };
        req.on('close', onClose);
        try {
            const outcome = await requestOllamaGreeting(fetchImpl, options.config, decision.request, upstream.signal);
            if (clientClosed || res.writableEnded) {
                return;
            }
            if (!outcome.ok) {
                writeJson(res, 502, {
                    ok: false,
                    reason: outcome.reason,
                    requestId: decision.request.requestId
                });
                return;
            }
            writeJson(res, 200, {
                ok: true,
                requestId: decision.request.requestId,
                providerId: 'ollama',
                model: options.config.model,
                reply: outcome.tone === undefined
                    ? { action: 'greet', text: outcome.text }
                    : { action: 'reply', text: outcome.text, tone: outcome.tone }
            });
        } catch {
            if (clientClosed || res.writableEnded) {
                return;
            }
            writeJson(res, timedOut ? 504 : 502, {
                ok: false,
                reason: timedOut ? 'timeout' : 'upstream',
                requestId: decision.request.requestId
            });
        } finally {
            clearTimeout(timer);
            slotHeld = false;
        }
    };
}

/**
 * One greeting completion. The caller keeps the concurrency slot until this promise settles,
 * including when the signal aborts, so a slow upstream call cannot overlap the next one.
 */
export async function requestOllamaGreeting(
    fetchImpl: UpstreamFetch,
    config: OllamaConfig,
    request: DecisionRequest,
    signal: AbortSignal
): Promise<ReturnType<typeof readModelDecision> | { ok: false; reason: 'upstream' }> {
    const prompt = decisionPrompt(request);
    const response = await fetchImpl(ollamaEndpoint(config.baseUrl, '/api/chat'), {
        method: 'POST',
        headers: {
            accept: 'application/json',
            'content-type': 'application/json'
        },
        body: JSON.stringify(ollamaChatBody(config.model, prompt, request.kind)),
        signal,
        redirect: 'error'
    });
    if (!response.ok) {
        return { ok: false, reason: 'upstream' };
    }
    const text = await response.text();
    if (text.length > MAX_UPSTREAM_BODY_CHARS) {
        return { ok: false, reason: 'oversized' };
    }
    let payload: unknown;
    try {
        payload = JSON.parse(text);
    } catch {
        return { ok: false, reason: 'invalid' };
    }
    return readModelDecision(payload, request.kind);
}

export function bindDecisionServer(factory: (listener: DecisionListener) => ListenTarget, options: DecisionHandlerOptions): ListenTarget {
    const server = factory(createDecisionHandler(options));
    server.listen(DECISION_PORT, DECISION_HOST);
    return server;
}

/** Binds the decision server to loopback. The listen address is not a public service. */
export function listenDecisionServer(options: DecisionHandlerOptions): void {
    bindDecisionServer((listener) => {
        const server = createServer((req, res) => {
            void listener(req, res);
        });
        server.on('error', (error) => {
            console.error(error.message);
        });
        return server;
    }, options);
}

const nodeFetch: UpstreamFetch = (url, init) => fetch(url, init);

async function probeOllama(fetchImpl: UpstreamFetch, config: OllamaConfig): Promise<'reachable' | 'unreachable'> {
    const probe = new AbortController();
    const timer = setTimeout(() => probe.abort(), PROBE_TIMEOUT_MS);
    try {
        const response = await fetchImpl(ollamaEndpoint(config.baseUrl, '/api/tags'), {
            method: 'GET',
            headers: { accept: 'application/json' },
            signal: probe.signal,
            redirect: 'error'
        });
        return response.ok ? 'reachable' : 'unreachable';
    } catch {
        return 'unreachable';
    } finally {
        clearTimeout(timer);
    }
}

function routeOf(req: IncomingMessage): { kind: 'health' } | { kind: 'decision' } | { kind: 'method'; allow: string } | { kind: 'missing' } | { kind: 'invalid' } {
    const raw = req.url;
    if (typeof raw !== 'string' || raw.length === 0) {
        return { kind: 'invalid' };
    }
    let url: URL;
    try {
        url = new URL(raw, 'http://127.0.0.1');
    } catch {
        return { kind: 'invalid' };
    }
    if (url.search !== '' || url.hash !== '') {
        return { kind: 'invalid' };
    }
    const method = req.method ?? '';
    if (url.pathname === '/api/health') {
        return method === 'GET' ? { kind: 'health' } : { kind: 'method', allow: 'GET' };
    }
    if (url.pathname === '/api/decisions') {
        return method === 'POST' ? { kind: 'decision' } : { kind: 'method', allow: 'POST' };
    }
    return { kind: 'missing' };
}

function header(req: IncomingMessage, name: string): string | undefined {
    const value = req.headers[name];
    if (Array.isArray(value)) {
        return value[0];
    }
    return value;
}

function contentLength(req: IncomingMessage): number | null | 'invalid' {
    const value = header(req, 'content-length');
    if (value === undefined) {
        return null;
    }
    if (!/^\d+$/.test(value)) {
        return 'invalid';
    }
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : 'invalid';
}

function readBody(
    req: IncomingMessage,
    limit: number
): Promise<{ ok: true; text: string } | { ok: false; reason: 'oversized' | 'invalid' }> {
    return new Promise((resolve) => {
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();
        const chunks: Uint8Array[] = [];
        let received = 0;
        let settled = false;
        const finish = (result: { ok: true; text: string } | { ok: false; reason: 'oversized' | 'invalid' }) => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(result);
        };
        req.on('data', (value) => {
            const bytes = value instanceof Uint8Array ? value : typeof value === 'string' ? encoder.encode(value) : null;
            if (bytes === null) {
                req.destroy();
                finish({ ok: false, reason: 'invalid' });
                return;
            }
            received += bytes.byteLength;
            if (received > limit) {
                req.destroy();
                finish({ ok: false, reason: 'oversized' });
                return;
            }
            chunks.push(bytes);
        });
        req.on('end', () => {
            const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
            const body = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
                body.set(chunk, offset);
                offset += chunk.byteLength;
            }
            finish({ ok: true, text: decoder.decode(body) });
        });
        req.on('error', () => finish({ ok: false, reason: 'invalid' }));
    });
}

function writeJson(res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>): void {
    if (res.writableEnded) {
        return;
    }
    const payload = JSON.stringify(body);
    try {
        res.writeHead(status, {
            'cache-control': 'no-store',
            'content-length': String(new TextEncoder().encode(payload).byteLength),
            'content-type': 'application/json; charset=utf-8',
            'x-content-type-options': 'nosniff',
            ...extra
        });
        res.end(payload);
    } catch {
        // The browser already went away.
    }
}
