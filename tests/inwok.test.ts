/**
 * Tests for the Inwok fork features: Notion-style lanes (Uncategorized first,
 * add/remove groups), inline "+ Новая задача", list mode, whole-column colors,
 * and card order surviving a reload.
 */
import assert from 'node:assert';
import { describe, test, beforeEach } from 'node:test';
import type { BasesEntry, BasesPropertyId } from 'obsidian';
import {
	CSS_CLASSES,
	DATA_ATTRIBUTES,
	LIST_COLUMN_VALUE,
	SWIMLANE_KEY_SEPARATOR,
	UI_TEXT,
	UNCATEGORIZED_LABEL,
} from '../src/constants.ts';
import { KanbanView } from '../src/kanbanView.ts';
import {
	createDivWithMethods,
	createMockApp,
	createMockBasesEntry,
	createMockQueryController,
	createMockTFile,
	setupKanbanViewWithApp,
	setupTestEnvironment,
	triggerDataUpdate,
} from './helpers.ts';

setupTestEnvironment();
const temporaryName = '00000000-0000-4000-8000-000000000001';
beforeEach((t) => {
	if ('mock' in t) t.mock.method(crypto, 'randomUUID', () => temporaryName);
});

const STATUS = 'note.status' as BasesPropertyId;
const CATEGORY = 'note.category' as BasesPropertyId;
const FOLDER = { path: 'Tasks', name: 'Tasks' };

function entries(): BasesEntry[] {
	return [
		createMockBasesEntry(createMockTFile('Tasks/A.md', undefined, FOLDER), { [STATUS]: 'Todo', [CATEGORY]: 'Audit' }),
		createMockBasesEntry(createMockTFile('Tasks/B.md', undefined, FOLDER), { [STATUS]: 'Todo', [CATEGORY]: 'Audit' }),
		createMockBasesEntry(createMockTFile('Tasks/C.md', undefined, FOLDER), {
			[STATUS]: 'Doing',
			[CATEGORY]: 'Liquidation',
		}),
		createMockBasesEntry(createMockTFile('Tasks/D.md', undefined, FOLDER), { [STATUS]: 'Todo' }),
	];
}

function makeView(opts: { swimlane?: boolean; group?: boolean; controller?: any } = {}): {
	view: KanbanView;
	controller: any;
} {
	const { swimlane = true, group = true } = opts;
	const controller: any = opts.controller ?? createMockQueryController(entries(), [STATUS, CATEGORY]);
	const app = createMockApp();
	controller.app = app;
	controller.config.getAsPropertyId = (key: string) => {
		if (key === 'groupByProperty') return group ? STATUS : null;
		if (key === 'swimlaneByProperty') return swimlane ? CATEGORY : null;
		return null;
	};
	const view = new KanbanView(controller, createDivWithMethods());
	setupKanbanViewWithApp(view, app);
	triggerDataUpdate(view);
	return { view, controller };
}

const laneValues = (view: KanbanView) =>
	Array.from(view.containerEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.SWIMLANE}`)).map((l) =>
		l.getAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE),
	);

function cell(view: KanbanView, lane: string | null, column: string): HTMLElement {
	const root: ParentNode =
		lane === null
			? view.containerEl
			: (view.containerEl.querySelector(`[${DATA_ATTRIBUTES.SWIMLANE_VALUE}="${lane}"]`) as HTMLElement);
	const col = Array.from(root.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.COLUMN}`)).find(
		(c) => c.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE) === column,
	);
	assert.ok(col, `column ${column} in lane ${lane}`);
	return col;
}

