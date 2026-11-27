import { Plugin } from 'obsidian';
import { HOVER_LINK_SOURCE_ID } from './constants.ts';
import { KanbanView, type LegacyData, isRecord, isColumnOrders, isColumnColors } from './kanbanView.ts';
import type { CustomPaletteStore } from './components/colorPicker.ts';
import { DEFAULT_SETTINGS, KanbanSettingTab, parseSettings, type KanbanSettings } from './settings.ts';

export const KANBAN_VIEW_TYPE = 'kanban-view';

/**
 * Reads column order and color data previously stored in plugin.data.json
 * (via Obsidian's Plugin.saveData API) and normalises it into LegacyData.
 *
 * Column state is now persisted per-base using BasesViewConfig.set/get, so
 * plugin.data.json is no longer written to. This function is the bridge that
 * lets existing users keep their configuration when upgrading.
 *
 * Two historical shapes are handled:
 *   - Current:  { columnOrders: { [propertyId]: string[] }, columnColors: { [propertyId]: { [value]: color } } }
 *   - Pre-v0.1: { [propertyId]: string[] }  (columnOrders only, no color support)
 */
function parseLegacyData(data: unknown): LegacyData | null {
	if (!isRecord(data)) return null;

	// Current on-disk format: { columnOrders: {...}, columnColors: {...} }
	if ('columnOrders' in data && isColumnOrders(data.columnOrders)) {
		return {
			columnOrders: data.columnOrders,
			columnColors: isColumnColors(data.columnColors) ? data.columnColors : {},
		};
	}

	// Pre-migration format: { 'note.status': ['To Do', ...], ... }
	if (isColumnOrders(data)) {
		return {
			columnOrders: data,
			columnColors: {},
		};
	}

	return null;
}

export default class KanbanBasesViewPlugin extends Plugin {
	settings: KanbanSettings = { ...DEFAULT_SETTINGS };
	private pluginData: Record<string, unknown> = {};
	private readonly views = new Set<KanbanView>();

	async onload() {
		// Read any data previously saved to plugin.data.json and pass it to each
		// view instance so it can lazily migrate state into the base config on
		// first render. Once migrated, plugin.data.json is no longer consulted.
		const raw: unknown = await this.loadData();
		this.settings = parseSettings(raw);
		const legacyData = parseLegacyData(raw);
		const paletteStore = this.createPaletteStore(raw);
		this.addSettingTab(new KanbanSettingTab(this.app, this));

		this.registerHoverLinkSource(HOVER_LINK_SOURCE_ID, {
			display: 'Kanban',
			defaultMod: true,
		});

		this.registerBasesView(KANBAN_VIEW_TYPE, {
			name: 'Kanban',
			icon: 'columns',
			factory: (controller, scrollEl) => {
				const view = new KanbanView(controller, scrollEl, legacyData, paletteStore, this.settings, () => {
					this.views.delete(view);
				});
				this.views.add(view);
				return view;
			},
			options: KanbanView.getViewOptions,
		});
	}

	async updateSettings(patch: Partial<KanbanSettings>): Promise<void> {
		Object.assign(this.settings, patch);
		this.pluginData.settings = { ...this.settings };
		await this.saveData(this.pluginData);
		this.views.forEach((view) => view.onSettingsChanged());
	}

	/**
	 * "Мои цвета" — custom column colors shared by every board, kept in the
	 * plugin's data.json under `palette.customColors` (legacy keys preserved).
	 */
	private createPaletteStore(raw: unknown): CustomPaletteStore {
		const data: Record<string, unknown> = isRecord(raw) ? { ...raw } : {};
		this.pluginData = data;
		const palette = isRecord(data.palette) ? data.palette : {};
		let colors = Array.isArray(palette.customColors)
			? palette.customColors.filter((c): c is string => typeof c === 'string')
			: [];
		return {
			get: () => colors,
			set: async (next) => {
				colors = [...next];
				data.palette = { ...palette, customColors: colors };
				await this.saveData(data);
			},
		};
	}

	onunload() {
		this.views.clear();
	}
}
