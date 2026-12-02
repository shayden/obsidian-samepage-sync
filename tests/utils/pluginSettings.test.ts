import type { App } from 'obsidian';
import { openPluginSettings } from '../../src/utils/pluginSettings';

describe('openPluginSettings', () => {
	it('opens the settings modal, then the plugin tab', () => {
		const calls: string[] = [];
		const app = {
			setting: {
				open: () => calls.push('open'),
				openTabById: (id: string) => calls.push(`tab:${id}`),
			},
		} as unknown as App;

		openPluginSettings(app, 'samepage-sync');

		expect(calls).toEqual(['open', 'tab:samepage-sync']);
	});
});
