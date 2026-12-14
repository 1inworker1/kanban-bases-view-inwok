import type { BasesEntry, BasesPropertyId, HoverPopover, QueryController, ViewOption } from 'obsidian';
import {
	BooleanValue,
	NumberValue,
	ListValue,
	BasesView,
	Keymap,
	Modal,
	Notice,
	normalizePath,
	parsePropertyId,
	parseYaml,
	setIcon,
} from 'obsidian';
import {
	createCard as createCardEl,
	computeCardFingerprint,
	type CardRenderCtx,
	type CardCallbacks,
} from './components/card.ts';
import {
	createAddButton as createAddButtonEl,
	createQuickAddCard as createQuickAddCardEl,
	closeNativeNewItemPopover as closeNativeNewItemPopoverEl,
	type QuickAddCtx,
	type QuickAddCallbacks,
} from './components/quickAdd.ts';
import {
	applyColumnColor as applyColumnColorEl,
	createColumn as createColumnEl,
	patchColumnCards as patchColumnCardsEl,
	type ColumnRenderCtx,
	type ColumnCallbacks,
} from './components/column.ts';
import {
	buildSwimlaneElement as buildSwimlaneElementEl,
	updateSwimlaneToggle as updateSwimlaneToggleEl,
	sortSwimlaneValues,
	getOrderedSwimlaneValues as getOrderedSwimlaneValuesEl,
	countLaneEntries,
	syncLaneRemoveButton,
	type RowRenderCtx,
	type RowCallbacks,
} from './components/row.ts';
import type { TFile } from 'obsidian';
import Sortable from 'sortablejs';
import {
	CSS_CLASSES,
	DATA_ATTRIBUTES,
	DEBOUNCE_DELAY,
	EMPTY_STATE_MESSAGES,
	COLUMN_WIDTH,
	HOVER_LINK_SOURCE_ID,
	LIST_COLUMN_VALUE,
	SORTABLE_CONFIG,
	SORTABLE_GROUP,
	SORTED_CARD_ORDER_NOTICE,
	SWIMLANE_KEY_SEPARATOR,
	UI_TEXT,
	UNCATEGORIZED_LABEL,
} from './constants.ts';
import type { DebouncedFn } from './utils/debounce.ts';
import { debounce } from './utils/debounce.ts';
import {
	ensureGroupExists,
	getPropertyGroupValues,
	moveMultiValueFrontmatter,
	normalizePropertyValue,
} from './utils/grouping.ts';
import { detachedDiv } from './utils/dom.ts';
import {
	openColorPopover,
	parseColorSpec,
	type ColorPopoverHandle,
	type CustomPaletteStore,
} from './components/colorPicker.ts';
import { DEFAULT_SETTINGS, type KanbanSettings } from './settings.ts';

export interface LegacyData {
	columnOrders: Record<string, string[]>;
	columnColors: Record<string, Record<string, string>>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isStringArrayRecord(value: unknown): value is Record<string, string[]> {
	return isRecord(value) && !Array.isArray(value) && Object.values(value).every(isStringArray);
}

export function isColumnOrders(value: unknown): value is Record<string, string[]> {
	return isStringArrayRecord(value);
}

export function isColumnColors(value: unknown): value is Record<string, Record<string, string>> {
	return (
		isRecord(value) &&
		Object.values(value).every((v) => isRecord(v) && Object.values(v).every((c) => typeof c === 'string'))
	);
}

export function isCardOrders(value: unknown): value is Record<string, Record<string, string[]>> {
	return (
		isRecord(value) &&
		!Array.isArray(value) &&
		Object.values(value).every((v) => isRecord(v) && !Array.isArray(v) && Object.values(v).every(isStringArray))
	);
}

export function isCollapsedLanes(value: unknown): value is Record<string, string[]> {
	return isStringArrayRecord(value);
}

/** Palette store used when the view is created without the plugin (tests). */
export function createMemoryPaletteStore(initial: string[] = []): CustomPaletteStore {
	let colors = [...initial];
	return {
		get: () => colors,
		set: (next) => {
			colors = [...next];
			return Promise.resolve();
		},
	};
}

export class KanbanView extends BasesView {
	type = 'kanban-view';
	hoverPopover: HoverPopover | null = null;

	scrollEl: HTMLElement;
	containerEl: HTMLElement;
	private legacyData: LegacyData | null;
	private groupByPropertyId: BasesPropertyId | null = null;
	private swimlaneByPropertyId: BasesPropertyId | null = null;
	private cardTitlePropertyId: BasesPropertyId | null = null;
	private imagePropertyId: BasesPropertyId | null = null;
	/** List mode: no column grouping, every card sits in one virtual column. */
	private listMode = false;
	/** Columns whose cards are hidden (drop target stays). From the "hiddenCardColumns" option. */
	private _hiddenCardColumns: Set<string> = new Set();
	private _lastHiddenKey: string | undefined = undefined;
	private _columnSortables: Map<string, Sortable> = new Map();
	private _entryMap: Map<string, BasesEntry> = new Map();
	private swimlaneSortable: Sortable | null = null;
	private swimlaneColumnSortables: Map<string | null, Sortable> = new Map();
	private _debouncedRender: DebouncedFn<() => void>;
	private activeColorPicker: ColorPopoverHandle | null = null;

	/**
	 * In-memory display preferences — the single source of truth during a session.
	 *
	 * Loaded from config once when groupByPropertyId changes. Renders read from
	 * here exclusively and never call config.set(). Only explicit user actions
	 * (drag-drop, column remove, color change) update _prefs and then call
	 * _persistPrefs() to write back to config.
	 *
	 * This breaks the config.set() → onDataUpdated() feedback loop that caused
	 * state thrashing on every render cycle.
	 */
	private _lastOrderKey: string = '';
	private _lastWrapValue: boolean | null = null;
	private _lastCardTitlePropertyId: BasesPropertyId | null | undefined = undefined;
	private _lastImagePropertyId: BasesPropertyId | null | undefined = undefined;
	private _lastImageFit: string | undefined = undefined;
	private _lastImageAspectRatio: number | undefined = undefined;
	private _lastSwimlanePropertyId: BasesPropertyId | null | undefined = undefined;
	private _lastQuickAddFolder: string | null | undefined = undefined;
	private _cardFingerprints = new WeakMap<HTMLElement, string>();
	// Column values empty across the whole board (every swimlane). Recomputed each
	// render() and read via _buildColumnCtx so components can show a remove button
	// without the board-wide map being threaded through every render function.
	private _globallyEmptyColumns: Set<string> = new Set();
	private _columnColorOrder: string[] = [];
	private _deferredSortableListeners: Map<string, { el: HTMLElement; handler: () => void }> = new Map();

	private _prefs: {
		columnOrder: string[];
		swimlaneOrder: string[];
		cardOrders: Record<string, string[]>;
		columnColors: Record<string, string>;
		collapsedLanes: Set<string>;
	} = {
		columnOrder: [],
		swimlaneOrder: [],
		cardOrders: {},
		columnColors: {}, // columnValue → colorName
		collapsedLanes: new Set(),
	};
	/** Prefs storage key: the group-by property id, or LIST_COLUMN_VALUE in list mode. */
	private _prefsViewName?: string;
	private _prefsPropertyId: string | null = null;
	private _prefsSwimlanePropertyId: BasesPropertyId | null = null;

	/**
	 * True while a card or column drag is in flight. When set, patchColumnCards
	 * skips DOM reordering so Sortable's live drag preview is not disturbed by
	 * re-renders triggered during the drag.
	 */
	private _dragging = false;
	private _activeCardPath: string | null = null;

	constructor(
		controller: QueryController,
		scrollEl: HTMLElement,
		legacyData: LegacyData | null = null,
		private readonly paletteStore: CustomPaletteStore = createMemoryPaletteStore(),
		private readonly settings: KanbanSettings = DEFAULT_SETTINGS,
		private readonly onCloseCallback: (() => void) | null = null,
	) {
		super(controller);
		this.scrollEl = scrollEl;
		this.containerEl = scrollEl.createDiv({ cls: CSS_CLASSES.VIEW_CONTAINER });
		this.legacyData = legacyData;

		// Delegated handler for internal links rendered inside property values.
		// Obsidian's global click handler only covers MarkdownView/TextFileView
		// containers; BasesView does not inherit that, so we wire it up explicitly.
		this.containerEl.on('click', 'a.internal-link', (evt, linkEl) => {
			evt.preventDefault();
			const href = linkEl.getAttribute('data-href') || linkEl.getAttribute('href');
			if (href && this.app) {
				const cardEl = linkEl.closest(`[${DATA_ATTRIBUTES.ENTRY_PATH}]`);
				const sourcePath = cardEl.instanceOf(HTMLElement) ? (cardEl.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH) ?? '') : '';
				void this.app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(evt));
			}
		});