const cardPaths = (body: HTMLElement) =>
	Array.from(body.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD}`)).map((c) =>
		c.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH),
	);

describe('Notion-style swimlanes', () => {
	test('lane without a value is placed first by default and gets a readable label', () => {
		const { view } = makeView();
		assert.deepStrictEqual(laneValues(view), [UNCATEGORIZED_LABEL, 'Audit', 'Liquidation']);
		const title = view.containerEl.querySelector(`.${CSS_CLASSES.SWIMLANE_TITLE}`);
		assert.strictEqual(title?.textContent, UI_TEXT.emptyValueLabel(CATEGORY));
	});

	test('lane header puts the collapse chevron first and the whole header is the drag grip', () => {
		const { view } = makeView();
		const header = view.containerEl.querySelector<HTMLElement>(`.${CSS_CLASSES.SWIMLANE_HEADER}`);
		assert.ok(header?.firstElementChild?.classList.contains(CSS_CLASSES.SWIMLANE_TOGGLE));
		const opts = (view as any).swimlaneSortable.options;
		assert.strictEqual(opts.handle, `.${CSS_CLASSES.SWIMLANE_HEADER}`);
	});

	test('"+ Добавить группу" adds a persisted empty lane before the button', () => {
		const { view, controller } = makeView();
		const board = view.containerEl.querySelector<HTMLElement>(`.${CSS_CLASSES.BOARD}`);
		assert.ok(board?.lastElementChild?.classList.contains(CSS_CLASSES.ADD_LANE_BTN), 'button is last');

		(view as any).addLane('Процесс аудита');
		assert.ok(laneValues(view).includes('Процесс аудита'));
		assert.ok(board?.lastElementChild?.classList.contains(CSS_CLASSES.ADD_LANE_BTN), 'button stays last');
		const saved = controller.config.get('swimlaneOrders') as Record<string, string[]>;
		assert.ok(saved[`${STATUS}${SWIMLANE_KEY_SEPARATOR}${CATEGORY}`].includes('Процесс аудита'));

		// Survives a reload
		const { view: reloaded } = makeView({ controller });
		assert.ok(laneValues(reloaded).includes('Процесс аудита'));
	});
});

describe('Card order persistence (restart)', () => {
	test('manual order inside a lane cell survives a new view instance', async () => {
		const { view, controller } = makeView();
		const body = cell(view, 'Audit', 'Todo').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		assert.ok(body);
		const cards = Array.from(body.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD}`));
		body.insertBefore(cards[1], cards[0]);
		await (view as any).handleCardDrop({ item: cards[1], from: body, to: body, oldIndex: 1, newIndex: 0 });

		const { view: reloaded } = makeView({ controller });
		const reloadedBody = cell(reloaded, 'Audit', 'Todo').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		assert.ok(reloadedBody);
		assert.deepStrictEqual(cardPaths(reloadedBody), ['Tasks/B.md', 'Tasks/A.md']);
	});
});

describe('Inline "+ Новая задача"', () => {
	test('every cell has the button; submitting creates a note with column and lane values in the tasks folder', async () => {
		const { view } = makeView();
		const col = cell(view, 'Liquidation', 'Doing');
		const btn = col.querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_NEW_TASK}`);
		assert.ok(btn, 'button present');
		btn.click();
		const input = btn.querySelector<HTMLInputElement>(`.${CSS_CLASSES.COLUMN_NEW_TASK_INPUT}`);
		assert.ok(input, 'inline input shown');
		input.value = 'Письмо Мозговцу';
		input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }));
		await new Promise((r) => setTimeout(r, 0));

		assert.deepStrictEqual((view as any).createFileForViewCalls, [
			{ baseFileName: temporaryName, frontmatter: { status: 'Doing', category: 'Liquidation' } },
		]);
	});

	test('Escape cancels without creating anything', () => {
		const { view } = makeView();
		const btn = cell(view, 'Audit', 'Todo').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_NEW_TASK}`);
		btn?.click();
		const input = btn?.querySelector<HTMLInputElement>('input');
		assert.ok(input);
		input.value = 'x';
		input.focus();
		input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
		input.dispatchEvent(new window.FocusEvent('blur'));
		assert.strictEqual(btn?.querySelector('input'), null);
		assert.deepStrictEqual((view as any).createFileForViewCalls, []);
	});
});

