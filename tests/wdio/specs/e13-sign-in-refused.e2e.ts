import { createServer, type Server } from 'node:http';
import { browser, expect } from '@wdio/globals';
import { waitForFirstSync } from '../helpers/obsidian.js';

const ID = 'samepage-sync';
const PORT = 18099;

// E13: a fresh install whose endpoint refuses it the way Cloudflare Access
// does (401 and an HTML login page) shows one first-run sign-in prompt and
// nothing else, and stops polling until the user signs in (B7). Before the
// fix, the SDK parsed the login page as XML and "Sync blocked: DOMParser XML
// parsing error" followed, and every poll sent another refused request.
describe('E13 sign-in refused', () => {
	let server: Server;
	let requests = 0;

	before(async () => {
		await waitForFirstSync();
		server = createServer((_req, res) => {
			requests++;
			res.writeHead(401, { 'content-type': 'text/html', 'www-authenticate': 'Bearer realm="samepage"' });
			res.end('<!doctype html><html><body>Sign in</body></html>');
		});
		await new Promise<void>((resolve) => server.listen(PORT, '127.0.0.1', resolve));
	});

	after(() => new Promise<void>((resolve) => server.close(() => resolve())));

	it('prompts a first sign-in once and stops polling', async () => {
		const notices = await browser.executeObsidian(async ({ app }, id, endpoint) => {
			const seen: string[] = [];
			const observer = new MutationObserver((records) => {
				for (const r of records) {
					r.addedNodes.forEach((n) => {
						if (n instanceof HTMLElement && n.classList.contains('notice')) seen.push(n.innerText);
					});
				}
			});
			observer.observe(document.body, { childList: true, subtree: true });

			const plugins = (app as unknown as { plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> } }).plugins;
			await plugins.disablePlugin(id);
			// A fresh install, never signed in, pointed at an endpoint behind Access.
			await app.vault.adapter.write(`${app.vault.configDir}/plugins/${id}/data.json`,
				JSON.stringify({ provider: 'samepage', endpoint, syncIntervalMinutes: 0.25 }));
			await plugins.enablePlugin(id);

			await new Promise((resolve) => setTimeout(resolve, 6000));
			observer.disconnect();
			return seen;
		}, ID, `http://127.0.0.1:${PORT}`);

		expect(requests).toBeGreaterThan(0);
		expect(notices).toEqual(['Sign in to samepage to start syncing. Sign in']);

		// Two poll periods (15 s each) with no new request: polling waits for sign-in.
		const after = requests;
		await browser.pause(32_000);
		expect(requests).toBe(after);
	});
});
