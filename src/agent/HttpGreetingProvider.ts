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

    /** Remembers the model name from `/api/health` so the next flight can name it before the reply returns. */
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
