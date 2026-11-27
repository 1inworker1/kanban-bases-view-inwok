import type { BasesEntry } from 'obsidian';
import { setIcon } from 'obsidian';
import { CSS_CLASSES, DATA_ATTRIBUTES, UI_TEXT } from '../constants.ts';
import { createCard, computeCardFingerprint, type CardRenderCtx, type CardCallbacks } from './card.ts';
import { detachedDiv } from '../utils/dom.ts';
import { applyColorSpec } from './colorPicker.ts';

export interface ColumnRenderCtx {
	doc: Document;
	card: CardRenderCtx;
	cardCb: CardCallbacks;
	prefs: { columnColors: Record<string, string> };
	dragging: boolean;
	cardFingerprints: WeakMap<HTMLElement, string>;
	// Column values that are empty across the whole board (every swimlane). These
	// persist only because they're saved in columnOrder, so they get a remove
	// button. Board-wide, so it can't be derived from a single column's entries.
	globallyEmptyColumns: Set<string>;
	/** Human label for a column value (maps Uncategorized / list sentinel). */
	columnLabel: (columnValue: string) => string;
	/** List mode: a single virtual column, not draggable or removable. */
	listMode: boolean;
	/**
	 * Column values whose cards are not rendered (e.g. "Выполнена"). The column
	 * stays on the board as a drop target and still shows the real count.
	 */
	hiddenCardColumns: Set<string>;
}

export interface ColumnCallbacks {
	applyColumnColor: (columnEl: HTMLElement, colorName: string | null) => void;
	onColorPickerClick: (anchorEl: HTMLElement, columnEl: HTMLElement, columnValue: string) => void;
	onRemoveColumn: (columnValue: string, columnEl: HTMLElement) => void;
	createAddButton: (columnValue: string, swimlaneValue: string | null) => HTMLElement;
	getQuickAddFolder: () => string | null;
	/** Create a note in this cell (inline "+ Новая задача"). */
	onNewTask: (title: string, columnValue: string, swimlaneValue: string | null) => Promise<void>;
	/** Toggle hiding cards of a column (header eye button). */
	onToggleHiddenCards: (columnValue: string) => void;
}

export function applyColumnColor(columnEl: HTMLElement, colorSpec: string | null): void {
	applyColorSpec(columnEl, colorSpec);
}

export function createRemoveButton(doc: Document, value: string, onRemove: () => void): HTMLElement {
	const btn = detachedDiv(doc);
	btn.className = CSS_CLASSES.COLUMN_REMOVE_BTN;
	btn.setAttribute('aria-label', `Remove column: ${value}`);
	btn.setAttribute('role', 'button');
	btn.textContent = '×';
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		onRemove();
	});
	return btn;
}

