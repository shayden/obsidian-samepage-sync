import { browser, expect } from '@wdio/globals';
import { getText, listKeys, putText } from '../helpers/facade.js';
import { readNote, waitForFirstSync, writeNote } from '../helpers/obsidian.js';

const waitRemote = (key: string, ok: (body: string | undefined) => boolean, timeout: number, msg: string) =>
	browser.waitUntil(async () => ok(await getText(key)), { timeout, interval: 500, timeoutMsg: msg });

// E2 (sync on change), E3 (remote change arrives by poll), E5 (delete, rename).
describe('E2/E3/E5 sync basics', () => {
	before(waitForFirstSync);

	it('E2: a local edit reaches the facade within the debounce', async () => {
		const body = `# Welcome\n\nEdited at ${Date.now()}\n`;
		await writeNote('Welcome.md', body);
		// Debounce is 3 s; the 15 s poll would also catch it, so stay under that.
		await waitRemote('Welcome.md', (b) => b === body, 12_000, 'the edit did not reach the facade');
	});

	it('E2: a new note in a new folder is uploaded', async () => {
		const body = `# New\n\n${Date.now()}\n`;
		await writeNote('Inbox/New note.md', body);
		await waitRemote('Inbox/New note.md', (b) => b === body, 12_000, 'the new note did not reach the facade');
	});

	it('E3: a remote change appears in the vault within one poll', async () => {
		const body = `# From the runner\n\n${Date.now()}\n`;
		await putText('Remote/From runner.md', body);
		await browser.waitUntil(async () => (await readNote('Remote/From runner.md')) === body, {
			timeout: 40_000, interval: 1_000, timeoutMsg: 'the remote note never reached the vault',
		});
	});

	it('E5: a local delete removes the remote key', async () => {
		await waitRemote('Notes/Daily/2026-01-01.md', (b) => b !== undefined, 30_000, 'fixture note never uploaded');
		await browser.executeObsidian(async ({ app }) => {
			const f = app.vault.getAbstractFileByPath('Notes/Daily/2026-01-01.md');
			if (f) await app.vault.delete(f);
		});
		await browser.waitUntil(async () => !(await listKeys()).includes('Notes/Daily/2026-01-01.md'), {
			timeout: 30_000, interval: 1_000, timeoutMsg: 'the remote key survived the delete',
		});
	});

	it('E5: a local rename moves the remote key', async () => {
		await waitRemote('Notes/Project.md', (b) => b !== undefined, 30_000, 'fixture note never uploaded');
		await browser.executeObsidian(async ({ app }) => {
			const f = app.vault.getAbstractFileByPath('Notes/Project.md');
			if (f) await app.fileManager.renameFile(f, 'Notes/Renamed project.md');
		});
		await browser.waitUntil(async () => {
			const keys = await listKeys();
			return keys.includes('Notes/Renamed project.md') && !keys.includes('Notes/Project.md');
		}, { timeout: 30_000, interval: 1_000, timeoutMsg: 'the rename did not move the remote key' });
		expect(await getText('Notes/Renamed project.md')).toContain('# Project');
	});
});
