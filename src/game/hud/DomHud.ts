import { OLLAMA_PROVIDER_ID } from '../../agent/DecisionProvider';
import { formatDecisionDiagnostics, type DecisionDiagnostics } from '../../agent/DecisionOrchestrator';
import {
    DEFAULT_EMOTIONAL_STATE,
    MOOD_INTENSITY_MAX,
    MOOD_INTENSITY_MIN,
    RESIDENT_MOODS,
    isResidentMood,
    moodLabel,
    type EmotionalState
} from '../../shared/emotions';
import type { ControlMode } from '../../simulation/World';
import {
    createEmotionalDraft,
    editEmotionalDraft,
    emotionalApplyIntent,
    emotionalResetIntent,
    hasUnappliedEmotionalChanges,
    refreshEmotionalDraft,
    type EmotionalDraft
} from '../characters/emotionalEditor';
import type { DecisionHealthStatus } from '../../agent/HttpGreetingProvider';
import { TIMELINE_COLORS, type ResidentInspection } from '../characters/residentInspector';
import type { PersistenceView } from '../persistence/PersistenceControls';

const PERSISTENCE_ACTIONS = ['save-village', 'load-village', 'delete-save'];

export interface HudHandlers {
    play(): void;
    step(): void;
    setSpeed(speed: number): void;
    reset(): void;
    saveVillage(): void;
    loadVillage(): void;
    deleteSave(): void;
    resetCamera(): void;
    fitMap(): void;
    toggleGrid(): void;
    toggleCollision(): void;
    toggleMarkers(): void;
    togglePath(): void;
    toggleDemo(): void;
    toggleSchedule(): void;
    toggleActivities(): void;
    useRules(): void;
    useSimulated(): void;
    useOllama(): void;
    cycleDestination(): void;
    go(): void;
    stop(): void;
    applyEmotionalState(residentId: string, edit: EmotionalState): boolean;
    resetEmotionalState(residentId: string): boolean;
}

export interface HudClock {
    readonly day: number;
    readonly time: string;
    readonly tick: number;
    readonly running: boolean;
    readonly speed: number;
    readonly mode: ControlMode;
}

export interface HudViewFlags {
    readonly grid: boolean;
    readonly collision: boolean;
    readonly markers: boolean;
    readonly path: boolean;
    readonly demo: boolean;
    readonly schedule: boolean;
    readonly activities: boolean;
}

export interface HudInspectorState {
    readonly inspection: ResidentInspection | null;
    readonly destinationLabel: string;
    readonly commandsEnabled: boolean;
}

/**
 * HTML development chrome around the Phaser canvas.
 * It paints from snapshots and diagnostics; it does not own simulation state.
 */
export function formatProviderStatus(diagnostics: DecisionDiagnostics, status: DecisionHealthStatus): string {
    const line = formatDecisionDiagnostics(diagnostics);
    const outdated = status === 'legacy' || status === 'incompatible';
    if (outdated) {
        return `${line} · Decision server outdated — restart required.`;
    }
    if (diagnostics.providerId !== OLLAMA_PROVIDER_ID) {
        return line;
    }
    const labels = {
        checking: 'checking',
        ready: 'ready',
        'ollama-unavailable': 'unavailable',
        unreachable: 'decision server unreachable',
        invalid: 'decision server health invalid'
    };
    return line.replace(/^Ollama/, `Ollama ${labels[status]}`);
}

export class DomHud {
    private readonly root: HTMLElement;
    private clockKey = '';
    private providerKey = '';
    private noticeKey = '';
    private inspectorKey = '';
    private relationshipsKey = '';
    private memoriesKey = '';
    private flagsKey = '';
    private emotionalDraft: EmotionalDraft | null = null;
    private appliedEmotion: EmotionalState | null = null;
    private persistenceFocus?: HTMLButtonElement;
    private readonly onClick: (event: MouseEvent) => void;
    private readonly onInput: (event: Event) => void;
    private readonly onKeyDown: (event: KeyboardEvent) => void;

    constructor(private readonly handlers: HudHandlers) {
        const root = document.getElementById('app');
        if (!root) {
            throw new Error('The page is missing #app.');
        }
        this.root = root;
        this.onClick = (event) => this.handleClick(event);
        this.onInput = (event) => this.handleEmotionalInput(event);
        this.onKeyDown = (event) => this.handleEmotionalKey(event);
        this.root.addEventListener('click', this.onClick);
        this.root.addEventListener('input', this.onInput);
        this.root.addEventListener('change', this.onInput);
        this.root.addEventListener('keydown', this.onKeyDown);
        this.fillMoodOptions();
    }