describe('List mode', () => {
	test('toggle renders a single column with every card, and manual order persists', async () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('listMode', true);
		const { view } = makeView({ controller, swimlane: false });

		const columns = view.containerEl.querySelectorAll(`.${CSS_CLASSES.COLUMN}`);
		assert.strictEqual(columns.length, 1);
		const body = columns[0].querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		assert.ok(body);
		assert.strictEqual(cardPaths(body).length, 4);

		const cards = Array.from(body.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD}`));
		body.insertBefore(cards[3], cards[0]);
		await (view as any).handleCardDrop({ item: cards[3], from: body, to: body, oldIndex: 3, newIndex: 0 });

		const saved = controller.config.get('cardOrders') as Record<string, Record<string, string[]>>;
		assert.strictEqual(saved[LIST_COLUMN_VALUE][LIST_COLUMN_VALUE][0], 'Tasks/D.md');

		const { view: reloaded } = makeView({ controller, swimlane: false });
		const reloadedBody = reloaded.containerEl.querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		assert.ok(reloadedBody);
		assert.strictEqual(cardPaths(reloadedBody)[0], 'Tasks/D.md');
	});

	test('without a group-by property the board falls back to list mode instead of one column per note', () => {
		const { view } = makeView({ group: false, swimlane: false });
		assert.strictEqual(view.containerEl.querySelectorAll(`.${CSS_CLASSES.COLUMN}`).length, 1);
	});

	test('new task in list mode without property filters sets no column property', async () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('listMode', true);
		const { view } = makeView({ controller, swimlane: false });
		await (view as any).createNewTask('Сегодня', LIST_COLUMN_VALUE, null);
		assert.deepStrictEqual((view as any).createFileForViewCalls, [{ baseFileName: temporaryName, frontmatter: {} }]);
	});

	test('new task in list mode reads matching properties from the active Base file', async () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('listMode', true);
		controller.config.name = 'Делаю сегодня (список)';
		const { view } = makeView({ controller, swimlane: false });
		(view as any).app.workspace.getActiveFile = () => createMockTFile('Main.base');
		(view as any).app.vault.read = async () =>
			JSON.stringify({
				filters: { and: ['file.inFolder("Tasks")'] },
				views: [
					{
						type: 'kanban-view',
						name: 'Делаю сегодня (список)',
						filters: {
							and: [
								'note["Состояние"] .contains("Делаю сегодня") || list(note["День недели"]).contains(today().format("dd").lower())',
								'file.inFolder("Tasks")',
							],
						},
					},
				],
			});
		await (view as any).createNewTask('Сегодня', LIST_COLUMN_VALUE, null);
		assert.deepStrictEqual((view as any).createFileForViewCalls, [
			{ baseFileName: temporaryName, frontmatter: { Состояние: 'Делаю сегодня' } },
		]);
	});

	test('list mode with swimlanes: dropping into another lane writes only the lane property', async () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('listMode', true);
		const { view } = makeView({ controller });
		const written: Record<string, unknown>[] = [];
		(view as any).app.fileManager.processFrontMatter = async (_f: unknown, fn: (fm: any) => void) => {
			const fm: Record<string, unknown> = { status: 'Todo', category: 'Audit' };
			fn(fm);
			written.push(fm);
		};
		const from = cell(view, 'Audit', LIST_COLUMN_VALUE).querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		const to = cell(view, 'Liquidation', LIST_COLUMN_VALUE).querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		assert.ok(from && to);
		const card = from.querySelector<HTMLElement>(`.${CSS_CLASSES.CARD}`);
		assert.ok(card);
		to.appendChild(card);
		await (view as any).handleCardDrop({ item: card, from, to, oldIndex: 0, newIndex: 1 });
		assert.deepStrictEqual(written, [{ status: 'Todo', category: 'Liquidation' }]);
	});
});

describe('Column colors', () => {
	test('a colored column is marked so the whole column (not just the header) can be tinted', () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('columnColors', { [STATUS]: { Todo: 'yellow' } });
		const { view } = makeView({ controller, swimlane: false });
		const todo = cell(view, null, 'Todo');
		assert.ok(todo.classList.contains(CSS_CLASSES.COLUMN_COLORED));
		assert.ok(!cell(view, null, 'Doing').classList.contains(CSS_CLASSES.COLUMN_COLORED));
	});
});

describe('Hidden cards per column', () => {
	test('"Скрывать карточки в колонках" hides cards but keeps the column, its count and the drop target', () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('hiddenCardColumns', ['  todo ']);
		const { view } = makeView({ controller, swimlane: false });
		const todo = cell(view, null, 'Todo');
		assert.ok(todo.classList.contains(CSS_CLASSES.COLUMN_CARDS_HIDDEN));
		assert.strictEqual(todo.querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 0, 'no cards rendered');
		assert.strictEqual(todo.querySelector(`.${CSS_CLASSES.COLUMN_COUNT}`)?.textContent, '3', 'real count kept');
		assert.ok(todo.querySelector(`.${CSS_CLASSES.COLUMN_BODY}[${DATA_ATTRIBUTES.SORTABLE_CONTAINER}]`), 'drop target');
		assert.strictEqual(cell(view, null, 'Doing').querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 1);
	});

	test('header eye button toggles the option and re-renders', () => {
		const { view, controller } = makeView({ swimlane: false });
		const btn = cell(view, null, 'Doing').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_HIDE_BTN}`);
		assert.ok(btn);
		btn.click();
		assert.deepStrictEqual(controller.config.get('hiddenCardColumns'), ['Doing']);
		assert.strictEqual(cell(view, null, 'Doing').querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 0);

		cell(view, null, 'Doing').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_HIDE_BTN}`)?.click();
		assert.deepStrictEqual(controller.config.get('hiddenCardColumns'), []);
		assert.strictEqual(cell(view, null, 'Doing').querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 1);
	});

	test('a card dropped into a hidden column disappears after the data update', () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('hiddenCardColumns', ['Doing']);
		const { view } = makeView({ controller, swimlane: false });
		// Simulate the property write landing: C was already Doing; move A to Doing.
		controller.data.data = entries().map((e: any) =>
			e.file.path === 'Tasks/A.md' ? createMockBasesEntry(e.file, { [STATUS]: 'Doing', [CATEGORY]: 'Audit' }) : e,
		);
		triggerDataUpdate(view);
		const doing = cell(view, null, 'Doing');
		assert.strictEqual(doing.querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 0);
		assert.strictEqual(doing.querySelector(`.${CSS_CLASSES.COLUMN_COUNT}`)?.textContent, '2');
	});
});

describe('Column width', () => {
	test('slider value sets the width variable; fit toggle stretches columns', () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('columnWidth', 240);
		const { view } = makeView({ controller, swimlane: false });
		assert.strictEqual(view.containerEl.style.getPropertyValue('--obk-column-width'), '240px');
		assert.ok(!view.containerEl.classList.contains(CSS_CLASSES.VIEW_CONTAINER_FIT));

		controller.config.set('fitColumns', true);
		triggerDataUpdate(view);
		assert.ok(view.containerEl.classList.contains(CSS_CLASSES.VIEW_CONTAINER_FIT));
	});

	test('out-of-range widths are clamped and list mode defaults wider', () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('columnWidth', 5000);
		const { view } = makeView({ controller, swimlane: false });
		assert.strictEqual(view.containerEl.style.getPropertyValue('--obk-column-width'), '700px');

		const listController: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		listController.config.set('listMode', true);
		const { view: list } = makeView({ controller: listController, swimlane: false });
		assert.strictEqual(list.containerEl.style.getPropertyValue('--obk-column-width'), '560px');
	});

	test('full-height columns and hidden property labels update layout classes', () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		const { view } = makeView({ controller, swimlane: false });
		assert.ok(!view.containerEl.classList.contains(CSS_CLASSES.VIEW_CONTAINER_SHOW_ALL_CARDS));
		assert.ok(!view.containerEl.classList.contains(CSS_CLASSES.VIEW_CONTAINER_HIDE_PROPERTY_LABELS));

		controller.config.set('showAllCards', true);
		controller.config.set('hidePropertyLabels', true);
		triggerDataUpdate(view);
		assert.ok(view.containerEl.classList.contains(CSS_CLASSES.VIEW_CONTAINER_SHOW_ALL_CARDS));
		assert.ok(view.containerEl.classList.contains(CSS_CLASSES.VIEW_CONTAINER_HIDE_PROPERTY_LABELS));

		controller.config.set('showAllCards', false);
		controller.config.set('hidePropertyLabels', false);
		triggerDataUpdate(view);
		assert.ok(!view.containerEl.classList.contains(CSS_CLASSES.VIEW_CONTAINER_SHOW_ALL_CARDS));
		assert.ok(!view.containerEl.classList.contains(CSS_CLASSES.VIEW_CONTAINER_HIDE_PROPERTY_LABELS));
	});

	test('options are grouped under "Колонки"', () => {
		const group = KanbanView.getViewOptions().find((o: any) => o.type === 'group') as any;
		assert.ok(group);
		assert.deepStrictEqual(
			group.items.map((i: any) => i.key),
			['fitColumns', 'columnWidth', 'showAllCards', 'hidePropertyLabels', 'hiddenCardColumns'],
		);
		assert.strictEqual(group.items[1].shouldHide({ get: (k: string) => k === 'fitColumns' }), true);
	});
});

describe('Card hover actions (✎ / ⋯)', () => {
	function setup() {
		const { view, controller } = makeView({ swimlane: false });
		const app = (view as any).app;
		const calls: Record<string, unknown[][]> = { rename: [], copy: [], del: [] };
		app.fileManager.renameFile = async (file: any, newPath: string) => {
			calls.rename.push([file.path, newPath]);
		};
		app.fileManager.promptForDeletion = async (file: any) => {
			calls.del.push([file.path]);
		};
		app.vault.copy = async (_file: any, path: string) => {
			calls.copy.push([path]);
			return { path };
		};
		return { view, controller, app, calls };
	}

	const cardEl = (view: KanbanView, path: string) =>
		view.containerEl.querySelector<HTMLElement>(`[${DATA_ATTRIBUTES.ENTRY_PATH}="${path}"]`) as HTMLElement;

	test('every card has rename and menu buttons; clicking them does not open the note', () => {
		const { view, app } = setup();
		const card = cardEl(view, 'Tasks/A.md');
		const buttons = card.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD_ACTIONS} .${CSS_CLASSES.CARD_ACTION_BTN}`);
		assert.strictEqual(buttons.length, 2);
		buttons[1].click();
		assert.strictEqual(app.workspace.openLinkText.calls.length, 0, 'note not opened');
		assert.ok((view as any).swimlaneColumnSortables !== undefined);
	});

	test('pencil renames in place and the card keeps its manual slot', async () => {
		const { view, controller, calls } = setup();
		const body = cell(view, null, 'Todo').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		assert.ok(body);
		const cards = Array.from(body.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD}`));
		body.insertBefore(cards[1], cards[0]);
		await (view as any).handleCardDrop({ item: cards[1], from: body, to: body, oldIndex: 1, newIndex: 0 });

		const card = cardEl(view, 'Tasks/A.md');
		card.querySelector<HTMLElement>(`.${CSS_CLASSES.CARD_ACTION_BTN}`)?.click();
		const input = card.querySelector<HTMLInputElement>(`.${CSS_CLASSES.CARD_RENAME_INPUT}`);
		assert.ok(input, 'inline rename input');
		assert.strictEqual(input.value, 'A');
		input.value = 'Письмо: Мозговцу';
		input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }));
		await new Promise((r) => setTimeout(r, 0));

		assert.deepStrictEqual(calls.rename, [['Tasks/A.md', 'Tasks/Письмо- Мозговцу.md']]);
		const saved = controller.config.get('cardOrders') as Record<string, Record<string, string[]>>;
		assert.deepStrictEqual(saved[STATUS].Todo.slice(0, 2), ['Tasks/B.md', 'Tasks/Письмо- Мозговцу.md']);
	});

	test('menu offers open / rename / duplicate / move / delete; duplicate lands under the original', async () => {
		const { view, controller, calls } = setup();
		const { Menu } = await import('obsidian');
		cardEl(view, 'Tasks/A.md').querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD_ACTION_BTN}`)[1].click();
		const menu = (Menu as any).lastShown;
		const titles = menu.items.map((i: any) => i.title);
		assert.deepStrictEqual(titles, [
			'Открыть в новой вкладке',
			'Открыть справа',
			'Переименовать',
			'Дублировать',
			'Переместить в…',
			'Удалить',
		]);
		assert.ok(menu.items[5].warning, 'delete is marked as dangerous');

		// Give the column a saved order first so the duplicate has a slot to land in.
		const body = cell(view, null, 'Todo').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		assert.ok(body);
		await (view as any).handleCardDrop({ item: body.firstElementChild, from: body, to: body, oldIndex: 0, newIndex: 0 });

		await menu.items[3].handler();
		assert.deepStrictEqual(calls.copy, [['Tasks/A 1.md']]);
		const saved = controller.config.get('cardOrders') as Record<string, Record<string, string[]>>;
		const order = saved[STATUS].Todo;
		assert.strictEqual(order[order.indexOf('Tasks/A.md') + 1], 'Tasks/A 1.md');

		await menu.items[5].handler();
		assert.deepStrictEqual(calls.del, [['Tasks/A.md']]);
	});
});

