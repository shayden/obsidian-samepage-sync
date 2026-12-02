import { browser, expect } from '@wdio/globals';
import * as path from 'node:path';
import { getText, listKeys } from '../helpers/facade.js';
import { syncStatus, waitForFirstSync } from '../helpers/obsidian.js';

// E1: the plugin loads on the samepage profile, uploads the fixture vault to
// the empty notebook, and its settings tab renders the dev-server account row.
describe('E1 install', () => {
	before(waitForFirstSync);

	it('loads with the samepage profile pinned and a 15 s poll', async () => {
		const s = await browser.executeObsidian(({ plugins }) => {
			const p = plugins.samepageSync as unknown as { settings: Record<string, unknown> };
			const { provider, endpoint, bucket, forcePathStyle, syncPrefix, encryptionEnabled, backupEnabled, syncIntervalMinutes } = p.settings;
			return { provider, endpoint, bucket, forcePathStyle, syncPrefix, encryptionEnabled, backupEnabled, syncIntervalMinutes };
		});
		expect(s).toEqual({
			provider: 'samepage',
			endpoint: 'http://127.0.0.1:18081',
			bucket: 'notebook',
			forcePathStyle: true,
			syncPrefix: '',
			encryptionEnabled: false,
			backupEnabled: false,
			syncIntervalMinutes: 0.25,
		});
	});

	it('uploads the fixture vault to the empty notebook', async () => {
		const want = ['Welcome.md', 'Notes/Project.md', 'Notes/Daily/2026-01-01.md', 'Attachments/small.png'];
		await browser.waitUntil(async () => {
			const keys = await listKeys();
			return want.every((k) => keys.includes(k));
		}, { timeout: 60_000, interval: 2_000, timeoutMsg: 'first sync did not reach the facade' });
		expect(await getText('Welcome.md')).toContain('# Welcome');
		expect(await syncStatus()).toBe('synced');
	});

	it('renders the settings tab with the dev-server account row', async () => {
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
			const tab = browser.$('.vertical-tab-content');
			await expect(tab).toHaveText(expect.stringContaining('Endpoint URL'));
			await expect(tab).toHaveText(expect.stringContaining('A local samepage dev server needs no sign-in.'));
			await browser.saveScreenshot(path.resolve('test-results', 'e01-settings.png'));
		} finally {
			if (popout) await browser.switchToWindow(main);
			await browser.executeObsidian(({ app }) => (app as unknown as { setting: { close(): void } }).setting.close());
		}
	});
});
