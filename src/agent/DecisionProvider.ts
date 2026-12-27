import type { GreetingContext, ReplyContext } from '../shared/decisions';

/** Provider id for the development double. It is not a language model. */
export const SIMULATED_PROVIDER_ID = 'simulated';

/** Provider id for the local Ollama greeting bridge. The model name comes from the server at runtime. */
export const OLLAMA_PROVIDER_ID = 'ollama';

/** Model field stored for the development double. It names the double, not a real model. */
export const SIMULATED_MODEL_ID = 'simulated-greeting';

/**
 * Facts copied from a pending greeting request.
 * The provider does not receive a World and must not write simulation state.
 */
export interface ProviderGreetingRequest {
    readonly kind: 'greeting';
    readonly requestId: string;
    readonly sessionId: number;
    readonly encounterId: number;
    readonly actorId: string;
    readonly targetId: string;
    readonly locationId: string;
    readonly openingTick: number;
    readonly deadlineTick: number;
    readonly context: GreetingContext;
}

/**
 * Facts copied from a pending reply request. The transcript is the actual
 * spoken prefix, including fallbacks. The provider does not receive a World.
 */
export interface ProviderReplyRequest {
    readonly kind: 'reply';
    readonly requestId: string;
    readonly sessionId: number;
    readonly conversationId: number;
    readonly encounterId: number;
    readonly turn: 2 | 3;
    readonly actorId: string;
    readonly targetId: string;
    readonly locationId: string;
    readonly openingTick: number;
    readonly earliestSpeechTick: number;
    readonly deadlineTick: number;
    readonly context: ReplyContext;
}

export type ProviderDecisionRequest = ProviderGreetingRequest | ProviderReplyRequest;

/**
 * Untrusted provider output. The orchestrator parses `reply` before any proposal is built.
 * `model` records the name the server reported for this reply. When it is absent, the provider's own model field is kept.
 */
export type ProviderGreetingResult =
    | { readonly status: 'success'; readonly reply: unknown; readonly model?: string | null }
    | { readonly status: 'failure'; readonly reason: string };

export type ProviderDecisionResult = ProviderGreetingResult;

/**
 * One asynchronous decision provider.
 * `requestDecision` may resolve after `signal` aborts. The caller discards that result.
 */
export interface DecisionProvider {
    readonly id: string;
    readonly model: string | null;
    requestGreeting(request: ProviderGreetingRequest, signal: AbortSignal): Promise<ProviderGreetingResult>;
    requestDecision(request: ProviderDecisionRequest, signal: AbortSignal): Promise<ProviderDecisionResult>;
}