describe('Custom column colors', () => {
	test('color specs parse, clamp and round-trip', async () => {
		const { parseColorSpec, formatColorSpec, tintMix } = await import('../src/components/colorPicker.ts');
		assert.deepStrictEqual(parseColorSpec('yellow'), { base: 'yellow', strength: 50 });
		assert.deepStrictEqual(parseColorSpec('#3FA7D6/30'), { base: '#3fa7d6', strength: 30 });
		assert.deepStrictEqual(parseColorSpec('#3fa7d6/250'), { base: '#3fa7d6', strength: 100 });
		assert.strictEqual(parseColorSpec('nonsense'), null);
		assert.strictEqual(formatColorSpec({ base: 'red', strength: 50 }), 'red');
		assert.strictEqual(formatColorSpec({ base: '#112233', strength: 80 }), '#112233/80');
		assert.deepStrictEqual(tintMix(50), { column: 9, card: 18, badge: 45 });
		assert.deepStrictEqual(tintMix(0), { column: 0, card: 0, badge: 0 });
	});

	test('a saved custom color with strength tints the column via inline mix variables', () => {
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		controller.config.set('columnColors', { [STATUS]: { Todo: '#3fa7d6/80' } });
		const { view } = makeView({ controller, swimlane: false });
		const todo = cell(view, null, 'Todo');
		assert.ok(todo.classList.contains(CSS_CLASSES.COLUMN_COLORED));
		assert.strictEqual(todo.style.getPropertyValue('--obk-column-accent-color'), '#3fa7d6');
		assert.strictEqual(todo.style.getPropertyValue('--obk-mix-card'), '28.8%');
	});

	test('"Применить и сохранить" commits the custom color and remembers it in the palette', async () => {
		const { createMemoryPaletteStore } = await import('../src/kanbanView.ts');
		const palette = createMemoryPaletteStore();
		const controller: any = createMockQueryController(entries(), [STATUS, CATEGORY]);
		const app = createMockApp();
		controller.app = app;
		controller.config.getAsPropertyId = (key: string) => (key === 'groupByProperty' ? STATUS : null);
		const view = new KanbanView(controller, createDivWithMethods(), null, palette);
		setupKanbanViewWithApp(view, app);
		document.body.appendChild(view.containerEl);
		triggerDataUpdate(view);

		cell(view, null, 'Todo').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_COLOR_BTN}`)?.click();
		const pop = document.querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_COLOR_POPOVER}`);
		assert.ok(pop, 'popover opened');
		const hex = pop.querySelector<HTMLInputElement>('.obk-color-hex');
		const strength = pop.querySelector<HTMLInputElement>('.obk-color-strength');
		assert.ok(hex && strength);
		hex.value = '#aa33cc';
		strength.value = '70';
		pop.querySelector<HTMLElement>('.obk-color-save')?.click();
		await new Promise((r) => setTimeout(r, 0));

		const saved = controller.config.get('columnColors') as Record<string, Record<string, string>>;
		assert.strictEqual(saved[STATUS].Todo, '#aa33cc/70');
		assert.deepStrictEqual(palette.get(), ['#aa33cc/70']);
		assert.strictEqual(document.querySelector(`.${CSS_CLASSES.COLUMN_COLOR_POPOVER}`), null, 'closed');

		// Next time, the saved color is offered under "Мои цвета" and applies in one click.
		cell(view, null, 'Doing').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_COLOR_BTN}`)?.click();
		const mine = document.querySelector<HTMLElement>('.obk-color-swatch--custom');
		assert.ok(mine, 'custom swatch listed');
		mine.click();
		const saved2 = controller.config.get('columnColors') as Record<string, Record<string, string>>;
		assert.strictEqual(saved2[STATUS].Doing, '#aa33cc/70');
		view.containerEl.remove();
	});

	test('plugin keeps "Мои цвета" in data.json without disturbing legacy data', async () => {
		const { default: Plugin } = await import('../src/main.ts');
		const plugin: any = new Plugin({} as any, {} as any);
		let saved: any = null;
		plugin.saveData = async (d: unknown) => {
			saved = d;
		};
		const store = plugin.createPaletteStore({
			columnOrders: { 'note.status': ['a'] },
			palette: { customColors: ['red/80'] },
		});
		assert.deepStrictEqual(store.get(), ['red/80']);
		await store.set(['#112233', 'red/80']);
		assert.deepStrictEqual(saved, {
			columnOrders: { 'note.status': ['a'] },
			palette: { customColors: ['#112233', 'red/80'] },
		});
	});
});

describe('drag updates only writable, changed properties', () => {
	async function drop(view: KanbanView, source: HTMLElement, destination: HTMLElement) {
		const from = source.querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`)!;
		const to = destination.querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`)!;
		const item = from.querySelector<HTMLElement>(`.${CSS_CLASSES.CARD}`)!;
		to.appendChild(item);
		await (view as any).handleCardDrop({ from, to, item });
	}

	test('moving across lanes leaves the numeric column intact and writes the destination boolean', async () => {
		const entries = [
			[2, true],
			[2, false],
		].map(([status, category], i) =>
			createMockBasesEntry(createMockTFile(i + '.md'), { [STATUS]: status, [CATEGORY]: category }),
		);
		const { view, controller } = makeView({ controller: createMockQueryController(entries, [STATUS, CATEGORY]) });
		const fm = { status: 2, category: true };
		controller.app.fileManager.processFrontMatter = async (_: unknown, update: (fm: object) => void) => update(fm);
		await drop(view, cell(view, 'true', '2'), cell(view, 'false', '2'));
		assert.deepEqual(fm, { status: 2, category: false });
	});

	test('crossing a formula axis restores the card without writing metadata or order', async () => {
		const axis = 'formula.status';
		const entries = ['A', 'B'].map((v) => createMockBasesEntry(createMockTFile(v + '.md'), { [axis]: v }));
		const { view, controller } = makeView({ controller: createMockQueryController(entries, [axis]) });
		controller.config.getAsPropertyId = (key: string) => (key === 'groupByProperty' ? axis : null);
		triggerDataUpdate(view);
		const before = JSON.stringify(controller.config.get('cardOrders'));
		await drop(view, cell(view, null, 'A'), cell(view, null, 'B'));
		assert.equal(controller.app.fileManager.processFrontMatter.calls.length, 0);
		assert.equal(JSON.stringify(controller.config.get('cardOrders')), before);
		assert.equal(cell(view, null, 'A').querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 1);
	});

	test('dropping into a hidden column appends after saved and implicitly ordered cards', async () => {
		const { view, controller } = makeView({ swimlane: false });
		(view as any).toggleHiddenCards('Todo');
		triggerDataUpdate(view);
		(view as any)._prefs.cardOrders.Todo = ['Tasks/B.md', 'Tasks/A.md'];
		await drop(view, cell(view, null, 'Doing'), cell(view, null, 'Todo'));
		assert.deepEqual(controller.config.get('cardOrders')[STATUS].Todo, [
			'Tasks/B.md',
			'Tasks/A.md',
			'Tasks/D.md',
			'Tasks/C.md',
		]);
	});
});