export function createColumn(
	value: string,
	entries: BasesEntry[],
	options: { swimlaneValue?: string | null },
	ctx: ColumnRenderCtx,
	cb: ColumnCallbacks,
): HTMLElement {
	const columnEl = detachedDiv(ctx.doc);
	columnEl.className = CSS_CLASSES.COLUMN;
	columnEl.setAttribute(DATA_ATTRIBUTES.COLUMN_VALUE, value);

	const colorName = ctx.prefs.columnColors[value] ?? null;
	cb.applyColumnColor(columnEl, colorName);

	const headerEl = columnEl.createDiv({ cls: CSS_CLASSES.COLUMN_HEADER });

	if (!ctx.listMode) {
		const dragHandle = headerEl.createDiv({ cls: CSS_CLASSES.COLUMN_DRAG_HANDLE });
		dragHandle.textContent = '⋮⋮';
	}

	const colorBtn = headerEl.createDiv({ cls: CSS_CLASSES.COLUMN_COLOR_BTN });
	colorBtn.setAttribute('aria-label', `Set color for column: ${value}`);
	colorBtn.setAttribute('role', 'button');
	colorBtn.addEventListener('click', (e) => {
		e.stopPropagation();
		cb.onColorPickerClick(colorBtn, columnEl, value);
	});

	headerEl.createSpan({ text: ctx.columnLabel(value), cls: CSS_CLASSES.COLUMN_TITLE });
	headerEl.createSpan({ text: `${entries.length}`, cls: CSS_CLASSES.COLUMN_COUNT });

	const cardsHidden = ctx.hiddenCardColumns.has(value);
	columnEl.classList.toggle(CSS_CLASSES.COLUMN_CARDS_HIDDEN, cardsHidden);
	if (!ctx.listMode) {
		const hideBtn = headerEl.createDiv({ cls: CSS_CLASSES.COLUMN_HIDE_BTN });
		hideBtn.setAttribute('role', 'button');
		hideBtn.setAttribute('aria-label', cardsHidden ? UI_TEXT.SHOW_CARDS : UI_TEXT.HIDE_CARDS);
		hideBtn.setAttribute('title', cardsHidden ? UI_TEXT.SHOW_CARDS : UI_TEXT.HIDE_CARDS);
		setIcon(hideBtn, cardsHidden ? 'eye-off' : 'eye');
		hideBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			cb.onToggleHiddenCards(value);
		});
	}

	if (cb.getQuickAddFolder()) {
		headerEl.appendChild(cb.createAddButton(value, options.swimlaneValue ?? null));
	}

	if (!ctx.listMode && ctx.globallyEmptyColumns.has(value)) {
		headerEl.appendChild(createRemoveButton(ctx.doc, value, () => cb.onRemoveColumn(value, columnEl)));
	}

	const bodyEl = columnEl.createDiv({ cls: CSS_CLASSES.COLUMN_BODY });
	bodyEl.setAttribute(DATA_ATTRIBUTES.SORTABLE_CONTAINER, 'true');

	if (!cardsHidden) {
		entries.forEach((entry) => {
			const card = createCard(entry, ctx.card, ctx.cardCb);
			ctx.cardFingerprints.set(card, computeCardFingerprint(entry, ctx.card));
			bodyEl.appendChild(card);
		});
	}

	columnEl.appendChild(createNewTaskButton(ctx.doc, value, options.swimlaneValue ?? null, cb));

	return columnEl;
}

/**
 * Notion-style "+ Новая задача" row at the bottom of every cell. Clicking it
 * swaps in an inline title input; Enter creates the note with this cell's
 * column (and lane) values, Escape or an empty blur cancels.
 */
export function createNewTaskButton(
	doc: Document,
	columnValue: string,
	swimlaneValue: string | null,
	cb: ColumnCallbacks,
): HTMLElement {
	const wrapEl = detachedDiv(doc);
	wrapEl.className = CSS_CLASSES.COLUMN_NEW_TASK;
	wrapEl.setAttribute('role', 'button');
	wrapEl.setAttribute('tabindex', '0');

	const showButton = () => {
		wrapEl.replaceChildren();
		wrapEl.classList.remove('is-editing');
		const iconEl = wrapEl.createSpan({ cls: 'obk-column-new-task-icon' });
		setIcon(iconEl, 'plus');
		wrapEl.createSpan({ text: UI_TEXT.NEW_TASK });
	};

	const showInput = () => {
		if (wrapEl.classList.contains('is-editing')) return;
		wrapEl.replaceChildren();
		wrapEl.classList.add('is-editing');
		const input = wrapEl.createEl('input', {
			type: 'text',
			cls: CSS_CLASSES.COLUMN_NEW_TASK_INPUT,
			attr: { placeholder: UI_TEXT.NEW_TASK_PLACEHOLDER },
		});
		let busy = false;
		const submit = async () => {
			const title = input.value.trim();
			if (!title) {
				showButton();
				return;
			}
			if (busy) return;
			busy = true;
			input.disabled = true;
			try {
				await cb.onNewTask(title, columnValue, swimlaneValue);
			} finally {
				showButton();
			}
		};
		input.addEventListener('keydown', (e) => {
			e.stopPropagation();
			if (e.key === 'Enter') {
				e.preventDefault();
				void submit();
			} else if (e.key === 'Escape') {
				e.preventDefault();
				// Removing the input fires blur; mark busy so blur doesn't submit.
				busy = true;
				showButton();
			}
		});
		input.addEventListener('blur', () => {
			if (!busy) void submit();
		});
		// Sortable listens for pointerdown on the column; keep typing/selecting
		// inside the input from starting a drag.
		input.addEventListener('pointerdown', (e) => e.stopPropagation());
		input.addEventListener('mousedown', (e) => e.stopPropagation());
		input.focus();
	};

	showButton();
	wrapEl.addEventListener('click', (e) => {
		e.stopPropagation();
		showInput();
	});
	wrapEl.addEventListener('keydown', (e) => {
		if (wrapEl.classList.contains('is-editing')) return;
		if (e.key !== 'Enter' && e.key !== ' ') return;
		e.preventDefault();
		showInput();
	});
	return wrapEl;
}

