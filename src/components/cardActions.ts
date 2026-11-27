import type { App, TFile, TFolder } from 'obsidian';
import { FuzzySuggestModal, Menu, Notice, normalizePath, setIcon } from 'obsidian';
import { CSS_CLASSES, UI_TEXT } from '../constants.ts';

/**
 * Notion-style hover actions on a card: a pencil (rename in place) and a
 * "⋯" menu with open / rename / duplicate / move / delete, followed by the
 * items other plugins add to Obsidian's file menu.
 */
export interface CardActionCallbacks {
	/** A card's file was renamed or moved by one of these actions. */
	onRenamed: (oldPath: string, newPath: string) => void;
	/** A copy was created; lets the board put it right under the original. */
	onDuplicated: (originalPath: string, copyPath: string) => void;
}

function sanitizeFileName(name: string): string {
	return name
		.trim()
		.replace(/[\\/:*?"<>|#^[\]]/g, '-')
		.replace(/\s+/g, ' ')
		.replace(/[.\s]+$/g, '')
		.trim();
}

function parentPath(file: TFile): string {
	return file.parent?.path && file.parent.path !== '/' ? file.parent.path : '';
}

function joinPath(folder: string, name: string): string {
	return normalizePath(folder ? `${folder}/${name}` : name);
}

/** First free "<base> N.<ext>" path in the folder. */
export function availableCopyPath(app: App, file: TFile): string {
	const folder = parentPath(file);
	for (let n = 1; n < 1000; n++) {
		const candidate = joinPath(folder, `${file.basename} ${n}.${file.extension}`);
		if (!app.vault.getAbstractFileByPath(candidate)) return candidate;
	}
	return joinPath(folder, `${file.basename} ${Date.now()}.${file.extension}`);
}

export async function renameCardFile(app: App, file: TFile, rawName: string, cb: CardActionCallbacks): Promise<void> {
	const name = sanitizeFileName(rawName);
	if (!name || name === file.basename) return;
	const newPath = joinPath(parentPath(file), `${name}.${file.extension}`);
	if (app.vault.getAbstractFileByPath(newPath)) {
		new Notice(`Заметка «${name}» уже существует.`);
		return;
	}
	const oldPath = file.path;
	await app.fileManager.renameFile(file, newPath);
	cb.onRenamed(oldPath, newPath);
}

export async function duplicateCardFile(app: App, file: TFile, cb: CardActionCallbacks): Promise<void> {
	const copyPath = availableCopyPath(app, file);
	const copy = await app.vault.copy(file, copyPath);
	cb.onDuplicated(file.path, copy.path);
}

class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
	constructor(
		app: App,
		private readonly onChoose: (folder: TFolder) => void,
	) {
		super(app);
		this.setPlaceholder('Переместить в папку…');
	}

	getItems(): TFolder[] {
		return this.app.vault.getAllFolders(true);
	}

	getItemText(folder: TFolder): string {
		return folder.path === '/' || folder.path === '' ? '/' : folder.path;
	}

	onChooseItem(folder: TFolder): void {
		this.onChoose(folder);
	}
}

export function moveCardFile(app: App, file: TFile, cb: CardActionCallbacks): void {
	new FolderSuggestModal(app, (folder) => {
		const folderPath = folder.path === '/' ? '' : folder.path;
		const newPath = joinPath(folderPath, file.name);
		if (newPath === file.path) return;
		if (app.vault.getAbstractFileByPath(newPath)) {
			new Notice(`В папке «${folderPath || '/'}» уже есть ${file.name}.`);
			return;
		}
		const oldPath = file.path;
		void app.fileManager.renameFile(file, newPath).then(() => cb.onRenamed(oldPath, newPath));
	}).open();
}

/** Swap the card title for an input; Enter renames, Escape cancels. */
export function startInlineRename(cardEl: HTMLElement, app: App, file: TFile, cb: CardActionCallbacks): void {
	const titleEl = cardEl.querySelector<HTMLElement>(`.${CSS_CLASSES.CARD_TITLE}`);
	if (!titleEl || cardEl.querySelector(`.${CSS_CLASSES.CARD_RENAME_INPUT}`)) return;
	const previous = Array.from(titleEl.childNodes);
	titleEl.replaceChildren();
	const input = titleEl.createEl('input', {
		type: 'text',
		cls: CSS_CLASSES.CARD_RENAME_INPUT,
	});
	input.value = file.basename;
	let done = false;
	const restore = () => titleEl.replaceChildren(...previous);
	const finish = async (commit: boolean) => {
		if (done) return;
		done = true;
		const value = input.value;
		restore();
		if (commit) {
			try {
				await renameCardFile(app, file, value, cb);
			} catch (error) {
				console.error('KanbanView: rename failed', error);
				new Notice('Не удалось переименовать заметку.');
			}
		}
	};
	for (const type of ['click', 'mousedown', 'pointerdown', 'dblclick']) {
		input.addEventListener(type, (e) => e.stopPropagation());
	}
	input.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Enter') {
			e.preventDefault();
			void finish(true);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			void finish(false);
		}
	});
	input.addEventListener('blur', () => void finish(true));
	input.focus();
	input.select();
}

