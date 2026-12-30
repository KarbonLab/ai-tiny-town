import { DecisionOrchestrator } from '../agent/DecisionOrchestrator';
import { advanceGreetingHost } from '../agent/greetingHost';
import { World, type WorldOptions } from '../simulation/World';

// Skip time lost to tab suspension or long stalls.
const MAX_FRAME_DELTA_MS = 250;

function newRunId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

interface VillageExecution {
    readonly world: World;
    readonly decisions: DecisionOrchestrator;
    runId: string;
    running: boolean;
    accumulatorMs: number;
}

/** Host state shared by the Phaser scene and deterministic lifecycle tests. */
export class VillageSession {
    private execution: VillageExecution;

    constructor(private readonly options?: WorldOptions, private readonly createRunId = newRunId) {
        const world = new World(options);
        this.execution = {
            world,
            decisions: new DecisionOrchestrator(world),
            runId: this.createRunId(),
            running: true,
            accumulatorMs: 0
        };
    }

    get world(): World { return this.execution.world; }
    get decisions(): DecisionOrchestrator { return this.execution.decisions; }
    get runId(): string { return this.execution.runId; }
    get running(): boolean { return this.execution.running; }

    interpolation(msPerTick: number): number {
        return this.execution.accumulatorMs / msPerTick;
    }

    frame(deltaMs: number, msPerTick: number): number {
        const current = this.execution;
        let ticks = 0;
        if (current.running) {
            current.accumulatorMs += Math.min(deltaMs, MAX_FRAME_DELTA_MS);
            ticks = Math.floor(current.accumulatorMs / msPerTick);
            current.accumulatorMs -= ticks * msPerTick;
        }
        advanceGreetingHost(current.world, current.decisions, { kind: 'frame', running: current.running, ticks });
        return ticks;
    }

    togglePlay(): void {
        const current = this.execution;
        current.running = !current.running;
        current.accumulatorMs = 0;
        if (current.running) {
            advanceGreetingHost(current.world, current.decisions, { kind: 'resume' });
        }
    }

    stepOnce(): boolean {
        if (this.running) {
            return false;
        }
        advanceGreetingHost(this.world, this.decisions, { kind: 'step' });
        return true;
    }

    reset(): void {
        const runId = this.createRunId();
        this.world.reset();
        this.decisions.reset();
        this.execution.runId = runId;
        this.execution.accumulatorMs = 0;
    }

    exportCheckpoint() {
        return this.world.exportCheckpoint(this.runId);
    }

    restoreCheckpoint(input: unknown): void {
        const previous = this.execution;
        const { world, runId } = World.restoreCheckpoint(input, this.options);
        const decisions = previous.decisions.prepareRestoredBinding(world);
        // Publish only after both preparations succeed. Abort listeners see the new execution.
        this.execution = { world, decisions, runId, running: false, accumulatorMs: 0 };
        previous.decisions.dispose();
    }

    dispose(): void {
        this.decisions.dispose();
    }
}