    destroy(): void {
        this.root.removeEventListener('click', this.onClick);
        this.root.removeEventListener('input', this.onInput);
        this.root.removeEventListener('change', this.onInput);
        this.root.removeEventListener('keydown', this.onKeyDown);
    }

    /** Discards unfinished edits when the village resets or the host adopts a save. */
    resetEmotionalEditor(): void {
        this.emotionalDraft = null;
        this.appliedEmotion = null;
        this.inspectorKey = '';
        this.paintEmotionalChanges();
    }

    setClock(clock: HudClock): void {
        const mode = clock.mode === 'demo' ? 'Demo' : clock.mode === 'schedule' ? 'Schedule' : 'Manual';
        const key = `${clock.day}|${clock.time}|${clock.tick}|${clock.running}|${clock.speed}|${mode}`;
        if (key === this.clockKey) {
            return;
        }
        this.clockKey = key;
        setText('clock-day', `Day ${clock.day}  ${clock.time}`);
        setText('clock-meta', `Tick ${clock.tick} · ${clock.running ? 'Running' : 'Paused'} · ${clock.speed}x · ${mode}`);
        const play = this.button('play');
        if (play) {
            play.textContent = clock.running ? 'Pause' : 'Play';
        }
        const step = this.button('step');
        if (step) {
            step.disabled = clock.running;
        }
        for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-action="speed"]')) {
            button.classList.toggle('active', Number(button.dataset.speed) === clock.speed);
        }
    }

    setProvider(diagnostics: DecisionDiagnostics, ollamaStatus: DecisionHealthStatus): void {
        const text = formatProviderStatus(diagnostics, ollamaStatus);
        const key = `${text}|${diagnostics.providerId}`;
        if (key === this.providerKey) {
            return;
        }
        this.providerKey = key;
        setText('provider-status', text);
        for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-action="provider"]')) {
            button.classList.toggle('active', button.dataset.provider === diagnostics.providerId);
        }
    }

    setNotice(message: string): void {
        if (message === this.noticeKey) {
            return;
        }
        this.noticeKey = message;
        const notice = document.getElementById('hud-notice');
        if (!notice) {
            return;
        }
        notice.hidden = message.length === 0;
        notice.textContent = message;
    }

    setFlags(flags: HudViewFlags): void {
        const key = JSON.stringify(flags);
        if (key === this.flagsKey) {
            return;
        }
        this.flagsKey = key;
        this.paintToggle('grid', flags.grid);
        this.paintToggle('collision', flags.collision);
        this.paintToggle('markers', flags.markers);
        this.paintToggle('path', flags.path);
        this.paintToggle('demo', flags.demo);
        this.paintToggle('schedule', flags.schedule);
        this.paintToggle('activities', flags.activities);
    }

    /**
     * Paints the selected resident. Ordinary refreshes keep an unfinished
     * opinion draft for the same resident. Switching residents loads the
     * newly selected state and does not apply the previous draft.
     */
    setInspector(state: HudInspectorState): void {
        const key = JSON.stringify(state);
        if (key === this.inspectorKey) {
            return;
        }
        this.inspectorKey = key;
        const empty = document.getElementById('inspector-empty');
        const details = document.getElementById('inspector-details');
        if (!empty || !details) {
            return;
        }
        this.paintMemories(state.inspection);
        if (!state.inspection) {
            empty.hidden = false;
            details.hidden = true;
            this.emotionalDraft = refreshEmotionalDraft(this.emotionalDraft, null, null);
            this.appliedEmotion = null;
            this.paintEmotionalChanges();
            return;
        }
        empty.hidden = true;
        details.hidden = false;
        setText('inspector-name', state.inspection.name);
        setText('inspector-occupation', state.inspection.occupation);
        const list = document.getElementById('inspector-fields');
        if (list) {
            list.replaceChildren();
            for (const field of state.inspection.fields) {
                const term = document.createElement('dt');
                term.textContent = field.label;
                const value = document.createElement('dd');
                value.textContent = field.value;
                list.append(term, value);
            }
        }
        this.paintTimeline(state.inspection);
        this.paintPersonality(state.inspection);
        this.paintRelationships(state.inspection);
        this.paintEmotionalState(state.inspection);
        const destination = document.getElementById('destination-button');
        if (destination) {
            destination.textContent = state.destinationLabel;
        }
        const go = this.button('go');
        const stop = this.button('stop');
        if (go) {
            go.disabled = !state.commandsEnabled;
        }
        if (stop) {
            stop.disabled = !state.commandsEnabled;
        }
    }

    setJournal(lines: readonly string[]): void {
        const list = document.getElementById('journal-list');
        if (!list) {
            return;
        }
        list.replaceChildren();
        if (lines.length === 0) {
            const item = document.createElement('li');
            item.textContent = 'No events.';
            list.append(item);
            return;
        }
        for (const line of lines) {
            const item = document.createElement('li');
            item.textContent = line;
            list.append(item);
        }
        list.parentElement?.scrollTo(0, 0);
    }

    setPersistence(view: PersistenceView): void {
        setText('save-summary', view.summary);
        const feedback = document.getElementById('save-feedback');
        if (feedback) {
            feedback.dataset.tone = view.tone;
            feedback.textContent = view.message;
        }
        const [save, load, remove] = PERSISTENCE_ACTIONS.map((action) => this.button(action));
        if (view.busy && !this.persistenceFocus) {
            this.persistenceFocus = [save, load, remove].find((button) =>
                button !== null && button === document.activeElement) ?? undefined;
        }
        if (save) save.disabled = !view.canSave;
        if (load) load.disabled = !view.canLoad;
        if (remove) remove.disabled = !view.canDelete;
        if (!view.busy && this.persistenceFocus) {
            const previous = this.persistenceFocus;
            this.persistenceFocus = undefined;
            if (document.activeElement === document.body || document.activeElement === previous) {
                const next = previous.disabled ? save : previous;
                if (next && !next.disabled) {
                    next.focus({ preventScroll: true });
                }
            }
        }
    }

    private handleClick(event: MouseEvent): void {
        const target = event.target;
        if (!(target instanceof HTMLElement)) {
            return;
        }
        const button = target.closest('button');
        if (!(button instanceof HTMLButtonElement) || button.disabled || !this.root.contains(button)) {
            return;
        }
        if (button.id === 'inspector-toggle') {
            this.togglePanel('inspector-panel', button);
            return;
        }
        if (button.id === 'journal-toggle') {
            this.togglePanel('journal-panel', button);
            return;
        }
        const action = button.dataset.action;
        if (!action) {
            return;
        }
        if (action !== 'apply-emotion' && action !== 'reset-emotion' && !PERSISTENCE_ACTIONS.includes(action)) {
            button.blur();
        }
        switch (action) {
            case 'play':
                this.handlers.play();
                break;
            case 'step':
                this.handlers.step();
                break;
            case 'speed':
                this.handlers.setSpeed(Number(button.dataset.speed));
                break;
            case 'reset':
                this.handlers.reset();
                break;
            case 'save-village':
                this.handlers.saveVillage();
                break;
            case 'load-village':
                this.handlers.loadVillage();
                break;
            case 'delete-save':
                this.handlers.deleteSave();
                break;
            case 'reset-cam':
                this.handlers.resetCamera();
                break;
            case 'fit-map':
                this.handlers.fitMap();
                break;
            case 'grid':
                this.handlers.toggleGrid();
                break;
            case 'collision':
                this.handlers.toggleCollision();
                break;
            case 'markers':
                this.handlers.toggleMarkers();
                break;
            case 'path':
                this.handlers.togglePath();
                break;
            case 'demo':
                this.handlers.toggleDemo();
                break;
            case 'schedule':
                this.handlers.toggleSchedule();
                break;
            case 'activities':
                this.handlers.toggleActivities();
                break;
            case 'provider':
                if (button.dataset.provider === 'rules') {
                    this.handlers.useRules();
                } else if (button.dataset.provider === 'simulated') {
                    this.handlers.useSimulated();
                } else if (button.dataset.provider === 'ollama') {
                    this.handlers.useOllama();
                }
                break;
            case 'cycle-destination':
                this.handlers.cycleDestination();
                break;
            case 'go':
                this.handlers.go();
                break;
            case 'stop':
                this.handlers.stop();
                break;
            case 'apply-emotion':
                this.applyEmotionalDraft();
                break;
            case 'reset-emotion':
                this.resetEmotionalDraft();
                break;
            default:
                break;
        }
    }

    private fillMoodOptions(): void {
        const select = document.getElementById('emotion-mood');
        if (!(select instanceof HTMLSelectElement) || select.options.length > 0) {
            return;
        }
        for (const mood of RESIDENT_MOODS) {
            const option = document.createElement('option');
            option.value = mood;
            option.textContent = moodLabel(mood);
            select.append(option);
        }
    }

    private paintEmotionalState(inspection: ResidentInspection): void {
        const applied: EmotionalState = {
            mood: inspection.emotionalState.mood,
            intensity: inspection.emotionalState.intensity,
            opinion: inspection.emotionalState.opinion
        };
        this.appliedEmotion = applied;
        this.emotionalDraft = refreshEmotionalDraft(this.emotionalDraft, inspection.residentId, applied);
        this.paintEmotionalChanges();
        const current = document.getElementById('emotion-current');
        if (current) {
            const opinion = inspection.emotionalState.opinion.length > 0
                ? inspection.emotionalState.opinion
                : 'none';
            current.textContent = `${inspection.emotionalState.moodLabel} · ${inspection.emotionalState.intensity} · ${opinion}`;
        }
        const draft = this.emotionalDraft;
        if (!draft) {
            return;
        }
        const mood = document.getElementById('emotion-mood');
        const intensity = document.getElementById('emotion-intensity');
        const intensityValue = document.getElementById('emotion-intensity-value');
        const opinion = document.getElementById('emotion-opinion');
        if (mood instanceof HTMLSelectElement && mood.value !== draft.mood) {
            mood.value = draft.mood;
        }
        if (intensity instanceof HTMLInputElement && intensity.value !== String(draft.intensity)) {
            intensity.value = String(draft.intensity);
        }
        if (intensityValue) {
            intensityValue.textContent = String(draft.intensity);
        }
        if (opinion instanceof HTMLInputElement && document.activeElement !== opinion && opinion.value !== draft.opinion) {
            opinion.value = draft.opinion;
        }
        const section = document.getElementById('inspector-emotion');
        if (section) {
            section.dataset.residentId = draft.residentId;
        }
    }

    private handleEmotionalInput(event: Event): void {
        const target = event.target;
        if (!(target instanceof HTMLElement) || !this.emotionalDraft) {
            return;
        }
        if (target.id === 'emotion-mood' && target instanceof HTMLSelectElement && isResidentMood(target.value)) {
            this.emotionalDraft = editEmotionalDraft(this.emotionalDraft, { mood: target.value });
        } else if (target.id === 'emotion-intensity' && target instanceof HTMLInputElement) {
            const intensity = Number(target.value);
            if (Number.isSafeInteger(intensity) && intensity >= MOOD_INTENSITY_MIN && intensity <= MOOD_INTENSITY_MAX) {
                this.emotionalDraft = editEmotionalDraft(this.emotionalDraft, { intensity });
                setText('emotion-intensity-value', String(intensity));
            }
        } else if (target.id === 'emotion-opinion' && target instanceof HTMLInputElement) {
            this.emotionalDraft = editEmotionalDraft(this.emotionalDraft, { opinion: target.value });
        } else {
            return;
        }
        this.paintEmotionalChanges();
    }

    private paintEmotionalChanges(): void {
        const pending = this.emotionalDraft !== null && this.appliedEmotion !== null
            && hasUnappliedEmotionalChanges(this.emotionalDraft, this.appliedEmotion);
        this.button('apply-emotion')?.classList.toggle('has-unapplied-changes', pending);
        const indicator = document.getElementById('emotion-unapplied');
        const text = pending ? 'Unapplied changes' : '';
        if (indicator && indicator.textContent !== text) {
            indicator.textContent = text;
        }
    }

    private handleEmotionalKey(event: KeyboardEvent): void {
        if (!isHudKeyboardTarget(event.target)) {
            return;
        }
        event.stopPropagation();
    }

    private applyEmotionalDraft(): void {
        const draft = this.emotionalDraft;
        if (!draft) {
            return;
        }
        const intent = emotionalApplyIntent(draft);
        if ('ok' in intent) {
            return;
        }
        if (!this.handlers.applyEmotionalState(intent.residentId, intent.edit)) {
            return;
        }
        this.emotionalDraft = createEmotionalDraft(intent.residentId, intent.edit);
        this.appliedEmotion = intent.edit;
        this.inspectorKey = '';
        this.paintEmotionalChanges();
    }

    private resetEmotionalDraft(): void {
        const draft = this.emotionalDraft;
        if (!draft) {
            return;
        }
        const intent = emotionalResetIntent(draft);
        if (!this.handlers.resetEmotionalState(intent.residentId)) {
            return;
        }
        this.emotionalDraft = createEmotionalDraft(intent.residentId);
        this.appliedEmotion = DEFAULT_EMOTIONAL_STATE;
        this.inspectorKey = '';
        this.paintEmotionalChanges();
    }

    private togglePanel(panelId: string, button: HTMLButtonElement): void {
        const panel = document.getElementById(panelId);
        if (!panel) {
            return;
        }
        const collapsed = panel.classList.toggle('collapsed');
        button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        window.dispatchEvent(new Event('resize'));
    }

    private paintRelationships(inspection: ResidentInspection): void {
        const list = document.getElementById('inspector-relationship-rows');
        if (!list) {
            return;
        }
        const key = JSON.stringify([inspection.name, inspection.relationships]);
        if (key === this.relationshipsKey) {
            return;
        }
        this.relationshipsKey = key;
        setText('inspector-relationship-perspective', `From ${inspection.name} toward other residents`);
        const rows = inspection.relationships.flatMap((row) => {
            const name = document.createElement('dt');
            name.textContent = row.name;
            const value = document.createElement('dd');
            value.dataset.band = row.band;
            value.textContent = `${row.score} · ${row.band[0].toUpperCase()}${row.band.slice(1)}`;
            return [name, value];
        });
        list.replaceChildren(...rows);
        setText('inspector-relationship-empty', rows.length === 0 ? 'No other residents.' : '');
    }

    private paintMemories(inspection: ResidentInspection | null): void {
        const list = document.getElementById('inspector-memory-rows');
        const empty = document.getElementById('inspector-memory-empty');
        if (!list || !empty) {
            return;
        }
        const memories = inspection?.memories ?? [];
        const key = JSON.stringify([inspection?.residentId, memories]);
        if (key === this.memoriesKey) {
            return;
        }
        this.memoriesKey = key;
        empty.hidden = memories.length > 0;
        list.replaceChildren(...memories.map(memory => {
            const row = document.createElement('li');
            const attribution = document.createElement('p');
            attribution.textContent = `Heard from ${memory.counterpartName}`;
            const quote = document.createElement('q');
            quote.textContent = memory.quote;
            const details = document.createElement('small');
            const age = memory.latestHeardAge === null
                ? `First heard ${memory.firstHeardAge}`
                : `First heard ${memory.firstHeardAge} · Last heard ${memory.latestHeardAge}`;
            const tone = memory.tone[0].toUpperCase() + memory.tone.slice(1);
            details.textContent = `${age} · Reply tone ${tone} · ${memory.source}`;
            row.replaceChildren(attribution, quote, details);
            return row;
        }));
    }

    private paintPersonality(inspection: ResidentInspection): void {
        const section = document.getElementById('inspector-personality');
        if (!section) {
            return;
        }
        if (!inspection.personality) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        setText('inspector-traits', inspection.personality.traits);
        setText('inspector-speaking-style', inspection.personality.speakingStyle);
        setText('inspector-interests', inspection.personality.interests);
    }

    private paintTimeline(inspection: ResidentInspection): void {
        const wrap = document.getElementById('inspector-timeline');
        const bar = document.getElementById('timeline-bar');
        if (!wrap || !bar) {
            return;
        }
        wrap.hidden = inspection.timeline.length === 0;
        bar.replaceChildren();
        if (inspection.timeline.length === 0) {
            return;
        }
        for (const segment of inspection.timeline) {
            const piece = document.createElement('div');
            piece.className = segment.active ? 'timeline-segment active' : 'timeline-segment';
            piece.style.width = `${Math.max(0.4, (segment.end - segment.start) * 100)}%`;
            piece.style.background = cssColor(TIMELINE_COLORS[segment.activity]);
            bar.append(piece);
        }
        const cursor = document.createElement('div');
        cursor.id = 'timeline-cursor';
        cursor.style.left = `${Math.min(100, Math.max(0, inspection.cursor * 100))}%`;
        bar.append(cursor);
    }

    private paintToggle(action: string, active: boolean): void {
        this.button(action)?.classList.toggle('active', active);
    }

    private button(action: string): HTMLButtonElement | null {
        return this.root.querySelector(`[data-action="${action}"]`);
    }
}

function setText(id: string, text: string): void {
    const node = document.getElementById(id);
    if (node) {
        node.textContent = text;
    }
}

function cssColor(value: number): string {
    return `#${value.toString(16).padStart(6, '0')}`;
}

/** True when keyboard focus is on a HUD control, so game shortcuts should wait. */
export function isHudKeyboardTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) {
        return false;
    }
    const control = target.closest('button, input, textarea, select');
    const app = document.getElementById('app');
    return control !== null && app !== null && app.contains(control);
}

export function hudHasKeyboardFocus(): boolean {
    return isHudKeyboardTarget(document.activeElement);
}
