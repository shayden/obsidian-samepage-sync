import { browser } from '@wdio/globals';

// Helpers that drive the plugin inside Obsidian. executeObsidian serializes
// each callback into the renderer, so callbacks may not close over anything:
// pass values as extra arguments.

/** Results returned from the renderer (kept JSON-serializable). */
export interface SyncSummary {
	errors: string[];
	conflicts: string[];
	uploaded: number;
	downloaded: number;
	deleted: number;
}

/**
 * Registers a test that pins a confirmed bug that is not fixed yet. It is
 * skipped by default so the suite stays green, and runs with
 * E2E_KNOWN_BUGS=1 (Test-E2E.ps1 -KnownBugs) to show it failing. The fix
 * turns it into a plain `it`.
 */
export function itBug(bug: string, title: string, fn: () => Promise<void>): void {
	(process.env.E2E_KNOWN_BUGS === '1' ? it : it.skip)(`[${bug}] ${title}`, fn);
}

/** Waits for the startup sync (any first completed sync) of the current plugin instance. */
export async function waitForFirstSync(timeout = 60_000): Promise<void> {
	await browser.waitUntil(
		() => browser.executeObsidian(({ plugins }) => {
			const p = plugins.samepageSync as unknown as { statusBar?: { syncState?: { lastSyncTime?: number | null } } };
			return Boolean(p?.statusBar?.syncState?.lastSyncTime);
		}),
		{ timeout, interval: 500, timeoutMsg: 'the plugin never finished a first sync' },
	);
}

/**
 * Runs one sync cycle through the scheduler (the path polls use) and returns
 * its result. Retries while another sync holds the lock.
 */
export async function syncOnce(timeout = 60_000): Promise<SyncSummary> {
	let summary: SyncSummary | null = null;
	await browser.waitUntil(async () => {
		summary = await browser.executeObsidian(async ({ plugins }) => {
			type R = { errors: { message: string }[]; conflicts: string[]; filesUploaded: number; filesDownloaded: number; filesDeleted: number };
			const p = plugins.samepageSync as unknown as { syncScheduler: { triggerSync(t: string): Promise<R | null> } };
			const r = await p.syncScheduler.triggerSync('scheduled');
			return r && {
				errors: r.errors.map((e) => e.message),
				conflicts: r.conflicts,
				uploaded: r.filesUploaded,
				downloaded: r.filesDownloaded,
				deleted: r.filesDeleted,
			};
		});
		return summary !== null;
	}, { timeout, interval: 1_000, timeoutMsg: 'no sync cycle could start' });
	return summary as unknown as SyncSummary;
}

/** The status bar's sync status (`synced`, `error`, `conflicts`, ...). */
export async function syncStatus(): Promise<string | undefined> {
	return browser.executeObsidian(({ plugins }) => {
		const p = plugins.samepageSync as unknown as { statusBar?: { syncState?: { status?: string } } };
		return p?.statusBar?.syncState?.status;
	});
}

/** Creates or overwrites a vault file through the Vault API (fires the change events a user edit does). */
export async function writeNote(path: string, text: string): Promise<void> {
	await browser.executeObsidian(async ({ app, obsidian }, p, t) => {
		const file = app.vault.getAbstractFileByPath(p);
		if (file instanceof obsidian.TFile) {
			await app.vault.modify(file, t);
			return;
		}
		const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
		if (dir && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
		await app.vault.create(p, t);
	}, path, text);
}

/** Reads a vault file from disk, or undefined when it does not exist. */
export async function readNote(path: string): Promise<string | undefined> {
	return browser.executeObsidian(async ({ app }, p) => {
		return (await app.vault.adapter.exists(p)) ? await app.vault.adapter.read(p) : undefined;
	}, path);
}

/** Lists every file path in the vault (Obsidian's index, hidden folders excluded). */
export async function vaultFiles(): Promise<string[]> {
	return browser.executeObsidian(({ app }) => app.vault.getFiles().map((f) => f.path).sort());
}

/** Saves the plugin settings after applying a patch, as a settings-tab toggle does. */
export async function patchSettings(patch: Record<string, unknown>, restart = true): Promise<void> {
	await browser.executeObsidian(async ({ plugins }, patchArg, restartArg) => {
		const p = plugins.samepageSync as unknown as {
			settings: Record<string, unknown>;
			saveSettings(): Promise<void>;
			onSettingsChanged(): void;
		};
		Object.assign(p.settings, patchArg);
		await p.saveSettings();
		if (restartArg) p.onSettingsChanged();
	}, patch, restart);
}

/**
 * Applies a settings patch (as patchSettings) and returns the delays of every
 * window.setInterval the plugin registered meanwhile: the real periodic-sync
 * period. (SyncScheduler.getNextSyncTime ignores the paid-provider clamp, so
 * it cannot be used for this.)
 */
export async function intervalsSetBy(patch: Record<string, unknown>): Promise<number[]> {
	return browser.executeObsidian(async ({ plugins }, patchArg) => {
		const p = plugins.samepageSync as unknown as {
			settings: Record<string, unknown>;
			saveSettings(): Promise<void>;
			onSettingsChanged(): void;
		};
		const delays: number[] = [];
		const original = window.setInterval;
		window.setInterval = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) => {
			delays.push(ms ?? 0);
			return original(fn, ms, ...rest);
		}) as typeof window.setInterval;
		try {
			Object.assign(p.settings, patchArg);
			await p.saveSettings();
			p.onSettingsChanged();
		} finally {
			window.setInterval = original;
		}
		return delays;
	}, patch);
}