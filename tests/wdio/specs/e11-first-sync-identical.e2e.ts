import { expect } from '@wdio/globals';
import { listKeys } from '../helpers/facade.js';
import { itBug, syncStatus, vaultFiles, waitForFirstSync } from '../helpers/obsidian.js';

// E11 (B4 regression): wdio.conf.mts seeds the notebook with the fixture's
// notes, byte-identical, before this session starts, as when a second device
// joins a notebook that already has the same files. With no sync baseline,
// the first sync must adopt identical files, not turn them into conflicts.
describe('E11 first sync over identical remote files', () => {
	before(waitForFirstSync);

	itBug('B4', 'adopts identical files without conflict copies', async () => {
		const conflictCopies = (paths: string[]) => paths.filter((p) => /(^|\/)(LOCAL|REMOTE)_/.test(p));
		expect(conflictCopies(await vaultFiles())).toEqual([]);
		expect(conflictCopies(await listKeys())).toEqual([]);
		expect(await syncStatus()).toBe('synced');
	});
});
