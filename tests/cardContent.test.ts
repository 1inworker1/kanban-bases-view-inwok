import assert from 'node:assert';
import { test } from 'node:test';
import { createCard, hasNoteContent, type CardRenderCtx } from '../src/components/card.ts';
import { CSS_CLASSES } from '../src/constants.ts';
import { createMockApp, createMockBasesEntry, createMockTFile, setupTestEnvironment } from './helpers.ts';

setupTestEnvironment();

function renderCtx(): CardRenderCtx {
	return {
		app: createMockApp(),
		component: {},
		doc: document,
		groupByPropertyId: null,
		cardTitlePropertyId: null,
		imagePropertyId: null,
		imageFit: 'cover',
		imageAspectRatio: 0.5,
		wrapValues: true,
		showContentIcon: true,
		order: [],
		getDisplayName: (id: string) => id,
	} as unknown as CardRenderCtx;
}

test('only content after frontmatter counts as note content', () => {
	assert.strictEqual(hasNoteContent(''), false);
	assert.strictEqual(hasNoteContent('---\nСтатус: Внедряю\n---\n'), false);
	assert.strictEqual(hasNoteContent('---\nСтатус: Внедряю\n---\n  \n'), false);
	assert.strictEqual(hasNoteContent('---\nСтатус: Внедряю\n---\nТекст заметки'), true);
	assert.strictEqual(hasNoteContent('Обычная заметка без YAML'), true);
	assert.strictEqual(hasNoteContent('\uFEFF---\n---\nТекст'), true);
});

test('card with body content shows a page icon before its title', async () => {
	const ctx = renderCtx();
	ctx.app.vault.cachedRead = () => Promise.resolve('---\nСтатус: Внедряю\n---\nТекст заметки');
	const entry = createMockBasesEntry(createMockTFile('Tasks/A.md'));
	const card = createCard(entry, ctx, {} as any);
	await Promise.resolve();

	const titleRow = card.querySelector(`.${CSS_CLASSES.CARD_TITLE_ROW}`);
	const icon = titleRow?.querySelector(`.${CSS_CLASSES.CARD_CONTENT_ICON}`);
	assert.ok(icon);
	assert.strictEqual(titleRow?.firstElementChild, icon);
	assert.strictEqual(icon.querySelector('svg')?.getAttribute('data-icon'), 'file-text');
	assert.strictEqual(titleRow?.querySelector(`.${CSS_CLASSES.CARD_TITLE}`)?.textContent, 'A');
});

test('empty note and YAML-only note do not show a page icon', async () => {
	for (const markdown of ['', '---\nСтатус: Внедряю\n---\n']) {
		const ctx = renderCtx();
		ctx.app.vault.cachedRead = () => Promise.resolve(markdown);
		const entry = createMockBasesEntry(createMockTFile('Tasks/A.md'));
		const card = createCard(entry, ctx, {} as any);
		await Promise.resolve();
		assert.strictEqual(card.querySelector(`.${CSS_CLASSES.CARD_CONTENT_ICON}`), null);
	}
});

test('disabled setting hides the page icon without reading note content', async () => {
	const ctx = renderCtx();
	ctx.showContentIcon = false;
	let readCount = 0;
	ctx.app.vault.cachedRead = () => {
		readCount++;
		return Promise.resolve('Текст заметки');
	};
	const entry = createMockBasesEntry(createMockTFile('Tasks/A.md'));
	const card = createCard(entry, ctx, {} as any);
	await Promise.resolve();

	assert.strictEqual(card.querySelector(`.${CSS_CLASSES.CARD_CONTENT_ICON}`), null);
	assert.strictEqual(readCount, 0);
});
