import { DECISION_PROTOCOL_VERSION } from '../shared/decisions';
import {
    OLLAMA_PROVIDER_ID,
    type DecisionProvider,
    type ProviderDecisionRequest,
    type ProviderDecisionResult,
    type ProviderGreetingRequest,
    type ProviderGreetingResult
} from './DecisionProvider';

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,79}$/;
const FAILURE_REASON = /^[a-z][a-z_ ]{0,40}$/;
const RESPONSE_CHARS = 8192;

export type DecisionHealthStatus =
    'checking' | 'ready' | 'ollama-unavailable' | 'incompatible' | 'legacy' | 'unreachable' | 'invalid';

export type DecisionHealth =
    | { readonly status: 'ready' | 'ollama-unavailable'; readonly model: string }
    | { readonly status: Exclude<DecisionHealthStatus, 'ready' | 'ollama-unavailable'> };

export function readDecisionHealth(body: unknown): DecisionHealth {
    if (!isRecord(body) || body.ok !== true || body.providerId !== OLLAMA_PROVIDER_ID
        || typeof body.model !== 'string' || !MODEL_NAME.test(body.model)
        || (body.ollama !== 'reachable' && body.ollama !== 'unreachable')) {
        return { status: 'invalid' };
    }
    if (!Object.prototype.hasOwnProperty.call(body, 'protocolVersion')) {
        return { status: 'legacy' };
    }
    if (typeof body.protocolVersion !== 'number' || !Number.isSafeInteger(body.protocolVersion) || body.protocolVersion < 1) {
        return { status: 'invalid' };
    }
    if (body.protocolVersion !== DECISION_PROTOCOL_VERSION) {
        return { status: 'incompatible' };
    }
    return { status: body.ollama === 'reachable' ? 'ready' : 'ollama-unavailable', model: body.model };
}

export interface HttpGreetingProviderOptions {
    /** Application path. An absolute URL is rejected so the page cannot be pointed at Ollama. */
    readonly endpoint?: string;
    readonly fetchImpl?: typeof fetch;
}

/**
 * Browser provider for the local decision server.
 * It posts the greeting request to `/api/decisions` and returns the server's reply untouched for the orchestrator to parse.
 * The page must not receive an Ollama URL; Vite proxies this path in development only.
 */
export class HttpGreetingProvider implements DecisionProvider {
    readonly id = OLLAMA_PROVIDER_ID;
    private reportedModel: string | null = null;
    private healthStatus: DecisionHealthStatus = 'checking';
    private readonly endpoint: string;
    private readonly fetchImpl: typeof fetch;

    constructor(options?: HttpGreetingProviderOptions) {
        const endpoint = options?.endpoint ?? '/api/decisions';
        if (!endpoint.startsWith('/') || endpoint.startsWith('//')) {
            throw new Error('The greeting provider calls only a local application path.');
        }
        this.endpoint = endpoint;
        // `fetch` throws if it is detached from window, so the default stays a real function call.
        this.fetchImpl = options?.fetchImpl ?? ((input, init) => fetch(input, init));
    }

    get model(): string | null {
        return this.reportedModel;
    }

    noteHealth(health: DecisionHealth): void {
        this.healthStatus = health.status;
        this.noteModel('model' in health ? health.model : null);
    }

    /** Holds the model name so a flight can name it before the reply returns. */
    noteModel(model: string | null): void {
        if (model === null) {
            this.reportedModel = null;
            return;
        }
        if (MODEL_NAME.test(model)) {
            this.reportedModel = model;
        }
    }

    requestGreeting(request: ProviderGreetingRequest, signal: AbortSignal): Promise<ProviderGreetingResult> {
        return this.requestDecision(request, signal);
    }

    async requestDecision(request: ProviderDecisionRequest, signal: AbortSignal): Promise<ProviderDecisionResult> {
        if (this.healthStatus !== 'ready') {
            return failure(this.healthStatus === 'legacy' || this.healthStatus === 'incompatible'
                ? 'decision protocol incompatible' : this.healthStatus.replace(/-/g, ' '));
        }
        try {
            const response = await this.fetchImpl(this.endpoint, {
                method: 'POST',
                headers: {
                    accept: 'application/json',
                    'content-type': 'application/json'
                },
                body: JSON.stringify(request),
                signal
            });
            const text = await response.text();
            if (text.length > RESPONSE_CHARS) {
                return failure('oversized');
            }
            let parsed: unknown;
            try {
                parsed = JSON.parse(text);
            } catch {
                return failure('invalid response');
            }
            if (!isRecord(parsed)) {
                return failure('invalid response');
            }
            if (typeof parsed.requestId === 'string' && parsed.requestId !== request.requestId) {
                return failure('request mismatch');
            }
            if (parsed.ok !== true) {
                return failure(typeof parsed.reason === 'string' && FAILURE_REASON.test(parsed.reason) ? parsed.reason : 'provider failure');
            }
            if (parsed.requestId !== request.requestId) {
                return failure('request mismatch');
            }
            if (parsed.providerId !== OLLAMA_PROVIDER_ID) {
                return failure('provider mismatch');
            }
            if (typeof parsed.model !== 'string' || !MODEL_NAME.test(parsed.model) || parsed.reply === undefined) {
                return failure('invalid response');
            }
            return { status: 'success', reply: parsed.reply, model: parsed.model };
        } catch {
            return failure(signal.aborted ? 'cancelled' : 'connection failure');
        }
    }
}

function failure(reason: string): ProviderGreetingResult {
    return { status: 'failure', reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
