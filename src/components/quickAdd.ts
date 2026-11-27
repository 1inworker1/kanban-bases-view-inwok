import type { App, BasesPropertyId, EventRef, TFile } from 'obsidian';
import { Notice, normalizePath, parsePropertyId, setIcon } from 'obsidian';
import { QuickAddModal } from '../quickAddModal.ts';
import { CSS_CLASSES, LIST_COLUMN_VALUE, UNCATEGORIZED_LABEL } from '../constants.ts';
import { detachedDiv } from '../utils/dom.ts';
import { getFrontmatterFromFilters } from '../utils/filterFrontmatter.ts';

export interface QuickAddCtx {
	app: App;
	doc: Document;
	prefsPropertyId: BasesPropertyId | null;
	prefsSwimlanePropertyId: BasesPropertyId | null;
	quickAddFolder: string | null;
	getViewFilters: () => Promise<unknown>;
}

export interface QuickAddCallbacks {
	createFileForView: (path: string, setFrontmatter: (fm: Record<string, unknown>) => void) => Promise<void>;
}

const CREATED_CARD_TIMEOUT_MS = 2000;

function sanitizeBaseFileName(title: string): string {
	return title
		.trim()
		.replace(/\.md$/i, '')
		.replace(/[\\/:*?"<>|]/g, '-')
		.replace(/\s+/g, ' ')
		.replace(/[.\s]+$/g, '')
		.trim();
}

function getWritableFrontmatterPropertyName(propertyId: BasesPropertyId | null): string | null {
	if (!propertyId) return null;
	const parsed = parsePropertyId(propertyId);
	if (parsed.type !== 'note') return null;
	return parsed.name || null;
}

function waitForCreatedMarkdownFile(app: App, temporaryName: string): Promise<TFile | null> {
	const findCreatedFile = () => app.vault.getMarkdownFiles().find((file) => file.basename === temporaryName) ?? null;
	const existing = findCreatedFile();
	if (existing) return Promise.resolve(existing);
	if (typeof app.vault.on !== 'function' || typeof app.vault.offref !== 'function') {
		return Promise.resolve(null);
	}

	return new Promise((resolve) => {
		let eventRef: EventRef | null = null;
		let timeoutId: number | null = null;
		let settled = false;

		const cleanup = () => {
			if (timeoutId !== null) window.clearTimeout(timeoutId);
			if (eventRef) app.vault.offref(eventRef);
		};

		const finish = (file: TFile | null) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(file);
		};

		const finishIfCreated = () => {
			const createdFile = findCreatedFile();
			if (createdFile) finish(createdFile);
		};

		eventRef = app.vault.on('create', finishIfCreated);
		timeoutId = window.setTimeout(() => {
			finish(findCreatedFile());
		}, CREATED_CARD_TIMEOUT_MS);
	});
}

function getAvailablePath(app: App, folder: string, fileName: string): string {
	const extension = fileName.toLowerCase().endsWith('.md') ? '.md' : '';
	const basename = extension ? fileName.slice(0, -extension.length) : fileName;
	let candidate = normalizePath(`${folder}/${extension ? fileName : `${fileName}.md`}`);
	let counter = 1;

	while (app.vault.getAbstractFileByPath(candidate)) {
		candidate = normalizePath(`${folder}/${basename} ${counter}.md`);
		counter++;
	}

	return candidate;
}

async function ensureCreatedCardInFolder(
	app: App,
	temporaryName: string,
	baseFileName: string,
	folder: string,
): Promise<void> {
	const createdFile = await waitForCreatedMarkdownFile(app, temporaryName);
	if (!createdFile) {
		new Notice(`Could not locate the new card ${temporaryName} to rename it to ${baseFileName} in ${folder}.`);
		return;
	}

	const targetPath = getAvailablePath(app, folder, baseFileName);
	if (targetPath === createdFile.path) return;

	try {
		await app.fileManager.renameFile(createdFile, targetPath);
	} catch (error) {
		console.error('Could not rename newly created card:', error);
		new Notice(`Card created at ${createdFile.path}. Could not rename it to ${targetPath}.`);
	}
}

export function closeNativeNewItemPopover(doc: Document): void {
	const closePopovers = () => {
		const popovers = Array.from(doc.querySelectorAll<HTMLElement>('.bases-new-item-popover'));
		if (popovers.length === 0) return;
		doc.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		doc.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		popovers.forEach((popover) => {
			popover.remove();
		});
	};

	closePopovers();
	window.requestAnimationFrame(closePopovers);
	for (const delay of [50, 250, 1000]) {
		window.setTimeout(closePopovers, delay);
	}
}

export async function createQuickAddCard(
	title: string,
	columnValue: string,
	swimlaneValue: string | null,
	ctx: QuickAddCtx,
	cb: QuickAddCallbacks,
): Promise<void> {
	const baseFileName = sanitizeBaseFileName(title);
	if (!baseFileName) {
		new Notice('Enter a card title.');
		return;
	}

	// List mode has no column property, but its filters can require note properties.
	const isListColumn = columnValue === LIST_COLUMN_VALUE;
	const columnPropertyName = isListColumn ? null : getWritableFrontmatterPropertyName(ctx.prefsPropertyId);
	if (!isListColumn && !columnPropertyName) {
		new Notice('Quick add needs a writable note property for columns.');
		return;
	}

	const swimlanePropertyName = swimlaneValue ? getWritableFrontmatterPropertyName(ctx.prefsSwimlanePropertyId) : null;
	if (swimlaneValue && !swimlanePropertyName) {
		new Notice('Quick add needs a writable note property for swimlanes.');
		return;
	}

	// Without a folder the note goes wherever Obsidian's "Default location for
	// new notes" puts it; callers normally resolve a fallback folder first.
	const targetFolder = ctx.quickAddFolder;
	if (targetFolder && !ctx.app?.vault.getFolderByPath(targetFolder)) {
		new Notice(`Quick add folder not found: ${targetFolder}`);
		return;
	}
	const listFrontmatter = isListColumn ? getFrontmatterFromFilters(await ctx.getViewFilters()) : {};
	// Bases returns no file handle and can create in a different folder. A unique
	// temporary name ties any subsequent rename to this particular operation.
	const temporaryName = targetFolder ? crypto.randomUUID() : null;

	const setFrontmatter = (frontmatter: Record<string, unknown>): void => {
		if (isListColumn) Object.assign(frontmatter, listFrontmatter);
		if (columnPropertyName) {
			if (columnValue === UNCATEGORIZED_LABEL) {
				delete frontmatter[columnPropertyName];
			} else {
				frontmatter[columnPropertyName] = columnValue;
			}
		}

		if (!swimlaneValue || !swimlanePropertyName) return;
		if (swimlaneValue === UNCATEGORIZED_LABEL) {
			delete frontmatter[swimlanePropertyName];
		} else {
			frontmatter[swimlanePropertyName] = swimlaneValue;
		}
	};

	try {
		await cb.createFileForView(temporaryName ?? baseFileName, setFrontmatter);
		closeNativeNewItemPopover(ctx.doc);
		if (targetFolder && temporaryName) {
			await ensureCreatedCardInFolder(ctx.app, temporaryName, baseFileName, targetFolder);
		}
	} catch (error) {
		console.error('Error creating kanban card:', error);
		new Notice('Could not create card.');
	}
}

export function createAddButton(
	columnValue: string,
	swimlaneValue: string | null,
	ctx: QuickAddCtx,
	cb: QuickAddCallbacks,
): HTMLElement {
	const btn = detachedDiv(ctx.doc);
	btn.className = CSS_CLASSES.COLUMN_ADD_BTN;
	btn.setAttribute(
		'aria-label',
		swimlaneValue ? `Add card to column: ${columnValue} in lane: ${swimlaneValue}` : `Add card to column: ${columnValue}`,
	);
	btn.setAttribute('role', 'button');
	btn.setAttribute('tabindex', '0');
	setIcon(btn, 'plus');

	const open = () => {
		if (!ctx.app) return;
		new QuickAddModal(ctx.app, {
			columnValue,
			swimlaneValue,
			onSubmit: (title) => createQuickAddCard(title, columnValue, swimlaneValue, ctx, cb),
		}).open();
	};

	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		open();
	});
	btn.addEventListener('keydown', (e) => {
		if (e.key !== 'Enter' && e.key !== ' ') return;
		e.preventDefault();
		e.stopPropagation();
		open();
	});
	return btn;
}
