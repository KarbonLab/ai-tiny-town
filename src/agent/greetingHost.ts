import type { DecisionOrchestrator } from './DecisionOrchestrator';

/**
 * How the presentation loop meets the simulation.
 *
 * A provider callback never calls this. The host does, after the callback has only buffered a reply.
 *
 * Running frame, in order:
 * 1. Submit replies already buffered, at the tick the world is on. That tick is the boundary after the previous step.
 * 2. If this frame has ticks, `advance` runs them with no proposal submitted between the internal steps.
 * 3. Reconcile provider work at the tick those steps stopped on. Reconcile does not submit.
 *
 * Paused frame: reconcile only. A reply that finishes while paused stays in the buffer.
 *
 * Step, while paused: submit at the paused tick, then one `step`, then reconcile at the tick that step produced.
 * A fallback emitted by that step has already been recorded, so a model reply cannot replace it.
 *
 * Resume: submit at the paused tick and do not step. Later running frames may advance.
 * A restored binding remains idle through paused frames until Step or Resume.
 */
export type GreetingHostCommand =
    | { readonly kind: 'frame'; readonly running: boolean; readonly ticks: number }
    | { readonly kind: 'step' }
    | { readonly kind: 'resume' };

export interface GreetingHostWorld {
    step(): void;
    advance(ticks: number): void;
}

export function advanceGreetingHost(
    world: GreetingHostWorld,
    orchestrator: DecisionOrchestrator,
    command: GreetingHostCommand
): void {
    switch (command.kind) {
        case 'frame':
            if (command.running) {
                orchestrator.applyBuffered();
                if (command.ticks > 0) {
                    world.advance(command.ticks);
                }
            }
            orchestrator.reconcile();
            return;
        case 'step':
            orchestrator.releaseRestorePause();
            orchestrator.applyBuffered();
            world.step();
            orchestrator.reconcile();
            return;
        case 'resume': {
            const restored = orchestrator.releaseRestorePause();
            orchestrator.applyBuffered();
            if (restored) {
                orchestrator.reconcile();
            }
            return;
        }
        default: {
            const unknown: never = command;
            return unknown;
        }
    }
}
