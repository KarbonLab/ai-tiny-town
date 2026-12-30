import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomHud, isHudKeyboardTarget, type HudHandlers } from '../../src/game/hud/DomHud';
import type { PersistenceView } from '../../src/game/persistence/PersistenceControls';
import { DEFAULT_EMOTIONAL_STATE, moodLabel, type EmotionalState } from '../../src/shared/emotions';
import { INITIAL_CHARACTERS } from '../../src/simulation/characters';
import { World } from '../../src/simulation/World';

const idle: PersistenceView = {
    summary: 'Saved Day 1 08:00:15 · Tick 1',
    message: '',
    tone: 'status',
    busy: false,
    canSave: true,
    canLoad: true,
    canDelete: true
};

function hudFixture() {
    class ElementDouble {
        readonly dataset: Record<string, string> = {};
        textContent = '';
        hidden = false;
        value = '';

        constructor(readonly id = '') {}
    }

    const body = new ElementDouble();
    const summary = new ElementDouble();
    const feedback = new ElementDouble();
    let activeElement = body;
    class ButtonDouble extends ElementDouble {
        private unavailable = false;
        readonly classList = { toggle: vi.fn() };

        constructor(action: string) {
            super();
            this.dataset.action = action;
        }

        closest() { return this; }
        focus() { activeElement = this; }
        blur() { activeElement = body; }
        get disabled() { return this.unavailable; }
        set disabled(value: boolean) {
            this.unavailable = value;
            if (value && activeElement === this) this.blur();
        }
    }

    const save = new ButtonDouble('save-village');
    const load = new ButtonDouble('load-village');
    const remove = new ButtonDouble('delete-save');
    const apply = new ButtonDouble('apply-emotion');
    const reset = new ButtonDouble('reset-emotion');
    const buttons = [save, load, remove, apply, reset];
    const listeners = new Map<string, (event: { target: ElementDouble }) => void>();
    const root = {
        addEventListener: (name: string, listener: (event: { target: ElementDouble }) => void) => listeners.set(name, listener),
        removeEventListener: (name: string) => listeners.delete(name),
        contains: (node: ButtonDouble) => buttons.includes(node),
        querySelector: (selector: string) => buttons.find(({ dataset }) => selector === `[data-action="${dataset.action}"]`) ?? null
    };
    vi.stubGlobal('Element', ElementDouble);
    vi.stubGlobal('HTMLElement', ElementDouble);
    vi.stubGlobal('HTMLButtonElement', ButtonDouble);
    class SelectDouble extends ElementDouble {
        readonly options = ['neutral', 'happy', 'angry'];
    }
    class InputDouble extends ElementDouble {}
    vi.stubGlobal('HTMLSelectElement', SelectDouble);
    vi.stubGlobal('HTMLInputElement', InputDouble);
    const mood = new SelectDouble('emotion-mood');
    const opinion = new InputDouble('emotion-opinion');
    const indicator = new ElementDouble('emotion-unapplied');
    const nodes: Record<string, unknown> = {
        app: root, 'save-summary': summary, 'save-feedback': feedback,
        'inspector-empty': new ElementDouble(), 'inspector-details': new ElementDouble(),
        'emotion-mood': mood, 'emotion-opinion': opinion, 'emotion-unapplied': indicator
    };
    vi.stubGlobal('document', {
        body,
        get activeElement() { return activeElement; },
        getElementById: (id: string) => nodes[id] ?? null
    });
    const handlers = {
        saveVillage: vi.fn(), loadVillage: vi.fn(), deleteSave: vi.fn(),
        applyEmotionalState: vi.fn((_residentId: string, _emotion: EmotionalState) => true),
        resetEmotionalState: vi.fn((_residentId: string) => true)
    };
    return {
        hud: new DomHud(handlers as unknown as HudHandlers),
        handlers, save, load, remove, summary, feedback, body,
        apply, reset, mood, opinion, indicator,
        click: (button: ButtonDouble) => listeners.get('click')?.({ target: button }),
        edit: (field: ElementDouble, value: string) => {
            field.value = value;
            listeners.get('input')?.({ target: field });
        },
        focus: () => activeElement
    };
}

afterEach(() => vi.unstubAllGlobals());

