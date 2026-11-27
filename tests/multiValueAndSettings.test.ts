import assert from 'node:assert';
import { describe, test } from 'node:test';
import { ListValue, StringValue, type BasesEntry } from 'obsidian';
import { createMemoryPaletteStore, KanbanView } from '../src/kanbanView.ts';
import KanbanBasesViewPlugin from '../src/main.ts';
import { DEFAULT_SETTINGS, type KanbanSettings } from '../src/settings.ts';
import { CSS_CLASSES, DATA_ATTRIBUTES } from '../src/constants.ts';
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

const DAY = 'note.День недели';

function createMultiValueEntry(): BasesEntry {
	const entry = createMockBasesEntry(createMockTFile('ТК.md'));
	entry.getValue = (propertyId) =>
		propertyId === DAY ? new ListValue([new StringValue('ср'), new StringValue('вт')]) : null;
	return entry;
}

function createView(settings: KanbanSettings = DEFAULT_SETTINGS, palette: string[] = []) {
	const entry = createMultiValueEntry();
	const controller: any = createMockQueryController([entry], [DAY]);
	const app = createMockApp();
	controller.app = app;
	controller.config.getAsPropertyId = (key: string) => (key === 'groupByProperty' ? DAY : null);
	const view = new KanbanView(controller, createDivWithMethods(), null, createMemoryPaletteStore(palette), settings);
	setupKanbanViewWithApp(view, app);
	return { view, controller: controller as any, entry, app };
}

