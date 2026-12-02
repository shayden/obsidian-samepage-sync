import { browser, expect } from '@wdio/globals';
import { getText } from '../helpers/facade.js';
import { waitForFirstSync, writeNote } from '../helpers/obsidian.js';

const ID = 'samepage-sync';

/** Counts of things the plugin registers, to compare across a disable/enable. */
const footprint = () => browser.executeObsidian(({ app }, id) => {
	type Events = { _?: Record<string, unknown[]> };
	const count = (e: unknown) => Object.values((e as Events)._ ?? {}).reduce((n, list) => n + list.length, 0);
	const a = app as unknown as {
		commands: { listCommands(): { id: string }[] };
		workspace: unknown; vault: unknown; metadataCache: unknown;
	};
	const handlers = (app.workspace as unknown as { protocolHandler?: { handlers?: Map<string, unknown> } })
		.protocolHandler?.handlers;
	return {
		commands: a.commands.listCommands().filter((c) => c.id.startsWith(`${id}:`)).length,
		statusBarItems: document.querySelectorAll('.s3-sync-backup-status').length,
		ribbonIcons: document.querySelectorAll('.side-dock-ribbon-action[aria-label="Sync with S3"]').length,
		workspaceListeners: count(a.workspace),
		vaultListeners: count(a.vault),
		metadataListeners: count(a.metadataCache),
		protocolHandlers: handlers ? [...handlers.keys()].filter((k) => k.startsWith('samepage')).length : -1,
	};
}, ID);

// E9: disabling and re-enabling the plugin leaves no duplicate commands,
// status bar items, ribbon icons or event listeners behind, and sync works.
describe('E9 plugin reload', () => {
	before(waitForFirstSync);

	it('re-enables without duplicate registrations and still syncs', async () => {
		const before = await footprint();
		expect(before.commands).toBeGreaterThan(0);

		await browser.executeObsidian(async ({ app }, id) => {
			const plugins = (app as unknown as { plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> } }).plugins;
			await plugins.disablePlugin(id);
			await plugins.enablePlugin(id);
		}, ID);
		await waitForFirstSync();

		expect(await footprint()).toEqual(before);

		const body = `# Welcome\n\nAfter reload, ${Date.now()}\n`;
		await writeNote('Welcome.md', body);
		await browser.waitUntil(async () => (await getText('Welcome.md')) === body, {
			timeout: 20_000, interval: 500, timeoutMsg: 'sync stopped working after the reload',
		});
	});
});
