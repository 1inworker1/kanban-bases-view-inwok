/**
 * Constants used throughout the Kanban view
 */

/** Label used for entries without a property value */
export const UNCATEGORIZED_LABEL = 'Uncategorized';

/**
 * Virtual column value used in list mode (no column grouping): every entry
 * lands in this single column. Also the prefs storage key for list mode.
 */
export const LIST_COLUMN_VALUE = '__list__';

/** UI strings (Russian) */
export const UI_TEXT = {
	NEW_TASK: 'Новая задача',
	NEW_TASK_PLACEHOLDER: 'Название задачи…',
	ADD_GROUP: 'Добавить группу',
	ADD_GROUP_TITLE: 'Новая группа',
	ADD_GROUP_PLACEHOLDER: 'Название группы',
	LIST_TITLE: 'Список',
	REMOVE_LANE: 'Убрать пустую группу',
	RENAME: 'Переименовать',
	CARD_MENU: 'Удалить, переместить, дублировать…',
	HIDE_CARDS: 'Скрыть карточки в этой колонке',
	SHOW_CARDS: 'Показать карточки в этой колонке',
	emptyValueLabel: (propertyName: string) => `Без «${propertyName}»`,
} as const;

/** Source id registered with Obsidian's Page Preview core plugin */
export const HOVER_LINK_SOURCE_ID = 'kanban-bases-view';

/** Color palette for column accents, using Obsidian design system variables */
export const COLOR_PALETTE = [
	{ name: 'red', cssVar: 'var(--color-red)' },
	{ name: 'orange', cssVar: 'var(--color-orange)' },
	{ name: 'yellow', cssVar: 'var(--color-yellow)' },
	{ name: 'green', cssVar: 'var(--color-green)' },
	{ name: 'cyan', cssVar: 'var(--color-cyan)' },
	{ name: 'blue', cssVar: 'var(--color-blue)' },
	{ name: 'purple', cssVar: 'var(--color-purple)' },
	{ name: 'pink', cssVar: 'var(--color-pink)' },
] as const;

export type ColorName = (typeof COLOR_PALETTE)[number]['name'];

/** Sortable.js group name for kanban columns */
export const SORTABLE_GROUP = 'obk-columns';

/** Notice shown when Base sorting prevents manual card ordering */
export const SORTED_CARD_ORDER_NOTICE = '⚠️ Sort is active. Clear it to manually reorder cards within a column.';

/** Data attribute names */
export const DATA_ATTRIBUTES = {
	COLUMN_VALUE: 'data-column-value',
	ENTRY_PATH: 'data-entry-path',
	SORTABLE_CONTAINER: 'data-sortable-container',
	COLUMN_POSITION: 'data-column-position',
	COLUMN_COLOR: 'data-column-color',
	SWIMLANE_VALUE: 'data-swimlane-value',
} as const;

/**
 * Separator used to build composite cardOrders keys when swimlanes are active.
 * Unit Separator (U+001F) is unlikely to occur inside a property value.
 */
export const SWIMLANE_KEY_SEPARATOR = '\u001F';