		// Middle-click on internal links inside cards opens the linked note in a
		// background tab — same convention as middle-clicking the card itself.
		this.containerEl.on('auxclick', 'a.internal-link', (evt, linkEl) => {
			if (!evt.instanceOf(MouseEvent) || evt.button !== 1) return;
			evt.preventDefault();
			const href = linkEl.getAttribute('data-href') || linkEl.getAttribute('href');
			if (!href || !this.app) return;
			const cardEl = linkEl.closest(`[${DATA_ATTRIBUTES.ENTRY_PATH}]`);
			const sourcePath = cardEl.instanceOf(HTMLElement) ? (cardEl.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH) ?? '') : '';
			const file = this.app.metadataCache.getFirstLinkpathDest(href, sourcePath);
			if (file) this.openInBackgroundTab(file);
		});

		this.containerEl.on('mouseover', 'a.internal-link', (evt, linkEl) => {
			if (!evt.instanceOf(MouseEvent)) return;
			const href = linkEl.getAttribute('data-href') || linkEl.getAttribute('href');
			if (!href) return;
			const cardEl = linkEl.closest(`[${DATA_ATTRIBUTES.ENTRY_PATH}]`);
			const sourcePath = cardEl.instanceOf(HTMLElement) ? (cardEl.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH) ?? '') : '';
			this.triggerHoverPreview(href, sourcePath, evt, linkEl);
		});

		this._debouncedRender = debounce(() => {
			try {
				this.loadConfig();
				this.render();
			} catch (error) {
				console.error('KanbanView error:', error);
			}
		}, DEBOUNCE_DELAY);
	}

	onDataUpdated(): void {
		this._debouncedRender();
	}

	onSettingsChanged(): void {
		this.fullReset();
		this.render();
	}

	private loadConfig(): void {
		this.groupByPropertyId = this.config.getAsPropertyId('groupByProperty');
		this.swimlaneByPropertyId = this.config.getAsPropertyId('swimlaneByProperty');
		this.cardTitlePropertyId = this.config.getAsPropertyId('cardTitleProperty');
		this.imagePropertyId = this.config.getAsPropertyId('imageProperty');
		this.listMode = this.config.get('listMode') === true || !this.groupByPropertyId;
	}

	private triggerHoverPreview(linktext: string, sourcePath: string, event: MouseEvent, targetEl: HTMLElement): void {
		this.app?.workspace.trigger('hover-link', {
			event,
			source: HOVER_LINK_SOURCE_ID,
			hoverParent: this,
			targetEl,
			linktext,
			sourcePath,
		});
	}

	/**
	 * Composite key used by `_prefs.cardOrders` to disambiguate card order across
	 * swimlanes. When swimlanes are inactive, returns the bare column value so
	 * existing flat-mode persistence continues to round-trip unchanged.
	 */
	private cardOrderKey(swimlaneValue: string | null, columnValue: string): string {
		return swimlaneValue === null ? columnValue : `${swimlaneValue}${SWIMLANE_KEY_SEPARATOR}${columnValue}`;
	}

	private swimlanePrefsKey(groupPropertyId: string, swimlanePropertyId: BasesPropertyId): string {
		return `${groupPropertyId}${SWIMLANE_KEY_SEPARATOR}${swimlanePropertyId}`;
	}

	/**
	 * Load display preferences from config for the given propertyId.
	 * Called once when groupByPropertyId changes; subsequent renders reuse _prefs.
	 */
	private _loadPrefs(propertyId: string, swimlanePropertyId: BasesPropertyId | null): void {
		this._prefsPropertyId = propertyId;
		this._prefsSwimlanePropertyId = swimlanePropertyId;
		const swimlaneScopedKey = swimlanePropertyId ? this.swimlanePrefsKey(propertyId, swimlanePropertyId) : null;

		// Column order — with legacy migration
		const rawOrders = this.config?.get('columnOrders');
		const allOrders = isColumnOrders(rawOrders) ? rawOrders : {};
		let columnOrder = allOrders[propertyId] ?? null;
		const legacyOrder = this.legacyData?.columnOrders[propertyId] ?? null;
		if (!columnOrder && legacyOrder) {
			columnOrder = legacyOrder;
			this.config?.set('columnOrders', {
				...allOrders,
				[propertyId]: legacyOrder,
			});
		}
		this._prefs.columnOrder = columnOrder ? [...columnOrder] : [];

		// Card orders
		const rawCardOrders = this.config?.get('cardOrders');
		const allCardOrders = isCardOrders(rawCardOrders) ? rawCardOrders : {};
		const savedCardOrders = allCardOrders[swimlaneScopedKey ?? propertyId] ?? {};
		this._prefs.cardOrders = Object.fromEntries(Object.entries(savedCardOrders).map(([k, v]) => [k, [...v]]));

		// Column colors — with legacy migration
		const rawColors = this.config?.get('columnColors');
		const allColors = isColumnColors(rawColors) ? rawColors : {};
		let columnColors = allColors[propertyId] ?? null;
		const legacyColors = this.legacyData?.columnColors[propertyId];
		if (!columnColors && legacyColors && Object.keys(legacyColors).length > 0) {
			columnColors = legacyColors;
			this.config?.set('columnColors', {
				...allColors,
				[propertyId]: legacyColors,
			});
		}
		this._prefs.columnColors = columnColors ? { ...columnColors } : {};

		// Collapsed swimlanes — scoped by group+swimlane property; default = none
		// collapsed (lanes start fully expanded so all cards are visible).
		const rawCollapsed = this.config?.get('collapsedLanes');
		const allCollapsed = isCollapsedLanes(rawCollapsed) ? rawCollapsed : {};
		this._prefs.collapsedLanes = new Set(swimlaneScopedKey ? (allCollapsed[swimlaneScopedKey] ?? []) : []);

		// Swimlane order — scoped by group+swimlane property. Same shape as
		// columnOrders (Record<key, string[]>) so isColumnOrders is the appropriate guard.
		const rawSwimlaneOrders = this.config?.get('swimlaneOrders');
		const allSwimlaneOrders = isColumnOrders(rawSwimlaneOrders) ? rawSwimlaneOrders : {};
		this._prefs.swimlaneOrder =
			swimlaneScopedKey && allSwimlaneOrders[swimlaneScopedKey] ? [...allSwimlaneOrders[swimlaneScopedKey]] : [];
	}

	/**
	 * Write _prefs back to config. Called only on user actions (drag-drop,
	 * column remove, color change) — never during renders.
	 *
	 * Change guards skip config.set() when the value hasn't changed, preventing
	 * spurious onDataUpdated() triggers.
	 *
	 * The stored value must be a snapshot, never the live _prefs object. Handing
	 * _prefs straight to set() aliases it into the config: later mutations of
	 * _prefs then also mutate the config value in place, so the guard below ends up
	 * comparing an object with itself, always finds them equal, and never calls
	 * set() again. Obsidian is never told the Base changed, so nothing is written
	 * until the view closes and the config is serialised wholesale — which looks
	 * exactly like "card order only saves on close".
	 */
	private _persistConfigKey<T>(
		key: string,
		guard: (v: unknown) => v is Record<string, T>,
		newValue: T,
		storageKey: string | null = this._prefsPropertyId,
	): void {
		if (!storageKey) return;
		const raw = this.config?.get(key);
		const all: Record<string, T> = guard(raw) ? raw : {};
		if (JSON.stringify(all[storageKey]) !== JSON.stringify(newValue)) {
			this.config?.set(key, { ...all, [storageKey]: structuredClone(newValue) });
		}
	}

	private _persistPrefs(): void {
		if (!this._prefsPropertyId) return;
		const swimlaneScopedKey = this._prefsSwimlanePropertyId
			? this.swimlanePrefsKey(this._prefsPropertyId, this._prefsSwimlanePropertyId)
			: null;

		this._persistConfigKey('columnOrders', isColumnOrders, this._prefs.columnOrder, this._prefsPropertyId);
		this._persistConfigKey(
			'cardOrders',
			isCardOrders,
			this._prefs.cardOrders,
			swimlaneScopedKey ?? this._prefsPropertyId,
		);
		this._persistConfigKey('columnColors', isColumnColors, this._prefs.columnColors, this._prefsPropertyId);

		if (swimlaneScopedKey) {
			this._persistConfigKey('swimlaneOrders', isColumnOrders, this._prefs.swimlaneOrder, swimlaneScopedKey);
			this._persistConfigKey(
				'collapsedLanes',
				isCollapsedLanes,
				Array.from(this._prefs.collapsedLanes),
				swimlaneScopedKey,
			);
		}
	}

	private render(): void {
		try {
			const entries = this.data?.data || [];

			// List mode (no "Group by", or the "Список" toggle): one virtual column
			// holding every card. Its prefs (card order, lanes) are stored under
			// LIST_COLUMN_VALUE instead of a property id.
			const columnPropertyId = this.listMode ? null : this.groupByPropertyId;
			const prefsKey: string = columnPropertyId ?? LIST_COLUMN_VALUE;

			// Swimlane on the same axis as the column group is meaningless — every
			// lane would contain a single populated column. Treat as unset.
			const swimlanePropertyId =
				this.swimlaneByPropertyId && this.swimlaneByPropertyId !== columnPropertyId ? this.swimlaneByPropertyId : null;

			const viewChanged = this.config?.name !== this._prefsViewName;
			const groupChanged = prefsKey !== this._prefsPropertyId;
			if (viewChanged || groupChanged || swimlanePropertyId !== this._prefsSwimlanePropertyId) {
				this._loadPrefs(prefsKey, swimlanePropertyId);
				this._prefsViewName = this.config?.name;
			}
			if (this.listMode) this._prefs.columnOrder = [LIST_COLUMN_VALUE];

			const hasNoEntries = entries.length === 0;
			const hasNoSavedColumns = this._prefs.columnOrder.length === 0;
			if (hasNoEntries && hasNoSavedColumns && !swimlanePropertyId) {
				this.fullReset();
				this.containerEl.createDiv({
					text: EMPTY_STATE_MESSAGES.NO_ENTRIES,
					cls: CSS_CLASSES.EMPTY_STATE,
				});
				return;
			}
			// hasNoEntries && !hasNoSavedColumns: board has saved columns — render them as empty so the user can see and manage them.

			// Build path→entry lookup map for O(1) access in handleCardDrop
			this._entryMap = new Map(entries.map((e: BasesEntry) => [e.file.path, e]));

			// Group entries — 2D when swimlanes are active, 1D otherwise. The
			// column-axis preference logic (order, colors, new-value detection)
			// runs against the union of columns across all lanes, so a single
			// canonical column ordering is shared by every lane.
			const groupedByLane = swimlanePropertyId
				? this.groupEntriesBySwimlaneAndColumn(entries, swimlanePropertyId, columnPropertyId)
				: null;
			const groupedEntries = groupedByLane
				? this.flattenLanes(groupedByLane)
				: this.groupEntriesByProperty(entries, columnPropertyId);
			if (this.listMode && !groupedEntries.has(LIST_COLUMN_VALUE)) groupedEntries.set(LIST_COLUMN_VALUE, []);
			const sortActive = this.hasActiveSort();

			// Drop card order entries that the live data proves wrong before they
			// are applied, so a stale path cannot keep pinning a card's old slot.
			if (
				!sortActive &&
				!this._dragging &&
				this._pruneCardOrders(this.buildLivePathToKey(groupedByLane, groupedEntries))
			) {
				this._persistPrefs();
			}

			// Apply manual card order only when the Base itself is not sorted.
			// When sorting is active, Bases has already ordered `entries`.
			if (!sortActive && groupedByLane) {
				groupedByLane.forEach((columns, laneValue) => {
					columns.forEach((cellEntries, columnValue) => {
						const savedOrder = this._prefs.cardOrders[this.cardOrderKey(laneValue, columnValue)];
						if (savedOrder) {
							columns.set(columnValue, this.applyCardOrder(cellEntries, savedOrder));
						}
					});
				});
			} else if (!sortActive) {
				groupedEntries.forEach((columnEntries, value) => {
					const savedOrder = this._prefs.cardOrders[this.cardOrderKey(null, value)];
					if (savedOrder) {
						groupedEntries.set(value, this.applyCardOrder(columnEntries, savedOrder));
					}
				});
			}

			// Merge any newly-seen column values into prefs and persist eagerly.
			// This is the only place render() calls _persistPrefs(), and only when
			// new columns appear — not on every render pass.
			const liveValues = Array.from(groupedEntries.keys());
			const liveValueSet = new Set(liveValues);
			let shouldPersistColumnOrder = false;
			if (this._prefs.columnOrder.includes(UNCATEGORIZED_LABEL) && !liveValueSet.has(UNCATEGORIZED_LABEL)) {
				this._prefs.columnOrder = this._prefs.columnOrder.filter((value) => value !== UNCATEGORIZED_LABEL);
				shouldPersistColumnOrder = true;
			}
			const newValues = liveValues.filter((v) => !this._prefs.columnOrder.includes(v));
			if (newValues.length > 0) {
				const isInitialOrder = this._prefs.columnOrder.length === 0;
				// No prior order — sort alphabetically as the initial ordering
				this._prefs.columnOrder = isInitialOrder ? [...newValues].sort() : [...this._prefs.columnOrder, ...newValues];
				shouldPersistColumnOrder = true;
			}
			if (shouldPersistColumnOrder && !this.listMode) {
				this._persistPrefs();
			}

			const orderedValues = this.getOrderedColumnValues(liveValues);
			this._columnColorOrder = [...orderedValues];

			const currentOrderKey = JSON.stringify(this.config?.getOrder() ?? []);
			const orderChanged = currentOrderKey !== this._lastOrderKey;
			this._lastOrderKey = currentOrderKey;

			const currentWrapValue = this.config?.get('wrapPropertyValues') !== false;
			const wrapChanged = currentWrapValue !== this._lastWrapValue;
			this._lastWrapValue = currentWrapValue;

			const currentCardTitlePropertyId = this.cardTitlePropertyId;
			const cardTitleChanged = currentCardTitlePropertyId !== this._lastCardTitlePropertyId;
			this._lastCardTitlePropertyId = currentCardTitlePropertyId;

			const currentImagePropertyId = this.imagePropertyId;
			const imagePropertyChanged = currentImagePropertyId !== this._lastImagePropertyId;
			this._lastImagePropertyId = currentImagePropertyId;

			const currentImageFit = this.config?.get('imageFit') === 'contain' ? 'contain' : 'cover';
			const imageFitChanged = currentImageFit !== this._lastImageFit;
			this._lastImageFit = currentImageFit;

			const rawRatio = Number(this.config?.get('imageAspectRatio'));
			const currentImageAspectRatio = Number.isFinite(rawRatio) && rawRatio > 0 ? rawRatio : 0.5;
			const imageAspectRatioChanged = currentImageAspectRatio !== this._lastImageAspectRatio;
			this._lastImageAspectRatio = currentImageAspectRatio;

			const currentSwimlanePropertyId = swimlanePropertyId;
			const swimlanePropertyChanged = currentSwimlanePropertyId !== this._lastSwimlanePropertyId;
			this._lastSwimlanePropertyId = currentSwimlanePropertyId;

			const currentQuickAddFolder = this.getQuickAddFolder();
			const quickAddFolderChanged = currentQuickAddFolder !== this._lastQuickAddFolder;
			this._lastQuickAddFolder = currentQuickAddFolder;

			this._hiddenCardColumns = this.readHiddenCardColumns();
			const currentHiddenKey = JSON.stringify([...this._hiddenCardColumns].sort());
			const hiddenChanged = currentHiddenKey !== this._lastHiddenKey;
			this._lastHiddenKey = currentHiddenKey;

			this.applyColumnLayout();

			const existingBoard = this.containerEl.querySelector<HTMLElement>(`.${CSS_CLASSES.BOARD}`);
			const optionsChanged =
				hiddenChanged ||
				orderChanged ||
				wrapChanged ||
				cardTitleChanged ||
				imagePropertyChanged ||
				imageFitChanged ||
				imageAspectRatioChanged ||
				swimlanePropertyChanged ||
				quickAddFolderChanged;

			const lanes = new Map<string | null, Map<string, BasesEntry[]>>();
			if (groupedByLane) {
				groupedByLane.forEach((v, k) => lanes.set(k, v));
			} else {
				lanes.set(null, groupedEntries);
			}
			const hasSwimlanes = groupedByLane !== null;
			const existingIsSwimlane = existingBoard?.classList.contains(CSS_CLASSES.BOARD_WITH_SWIMLANES) ?? false;
			const existingIsList = existingBoard?.classList.contains(CSS_CLASSES.BOARD_LIST_MODE) ?? false;
			const modeChanged = hasSwimlanes !== existingIsSwimlane || this.listMode !== existingIsList;

			// A column is "globally empty" when no entry has its value anywhere on the
			// board — across every swimlane, not just one. Such columns only persist
			// because they're saved in columnOrder, so they get a remove button.
			// groupedEntries is the board-wide flat map (lanes merged), so a value
			// absent from it has zero entries board-wide. Stored on the instance so it
			// reaches components via _buildColumnCtx rather than threaded positionally.
			this._globallyEmptyColumns = new Set(
				orderedValues.filter((value) => (groupedEntries.get(value)?.length ?? 0) === 0),
			);

			if (!existingBoard || viewChanged || modeChanged || groupChanged || optionsChanged) {
				this.fullRebuild(orderedValues, lanes, hasSwimlanes);
			} else {
				this.patchBoard(orderedValues, lanes, hasSwimlanes);
			}
			this.reapplyActiveCard();
		} catch (error) {
			console.error('KanbanView error:', error);
		}
	}

	private destroySortables(): void {
		this._columnSortables.forEach((s) => s.destroy());
		this._columnSortables.clear();
		if (this.swimlaneSortable) {
			this.swimlaneSortable.destroy();
			this.swimlaneSortable = null;
		}
		this.swimlaneColumnSortables.forEach((s) => s.destroy());
		this.swimlaneColumnSortables.clear();
		this._deferredSortableListeners.forEach(({ el, handler }) => {
			el.removeEventListener('pointerdown', handler);
		});
		this._deferredSortableListeners.clear();
	}

	private fullReset(): void {
		this.containerEl.empty();
		this.destroySortables();
		this._entryMap.clear();
	}

	private fullRebuild(
		orderedColumnValues: string[],
		lanes: Map<string | null, Map<string, BasesEntry[]>>,
		hasSwimlanes: boolean,
	): void {
		this.containerEl.empty();
		this.containerEl.classList.toggle(CSS_CLASSES.VIEW_CONTAINER_WITH_SWIMLANES, hasSwimlanes);
		this.destroySortables();
		const boardEl = this.containerEl.createDiv({
			cls: hasSwimlanes ? `${CSS_CLASSES.BOARD} ${CSS_CLASSES.BOARD_WITH_SWIMLANES}` : CSS_CLASSES.BOARD,
		});
		boardEl.classList.toggle(CSS_CLASSES.BOARD_LIST_MODE, this.listMode);

		if (hasSwimlanes) {
			const liveLaneValues = [...lanes.keys()].filter((k): k is string => k !== null);
			// Merge any newly-seen lane values into prefs once, on first observation.
			// Mirrors the column-order init in render() — alphabetical for the
			// initial save, append for subsequent additions. Persisted eagerly so
			// the order survives a reload even before the user reorders manually.
			const newLaneValues = liveLaneValues.filter((v) => !this._prefs.swimlaneOrder.includes(v));
			if (newLaneValues.length > 0) {
				const isInitialOrder = this._prefs.swimlaneOrder.length === 0;
				if (isInitialOrder) {
					this._prefs.swimlaneOrder = this._sortSwimlaneValues(newLaneValues);
				} else {
					this._prefs.swimlaneOrder = [...this._prefs.swimlaneOrder, ...newLaneValues];
				}
				this._persistPrefs();
			}

			const orderedLanes = this.getOrderedSwimlaneValues(liveLaneValues);
			orderedLanes.forEach((laneValue) => {
				const laneEntries = lanes.get(laneValue) ?? new Map<string, BasesEntry[]>();
				const laneEl = this._buildSwimlaneElement(laneValue, laneEntries, orderedColumnValues);
				boardEl.appendChild(laneEl);
				const bodyEl = laneEl.querySelector<HTMLElement>(`.${CSS_CLASSES.SWIMLANE_BODY}`);
				if (bodyEl) this.swimlaneColumnSortables.set(laneValue, this._createColumnSortable(bodyEl));
			});

			boardEl.appendChild(this.createAddLaneButton());
			this.initializeSwimlaneSortable(boardEl);
		} else {
			const colEntries = lanes.get(null) ?? new Map<string, BasesEntry[]>();
			orderedColumnValues.forEach((colValue) => {
				const colEl = this.createColumn(colValue, colEntries.get(colValue) ?? []);
				boardEl.appendChild(colEl);
				const cardBody = colEl.querySelector<HTMLElement>(
					`.${CSS_CLASSES.COLUMN_BODY}[${DATA_ATTRIBUTES.SORTABLE_CONTAINER}]`,
				);
				if (cardBody) this.attachCardSortable(cardBody, this.cardOrderKey(null, colValue));
			});
			this.swimlaneColumnSortables.set(null, this._createColumnSortable(boardEl));
		}
	}

	private _buildRowCtx(): RowRenderCtx {
		return {
			...this._buildColumnCtx(),
			collapsedLanes: this._prefs.collapsedLanes,
			laneLabel: (laneValue) => this.laneLabel(laneValue),
		};
	}

	private _buildRowCallbacks(): RowCallbacks {
		return {
			...this._buildColumnCallbacks(),
			onToggleCollapsed: (laneVal, laneEl, toggleBtn) => this.toggleSwimlaneCollapsed(laneVal, laneEl, toggleBtn),
			attachCardSortable: (body, key) => this.attachCardSortable(body, key),
			cardOrderKey: (laneVal, colVal) => this.cardOrderKey(laneVal, colVal),
			onRemoveLane: (laneVal, laneEl) => this.removeLane(laneVal, laneEl),
		};
	}

	private _buildSwimlaneElement(
		laneValue: string,
		laneEntries: Map<string, BasesEntry[]>,
		orderedColumnValues: string[],
	): HTMLElement {
		return buildSwimlaneElementEl(
			laneValue,
			laneEntries,
			orderedColumnValues,
			this._buildRowCtx(),
			this._buildRowCallbacks(),
		);
	}

	private _createColumnSortable(containerEl: HTMLElement): Sortable {
		return new Sortable(containerEl, {
			animation: SORTABLE_CONFIG.ANIMATION_DURATION,
			handle: `.${CSS_CLASSES.COLUMN_DRAG_HANDLE}`,
			draggable: `.${CSS_CLASSES.COLUMN}`,
			ghostClass: CSS_CLASSES.COLUMN_GHOST,
			dragClass: CSS_CLASSES.COLUMN_DRAGGING,
			onStart: () => {
				this._dragging = true;
			},
			onEnd: (evt: Sortable.SortableEvent) => {
				this._dragging = false;
				try {
					this.handleSwimlaneColumnDrop(evt);
				} catch (error) {
					console.error('KanbanView: error handling column drop', error);
				}
			},
		});
	}

	private initializeSwimlaneSortable(boardEl: HTMLElement): void {
		if (this.swimlaneSortable) {
			this.swimlaneSortable.destroy();
			this.swimlaneSortable = null;
		}

		this.swimlaneSortable = new Sortable(boardEl, {
			animation: SORTABLE_CONFIG.ANIMATION_DURATION,
			// The whole lane header is the grip (Notion-style); buttons inside it
			// stay clickable.
			handle: `.${CSS_CLASSES.SWIMLANE_HEADER}`,
			filter: `.${CSS_CLASSES.SWIMLANE_TOGGLE}, .${CSS_CLASSES.SWIMLANE_REMOVE_BTN}`,
			preventOnFilter: false,
			draggable: `.${CSS_CLASSES.SWIMLANE}`,
			ghostClass: CSS_CLASSES.SWIMLANE_GHOST,
			dragClass: CSS_CLASSES.SWIMLANE_DRAGGING,
			onStart: () => {
				this._dragging = true;
			},
			onEnd: () => {
				this._dragging = false;
				this.handleSwimlaneDrop(boardEl);
			},
		});
	}

	private handleSwimlaneDrop(boardEl: HTMLElement): void {
		const lanes = boardEl.querySelectorAll(`.${CSS_CLASSES.SWIMLANE}`);
		const order = Array.from(lanes)
			.map((lane) => lane.getAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE))
			.filter((v): v is string => v !== null);
		this._prefs.swimlaneOrder = order;
		this._persistPrefs();
	}

	private handleSwimlaneColumnDrop(evt: Sortable.SortableEvent): void {
		if (!this._prefsPropertyId || !evt.to.instanceOf(HTMLElement)) return;

		const order = Array.from(evt.to.children)
			.filter(
				(child): child is HTMLElement => child.instanceOf(HTMLElement) && child.classList.contains(CSS_CLASSES.COLUMN),
			)
			.map((col) => col.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE))
			.filter((v): v is string => v !== null);

		if (order.length === 0) return;

		this._prefs.columnOrder = order;
		this._persistPrefs();
		this.render();
	}

	private patchBoard(
		orderedColumnValues: string[],
		lanes: Map<string | null, Map<string, BasesEntry[]>>,
		hasSwimlanes: boolean,
	): void {
		const boardEl = this.containerEl.querySelector<HTMLElement>(`.${CSS_CLASSES.BOARD}`);
		if (!boardEl) {
			console.error('KanbanView: patchBoard called but board element not found; skipping patch');
			return;
		}

		// Card rebuilds and DOM re-parenting can clamp scrollTop. Capture up-front
		// keyed by cardOrderKey(laneValue, colValue) and restore after layout settles.
		const scrollPositions = new Map<string, number>();
		boardEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`).forEach((body) => {
			const colEl = body.closest<HTMLElement>(`.${CSS_CLASSES.COLUMN}`);
			const colVal = colEl?.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE);
			const laneEl = body.closest<HTMLElement>(`.${CSS_CLASSES.SWIMLANE}`);
			const laneVal = laneEl?.getAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE) ?? null;
			if (colVal) scrollPositions.set(this.cardOrderKey(laneVal, colVal), body.scrollTop);
		});

		if (hasSwimlanes) {
			const liveLaneValues = [...lanes.keys()].filter((k): k is string => k !== null);
			// Merge any newly-seen lane values into prefs.
			const newLaneValues = liveLaneValues.filter((v) => !this._prefs.swimlaneOrder.includes(v));
			if (newLaneValues.length > 0) {
				const isInitialOrder = this._prefs.swimlaneOrder.length === 0;
				if (isInitialOrder) {
					this._prefs.swimlaneOrder = this._sortSwimlaneValues(newLaneValues);
				} else {
					this._prefs.swimlaneOrder = [...this._prefs.swimlaneOrder, ...newLaneValues];
				}
				this._persistPrefs();
			}

			const orderedLanes = this.getOrderedSwimlaneValues(liveLaneValues);
			const newLaneSet = new Set(orderedLanes);

			// Index existing lanes
			const existingLanes = new Map<string, HTMLElement>();
			boardEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.SWIMLANE}`).forEach((laneEl) => {
				const val = laneEl.getAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE);
				if (val !== null) existingLanes.set(val, laneEl);
			});

			// Remove lanes not in new set
			existingLanes.forEach((laneEl, laneValue) => {
				if (!newLaneSet.has(laneValue)) {
					const colSortable = this.swimlaneColumnSortables.get(laneValue);
					if (colSortable) {
						colSortable.destroy();
						this.swimlaneColumnSortables.delete(laneValue);
					}
					orderedColumnValues.forEach((colVal) => {
						const key = this.cardOrderKey(laneValue, colVal);
						const s = this._columnSortables.get(key);
						if (s) {
							s.destroy();
							this._columnSortables.delete(key);
						}
					});
					laneEl.remove();
					existingLanes.delete(laneValue);
				}
			});

			// Patch or create lanes
			orderedLanes.forEach((laneValue) => {
				const laneEntries = lanes.get(laneValue) ?? new Map<string, BasesEntry[]>();
				if (!existingLanes.has(laneValue)) {
					const laneEl = this._buildSwimlaneElement(laneValue, laneEntries, orderedColumnValues);
					boardEl.appendChild(laneEl);
					existingLanes.set(laneValue, laneEl);
					const bodyEl = laneEl.querySelector<HTMLElement>(`.${CSS_CLASSES.SWIMLANE_BODY}`);
					if (bodyEl) {
						this.swimlaneColumnSortables.set(laneValue, this._createColumnSortable(bodyEl));
					} else {
						console.error('KanbanView: swimlane body element not found; column sorting will be broken', laneValue);
					}
				} else {
					const laneEl = existingLanes.get(laneValue);
					if (laneEl) {
						// Update lane count
						const countEl = laneEl.querySelector(`.${CSS_CLASSES.SWIMLANE_COUNT}`);
						const count = countLaneEntries(laneEntries, orderedColumnValues);
						if (countEl) countEl.textContent = `${count}`;
						syncLaneRemoveButton(laneEl, laneValue, count, this._buildRowCallbacks());
						// Patch columns within lane body
						const bodyEl = laneEl.querySelector<HTMLElement>(`.${CSS_CLASSES.SWIMLANE_BODY}`);
						if (bodyEl) this._patchColumns(bodyEl, orderedColumnValues, laneEntries, laneValue);
					}
				}
			});

			// Re-order lanes in the DOM
			orderedLanes.forEach((laneValue) => {
				const laneEl = existingLanes.get(laneValue);
				if (laneEl) boardEl.appendChild(laneEl);
			});
			boardEl.appendChild(
				boardEl.querySelector<HTMLElement>(`.${CSS_CLASSES.ADD_LANE_BTN}`) ?? this.createAddLaneButton(),
			);

			if (!this.swimlaneSortable) this.initializeSwimlaneSortable(boardEl);
		} else {
			// Null lane: columns are direct children of boardEl
			const colEntries = lanes.get(null) ?? new Map<string, BasesEntry[]>();
			this._patchColumns(boardEl, orderedColumnValues, colEntries, null);
		}

		// Defer scroll restoration to the next frame so layout has finalized.
		// Synchronous scrollTop assignment can be clamped when a transient layout
		// pass reports a smaller scrollHeight (e.g. image-backed cards not yet laid out).
		window.requestAnimationFrame(() => {
			try {
				boardEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`).forEach((body) => {
					const colEl = body.closest<HTMLElement>(`.${CSS_CLASSES.COLUMN}`);
					const colVal = colEl?.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE);
					const laneEl = body.closest<HTMLElement>(`.${CSS_CLASSES.SWIMLANE}`);
					const laneVal = laneEl?.getAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE) ?? null;
					if (colVal) {
						const top = scrollPositions.get(this.cardOrderKey(laneVal, colVal));
						if (top !== undefined) body.scrollTop = top;
					}
				});
			} catch (error) {
				console.error('KanbanView: error restoring scroll positions', error);
			}
		});
	}

	private _patchColumns(
		containerEl: HTMLElement,
		orderedColumnValues: string[],
		groupedEntries: Map<string, BasesEntry[]>,
		laneValue: string | null,
	): void {
		// Index existing columns
		const existingColumns = new Map<string, HTMLElement>();
		containerEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.COLUMN}`).forEach((col) => {
			const val = col.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE);
			if (val !== null) existingColumns.set(val, col);
		});

		const newColSet = new Set(orderedColumnValues);

		// Remove columns not in the new ordered set
		existingColumns.forEach((colEl, colValue) => {
			if (!newColSet.has(colValue)) {
				const key = this.cardOrderKey(laneValue, colValue);
				const s = this._columnSortables.get(key);
				if (s) {
					s.destroy();
					this._columnSortables.delete(key);
				}
				// A column whose card Sortable was still deferred (never dragged) lives
				// only in _deferredSortableListeners; clear it so removing the column
				// doesn't leak the detached card body and its pointerdown handler.
				const deferred = this._deferredSortableListeners.get(key);
				if (deferred) {
					deferred.el.removeEventListener('pointerdown', deferred.handler);
					this._deferredSortableListeners.delete(key);
				}
				colEl.remove();
				existingColumns.delete(colValue);
			}
		});

		// Add new columns or patch existing
		const columnColors = this._buildColumnCtx().prefs.columnColors;
		orderedColumnValues.forEach((colValue) => {
			const entries = groupedEntries.get(colValue) ?? [];
			if (!existingColumns.has(colValue)) {
				const colEl = this.createColumn(colValue, entries, { swimlaneValue: laneValue });
				containerEl.appendChild(colEl);
				existingColumns.set(colValue, colEl);
				const cardBody = colEl.querySelector<HTMLElement>(
					`.${CSS_CLASSES.COLUMN_BODY}[${DATA_ATTRIBUTES.SORTABLE_CONTAINER}]`,
				);
				if (cardBody) {
					const key = this.cardOrderKey(laneValue, colValue);
					const attachOnce = () => {
						this.attachCardSortable(cardBody, key);
						this._deferredSortableListeners.delete(key);
						cardBody.removeEventListener('pointerdown', attachOnce);
					};
					cardBody.addEventListener('pointerdown', attachOnce);
					this._deferredSortableListeners.set(key, {
						el: cardBody,
						handler: attachOnce,
					});
				} else {
					console.warn('KanbanView: column body not found for new column; card drag will not work', colValue);
				}
			} else {
				const colEl = existingColumns.get(colValue);
				if (colEl) {
					this.applyColumnColor(colEl, columnColors[colValue] ?? null);
					this.patchColumnCards(colEl, entries);
				}
			}
		});

		// Re-order columns in the DOM to match orderedColumnValues
		orderedColumnValues.forEach((colValue) => {
			const colEl = existingColumns.get(colValue);
			if (colEl) containerEl.appendChild(colEl);
		});
	}

	private _computeCardFingerprint(entry: BasesEntry): string {
		return computeCardFingerprint(entry, this._buildCardCtx());
	}

	private patchColumnCards(columnEl: HTMLElement, newEntries: BasesEntry[]): void {
		patchColumnCardsEl(columnEl, newEntries, this._buildColumnCtx(), this._buildColumnCallbacks());
	}

	private groupEntriesByProperty(entries: BasesEntry[], propertyId: BasesPropertyId | null): Map<string, BasesEntry[]> {
		const grouped = new Map<string, BasesEntry[]>();
		if (!propertyId) {
			grouped.set(LIST_COLUMN_VALUE, [...entries]);
			return grouped;
		}

		entries.forEach((entry) => {
			try {
				const values = getPropertyGroupValues(entry.getValue(propertyId), this.settings.multiValueGrouping);
				values.forEach((value) => ensureGroupExists(grouped, value).push(entry));
			} catch (error) {
				console.warn('Error processing entry:', entry.file.path, error);
				const uncategorizedGroup = ensureGroupExists(grouped, UNCATEGORIZED_LABEL);
				uncategorizedGroup.push(entry);
			}
		});

		return grouped;
	}

	/**
	 * Two-axis bucketing: swimlane → column → entries. Entries that fail to read
	 * either property fall through to UNCATEGORIZED_LABEL on the offending axis.
	 */
	private groupEntriesBySwimlaneAndColumn(
		entries: BasesEntry[],
		swimlanePropertyId: BasesPropertyId,
		columnPropertyId: BasesPropertyId | null,
	): Map<string, Map<string, BasesEntry[]>> {
		const grouped = new Map<string, Map<string, BasesEntry[]>>();

		const ensureLane = (laneKey: string): Map<string, BasesEntry[]> => {
			const existing = grouped.get(laneKey);
			if (existing) return existing;
			const lane = new Map<string, BasesEntry[]>();
			grouped.set(laneKey, lane);
			return lane;
		};

		entries.forEach((entry) => {
			let laneKey = UNCATEGORIZED_LABEL;
			let columnKeys = [columnPropertyId ? UNCATEGORIZED_LABEL : LIST_COLUMN_VALUE];
			try {
				laneKey = normalizePropertyValue(entry.getValue(swimlanePropertyId));
			} catch (error) {
				console.warn('Error reading swimlane property for entry:', entry.file.path, error);
			}
			try {
				if (columnPropertyId) {
					columnKeys = getPropertyGroupValues(entry.getValue(columnPropertyId), this.settings.multiValueGrouping);
				}
			} catch (error) {
				console.warn('Error reading column property for entry:', entry.file.path, error);
			}
			const lane = ensureLane(laneKey);
			columnKeys.forEach((columnKey) => ensureGroupExists(lane, columnKey).push(entry));
		});

		return grouped;
	}

	private toggleSwimlaneCollapsed(laneValue: string, laneEl: HTMLElement, toggleBtn: HTMLElement): void {
		const willCollapse = !this._prefs.collapsedLanes.has(laneValue);
		if (willCollapse) this._prefs.collapsedLanes.add(laneValue);
		else this._prefs.collapsedLanes.delete(laneValue);
		laneEl.classList.toggle(CSS_CLASSES.SWIMLANE_COLLAPSED, willCollapse);
		updateSwimlaneToggleEl(toggleBtn, willCollapse);
		this._persistPrefs();
	}

	private _sortSwimlaneValues(values: string[]): string[] {
		return sortSwimlaneValues(values);
	}

	private getOrderedSwimlaneValues(liveValues: string[]): string[] {
		return getOrderedSwimlaneValuesEl(liveValues, this._prefs.swimlaneOrder);
	}

	/**
	 * Flatten a lane→column→entries map into the column→entries shape the
	 * single-axis render path expects, preserving union of column values across
	 * all lanes so empty cells still render as empty bodies.
	 */
	private flattenLanes(byLane: Map<string, Map<string, BasesEntry[]>>): Map<string, BasesEntry[]> {
		const flat = new Map<string, BasesEntry[]>();
		byLane.forEach((columns) => {
			columns.forEach((entries, columnValue) => {
				const existing = flat.get(columnValue);
				if (existing) existing.push(...entries);
				else flat.set(columnValue, [...entries]);
			});
		});
		return flat;
	}

	private _buildColumnCtx(): ColumnRenderCtx {
		const columnColors = { ...this._prefs.columnColors };
		if (this.settings.autoColumnColors && !this.listMode) {
			const palette = this.paletteStore.get().filter((spec) => parseColorSpec(spec) !== null);
			this._columnColorOrder.forEach((value, index) => {
				if (!columnColors[value] && palette.length > 0) columnColors[value] = palette[index % palette.length];
			});
		}
		return {
			doc: this.containerEl.doc,
			card: this._buildCardCtx(),
			cardCb: this._buildCardCallbacks(),
			prefs: { columnColors },
			dragging: this._dragging,
			cardFingerprints: this._cardFingerprints,
			globallyEmptyColumns: this._globallyEmptyColumns,
			columnLabel: (value) => this.columnLabel(value),
			listMode: this.listMode,
			hiddenCardColumns: this._hiddenCardColumns,
		};
	}

	private _buildColumnCallbacks(): ColumnCallbacks {
		return {
			applyColumnColor: (el, name) => this.applyColumnColor(el, name),
			onColorPickerClick: (anchor, col, val) => this.openColorPicker(anchor, col, val),
			onRemoveColumn: (val, el) => this.removeColumn(val, el),
			createAddButton: (colVal, laneVal) => this.createAddButton(colVal, laneVal),
			getQuickAddFolder: () => this.getQuickAddFolder(),
			onNewTask: (title, colVal, laneVal) => this.createNewTask(title, colVal, laneVal),
			onToggleHiddenCards: (colVal) => this.toggleHiddenCards(colVal),
		};
	}

	private createColumn(
		value: string,
		entries: BasesEntry[],
		options: { swimlaneValue?: string | null } = {},
	): HTMLElement {
		return createColumnEl(value, entries, options, this._buildColumnCtx(), this._buildColumnCallbacks());
	}

	private _buildCardCtx(): CardRenderCtx {
		return {
			app: this.app,
			component: this,
			doc: this.containerEl.doc,
			groupByPropertyId: this.listMode ? null : this.groupByPropertyId,
			cardTitlePropertyId: this.cardTitlePropertyId,
			imagePropertyId: this.imagePropertyId,
			imageFit: this._lastImageFit ?? 'cover',
			imageAspectRatio: this._lastImageAspectRatio ?? 0.5,
			wrapValues: this._lastWrapValue ?? true,
			showContentIcon: this.settings.showContentIcon,
			order: this.config?.getOrder() ?? [],
			getDisplayName: (id) => this.config?.getDisplayName(id) ?? id,
		};
	}

	private _buildCardCallbacks(): CardCallbacks {
		return {
			onHoverPreview: (lt, sp, e, el) => this.triggerHoverPreview(lt, sp, e, el),
			onSetActiveCard: (path) => this.setActiveCard(path),
			onOpenInBackgroundTab: (file) => this.openInBackgroundTab(file),
			onRenamed: (oldPath, newPath) => this.handleCardPathChanged(oldPath, newPath),
			onDuplicated: (originalPath, copyPath) => this.handleCardDuplicated(originalPath, copyPath),
		};
	}

	private createCard(entry: BasesEntry): HTMLElement {
		return createCardEl(entry, this._buildCardCtx(), this._buildCardCallbacks());
	}

	private applyColumnColor(columnEl: HTMLElement, colorName: string | null): void {
		applyColumnColorEl(columnEl, colorName);
	}

	private openColorPicker(anchorEl: HTMLElement, columnEl: HTMLElement, columnValue: string): void {
		this.closeColorPicker();
		// The same column value is rendered once per swimlane; color them all.
		const applyAll = (spec: string | null) => {
			const els = Array.from(this.containerEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.COLUMN}`)).filter(
				(el) => el.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE) === columnValue,
			);
			(els.length ? els : [columnEl]).forEach((el) => this.applyColumnColor(el, spec));
		};
		this.activeColorPicker = openColorPopover({
			anchorEl,
			current: this._prefs.columnColors[columnValue] ?? null,
			palette: this.paletteStore,
			onPreview: applyAll,
			onCommit: (spec) => {
				applyAll(spec);
				if (spec) this._prefs.columnColors[columnValue] = spec;
				else delete this._prefs.columnColors[columnValue];
				this._persistPrefs();
			},
			onClose: () => {
				this.activeColorPicker = null;
			},
		});
	}

	private closeColorPicker(): void {
		this.activeColorPicker?.close();
		this.activeColorPicker = null;
	}

	private getQuickAddFolder(): string | null {
		const raw = this.config?.get('quickAddFolder');
		if (typeof raw !== 'string') return null;
		const trimmed = raw.trim();
		if (!trimmed) return null;
		return normalizePath(trimmed);
	}

	private async getViewFilters(): Promise<unknown> {
		const configured = this.config?.get('filters');
		if (configured) return configured;
		const file = this.app?.workspace.getActiveFile();
		if (!file || file.extension !== 'base') return null;
		try {
			const base: unknown = parseYaml(await this.app.vault.read(file));
			if (!isRecord(base) || !Array.isArray(base.views)) return null;
			const view: unknown = base.views.find(
				(candidate) => isRecord(candidate) && candidate.type === this.type && candidate.name === this.config?.name,
			);
			if (!isRecord(view)) return null;
			return { and: [base.filters, view.filters] };
		} catch (error) {
			console.error('Could not read Base filters for quick add:', error);
			return null;
		}
	}

	private _buildQuickAddCtx(): QuickAddCtx {
		return {
			app: this.app,
			doc: this.containerEl.doc,
			prefsPropertyId: this.listMode ? null : this.groupByPropertyId,
			prefsSwimlanePropertyId: this._prefsSwimlanePropertyId,
			quickAddFolder: this.getQuickAddFolder(),
			getViewFilters: () => (this.listMode ? this.getViewFilters() : Promise.resolve(null)),
		};
	}

	private _buildQuickAddCallbacks(): QuickAddCallbacks {
		return {
			createFileForView: (path, setFm) => this.createFileForView(path, setFm),
		};
	}

	private createAddButton(columnValue: string, swimlaneValue: string | null): HTMLElement {
		return createAddButtonEl(columnValue, swimlaneValue, this._buildQuickAddCtx(), this._buildQuickAddCallbacks());
	}

	private async createQuickAddCard(title: string, columnValue: string, swimlaneValue: string | null): Promise<void> {
		return createQuickAddCardEl(
			title,
			columnValue,
			swimlaneValue,
			this._buildQuickAddCtx(),
			this._buildQuickAddCallbacks(),
		);
	}

	private closeNativeNewItemPopover(): void {
		closeNativeNewItemPopoverEl(this.containerEl.doc);
	}

	/**
	 * Values from the "Скрывать карточки в колонках" option. Matching ignores
	 * case and surrounding spaces so "выполнена" hides the "Выполнена" column.
	 * Stored with the user's spelling; resolved against live column values.
	 */
	private readHiddenCardColumns(): Set<string> {
		const raw = this.config?.get('hiddenCardColumns');
		const wanted = new Set(
			(Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [])
				.filter((v): v is string => typeof v === 'string')
				.map((v) => v.trim().toLowerCase())
				.filter((v) => v !== ''),
		);
		const result = new Set<string>();
		if (wanted.size === 0) return result;
		for (const value of this._prefs.columnOrder) {
			if (wanted.has(value.trim().toLowerCase())) result.add(value);
		}
		return result;
	}

	private toggleHiddenCards(columnValue: string): void {
		const raw = this.config?.get('hiddenCardColumns');
		const current = (Array.isArray(raw) ? raw : []).filter((v): v is string => typeof v === 'string');
		const key = columnValue.trim().toLowerCase();
		const isHidden = current.some((v) => v.trim().toLowerCase() === key);
		const next = isHidden ? current.filter((v) => v.trim().toLowerCase() !== key) : [...current, columnValue];
		this.config?.set('hiddenCardColumns', next);
		this.render();
	}

	private applyColumnLayout(): void {
		const fit = this.config?.get('fitColumns') === true;
		const raw = Number(this.config?.get('columnWidth'));
		const fallback = this.listMode ? COLUMN_WIDTH.DEFAULT_LIST : COLUMN_WIDTH.DEFAULT;
		const width =
			Number.isFinite(raw) && raw > 0 ? Math.min(COLUMN_WIDTH.MAX, Math.max(COLUMN_WIDTH.MIN, raw)) : fallback;
		this.containerEl.style.setProperty('--obk-column-width', `${width}px`);
		this.containerEl.classList.toggle(CSS_CLASSES.VIEW_CONTAINER_FIT, fit);
		this.containerEl.classList.toggle(
			CSS_CLASSES.VIEW_CONTAINER_SHOW_ALL_CARDS,
			this.config?.get('showAllCards') === true,
		);
		this.containerEl.classList.toggle(
			CSS_CLASSES.VIEW_CONTAINER_HIDE_PROPERTY_LABELS,
			this.config?.get('hidePropertyLabels') === true,
		);
	}

	/** Keep a renamed card in its manual slot (card order is stored by path). */
	private handleCardPathChanged(oldPath: string, newPath: string): void {
		let changed = false;
		for (const [key, paths] of Object.entries(this._prefs.cardOrders)) {
			const idx = paths.indexOf(oldPath);
			if (idx === -1) continue;
			const next = [...paths];
			next[idx] = newPath;
			this._prefs.cardOrders[key] = next;
			changed = true;
		}
		if (changed) this._persistPrefs();
	}

	/** Place a duplicated card right below its original (Notion behaviour). */
	private handleCardDuplicated(originalPath: string, copyPath: string): void {
		let changed = false;
		for (const [key, paths] of Object.entries(this._prefs.cardOrders)) {
			const idx = paths.indexOf(originalPath);
			if (idx === -1 || paths.includes(copyPath)) continue;
			const next = [...paths];
			next.splice(idx + 1, 0, copyPath);
			this._prefs.cardOrders[key] = next;
			changed = true;
		}
		if (changed) this._persistPrefs();
	}

	/** Display label for a property's name (uses the Base's display name). */
	private propertyLabel(propertyId: BasesPropertyId | null): string {
		if (!propertyId) return '';
		const display = this.config?.getDisplayName(propertyId);
		return display || parsePropertyId(propertyId).name;
	}

	private columnLabel(value: string): string {
		if (value === LIST_COLUMN_VALUE) return this.config?.name || UI_TEXT.LIST_TITLE;
		if (value === UNCATEGORIZED_LABEL) return UI_TEXT.emptyValueLabel(this.propertyLabel(this.groupByPropertyId));
		return value;
	}

	private laneLabel(value: string): string {
		if (value === UNCATEGORIZED_LABEL) return UI_TEXT.emptyValueLabel(this.propertyLabel(this._prefsSwimlanePropertyId));
		return value;
	}

	/**
	 * Folder for notes created with "+ Новая задача": the configured
	 * "Add card to column folder", otherwise the folder most of the board's
	 * notes already live in, otherwise Obsidian's default location (null).
	 */
	private resolveNewTaskFolder(): string | null {
		const configured = this.getQuickAddFolder();
		if (configured) return configured;
		const counts = new Map<string, number>();
		for (const entry of this.data?.data ?? []) {
			const folder = entry.file.parent?.path ?? '';
			counts.set(folder, (counts.get(folder) ?? 0) + 1);
		}
		let best: string | null = null;
		let bestCount = 0;
		counts.forEach((count, folder) => {
			if (count > bestCount) {
				best = folder;
				bestCount = count;
			}
		});
		// Notes at the vault root: let Obsidian's default location decide.
		if (best === null || best === '' || best === '/') return null;
		return best;
	}

	private async createNewTask(title: string, columnValue: string, swimlaneValue: string | null): Promise<void> {
		await createQuickAddCardEl(
			title,
			columnValue,
			swimlaneValue,
			{ ...this._buildQuickAddCtx(), quickAddFolder: this.resolveNewTaskFolder() },
			this._buildQuickAddCallbacks(),
		);
	}

	/** "+ Добавить группу" row at the bottom of a swimlane board. */
	private createAddLaneButton(): HTMLElement {
		const btn = detachedDiv(this.containerEl.doc);
		btn.className = CSS_CLASSES.ADD_LANE_BTN;
		btn.setAttribute('role', 'button');
		btn.setAttribute('tabindex', '0');
		const iconEl = btn.createSpan({ cls: 'obk-add-lane-icon' });
		setIcon(iconEl, 'plus');
		btn.createSpan({ text: UI_TEXT.ADD_GROUP });
		const open = () => {
			if (!this.app) return;
			new AddLaneModal(this.app, (name) => this.addLane(name)).open();
		};
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			open();
		});
		btn.addEventListener('keydown', (e) => {
			if (e.key !== 'Enter' && e.key !== ' ') return;
			e.preventDefault();
			open();
		});
		return btn;
	}

	/** Add an (initially empty) lane; it is kept in swimlaneOrder so it renders. */
	private addLane(rawName: string): void {
		const name = rawName.trim();
		if (!name || !this._prefsSwimlanePropertyId) return;
		if (name === UNCATEGORIZED_LABEL || this._prefs.swimlaneOrder.includes(name)) {
			new Notice(`Группа «${name}» уже есть.`);
			return;
		}
		this._prefs.swimlaneOrder = [...this._prefs.swimlaneOrder, name];
		this._prefs.collapsedLanes.delete(name);
		this._persistPrefs();
		this.render();
	}

	/** Forget an empty lane (mirrors removeColumn). */
	private removeLane(value: string, laneEl: HTMLElement): void {
		this._prefs.swimlaneOrder = this._prefs.swimlaneOrder.filter((v) => v !== value);
		this._prefs.collapsedLanes.delete(value);
		this._persistPrefs();
		const colSortable = this.swimlaneColumnSortables.get(value);
		if (colSortable) {
			colSortable.destroy();
			this.swimlaneColumnSortables.delete(value);
		}
		const prefix = `${value}${SWIMLANE_KEY_SEPARATOR}`;
		for (const key of [...this._columnSortables.keys()]) {
			if (key.startsWith(prefix)) {
				this._columnSortables.get(key)?.destroy();
				this._columnSortables.delete(key);
			}
		}
		for (const key of [...this._deferredSortableListeners.keys()]) {
			if (key.startsWith(prefix)) {
				const deferred = this._deferredSortableListeners.get(key);
				deferred?.el.removeEventListener('pointerdown', deferred.handler);
				this._deferredSortableListeners.delete(key);
			}
		}
		laneEl.remove();
	}

	private detachColumn(value: string, colEl: HTMLElement): void {
		// In swimlane mode a single column value is rendered once per lane, so there
		// are N DOM nodes and N sortable instances keyed by cardOrderKey(lane, value).
		// Remove every DOM node and tear down every matching sortable, not just the
		// one node/key passed in.
		const boardEl = this.containerEl.querySelector<HTMLElement>(`.${CSS_CLASSES.BOARD}`);
		const columnEls: HTMLElement[] = [];
		if (boardEl) {
			boardEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.COLUMN}`).forEach((el) => {
				if (el.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE) === value) columnEls.push(el);
			});
		}

		// Sortable keys are the bare value in flat mode or `${lane}${SEP}${value}` in
		// swimlane mode; the separator anchors the suffix so only this column matches.
		const suffix = `${SWIMLANE_KEY_SEPARATOR}${value}`;
		const matchesColumn = (key: string) => key === value || key.endsWith(suffix);

		for (const key of [...this._columnSortables.keys()]) {
			if (matchesColumn(key)) {
				this._columnSortables.get(key)?.destroy();
				this._columnSortables.delete(key);
			}
		}

		// A column added during a patch defers its card Sortable until the first
		// pointerdown, living only in _deferredSortableListeners until then. Without
		// this, removing such a column (never dragged) would leak its detached card
		// body and handler until the next full rebuild clears them.
		for (const key of [...this._deferredSortableListeners.keys()]) {
			if (matchesColumn(key)) {
				const deferred = this._deferredSortableListeners.get(key);
				deferred?.el.removeEventListener('pointerdown', deferred.handler);
				this._deferredSortableListeners.delete(key);
			}
		}

		if (columnEls.length > 0) columnEls.forEach((el) => el.remove());
		else colEl.remove();
	}

	private removeColumn(value: string, columnEl: HTMLElement): void {
		if (!this._prefsPropertyId) return;
		this._prefs.columnOrder = this._prefs.columnOrder.filter((v) => v !== value);
		this._persistPrefs();
		this.detachColumn(value, columnEl);
	}

	private attachCardSortable(body: HTMLElement, value: string): void {
		const sortable = new Sortable(body, {
			group: SORTABLE_GROUP,

			animation: SORTABLE_CONFIG.ANIMATION_DURATION,

			// require a press-and-hold before drag begins on touch so that
			// swiping to scroll a column isn't mistaken for a card drag
			delay: SORTABLE_CONFIG.TOUCH_DELAY,
			delayOnTouchOnly: true,
			touchStartThreshold: SORTABLE_CONFIG.TOUCH_START_THRESHOLD,

			// Hover buttons and the inline rename input never start a drag.
			filter: `.${CSS_CLASSES.CARD_ACTIONS}, .${CSS_CLASSES.CARD_RENAME_INPUT}`,
			preventOnFilter: false,

			// Keep same-column sorting enabled so Sortable can report whether the
			// user actually tried to move a card. Sorted boards snap back in
			// handleCardDrop after optionally showing an action-specific notice.
			sort: true,

			dragClass: CSS_CLASSES.CARD_DRAGGING,
			ghostClass: CSS_CLASSES.CARD_GHOST,
			chosenClass: CSS_CLASSES.CARD_CHOSEN,
			onStart: (evt: Sortable.SortableEvent) => {
				this._dragging = true;
				if (evt.item.instanceOf(HTMLElement)) evt.item.classList.remove(CSS_CLASSES.CARD_HOVER);
			},
			onEnd: (evt: Sortable.SortableEvent) => {
				this._dragging = false;
				this.setActiveCard(null);
				void this.handleCardDrop(evt);
			},
		});
		this._columnSortables.set(value, sortable);
	}

	private async handleCardDrop(evt: Sortable.SortableEvent): Promise<void> {
		if (!evt.item.instanceOf(HTMLElement)) {
			console.warn('Card element is not an HTMLElement:', evt.item);
			return;
		}

		const cardEl = evt.item;
		const entryPath = cardEl.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH);

		if (!entryPath) {
			console.warn('No entry path found on card');
			return;
		}

		const columnSelector = `.${CSS_CLASSES.COLUMN}`;
		const oldColumnEl = evt.from.closest(columnSelector);
		const newColumnEl = evt.to.closest(columnSelector);

		if (!newColumnEl || !newColumnEl.instanceOf(HTMLElement)) {
			console.warn('Could not find new column element');
			return;
		}

		const oldColumnValue = oldColumnEl?.instanceOf(HTMLElement)
			? oldColumnEl.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE)
			: null;
		const newColumnValue = newColumnEl.getAttribute(DATA_ATTRIBUTES.COLUMN_VALUE);

		if (!newColumnValue) {
			console.warn('No column value found');
			return;
		}

		if (!this._prefsPropertyId) {
			console.warn('No group by property ID set');
			return;
		}

		// Resolve swimlane axis (if active) from the dragged card's surrounding lanes
		const swimlaneSelector = `.${CSS_CLASSES.SWIMLANE}`;
		const oldLaneEl = evt.from.closest(swimlaneSelector);
		const newLaneEl = evt.to.closest(swimlaneSelector);
		const swimlaneActive = newLaneEl?.instanceOf(HTMLElement) ?? false;
		const oldLaneValue = oldLaneEl?.instanceOf(HTMLElement)
			? oldLaneEl.getAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE)
			: null;
		const newLaneValue = swimlaneActive ? newLaneEl.getAttribute(DATA_ATTRIBUTES.SWIMLANE_VALUE) : null;

		// Helper: read card paths from a column body element
		const getColumnPaths = (bodyEl: Element): string[] =>
			Array.from(bodyEl.querySelectorAll(`.${CSS_CLASSES.CARD}`))
				.map((c) => (c.instanceOf(HTMLElement) ? c.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH) : null))
				.filter((p): p is string => p !== null);

		const oldKey = this.cardOrderKey(oldLaneValue, oldColumnValue ?? '');
		const newKey = this.cardOrderKey(newLaneValue, newColumnValue);
		const sortActive = this.hasActiveSort();

		// Same cell reorder: update prefs and persist
		if (oldLaneValue === newLaneValue && oldColumnValue === newColumnValue) {
			if (sortActive) {
				if (this.didSortableIndexChange(evt)) {
					new Notice(SORTED_CARD_ORDER_NOTICE, 4000);
				}
				this.render();
				return;
			}
			this._prefs.cardOrders[newKey] = getColumnPaths(evt.to);
			this._persistPrefs();
			return;
		}

		const entry = this._entryMap.get(entryPath);
		if (!entry) {
			console.warn('Entry not found for path:', entryPath);
			return;
		}

		if (!this.app?.fileManager) {
			console.warn('File manager not available');
			return;
		}

		const columnAxis = !this.listMode && oldColumnValue !== newColumnValue ? this.groupByPropertyId : null;
		const laneAxis = oldLaneValue !== newLaneValue ? this._prefsSwimlanePropertyId : null;
		if ([columnAxis, laneAxis].some((axis) => axis && parsePropertyId(axis).type !== 'note')) {
			new Notice('Moving a card requires a writable note property.');
			this.render();
			return;
		}
		const columnPropertyName = columnAxis && parsePropertyId(columnAxis).name;
		const swimlanePropertyName = laneAxis && parsePropertyId(laneAxis).name;
		try {
			const sourceOrder = getColumnPaths(evt.from);
			let targetOrder = [...new Set(getColumnPaths(evt.to))];
			if (!sortActive && this._hiddenCardColumns.has(newColumnValue)) {
				const entries = [...this._entryMap.values()];
				const columns =
					newLaneValue !== null && this._prefsSwimlanePropertyId
						? this.groupEntriesBySwimlaneAndColumn(entries, this._prefsSwimlanePropertyId, this.groupByPropertyId).get(
								newLaneValue,
							)
						: this.groupEntriesByProperty(entries, this.groupByPropertyId);
				const saved = this._prefs.cardOrders[newKey] ?? [];
				const visiblePaths = (columns?.get(newColumnValue) ?? []).map((item) => item.file.path);
				targetOrder = [...new Set([...saved, ...visiblePaths])].filter((path) => path !== entryPath);
				targetOrder.push(entryPath);
			}
			const columnValueToSet = columnAxis ? this.dropPropertyValue(columnAxis, newColumnValue, entry) : '';
			const swimlaneValueToSet = laneAxis && newLaneValue ? this.dropPropertyValue(laneAxis, newLaneValue, entry) : '';
			await this.app.fileManager.processFrontMatter(entry.file, (frontmatter: Record<string, unknown>) => {
				if (columnPropertyName) {
					const currentValue = frontmatter[columnPropertyName];
					if (this.settings.multiValueGrouping && Array.isArray(currentValue) && oldColumnValue) {
						const nextValue = moveMultiValueFrontmatter(currentValue, oldColumnValue, columnValueToSet);
						if (nextValue.length === 0) delete frontmatter[columnPropertyName];
						else frontmatter[columnPropertyName] = nextValue;
					} else if (columnValueToSet === '') {
						delete frontmatter[columnPropertyName];
					} else {
						frontmatter[columnPropertyName] = columnValueToSet;
					}
				}
				if (swimlanePropertyName) {
					if (swimlaneValueToSet === '') {
						delete frontmatter[swimlanePropertyName];
					} else {
						frontmatter[swimlanePropertyName] = swimlaneValueToSet;
					}
				}
			});
			if (!sortActive) {
				this._prefs.cardOrders[oldKey] = sourceOrder;
				this._prefs.cardOrders[newKey] = targetOrder;
				this._persistPrefs();
			}
		} catch (error) {
			console.error('Error updating entry property:', error);
			this.render();
		}
	}

	private dropPropertyValue(axis: BasesPropertyId, label: string, source: BasesEntry): string | number | boolean {
		if (label === UNCATEGORIZED_LABEL) return '';
		for (const entry of this._entryMap.values()) {
			const value = entry.getValue(axis);
			const items =
				value instanceof ListValue && this.settings.multiValueGrouping && axis === this.groupByPropertyId
					? Array.from({ length: value.length() }, (_, index) => value.get(index))
					: [value];
			for (const item of items) {
				if (!item || normalizePropertyValue(item) !== label) continue;
				if (item instanceof NumberValue) return Number(item.toString());
				if (item instanceof BooleanValue) return item.isTruthy();
				return label;
			}
		}
		// A saved, currently empty column has no destination entry to sample.
		const previous = source.getValue(axis);
		if (previous instanceof NumberValue && label.trim() && Number.isFinite(Number(label))) return Number(label);
		if (previous instanceof BooleanValue && (label === 'true' || label === 'false')) return label === 'true';
		return label;
	}

	private findCardEl(path: string): HTMLElement | null {
		return (
			Array.from(this.containerEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.CARD}`)).find(
				(el) => el.getAttribute(DATA_ATTRIBUTES.ENTRY_PATH) === path,
			) ?? null
		);
	}

	/**
	 * Open a file in a new background tab, keeping the kanban as the active leaf.
	 *
	 * Obsidian's getLeaf('tab') makes the new tab the visible one in its group,
	 * so we capture the kanban's leaf, kick off openFile (fire-and-forget), and
	 * switch the active leaf back synchronously — before the browser repaints —
	 * so the new tab is never visible to the user. { focus: false } avoids an
	 * extra focus-driven scroll-into-view; the kanban still becomes the active
	 * (visible) leaf.
	 *
	 * During the leaf swap a transient layout pass clamps column scrollTop on
	 * image-backed cards (their <img> hasn't decoded, so scrollHeight briefly
	 * shrinks). We capture column scroll positions and restore them aggressively —
	 * synchronously plus over several animation frames — so no paint shows the
	 * clamped state.
	 */
	private openInBackgroundTab(file: TFile): void {
		if (!this.app?.workspace) return;

		const scrollPositions: Array<[HTMLElement, number]> = [];
		this.containerEl.querySelectorAll<HTMLElement>(`.${CSS_CLASSES.COLUMN_BODY}`).forEach((body) => {
			if (body.scrollTop > 0) scrollPositions.push([body, body.scrollTop]);
		});

		const previousLeaf = this.app.workspace.getMostRecentLeaf();
		const newLeaf = this.app.workspace.getLeaf('tab');
		void newLeaf.openFile(file, { active: false });
		if (previousLeaf && previousLeaf !== newLeaf) {
			this.app.workspace.setActiveLeaf(previousLeaf, { focus: false });
		}

		if (scrollPositions.length === 0) return;
		const restore = () => {
			scrollPositions.forEach(([body, top]) => {
				if (body.scrollTop !== top) body.scrollTop = top;
			});
		};
		restore();
		let frames = 4;
		const tick = () => {
			restore();
			if (--frames > 0) window.requestAnimationFrame(tick);
		};
		window.requestAnimationFrame(tick);
	}

	private setActiveCard(path: string | null): void {
		if (this._activeCardPath) {
			this.findCardEl(this._activeCardPath)?.classList.remove(CSS_CLASSES.CARD_ACTIVE);
		}
		this._activeCardPath = path;
		if (path) {
			this.findCardEl(path)?.classList.add(CSS_CLASSES.CARD_ACTIVE);
		}
	}

	private reapplyActiveCard(): void {
		if (!this._activeCardPath) return;
		this.findCardEl(this._activeCardPath)?.classList.add(CSS_CLASSES.CARD_ACTIVE);
	}

	private didSortableIndexChange(evt: Sortable.SortableEvent): boolean {
		if (evt.oldDraggableIndex !== undefined || evt.newDraggableIndex !== undefined) {
			return evt.oldDraggableIndex !== evt.newDraggableIndex;
		}
		if (evt.oldIndex !== undefined || evt.newIndex !== undefined) {
			return evt.oldIndex !== evt.newIndex;
		}
		return false;
	}

	private hasActiveSort(): boolean {
		const sortConfig = this.config?.getSort();
		if (Array.isArray(sortConfig)) return sortConfig.length > 0;
		if (!sortConfig || typeof sortConfig !== 'object') return Boolean(sortConfig);
		return Object.keys(sortConfig).length > 0;
	}

	private getOrderedColumnValues(liveValues: string[]): string[] {
		if (!this._prefs.columnOrder.length) return liveValues.sort();
		// Include all saved columns (even empty ones); append any new live values.
		const newValues = liveValues.filter((v) => !this._prefs.columnOrder.includes(v));
		return [...this._prefs.columnOrder, ...newValues];
	}

	/**
	 * Map every entry in the current dataset to the cardOrders key of the cell it
	 * actually occupies right now.
	 */
	private buildLivePathToKey(
		groupedByLane: Map<string, Map<string, BasesEntry[]>> | null,
		groupedEntries: Map<string, BasesEntry[]>,
	): Map<string, Set<string>> {
		const livePathToKeys = new Map<string, Set<string>>();
		const addEntry = (entry: BasesEntry, key: string) => {
			const keys = livePathToKeys.get(entry.file.path) ?? new Set<string>();
			keys.add(key);
			livePathToKeys.set(entry.file.path, keys);
		};
		if (groupedByLane) {
			groupedByLane.forEach((columns, laneValue) => {
				columns.forEach((cellEntries, columnValue) => {
					const key = this.cardOrderKey(laneValue, columnValue);
					cellEntries.forEach((entry) => addEntry(entry, key));
				});
			});
		} else {
			groupedEntries.forEach((columnEntries, columnValue) => {
				const key = this.cardOrderKey(null, columnValue);
				columnEntries.forEach((entry) => addEntry(entry, key));
			});
		}
		return livePathToKeys;
	}

	/**
	 * Remove card order entries that no longer describe where a card lives.
	 *
	 * A card's cell is derived from its group-by property, which can change
	 * without any drag: a script rewrites the frontmatter, another device syncs,
	 * or the user edits the note directly. handleCardDrop only rewrites the two
	 * cells it sees, so those paths linger in their old cell's list indefinitely
	 * and every later drag rewrites the accumulated cruft back into the Base.
	 *
	 * Pruning is deliberately conservative — a path is only dropped when the live
	 * data positively places it somewhere else. A path that is merely absent from
	 * the dataset is kept, because absence is ambiguous: the card may be hidden by
	 * the Base's own filters, or the query may not have caught up yet, and its
	 * manual order has to survive both. Entries for deleted files therefore linger,
	 * which is harmless — applyCardOrder skips paths it cannot resolve — and is a
	 * far better failure mode than silently dropping a live card's slot.
	 *
	 * @returns true if anything changed and prefs need persisting.
	 */
	private _pruneCardOrders(livePathToKeys: Map<string, Set<string>>): boolean {
		let changed = false;
		for (const [key, paths] of Object.entries(this._prefs.cardOrders)) {
			const kept = paths.filter((path) => {
				const liveKeys = livePathToKeys.get(path);
				return liveKeys === undefined || liveKeys.has(key);
			});
			if (kept.length !== paths.length) {
				this._prefs.cardOrders[key] = kept;
				changed = true;
			}
		}
		return changed;
	}

	private applyCardOrder(entries: BasesEntry[], savedOrder: string[]): BasesEntry[] {
		const entryMap = new Map(entries.map((e) => [e.file.path, e]));
		const ordered = savedOrder.map((p) => entryMap.get(p)).filter((e): e is BasesEntry => e !== undefined);
		const unsaved = entries.filter((e) => !savedOrder.includes(e.file.path));
		return [...ordered, ...unsaved];
	}

	onClose(): void {
		this._debouncedRender.cancel();
		this.destroySortables();
		this.closeColorPicker();
		this.onCloseCallback?.();
	}

	/**
	 * Column state (order and colors) is persisted using BasesViewConfig.set/get
	 * (https://docs.obsidian.md/Reference/TypeScript+API/BasesViewConfig#Methods)
	 * rather than Plugin.saveData/loadData
	 * (https://docs.obsidian.md/Plugins/User+interface/Settings).
	 *
	 * Why: Plugin.saveData writes a single plugin-wide plugin.data.json, so all
	 * bases shared the same column state keyed only by property ID. Using the
	 * BasesViewConfig API instead means each .base file carries its own state —
	 * deleting and re-adding the plugin no longer wipes configuration, and two bases
	 * that group by the same property can have independent column orders and colors.
	 *
	 * Migration: versions prior to 0.3.0 wrote to plugin.data.json. The
	 * legacyData parameter passed from main.ts holds that data. On the first
	 * render after upgrade, the legacy value is written into the base config via
	 * set() and subsequent renders use _prefs which is already populated — so
	 * this migration path is exercised at most once per base.
	 *
	 * plugin.data.json is intentionally left in place after migration rather than
	 * deleted: removing it would be destructive if something went wrong mid-upgrade,
	 * and the file simply becomes stale once each base has migrated its own state.
	 */

	static getViewOptions(this: void): ViewOption[] {
		return [
			{
				displayName: 'Group by',
				type: 'property',
				key: 'groupByProperty',
				filter: (prop: string) => !prop.startsWith('file.'),
				placeholder: 'Select property',
			},
			{
				displayName: 'Список (без колонок)',
				type: 'toggle',
				key: 'listMode',
			},
			{
				displayName: 'Swimlane by',
				type: 'property',
				key: 'swimlaneByProperty',
				filter: (prop: string) => !prop.startsWith('file.'),
				placeholder: 'Optional: horizontal grouping',
			},
			{
				displayName: 'Add card to column folder',
				type: 'folder',
				key: 'quickAddFolder',
				placeholder: 'По умолчанию — папка задач',
			},
			{
				displayName: 'Card title property',
				type: 'property',
				key: 'cardTitleProperty',
				placeholder: 'Default: file name',
			},
			{
				displayName: 'Image property',
				type: 'property',
				key: 'imageProperty',
				placeholder: 'Optional: image link property',
			},
			{
				displayName: 'Image fit',
				type: 'dropdown',
				key: 'imageFit',
				default: 'cover',
				options: { cover: 'Cover', contain: 'Contain' },
			},
			{
				displayName: 'Image aspect ratio',
				type: 'slider',
				key: 'imageAspectRatio',
				default: 0.5,
				min: 0.25,
				max: 2.5,
				step: 0.05,
			},
			{
				displayName: 'Показывать значения свойств целиком',
				type: 'toggle',
				key: 'wrapPropertyValues',
				default: true,
			},
			{
				type: 'group',
				displayName: 'Колонки',
				items: [
					{
						displayName: 'Колонки на всю ширину',
						type: 'toggle',
						key: 'fitColumns',
					},
					{
						displayName: 'Ширина колонок',
						type: 'slider',
						key: 'columnWidth',
						default: COLUMN_WIDTH.DEFAULT,
						min: COLUMN_WIDTH.MIN,
						max: COLUMN_WIDTH.MAX,
						step: 10,
						instant: true,
						shouldHide: (config) => config.get('fitColumns') === true,
					},
					{
						displayName: 'Показывать все карточки без прокрутки колонок',
						type: 'toggle',
						key: 'showAllCards',
					},
					{
						displayName: 'Скрывать названия свойств',
						type: 'toggle',
						key: 'hidePropertyLabels',
					},
					{
						displayName: 'Скрывать карточки в колонках',
						type: 'multitext',
						key: 'hiddenCardColumns',
					},
				],
			},
		];
	}
}

/** Small prompt for the name of a new swimlane group. */
class AddLaneModal extends Modal {
	constructor(
		app: Modal['app'],
		private readonly onSubmit: (name: string) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(UI_TEXT.ADD_GROUP_TITLE);
		const formEl = this.contentEl.createEl('form', { cls: CSS_CLASSES.QUICK_ADD_FORM });
		const input = formEl.createEl('input', {
			type: 'text',
			cls: CSS_CLASSES.QUICK_ADD_INPUT,
			attr: { placeholder: UI_TEXT.ADD_GROUP_PLACEHOLDER },
		});
		const actionsEl = formEl.createDiv({ cls: CSS_CLASSES.QUICK_ADD_ACTIONS });
		const cancelBtn = actionsEl.createEl('button', { text: 'Отмена', attr: { type: 'button' } });
		actionsEl.createEl('button', { text: 'Добавить', cls: 'mod-cta', attr: { type: 'submit' } });
		cancelBtn.addEventListener('click', () => this.close());
		formEl.addEventListener('submit', (evt) => {
			evt.preventDefault();
			const value = input.value.trim();
			if (!value) {
				input.focus();
				return;
			}
			this.onSubmit(value);
			this.close();
		});
		window.requestAnimationFrame(() => input.focus());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
