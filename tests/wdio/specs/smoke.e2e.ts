import { browser, expect } from '@wdio/globals';
import * as path from 'node:path';
import { getText, listKeys } from '../helpers/facade.js';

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

	it('uploads the fixture vault to the empty notebook', async () => {
		const want = ['Welcome.md', 'Notes/Project.md', 'Notes/Daily/2026-01-01.md', 'Attachments/small.png'];
		await browser.waitUntil(async () => {
			const keys = await listKeys();
			return want.every((k) => keys.includes(k));
		}, { timeout: 60_000, interval: 2_000, timeoutMsg: 'first sync did not reach the facade' });
		expect(await getText('Welcome.md')).toContain('Welcome');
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
