import { readOllamaConfig } from './ollamaGreeting.ts';
import { DECISION_HOST, DECISION_PORT, environment, listenDecisionServer } from './decisionServer.ts';

/**
 * Starts the local decision server. Configuration comes from process
 * environment only. A `.env` file is not loaded automatically.
 */
try {
    const config = readOllamaConfig(environment());
    listenDecisionServer({ config });
    console.log(`Decision server listening on http://${DECISION_HOST}:${DECISION_PORT}`);
} catch (error) {
    console.error(error instanceof Error ? error.message : 'Decision server failed to start.');
    const host = globalThis as { process?: { exitCode?: number } };
    if (host.process) {
        host.process.exitCode = 1;
    }
}
