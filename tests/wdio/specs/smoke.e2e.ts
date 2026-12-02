import { browser, expect } from '@wdio/globals';
import * as path from 'node:path';

// Phase 0.1 spike: Obsidian boots under Xvfb, the plugin loads with the
// fixture's samepage settings, and its settings tab renders.
describe('smoke', () => {
	it('loads the plugin with the seeded samepage settings', async () => {
		const settings = await browser.executeObsidian(({ plugins }) => {
			const p = (plugins as Record<string, { settings?: Record<string, unknown> }>).samepageSync;
			return p ? { provider: p.settings?.provider, endpoint: p.settings?.endpoint } : null;
		});
		expect(settings).toEqual({ provider: 'samepage', endpoint: 'http://127.0.0.1:18081' });
	});

	it('renders the settings tab', async () => {
		const main = await browser.getWindowHandle();
		const before = await browser.getWindowHandles();
		await browser.executeObsidianCommand('app:open-settings');
		await browser.executeObsidian(({ app }) => {
			(app as unknown as { setting: { openTabById(id: string): void } }).setting.openTabById('samepage-sync');
		});
		// Obsidian >= 1.15 opens settings in a popout window; older ones use a modal.
		const popout = (await browser.getWindowHandles()).find((h) => !before.includes(h));
		if (popout) await browser.switchToWindow(popout);
		try {
			await expect(browser.$('.vertical-tab-content')).toHaveText(expect.stringContaining('Endpoint URL'));
			await browser.saveScreenshot(path.resolve('test-results', 'smoke-settings.png'));
		} finally {
			if (popout) await browser.switchToWindow(main);
		}
	});
});