export function patchColumnCards(
	columnEl: HTMLElement,
	newEntries: BasesEntry[],
	ctx: ColumnRenderCtx,
	cb: ColumnCallbacks,
): void {
	const body = columnEl.querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`);
	if (!body) return;

	const countEl = columnEl.querySelector(`.${CSS_CLASSES.COLUMN_COUNT}`);
	if (countEl) countEl.textContent = `${newEntries.length}`;
	// Hidden columns keep the real count but render no cards.
	const hiddenValue = columnEl.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE);
	if (hiddenValue !== null && ctx.hiddenCardColumns.has(hiddenValue)) newEntries = [];

	// The remove button reflects board-wide emptiness, not this column's local
	// count: in swimlane mode a column can be empty in one lane while holding cards
	// in another, so `newEntries.length` is not a reliable signal of global emptiness.
	const headerEl = columnEl.querySelector<HTMLElement>(`.${CSS_CLASSES.COLUMN_HEADER}`);
	const columnValue = columnEl.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE);
	const existingRemoveBtn = headerEl?.querySelector(`.${CSS_CLASSES.COLUMN_REMOVE_BTN}`) ?? null;
	const showRemoveButton = !!columnValue && ctx.globallyEmptyColumns.has(columnValue);
	if (headerEl && showRemoveButton && !existingRemoveBtn && columnValue) {
		headerEl.appendChild(createRemoveButton(ctx.doc, columnValue, () => cb.onRemoveColumn(columnValue, columnEl)));
	} else if (!showRemoveButton && existingRemoveBtn) {
		existingRemoveBtn.remove();
	}

	const existingAddBtn = headerEl?.querySelector(`.${CSS_CLASSES.COLUMN_ADD_BTN}`) ?? null;
	const hasFolder = !!cb.getQuickAddFolder();
	if (headerEl && columnValue && hasFolder && !existingAddBtn) {
		const swimlaneEl = columnEl.closest<HTMLElement>(`[${DATA_ATTRIBUTES.SWIMLANE_VALUE}]`);
		const swimlaneValue = swimlaneEl?.getAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE) ?? null;
		headerEl.appendChild(cb.createAddButton(columnValue, swimlaneValue));
	} else if (!hasFolder && existingAddBtn) {
		existingAddBtn.remove();
	}

	const newPaths = new Set(newEntries.map((e) => e.file.path));
	body.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD}`).forEach((card) => {
		const path = card.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH);
		if (path && !newPaths.has(path)) card.remove();
	});

	const existingCards = new Map<string, HTMLElement>();
	body.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD}`).forEach((card) => {
		const path = card.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH);
		if (path) existingCards.set(path, card);
	});
	newEntries.forEach((entry) => {
		const fp = computeCardFingerprint(entry, ctx.card);
		const existing = existingCards.get(entry.file.path);
		if (existing && ctx.cardFingerprints.get(existing) === fp) {
			return;
		}
		const newCard = createCard(entry, ctx.card, ctx.cardCb);
		ctx.cardFingerprints.set(newCard, fp);
		if (existing) {
			body.replaceChild(newCard, existing);
		} else {
			body.appendChild(newCard);
		}
	});

	// Reorder cards in the DOM to match newEntries order.
	// Skipped during active drags — Sortable owns the DOM during a drag and
	// reordering here would fight its live preview, causing visual thrashing.
	if (!ctx.dragging) {
		const pathToCard = new Map<string, Element>();
		body.querySelectorAll(`.${CSS_CLASSES.CARD}`).forEach((card) => {
			const path = card.instanceOf(HTMLElement) ? card.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH) : null;
			if (path) pathToCard.set(path, card);
		});
		newEntries.forEach((entry) => {
			const card = pathToCard.get(entry.file.path);
			if (card) body.appendChild(card);
		});
	}
}