export function openCardMenu(
	evt: MouseEvent,
	cardEl: HTMLElement,
	app: App,
	file: TFile,
	cb: CardActionCallbacks,
): void {
	const menu = new Menu();
	menu.addItem((item) =>
		item
			.setTitle('Открыть в новой вкладке')
			.setIcon('file-plus')
			.setSection('open')
			.onClick(() => void app.workspace.getLeaf('tab').openFile(file)),
	);
	menu.addItem((item) =>
		item
			.setTitle('Открыть справа')
			.setIcon('separator-vertical')
			.setSection('open')
			.onClick(() => void app.workspace.getLeaf('split').openFile(file)),
	);
	menu.addItem((item) =>
		item
			.setTitle(UI_TEXT.RENAME)
			.setIcon('pencil')
			.setSection('action')
			.onClick(() => startInlineRename(cardEl, app, file, cb)),
	);
	menu.addItem((item) =>
		item
			.setTitle('Дублировать')
			.setIcon('copy')
			.setSection('action')
			.onClick(() => void duplicateCardFile(app, file, cb)),
	);
	menu.addItem((item) =>
		item
			.setTitle('Переместить в…')
			.setIcon('folder-input')
			.setSection('action')
			.onClick(() => moveCardFile(app, file, cb)),
	);
	menu.addItem((item) =>
		item
			.setTitle('Удалить')
			.setIcon('trash-2')
			.setSection('danger')
			.setWarning(true)
			// Honors Obsidian's "Confirm file deletion" and trash settings.
			.onClick(() => void app.fileManager.promptForDeletion(file)),
	);
	// Let core and other plugins add their usual file items (bookmark, reveal, …).
	app.workspace.trigger('file-menu', menu, file, 'kanban-card');
	menu.showAtMouseEvent(evt);
}

export function createCardActions(cardEl: HTMLElement, app: App, file: TFile, cb: CardActionCallbacks): HTMLElement {
	const actionsEl = cardEl.createDiv({ cls: CSS_CLASSES.CARD_ACTIONS });

	const renameBtn = actionsEl.createDiv({ cls: CSS_CLASSES.CARD_ACTION_BTN });
	renameBtn.setAttribute('role', 'button');
	renameBtn.setAttribute('aria-label', UI_TEXT.RENAME);
	setIcon(renameBtn, 'pencil');

	const menuBtn = actionsEl.createDiv({ cls: CSS_CLASSES.CARD_ACTION_BTN });
	menuBtn.setAttribute('role', 'button');
	menuBtn.setAttribute('aria-label', UI_TEXT.CARD_MENU);
	setIcon(menuBtn, 'more-horizontal');

	// Keep clicks on the buttons from opening the note or starting a drag.
	for (const type of ['mousedown', 'pointerdown', 'auxclick', 'dblclick']) {
		actionsEl.addEventListener(type, (e) => e.stopPropagation());
	}
	renameBtn.addEventListener('click', (e) => {
		e.stopPropagation();
		e.preventDefault();
		startInlineRename(cardEl, app, file, cb);
	});
	menuBtn.addEventListener('click', (e) => {
		e.stopPropagation();
		e.preventDefault();
		openCardMenu(e, cardEl, app, file, cb);
	});
	return actionsEl;
}