function getColumn(view: KanbanView, value: string): HTMLElement {
	const column = Array.from(view.containerEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.COLUMN}`)).find(
		(el) => el.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE) === value,
	);
	assert.ok(column, `Expected column ${value}`);
	return column;
}

describe('multi-value kanban grouping', () => {
	test('shows the same card in every value column by default', () => {
		const { view } = createView();
		triggerDataUpdate(view);
		assert.strictEqual(getColumn(view, 'ср').querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 1);
		assert.strictEqual(getColumn(view, 'вт').querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 1);
		assert.strictEqual(
			Array.from(view.containerEl.querySelectorAll(`.${CSS_CLASSES.COLUMN}`)).some(
				(el) => el.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE) === 'ср, вт',
			),
			false,
		);
	});

	test('refreshes every displayed copy after a note changes', () => {
		const { view, entry } = createView();
		triggerDataUpdate(view);
		entry.file.basename = 'Renamed';
		entry.file.stat.mtime++;
		triggerDataUpdate(view);
		for (const value of ['ср', 'вт']) {
			assert.match(getColumn(view, value).querySelector(`.${CSS_CLASSES.CARD}`)!.textContent!, /Renamed/);
		}
	});

	test('legacy mode keeps the combined list column', () => {
		const { view } = createView({ ...DEFAULT_SETTINGS, multiValueGrouping: false });
		triggerDataUpdate(view);
		assert.strictEqual(getColumn(view, 'ср, вт').querySelectorAll(`.${CSS_CLASSES.CARD}`).length, 1);
	});

	test('manual card order is preserved independently in every live column', () => {
		const { view, controller, entry } = createView();
		controller.config.set('cardOrders', { [DAY]: { ср: [entry.file.path], вт: [entry.file.path] } });
		triggerDataUpdate(view);
		assert.deepStrictEqual(controller.config.get('cardOrders')[DAY], {
			ср: [entry.file.path],
			вт: [entry.file.path],
		});
	});

	test('dragging replaces only the source day in frontmatter', async () => {
		const { view, controller, app } = createView();
		controller.config.set('columnOrders', { [DAY]: ['ср', 'вт', 'чт'] });
		const frontmatter: Record<string, unknown> = { 'День недели': ['ср', 'вт'] };
		app.fileManager.processFrontMatter = (async (_file: unknown, update: (value: Record<string, unknown>) => void) =>
			update(frontmatter)) as any;
		triggerDataUpdate(view);

		const from = getColumn(view, 'вт').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		const to = getColumn(view, 'чт').querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
		const card = from?.querySelector<HTMLElement>(`.${CSS_CLASSES.CARD}`);
		assert.ok(from && to && card);
		to.appendChild(card);
		await (view as any).handleCardDrop({ item: card, from, to, oldIndex: 0, newIndex: 0 });

		assert.deepStrictEqual(frontmatter['День недели'], ['ср', 'чт']);
	});
});

describe('automatic column colors', () => {
	test('cycles through saved colors and preserves manual overrides', () => {
		const { view, controller } = createView(DEFAULT_SETTINGS, ['#111111', '#222222']);
		controller.config.set('columnOrders', { [DAY]: ['вт', 'ср', 'чт'] });
		controller.config.set('columnColors', { [DAY]: { ср: '#abcdef/70' } });
		triggerDataUpdate(view);
		assert.strictEqual(getColumn(view, 'вт').getAttribute(DATA_ATTRIBUTES.COLUMN_COLOR), '#111111');
		assert.strictEqual(getColumn(view, 'ср').getAttribute(DATA_ATTRIBUTES.COLUMN_COLOR), '#abcdef/70');
		assert.strictEqual(getColumn(view, 'чт').getAttribute(DATA_ATTRIBUTES.COLUMN_COLOR), '#111111');
	});

	test('recalculates automatic colors after columns are reordered', () => {
		const { view, controller } = createView(DEFAULT_SETTINGS, ['#111111', '#222222']);
		controller.config.set('columnOrders', { [DAY]: ['вт', 'ср', 'чт'] });
		triggerDataUpdate(view);
		assert.strictEqual(getColumn(view, 'вт').getAttribute(DATA_ATTRIBUTES.COLUMN_COLOR), '#111111');
		(view as any)._prefs.columnOrder = ['чт', 'вт', 'ср'];
		(view as any).render();
		assert.strictEqual(getColumn(view, 'вт').getAttribute(DATA_ATTRIBUTES.COLUMN_COLOR), '#222222');
		assert.strictEqual(getColumn(view, 'чт').getAttribute(DATA_ATTRIBUTES.COLUMN_COLOR), '#111111');
	});

	test('can be disabled without removing manual colors', () => {
		const { view, controller } = createView({ ...DEFAULT_SETTINGS, autoColumnColors: false }, ['#111111']);
		controller.config.set('columnColors', { [DAY]: { вт: '#abcdef' } });
		triggerDataUpdate(view);
		assert.strictEqual(getColumn(view, 'ср').hasAttribute(DATA_ATTRIBUTES.COLUMN_COLOR), false);
		assert.strictEqual(getColumn(view, 'вт').getAttribute(DATA_ATTRIBUTES.COLUMN_COLOR), '#abcdef');
	});
});

describe('plugin settings', () => {
	test('loads defaults, saved values and persists changes without replacing the shared object', async () => {
		const plugin = new KanbanBasesViewPlugin({} as any, {} as any);
		plugin.loadData = async () => ({ settings: { multiValueGrouping: false } });
		let saved: any = null;
		plugin.saveData = async (data) => {
			saved = data;
		};
		let factory: any = null;
		plugin.registerBasesView = ((_type: string, options: any) => {
			factory = options.factory;
			return true;
		}) as any;
		await plugin.onload();
		assert.deepStrictEqual(plugin.settings, {
			multiValueGrouping: false,
			autoColumnColors: true,
			showContentIcon: true,
		});

		const view = factory(createMockQueryController(), createDivWithMethods());
		const sharedSettings = (view as any).settings;
		await plugin.updateSettings({ autoColumnColors: false, showContentIcon: false });
		assert.strictEqual(sharedSettings, (view as any).settings);
		assert.deepStrictEqual(saved.settings, {
			multiValueGrouping: false,
			autoColumnColors: false,
			showContentIcon: false,
		});
		view.onClose();
	});
});
