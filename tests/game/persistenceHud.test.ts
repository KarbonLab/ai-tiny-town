import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectMemories, inspectRelationships, type ResidentMemoryView, type ResidentRelationshipView } from '../../src/game/characters/residentInspector';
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

        children: ElementDouble[] = [];
        readonly replaceChildren = vi.fn((...children: ElementDouble[]) => { this.children = children; });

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
    class InputDouble extends ElementDouble {
        focus() { activeElement = this; }
    }
    vi.stubGlobal('HTMLSelectElement', SelectDouble);
    vi.stubGlobal('HTMLInputElement', InputDouble);
    const mood = new SelectDouble('emotion-mood');
    const opinion = new InputDouble('emotion-opinion');
    const indicator = new ElementDouble('emotion-unapplied');
    const relationshipRows = new ElementDouble();
    const memoryRows = new ElementDouble();
    const memoryEmpty = new ElementDouble();
    const perspective = new ElementDouble();
    const nodes: Record<string, unknown> = {
        app: root, 'save-summary': summary, 'save-feedback': feedback,
        'inspector-empty': new ElementDouble(), 'inspector-details': new ElementDouble(),
        'inspector-relationship-rows': relationshipRows,
        'inspector-relationship-perspective': perspective,
        'inspector-memory-rows': memoryRows, 'inspector-memory-empty': memoryEmpty,
        'emotion-mood': mood, 'emotion-opinion': opinion, 'emotion-unapplied': indicator
    };
    vi.stubGlobal('document', {
        body,
        get activeElement() { return activeElement; },
        getElementById: (id: string) => nodes[id] ?? null,
        createElement: (tag: string) => new ElementDouble(tag)
    });
    const handlers = {
        saveVillage: vi.fn(), loadVillage: vi.fn(), deleteSave: vi.fn(),
        applyEmotionalState: vi.fn((_residentId: string, _emotion: EmotionalState) => true),
        resetEmotionalState: vi.fn((_residentId: string) => true)
    };
    return {
        hud: new DomHud(handlers as unknown as HudHandlers),
        handlers, save, load, remove, summary, feedback, body,
        apply, reset, mood, opinion, indicator, relationshipRows, perspective, memoryRows, memoryEmpty,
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

function inspect(hud: DomHud, residentId: string, state: EmotionalState = DEFAULT_EMOTIONAL_STATE,
    relationships: readonly ResidentRelationshipView[] = [], cursor = 0, memories: readonly ResidentMemoryView[] = []): void {
    hud.setInspector({
        inspection: {
            residentId, name: residentId, occupation: 'Resident', fields: [], lines: [], timeline: [],
            cursor, personality: null, relationships, memories, emotionalState: { ...state, moodLabel: moodLabel(state.mood) }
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


describe('Memories inspector HUD', () => {
    it('renders attributed quotes as text and keeps age refreshes independent of focus and emotional edits', () => {
        const { hud, memoryRows, memoryEmpty, apply, edit, focus, indicator, opinion, relationshipRows } = hudFixture();
        const roster = [{ id: 'a', name: 'Arthur' }, { id: 'b', name: 'Oliver' }];
        const relationships = inspectRelationships('a', roster, () => 3);
        inspect(hud, 'a', undefined, relationships);
        expect(memoryEmpty.hidden).toBe(false);
        expect(memoryRows.children).toEqual([]);

        const memories: ResidentMemoryView[] = [{
            counterpartName: 'Oliver', quote: '<b>Blue & silver</b>', firstHeardAge: 'just now',
            latestHeardAge: null, tone: 'friendly', source: 'Rules'
        }];
        inspect(hud, 'a', undefined, relationships, 0, memories);
        expect(memoryEmpty.hidden).toBe(true);
        expect(memoryRows.children[0].children.map(node => [node.id, node.textContent])).toEqual([
            ['p', 'Heard from Oliver'], ['q', '<b>Blue & silver</b>'],
            ['small', 'First heard just now · Reply tone Friendly · Rules']
        ]);
        expect(memoryRows.children[0].children[1].children).toEqual([]);
        const row = memoryRows.children[0];

        opinion.focus();
        edit(opinion, 'An unfinished thought.');
        inspect(hud, 'a', undefined, relationships, 0.1, memories);
        expect(memoryRows.children[0]).toBe(row);
        inspect(hud, 'a', undefined, relationships, 0.2, [{
            ...memories[0], firstHeardAge: '2 min ago', latestHeardAge: 'just now'
        }]);
        expect(memoryRows.children[0].children[2].textContent)
            .toBe('First heard 2 min ago · Last heard just now · Reply tone Friendly · Rules');
        expect(focus()).toBe(opinion);
        expect(opinion.value).toBe('An unfinished thought.');
        expect(indicator.textContent).toBe('Unapplied changes');
        expect(apply.classList.toggle).toHaveBeenLastCalledWith('has-unapplied-changes', true);
        expect(relationshipRows.children[1].textContent).toBe('+3 · Warm');

        inspect(hud, 'b');
        expect(memoryRows.children).toEqual([]);
        expect(memoryEmpty.hidden).toBe(false);
        expect(indicator.textContent).toBe('');
        inspect(hud, 'a', undefined, relationships, 0, memories);
        hud.setInspector({ inspection: null, destinationLabel: 'To: —', commandsEnabled: false });
        expect(memoryRows.children).toEqual([]);
    });

    it('presents committed World memories through resident switches, reset, older loads and genuine migration', () => {
        const options = {
            markers: [
                { locationId: 'inn', x: 48, y: 32 },
                { locationId: 'gate', x: 200, y: 32 },
                { locationId: 'spawn_farmer', x: 48, y: 32, category: 'spawn' },
                { locationId: 'spawn_merchant', x: 52, y: 32, category: 'spawn' },
                { locationId: 'spawn_blacksmith', x: 56, y: 32, category: 'spawn' }
            ],
            walk: { width: 16, height: 6, tileWidth: 16, tileHeight: 16, blocked: Array<boolean>(96).fill(false) }
        };
        const { hud, memoryRows, memoryEmpty } = hudFixture();
        const render = (world: World, residentId: string) => {
            const snapshot = world.snapshot();
            inspect(hud, residentId, world.emotionalState(residentId), [], 0,
                inspectMemories(world.recentMemories(residentId), snapshot.characters, snapshot.tick));
            return memoryRows.children.map(row => row.children.map(node => node.textContent));
        };

        const world = new World(options);
        world.goTo('farmer', 'inn');
        world.goTo('merchant', 'inn');
        const older = world.exportCheckpoint('memory-hud-run');
        expect(render(world, 'farmer')).toEqual([]);
        world.advance(30);
        const farmer = render(world, 'farmer');
        expect(farmer).toEqual([['Heard from Clara', 'Good to see you.', 'First heard just now · Reply tone Friendly · Rules']]);
        expect(render(world, 'merchant')).toEqual([]);
        world.advance(17);
        expect(render(world, 'merchant')).toEqual([['Heard from Oliver', 'Likewise. Enjoy your day!', 'First heard just now · Reply tone Friendly · Rules']]);
        expect(render(world, 'blacksmith')).toEqual([]);
        const current = world.exportCheckpoint('memory-hud-run');

        world.setGreetingMode('external');
        expect(render(world, 'farmer')[0][1]).toBe(farmer[0][1]);
        world.reset();
        expect(render(world, 'farmer')).toEqual([]);
        expect(render(World.restoreCheckpoint(current, options).world, 'merchant')).toHaveLength(1);
        expect(render(World.restoreCheckpoint(older, options).world, 'merchant')).toEqual([]);

        const fixtures = import.meta.glob<string>('../simulation/fixtures/{m012,m013}-accepted-reply.json', {
            query: '?raw', import: 'default', eager: true
        });
        for (const fixture of Object.values(fixtures)) {
            const legacy = World.restoreCheckpoint(fixture, options).world;
            const [pending] = legacy.replyRequests();
            expect(render(legacy, pending.targetId)).toEqual([]);
            expect(memoryEmpty.hidden).toBe(false);
            legacy.advance(17);
            const heard = render(legacy, pending.targetId)[0];
            expect(heard[0]).toBe('Heard from ' + pending.context.actor.name);
            expect(heard[1]).toBe('Good to see you too.');
            expect(heard[2]).toMatch(/Reply tone (Neutral|Friendly) · Model$/);
        }
    });
});

describe('relationship inspector HUD', () => {
    it('renders only the selected resident perspective with read-only signed rows and preserves emotional edits', () => {
        const { hud, relationshipRows, perspective, opinion, edit, indicator, apply } = hudFixture();
        const roster = [
            { id: 'a', name: 'Arthur' }, { id: 'b', name: 'Oliver' },
            { id: 'c', name: 'Clara' }, { id: 'd', name: 'Fourth resident' }
        ];
        const lookup = vi.fn((id: string) => id === 'b' ? 10 : id === 'c' ? -3 : 0);
        const rows = inspectRelationships('a', roster, lookup);
        expect(lookup.mock.calls).toEqual([['b'], ['c'], ['d']]);
        inspect(hud, 'Arthur', undefined, rows);
        edit(opinion, 'A draft to keep while the village changes.');
        expect(perspective.textContent).toBe('From Arthur toward other residents');
        expect(relationshipRows.children.map(node => [node.id, node.textContent])).toEqual([
            ['dt', 'Oliver'], ['dd', '+10 · Warm'],
            ['dt', 'Clara'], ['dd', '-3 · Wary'],
            ['dt', 'Fourth resident'], ['dd', '0 · Neutral']
        ]);
        inspect(hud, 'Arthur', undefined, rows, 0.1);
        expect(relationshipRows.replaceChildren).toHaveBeenCalledOnce();
        expect(indicator.textContent).toBe('Unapplied changes');
        expect(apply.classList.toggle).toHaveBeenLastCalledWith('has-unapplied-changes', true);
        expect(opinion.value).toBe('A draft to keep while the village changes.');

        inspect(hud, 'Oliver', undefined, inspectRelationships('b', roster, () => 0));
        expect(perspective.textContent).toBe('From Oliver toward other residents');
        expect(relationshipRows.children.slice(0, 2).map(node => node.textContent)).toEqual(['Arthur', '0 · Neutral']);
        expect(indicator.textContent).toBe('');
    });

    it('presents committed scores, reset and checkpoint adoption including genuine v1 migration', () => {
        const options = {
            markers: [
                { locationId: 'inn', x: 48, y: 32 },
                { locationId: 'gate', x: 200, y: 32 },
                { locationId: 'spawn_farmer', x: 48, y: 32, category: 'spawn' },
                { locationId: 'spawn_merchant', x: 52, y: 32, category: 'spawn' },
                { locationId: 'spawn_blacksmith', x: 56, y: 32, category: 'spawn' }
            ],
            walk: { width: 16, height: 6, tileWidth: 16, tileHeight: 16, blocked: Array<boolean>(96).fill(false) }
        };
        const { hud, relationshipRows } = hudFixture();
        const render = (world: World, id: string) => {
            const roster = world.snapshot().characters;
            const resident = roster.find(character => character.id === id)!;
            inspect(hud, resident.name, world.emotionalState(id),
                inspectRelationships(id, roster, to => world.relationshipScore(id, to)));
            return relationshipRows.children.map(child => child.textContent);
        };
        const world = new World(options);
        world.goTo('farmer', 'inn');
        world.goTo('merchant', 'inn');
        const older = world.exportCheckpoint('inspector-run');
        expect(render(world, 'farmer')).toEqual(['Clara', '0 · Neutral', 'Arthur', '0 · Neutral']);
        world.advance(30);
        expect(render(world, 'farmer')).toEqual(['Clara', '+1 · Neutral', 'Arthur', '0 · Neutral']);
        expect(render(world, 'merchant')).toEqual(['Oliver', '0 · Neutral', 'Arthur', '0 · Neutral']);
        const newer = world.exportCheckpoint('inspector-run');
        world.setGreetingMode('external');
        expect(render(world, 'farmer')[1]).toBe('+1 · Neutral');
        world.reset();
        expect(render(world, 'farmer')[1]).toBe('0 · Neutral');
        expect(render(World.restoreCheckpoint(newer, options).world, 'farmer')[1]).toBe('+1 · Neutral');
        expect(render(World.restoreCheckpoint(older, options).world, 'farmer')[1]).toBe('0 · Neutral');

        const [fixture] = Object.values(import.meta.glob<string>(
            '../simulation/fixtures/m012-rules-spoken.json', { query: '?raw', import: 'default', eager: true }
        ));
        expect(render(World.restoreCheckpoint(fixture, options).world, 'farmer')[1]).toBe('0 · Neutral');

        const [pendingFixture] = Object.values(import.meta.glob<string>(
            '../simulation/fixtures/m012-pending-reply.json', { query: '?raw', import: 'default', eager: true }
        ));
        const external = World.restoreCheckpoint(pendingFixture, { ...options, greetingMode: 'external' }).world;
        const { requestId, sessionId, conversationId, encounterId, turn, actorId, targetId } = external.replyRequests()[0];
        expect(external.submitReply({ requestId, sessionId, conversationId, encounterId, turn, actorId, targetId,
            action: 'reply', text: 'Leave me be.', tone: 'unpleasant', providerId: 'fixture', model: null }).ok).toBe(true);
        expect(render(external, targetId)[1]).toBe('0 · Neutral');
        external.advance(17);
        expect(render(external, targetId)[1]).toBe('-1 · Neutral');
        expect(render(external, actorId)[1]).toBe('0 · Neutral');
    });
});
