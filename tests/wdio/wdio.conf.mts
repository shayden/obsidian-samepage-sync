import * as fs from 'node:fs';
import * as path from 'node:path';
import { seedFromDir, wipeRemote } from './helpers/facade.js';

// Runs only inside the `obsidian` container of compose.yaml. The plugin build
// is copied to /e2e/plugin and the fixture vault is copied per session by the
// service, so nothing here can reach a real vault or Obsidian config.
// "earliest" means the plugin's minAppVersion; the service looks for it in the
// working directory, so resolve it from the copied plugin's manifest here.
const requested = process.env.OBSIDIAN_VERSION || 'earliest';
const appVersion =
	requested === 'earliest'
		? (JSON.parse(fs.readFileSync(path.resolve('plugin/manifest.json'), 'utf8')) as { minAppVersion: string })
				.minAppVersion
		: requested;

const FIXTURE_NOTES = ['Welcome.md', 'Notes/Project.md', 'Notes/Daily/2026-01-01.md', 'Attachments/small.png'];

export const config: WebdriverIO.Config = {
	runner: 'local',
	framework: 'mocha',
	specs: ['./specs/**/*.e2e.ts'],
	maxInstances: 1,
	capabilities: [
		{
			browserName: 'obsidian',
			browserVersion: appVersion,
			'wdio:obsidianOptions': {
				// Pair like with like: the oldest supported app on the oldest
				// installer that runs it, or the newest app on the newest installer.
				installerVersion: requested === 'latest' ? 'latest' : 'earliest',
				plugins: [path.resolve('plugin')],
				vault: path.resolve('vaults/basic'),
			},
			// Non-root user in a throwaway container: no SUID chrome-sandbox.
			'goog:chromeOptions': {
				args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
			},
		},
	],
	services: ['obsidian'],
	reporters: ['obsidian'],
	cacheDir: process.env.OBSIDIAN_CACHE ?? path.resolve('.obsidian-cache'),
	outputDir: path.resolve('test-results/logs'),
	mochaOpts: { ui: 'bdd', timeout: 120_000 },
	logLevel: 'warn',
	// Each spec file is its own session over one shared facade: start it with an
	// empty notebook, before Obsidian opens and runs its first sync.
	// A spec named e11-* instead starts with the fixture's notes already in the
	// notebook, byte-identical (a second device joining an existing notebook).
	beforeSession: async (_config, _caps, specs) => {
		await wipeRemote();
		if (specs.some((s) => /e11-[^/]*$/.test(String(s)))) {
			await seedFromDir(path.resolve('vaults/basic'), FIXTURE_NOTES);
		}
	},
	afterTest: async (test, _ctx, { passed }) => {
		if (!passed) {
			const name = `${test.parent} ${test.title}`.replace(/[^\w.-]+/g, '_');
			await browser.saveScreenshot(path.resolve('test-results', `FAIL-${name}.png`));
		}
	},
};
