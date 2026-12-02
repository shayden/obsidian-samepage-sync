import type { App } from 'obsidian';

/** The undocumented `app.setting` modal that Obsidian's public typings omit. */
interface SettingModal {
	open(): void;
	openTabById(id: string): void;
}

/** Open Obsidian's settings on this plugin's tab. */
export function openPluginSettings(app: App, pluginId: string): void {
	const setting = (app as unknown as { setting: SettingModal }).setting;
	setting.open();
	setting.openTabById(pluginId);
}
