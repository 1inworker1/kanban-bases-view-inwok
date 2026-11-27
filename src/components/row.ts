import { setIcon } from 'obsidian';
import { CSS_CLASSES, DATA_ATTRIBUTES, UI_TEXT, UNCATEGORIZED_LABEL } from '../constants.ts';
import type { BasesEntry } from 'obsidian';
import { createColumn, type ColumnRenderCtx, type ColumnCallbacks } from './column.ts';
import { detachedDiv } from '../utils/dom.ts';

export interface RowRenderCtx extends ColumnRenderCtx {
	collapsedLanes: Set<string>;
	/** Human label for a lane value (maps Uncategorized to a localized label). */
	laneLabel: (laneValue: string) => string;
}

export interface RowCallbacks extends ColumnCallbacks {
	onToggleCollapsed: (laneValue: string, laneEl: HTMLElement, toggleBtn: HTMLElement) => void;
	attachCardSortable: (cardBody: HTMLElement, key: string) => void;
	cardOrderKey: (laneValue: string, columnValue: string) => string;
	onRemoveLane: (laneValue: string, laneEl: HTMLElement) => void;
}

export function updateSwimlaneToggle(toggleBtn: HTMLElement, isCollapsed: boolean): void {
	const label = isCollapsed ? 'Expand lane' : 'Collapse lane';
	toggleBtn.empty();
	setIcon(toggleBtn, isCollapsed ? 'chevron-right' : 'chevron-down');
	toggleBtn.setAttribute('aria-label', label);
	toggleBtn.setAttribute('title', label);
	toggleBtn.setAttribute('aria-expanded', String(!isCollapsed));
}

/**
 * Initial lane order: the "no value" lane first (Notion puts "No <property>"
 * on top), then the rest alphabetically.
 */
export function sortSwimlaneValues(values: string[]): string[] {
	return [...values].sort((a, b) => {
		if (a === UNCATEGORIZED_LABEL) return -1;
		if (b === UNCATEGORIZED_LABEL) return 1;
		return a.localeCompare(b);
	});
}

/**
 * Saved lanes are rendered even when empty (so a group added with
 * "Добавить группу" shows up before it has any cards) — except the
 * Uncategorized lane, which only exists while some card needs it.
 * Newly seen live values are appended.
 */
export function getOrderedSwimlaneValues(liveValues: string[], swimlaneOrder: string[]): string[] {
	if (!swimlaneOrder.length) {
		return sortSwimlaneValues(liveValues);
	}
	const liveSet = new Set(liveValues);
	const ordered = swimlaneOrder.filter((v) => v !== UNCATEGORIZED_LABEL || liveSet.has(v));
	const orderedSet = new Set(ordered);
	const newOnes = liveValues.filter((v) => !orderedSet.has(v));
	return [...ordered, ...newOnes];
}

export function countLaneEntries(laneEntries: Map<string, BasesEntry[]>, orderedColumnValues: string[]): number {
	return orderedColumnValues.reduce((sum, col) => sum + (laneEntries.get(col)?.length ?? 0), 0);
}

export function createLaneRemoveButton(doc: Document, laneValue: string, onRemove: () => void): HTMLElement {
	const btn = detachedDiv(doc);
	btn.className = CSS_CLASSES.SWIMLANE_REMOVE_BTN;
	btn.setAttribute('aria-label', `${UI_TEXT.REMOVE_LANE}: ${laneValue}`);
	btn.setAttribute('title', UI_TEXT.REMOVE_LANE);
	btn.setAttribute('role', 'button');
	btn.textContent = '×';
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		onRemove();
	});
	return btn;
}

/** Show the remove button only while the lane is empty. */
export function syncLaneRemoveButton(laneEl: HTMLElement, laneValue: string, count: number, cb: RowCallbacks): void {
	const headerEl = laneEl.querySelector<HTMLElement>(`.${CSS_CLASSES.SWIMLANE_HEADER}`);
	if (!headerEl) return;
	const existing = headerEl.querySelector(`.${CSS_CLASSES.SWIMLANE_REMOVE_BTN}`);
	if (count === 0 && !existing) {
		headerEl.appendChild(
			createLaneRemoveButton(laneEl.ownerDocument, laneValue, () => cb.onRemoveLane(laneValue, laneEl)),
		);
	} else if (count > 0 && existing) {
		existing.remove();
	}
}

export function buildSwimlaneElement(
	laneValue: string,
	laneEntries: Map<string, BasesEntry[]>,
	orderedColumnValues: string[],
	ctx: RowRenderCtx,
	cb: RowCallbacks,
): HTMLElement {
	const laneEl = detachedDiv(ctx.doc);
	laneEl.className = CSS_CLASSES.SWIMLANE;
	laneEl.setAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE, laneValue);
	const isCollapsed = ctx.collapsedLanes.has(laneValue);
	if (isCollapsed) laneEl.classList.add(CSS_CLASSES.SWIMLANE_COLLAPSED);

	// Notion-style header: ▾ Label  N  — the whole header is the drag handle
	// for reordering lanes; the ⋮⋮ grip is kept as a hover affordance.
	const headerEl = laneEl.createDiv({ cls: CSS_CLASSES.SWIMLANE_HEADER });
	const toggleBtn = headerEl.createEl('button', {
		cls: CSS_CLASSES.SWIMLANE_TOGGLE,
		attr: { type: 'button' },
	});
	updateSwimlaneToggle(toggleBtn, isCollapsed);
	toggleBtn.addEventListener('click', (e) => {
		e.stopPropagation();
		try {
			cb.onToggleCollapsed(laneValue, laneEl, toggleBtn);
		} catch (error) {
			console.error('KanbanView: error toggling swimlane collapsed state', error);
		}
	});
	headerEl.createSpan({ text: ctx.laneLabel(laneValue), cls: CSS_CLASSES.SWIMLANE_TITLE });
	const laneCount = countLaneEntries(laneEntries, orderedColumnValues);
	headerEl.createSpan({ text: `${laneCount}`, cls: CSS_CLASSES.SWIMLANE_COUNT });
	const dragHandle = headerEl.createDiv({ cls: CSS_CLASSES.SWIMLANE_DRAG_HANDLE });
	dragHandle.textContent = '⋮⋮';
	dragHandle.setAttribute('aria-label', `Drag to reorder lane: ${laneValue}`);
	syncLaneRemoveButton(laneEl, laneValue, laneCount, cb);

	const bodyEl = laneEl.createDiv({ cls: CSS_CLASSES.SWIMLANE_BODY });
	orderedColumnValues.forEach((columnValue) => {
		const columnEl = createColumn(
			columnValue,
			laneEntries.get(columnValue) ?? [],
			{
				swimlaneValue: laneValue,
			},
			ctx,
			cb,
		);
		bodyEl.appendChild(columnEl);
		const cardBody = columnEl.querySelector<HTMLElement>(
			`.${CSS_CLASSES.COLUMN_BODY}[${DATA_ATTRIBUTES.SORTABLE_CONTAINER}]`,
		);
		if (cardBody) cb.attachCardSortable(cardBody, cb.cardOrderKey(laneValue, columnValue));
	});

	return laneEl;
}
