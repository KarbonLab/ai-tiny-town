import { GREETING_TEXT_MAX } from '../shared/decisions';
import {
    SIMULATED_MODEL_ID,
    SIMULATED_PROVIDER_ID,
    type DecisionProvider,
    type ProviderDecisionRequest,
    type ProviderDecisionResult,
    type ProviderGreetingRequest,
    type ProviderGreetingResult
} from './DecisionProvider';

/** Real-time delay for the default success double. Tests replace `wait` and do not sleep. */
export const SIMULATED_SUCCESS_DELAY_MS = 2000;

/** Longer than a 40-tick deadline at 1×, so this scenario misses the simulation deadline. */
export const SIMULATED_LATE_DELAY_MS = 10_000;

export const SIMULATED_SCENARIOS = ['success', 'invalid', 'failure', 'late'] as const;

export type SimulatedScenario = (typeof SIMULATED_SCENARIOS)[number];

export interface SimulatedProviderOptions {
    /** Defaults to a successful fixed line after about two seconds. */
    readonly scenario?: SimulatedScenario;
    /** Replaces the scenario delay. */
    readonly delayMs?: number;
    /** Test hook. The default waits with a timer and rejects when `signal` aborts. */
    readonly wait?: (delayMs: number, signal: AbortSignal) => Promise<void>;
}

const FAILURE_REASON = 'Simulated provider failure';

/** Fixed line. The wording marks the speaker as the development double. */
export function simulatedGreetingText(targetName: string): string {
    const spoken = `Simulated hello, ${targetName}!`;
    return spoken.length <= GREETING_TEXT_MAX ? spoken : 'Simulated hello!';
}

export function simulatedReplyText(targetName: string, turn: 2 | 3): string {
    const spoken = turn === 2 ? `Simulated reply, ${targetName}.` : `Simulated close, ${targetName}.`;
    return spoken.length <= GREETING_TEXT_MAX ? spoken : 'Simulated reply.';
}

/**
 * Development double for the greeting and reply provider.
 * It returns a fixed line, invalid JSON-like text, a failure, or a late fixed line.
 * It does not call a model, a network, or the simulation.
 */
export class SimulatedGreetingProvider implements DecisionProvider {
    readonly id = SIMULATED_PROVIDER_ID;
    readonly model = SIMULATED_MODEL_ID;
    readonly scenario: SimulatedScenario;
    readonly delayMs: number;
    private readonly waitFor: (delayMs: number, signal: AbortSignal) => Promise<void>;

    constructor(options?: SimulatedProviderOptions) {
        const scenario = options?.scenario ?? 'success';
        if (!SIMULATED_SCENARIOS.includes(scenario)) {
            throw new RangeError(`Unknown simulated greeting scenario ${String(scenario)}.`);
        }
        this.scenario = scenario;
        const delay = options?.delayMs ?? (scenario === 'late' ? SIMULATED_LATE_DELAY_MS : SIMULATED_SUCCESS_DELAY_MS);
        if (!Number.isFinite(delay) || delay < 0) {
            throw new RangeError('Simulated greeting delay must be a non-negative number of milliseconds.');
        }
        this.delayMs = delay;
        this.waitFor = options?.wait ?? waitForDelay;
    }

    requestGreeting(request: ProviderGreetingRequest, signal: AbortSignal): Promise<ProviderGreetingResult> {
        return this.requestDecision(request, signal);
    }

    async requestDecision(request: ProviderDecisionRequest, signal: AbortSignal): Promise<ProviderDecisionResult> {
        await this.waitFor(this.delayMs, signal);
        if (signal.aborted) {
            throw abortError();
        }
        if (this.scenario === 'failure') {
            return { status: 'failure', reason: FAILURE_REASON };
        }
        if (this.scenario === 'invalid') {
            return {
                status: 'success',
                reply: request.kind === 'reply'
                    ? { action: 'talk', text: 'not a reply' }
                    : { action: 'talk', text: 'not a greeting' }
            };
        }
        if (request.kind === 'reply') {
            return {
                status: 'success',
                reply: { action: 'reply', text: simulatedReplyText(request.context.target.name, request.turn), tone: 'friendly' }
            };
        }
        return {
            status: 'success',
            reply: { action: 'greet', text: simulatedGreetingText(request.context.target.name) }
        };
    }
}

function waitForDelay(delayMs: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(abortError());
            return;
        }
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, delayMs);
        const onAbort = () => {
            clearTimeout(timer);
            reject(abortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

function abortError(): Error {
    return new DOMException('The simulated greeting provider was aborted.', 'AbortError');
}