/** CSS class names */
export const CSS_CLASSES = {
	// Container
	VIEW_CONTAINER: 'obk-view-container',
	VIEW_CONTAINER_WITH_SWIMLANES: 'obk-view-container--with-swimlanes',
	BOARD: 'obk-board',
	BOARD_WITH_SWIMLANES: 'obk-board--with-swimlanes',

	// Swimlane (horizontal grouping band)
	SWIMLANE: 'obk-swimlane',
	SWIMLANE_COLLAPSED: 'obk-swimlane--collapsed',
	SWIMLANE_HEADER: 'obk-swimlane-header',
	SWIMLANE_TITLE: 'obk-swimlane-title',
	SWIMLANE_COUNT: 'obk-swimlane-count',
	SWIMLANE_BODY: 'obk-swimlane-body',
	SWIMLANE_TOGGLE: 'obk-swimlane-toggle',
	SWIMLANE_DRAG_HANDLE: 'obk-swimlane-drag-handle',
	SWIMLANE_DRAGGING: 'obk-swimlane-dragging',
	SWIMLANE_GHOST: 'obk-swimlane-ghost',
	SWIMLANE_REMOVE_BTN: 'obk-swimlane-remove-btn',
	ADD_LANE_BTN: 'obk-add-lane-btn',
	BOARD_LIST_MODE: 'obk-board--list',

	// Property selector (for future or framework-driven UI)
	PROPERTY_SELECTOR: 'obk-property-selector',
	PROPERTY_LABEL: 'obk-property-label',
	PROPERTY_SELECT: 'obk-property-select',

	// Column
	COLUMN: 'obk-column',
	COLUMN_HEADER: 'obk-column-header',
	COLUMN_TITLE: 'obk-column-title',
	COLUMN_COUNT: 'obk-column-count',
	COLUMN_BODY: 'obk-column-body',
	COLUMN_DRAG_HANDLE: 'obk-column-drag-handle',
	COLUMN_DRAGGING: 'obk-column-dragging',
	COLUMN_GHOST: 'obk-column-ghost',
	COLUMN_ADD_BTN: 'obk-column-add-btn',
	COLUMN_NEW_TASK: 'obk-column-new-task',
	COLUMN_NEW_TASK_INPUT: 'obk-column-new-task-input',
	COLUMN_COLORED: 'obk-column--colored',
	COLUMN_CARDS_HIDDEN: 'obk-column--cards-hidden',
	COLUMN_HIDE_BTN: 'obk-column-hide-btn',
	VIEW_CONTAINER_FIT: 'obk-view-container--fit',
	VIEW_CONTAINER_SHOW_ALL_CARDS: 'obk-view-container--show-all-cards',
	VIEW_CONTAINER_HIDE_PROPERTY_LABELS: 'obk-view-container--hide-property-labels',

	// Card
	CARD: 'obk-card',
	CARD_TITLE_ROW: 'obk-card-title-row',
	CARD_CONTENT_ICON: 'obk-card-content-icon',
	CARD_TITLE: 'obk-card-title',
	CARD_PREVIEW: 'obk-card-preview',
	CARD_COVER: 'obk-card-cover',
	CARD_COVER_FIT_COVER: 'obk-card-cover--fit-cover',
	CARD_COVER_FIT_CONTAIN: 'obk-card-cover--fit-contain',
	CARD_ACTIVE: 'obk-card--active',
	CARD_HOVER: 'obk-card--hover',
	CARD_DRAGGING: 'obk-card-dragging',
	CARD_GHOST: 'obk-card-ghost',
	CARD_CHOSEN: 'obk-card-chosen',
	CARD_ACTIONS: 'obk-card-actions',
	CARD_ACTION_BTN: 'obk-card-action-btn',
	CARD_RENAME_INPUT: 'obk-card-rename-input',
	CARD_PROPERTY: 'obk-card-property',
	CARD_PROPERTY_WRAP: 'obk-card-property-wrap',
	CARD_PROPERTY_LABEL: 'obk-card-property-label',
	CARD_PROPERTY_VALUE: 'obk-card-property-value',

	// Empty state
	EMPTY_STATE: 'obk-empty-state',

	// Sortable placeholder (fallback / shared ghost style)
	SORTABLE_GHOST: 'obk-sortable-ghost',

	// Column remove button (shown only when column is empty)
	COLUMN_REMOVE_BTN: 'obk-column-remove-btn',

	// Quick add modal
	QUICK_ADD_FORM: 'obk-quick-add-form',
	QUICK_ADD_INPUT: 'obk-quick-add-input',
	QUICK_ADD_ACTIONS: 'obk-quick-add-actions',

	// Color picker
	COLUMN_COLOR_BTN: 'obk-column-color-btn',
	COLUMN_COLOR_POPOVER: 'obk-column-color-popover',
	COLUMN_COLOR_SWATCH: 'obk-column-color-swatch',
	COLUMN_COLOR_SWATCH_ACTIVE: 'obk-column-color-swatch--active',
	COLUMN_COLOR_NONE: 'obk-column-color-none',
} as const;

/** Column width limits (px) for the "Ширина колонок" slider */
export const COLUMN_WIDTH = {
	DEFAULT: 280,
	DEFAULT_LIST: 560,
	MIN: 180,
	MAX: 700,
} as const;

/** Sortable.js configuration constants */
export const SORTABLE_CONFIG = {
	ANIMATION_DURATION: 150,
	TOUCH_DELAY: 150,
	TOUCH_START_THRESHOLD: 4,
} as const;

/** Debounce delay in ms for onDataUpdated renders */
export const DEBOUNCE_DELAY = 50;

/** Empty state messages */
export const EMPTY_STATE_MESSAGES = {
	NO_ENTRIES: 'No entries found. Add some notes to your base.',
	NO_PROPERTIES: 'No properties found in entries.',
} as const;