describe('persistence HUD with a DOM double', () => {
    it('routes all three actions, blocks busy clicks, and restores keyboard focus', () => {
        const { hud, handlers, click, save, load, remove, focus, body, summary, feedback } = hudFixture();
        hud.setPersistence(idle);
        save.focus();
        expect(isHudKeyboardTarget(save as unknown as EventTarget)).toBe(true);
        click(save);
        click(load);
        click(remove);
        expect(handlers.saveVillage).toHaveBeenCalledOnce();
        expect(handlers.loadVillage).toHaveBeenCalledOnce();
        expect(handlers.deleteSave).toHaveBeenCalledOnce();
        expect(focus()).toBe(save);
        expect(summary.textContent).toBe(idle.summary);

        hud.setPersistence({ ...idle, busy: true, canSave: false, canLoad: false, canDelete: false, message: 'Saving village…' });
        expect([save.disabled, load.disabled, remove.disabled]).toEqual([true, true, true]);
        expect(focus()).toBe(body);
        click(save);
        click(load);
        click(remove);
        expect(handlers.saveVillage).toHaveBeenCalledOnce();
        expect(handlers.loadVillage).toHaveBeenCalledOnce();
        expect(handlers.deleteSave).toHaveBeenCalledOnce();
        expect(feedback.textContent).toBe('Saving village…');
        hud.setPersistence({ ...idle, message: 'Village saved.' });
        expect(focus()).toBe(save);
        expect(feedback.textContent).toBe('Village saved.');
    });

    it('moves focus to Save when Delete leaves no checkpoint and paints storage errors as text', () => {
        const { hud, save, remove, focus, feedback } = hudFixture();
        hud.setPersistence(idle);
        remove.focus();
        hud.setPersistence({ ...idle, busy: true, canSave: false, canLoad: false, canDelete: false });
        hud.setPersistence({ ...idle, canLoad: false, canDelete: false, message: '<quota>', tone: 'error' });
        expect(focus()).toBe(save);
        expect(remove.disabled).toBe(true);
        expect(feedback.textContent).toBe('<quota>');
        expect(feedback.dataset.tone).toBe('error');
    });
});

function inspect(hud: DomHud, residentId: string, state: EmotionalState = DEFAULT_EMOTIONAL_STATE): void {
    hud.setInspector({
        inspection: {
            residentId, name: residentId, occupation: 'Resident', fields: [], lines: [], timeline: [],
            cursor: 0, personality: null, emotionalState: { ...state, moodLabel: moodLabel(state.mood) }
        },
        destinationLabel: 'To: —',
        commandsEnabled: true
    });
}

describe('emotional inspector HUD with a DOM double', () => {
    it('marks edits immediately, clears reverted edits, and keeps incomplete Apply attempts visible', () => {
        const { hud, handlers, apply, click, edit, mood, opinion, indicator } = hudFixture();
        inspect(hud, 'blacksmith');
        edit(opinion, 'A good day at the forge.');
        expect(indicator.textContent).toBe('Unapplied changes');
        expect(apply.classList.toggle).toHaveBeenLastCalledWith('has-unapplied-changes', true);
        expect(handlers.applyEmotionalState).not.toHaveBeenCalled();

        edit(opinion, '');
        expect(indicator.textContent).toBe('');
        expect(apply.classList.toggle).toHaveBeenLastCalledWith('has-unapplied-changes', false);
        edit(mood, 'happy');
        edit(opinion, 'A good day at the forge.');
        handlers.applyEmotionalState.mockReturnValueOnce(false);
        click(apply);
        expect(indicator.textContent).toBe('Unapplied changes');
        click(apply);
        expect(handlers.applyEmotionalState).toHaveBeenLastCalledWith('blacksmith', {
            mood: 'happy', intensity: 0, opinion: 'A good day at the forge.'
        });
        expect(indicator.textContent).toBe('');
        expect(apply.classList.toggle).toHaveBeenLastCalledWith('has-unapplied-changes', false);
    });

    it('clears pending changes on resident switch, emotional reset, and village replacement', () => {
        const { hud, handlers, apply, reset, click, edit, opinion, indicator } = hudFixture();
        inspect(hud, 'blacksmith');
        edit(opinion, 'Unfinished Arthur edit.');
        inspect(hud, 'farmer');
        expect(indicator.textContent).toBe('');
        expect(opinion.value).toBe('');

        edit(opinion, 'Unfinished Oliver edit.');
        click(reset);
        expect(handlers.resetEmotionalState).toHaveBeenCalledWith('farmer');
        expect(indicator.textContent).toBe('');

        edit(opinion, 'Discard this on Load.');
        hud.resetEmotionalEditor();
        expect(indicator.textContent).toBe('');
        inspect(hud, 'blacksmith', { mood: 'happy', intensity: 60, opinion: 'Restored opinion.' });
        expect(opinion.value).toBe('Restored opinion.');
        expect(apply.classList.toggle).toHaveBeenLastCalledWith('has-unapplied-changes', false);
        expect(handlers.applyEmotionalState).not.toHaveBeenCalled();
    });

    it('captures only authoritative emotions when Save is used before and after Apply', () => {
        const world = new World({
            characters: INITIAL_CHARACTERS.filter(({ id }) => id === 'blacksmith'),
            markers: [{ locationId: 'spawn_blacksmith', x: 8, y: 8, category: 'spawn' }],
            walk: { width: 1, height: 1, tileWidth: 16, tileHeight: 16, blocked: [false] }
        });
        const { hud, handlers, apply, save, click, edit, mood, opinion } = hudFixture();
        const captured: EmotionalState[] = [];
        handlers.applyEmotionalState.mockImplementation((id, change) => world.setEmotionalState(id, change).ok);
        handlers.saveVillage.mockImplementation(() => {
            captured.push(world.exportCheckpoint('test-run').world.emotions[0].state);
        });
        hud.setPersistence(idle);
        inspect(hud, 'blacksmith', world.emotionalState('blacksmith'));
        edit(mood, 'happy');
        edit(opinion, 'The forge is ready.');
        click(save);
        click(apply);
        click(save);
        expect(captured).toEqual([
            DEFAULT_EMOTIONAL_STATE,
            { mood: 'happy', intensity: 0, opinion: 'The forge is ready.' }
        ]);
    });
});
