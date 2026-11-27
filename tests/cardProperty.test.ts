import assert from 'node:assert';
import { test } from 'node:test';
import { HTMLValue, LinkValue, MarkdownRenderer, NumberValue, StringValue } from 'obsidian';
import { renderPropertyValue, type CardRenderCtx } from '../src/components/card.ts';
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
		order: [],
		getDisplayName: (id: string) => id,
	} as unknown as CardRenderCtx;
}

test('plain text properties keep line breaks and use Markdown rendering', () => {
	const markdown = 'Первая строка\n**Жирный**, *курсив* и [ссылка](https://example.com)';
	const entry = createMockBasesEntry(createMockTFile('Tasks/A.md'));
	const ctx = renderCtx();
	const valueEl = document.createElement('span');
	const originalRender = MarkdownRenderer.render;
	let received: { markdown: string; sourcePath: string; component: unknown } | null = null;

	MarkdownRenderer.render = (async (_app, raw, el, sourcePath, component) => {
		received = { markdown: raw, sourcePath, component };
		el.appendChild(document.createTextNode('Первая строка\n'));
		el.createEl('strong', { text: 'Жирный' });
		el.createEl('em', { text: 'курсив' });
		el.createEl('a', { text: 'ссылка', attr: { href: 'https://example.com' } });
	}) as typeof MarkdownRenderer.render;

	try {
		renderPropertyValue(valueEl, new StringValue(markdown), entry, ctx);
		assert.deepStrictEqual(received, {
			markdown: 'Первая строка  \n**Жирный**, *курсив* и [ссылка](https://example.com)',
			sourcePath: 'Tasks/A.md',
			component: ctx.component,
		});
		assert.strictEqual(valueEl.querySelector('strong')?.textContent, 'Жирный');
		assert.strictEqual(valueEl.querySelector('em')?.textContent, 'курсив');
		assert.strictEqual(valueEl.querySelector('a')?.getAttribute('href'), 'https://example.com');
	} finally {
		MarkdownRenderer.render = originalRender;
	}
});

test('HTML, links and non-text values keep their native renderers', () => {
	const entry = createMockBasesEntry(createMockTFile('Tasks/A.md'));
	const ctx = renderCtx();

	const htmlEl = document.createElement('span');
	renderPropertyValue(htmlEl, new HTMLValue('<progress value="50" max="100"></progress>'), entry, ctx);
	assert.strictEqual(htmlEl.querySelector('progress')?.getAttribute('value'), '50');

	const linkEl = document.createElement('span');
	const TestLinkValue = LinkValue as unknown as new (value: string, display: string) => LinkValue;
	renderPropertyValue(linkEl, new TestLinkValue('https://example.com', 'Example'), entry, ctx);
	assert.strictEqual(linkEl.querySelector('a')?.textContent, 'Example');
	assert.strictEqual(linkEl.querySelector('a')?.getAttribute('href'), 'https://example.com');

	const numberEl = document.createElement('span');
	renderPropertyValue(numberEl, new NumberValue(42), entry, ctx);
	assert.strictEqual(numberEl.textContent, '42');
});
