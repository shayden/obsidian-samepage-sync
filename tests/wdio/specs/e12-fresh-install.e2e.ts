import { browser, expect } from '@wdio/globals';
import { waitForFirstSync } from '../helpers/obsidian.js';

const ID = 'samepage-sync';

// E12: a fresh install (no data.json, never signed in) starts on the samepage
// profile, which pins encryption off. Enabling it must not show the
// "Unable to check vault encryption" notice (B6): there is nothing to check.
describe('E12 fresh install', () => {
	before(waitForFirstSync);

	it('shows no vault-encryption notice before sign-in', async () => {
		const notices = await browser.executeObsidian(async ({ app }, id) => {
			const seen: string[] = [];
			const observer = new MutationObserver((records) => {
				for (const r of records) {
					r.addedNodes.forEach((n) => {
						if (n instanceof HTMLElement && n.classList.contains('notice')) seen.push(n.innerText);
					});
				}
			});
			const container = document.querySelector('.notice-container') ?? document.body;
			observer.observe(container, { childList: true, subtree: true });

			const plugins = (app as unknown as { plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> } }).plugins;
			await plugins.disablePlugin(id);
			await app.vault.adapter.remove(`${app.vault.configDir}/plugins/${id}/data.json`);
			await plugins.enablePlugin(id);

			// The startup encryption check runs right after load; give it time to fail.
			await new Promise((resolve) => setTimeout(resolve, 8000));
			observer.disconnect();
			return seen;
		}, ID);

		const settings = await browser.executeObsidian(({ plugins }) => {
			const p = plugins.samepageSync as unknown as { settings: { provider: string } };
			return { provider: p.settings.provider };
		});
		expect(settings.provider).toBe('samepage');
		expect(notices.filter((n) => /encryption/i.test(n))).toEqual([]);
	});
});
