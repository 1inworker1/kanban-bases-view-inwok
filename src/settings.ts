import { App, PluginSettingTab, Setting } from 'obsidian';
import type KanbanBasesViewPlugin from './main.ts';

export interface KanbanSettings {
	multiValueGrouping: boolean;
	autoColumnColors: boolean;
	showContentIcon: boolean;
}

export const DEFAULT_SETTINGS: KanbanSettings = {
	multiValueGrouping: true,
	autoColumnColors: true,
	showContentIcon: true,
};

export function parseSettings(data: unknown): KanbanSettings {
	if (typeof data !== 'object' || data === null) return { ...DEFAULT_SETTINGS };
	const settings = 'settings' in data ? data.settings : null;
	if (typeof settings !== 'object' || settings === null) return { ...DEFAULT_SETTINGS };
	return {
		multiValueGrouping:
			'multiValueGrouping' in settings && typeof settings.multiValueGrouping === 'boolean'
				? settings.multiValueGrouping
				: DEFAULT_SETTINGS.multiValueGrouping,
		autoColumnColors:
			'autoColumnColors' in settings && typeof settings.autoColumnColors === 'boolean'
				? settings.autoColumnColors
				: DEFAULT_SETTINGS.autoColumnColors,
		showContentIcon:
			'showContentIcon' in settings && typeof settings.showContentIcon === 'boolean'
				? settings.showContentIcon
				: DEFAULT_SETTINGS.showContentIcon,
	};
}

export class KanbanSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: KanbanBasesViewPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('Многозначная группировка')
			.setDesc(
				'Показывать карточку в каждом столбце из списка значений. При перетаскивании меняется только исходное значение. Если выключено, весь список образует один столбец.',
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.multiValueGrouping).onChange(async (value) => {
					await this.plugin.updateSettings({ multiValueGrouping: value });
				}),
			);

		new Setting(containerEl)
			.setName('Автораскраска столбцов')
			.setDesc('Поочередно применять цвета из «Мои цвета» к столбцам без вручную выбранного цвета.')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoColumnColors).onChange(async (value) => {
					await this.plugin.updateSettings({ autoColumnColors: value });
				}),
			);

		new Setting(containerEl)
			.setName('Значок содержимого заметки')
			.setDesc('Показывать значок страницы у названия, если в заметке есть содержимое помимо свойств (YAML).')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.showContentIcon).onChange(async (value) => {
					await this.plugin.updateSettings({ showContentIcon: value });
				}),
			);
	}
}
