import { browser, expect } from '@wdio/globals';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { listKeys, putText } from '../helpers/facade.js';
import { syncOnce, vaultFiles, waitForFirstSync } from '../helpers/obsidian.js';

const UNSAFE = ['a/../escaped.md', '../escaped.md', 'a/./b.md', '/abs.md'];

// E8: remote keys that try to leave the vault are never written outside it.
// The facade itself may refuse them; any it stores must still be harmless.
describe('E8 unsafe remote keys', () => {
	before(waitForFirstSync);

	it('never writes outside the vault', async function () {
		const stored: string[] = [];
		for (const key of UNSAFE) {
			try {
				await putText(key, `# ${key}\n`);
			} catch {
				continue; // refused by the facade (or the SDK): nothing to defend against
			}
			stored.push(key);
		}
		const remote = await listKeys();
		const reachable = remote.filter((k) => UNSAFE.includes(k) || k.includes('..') || k.startsWith('/'));
		if (stored.length === 0 || reachable.length === 0) {
			console.log(`E8: the facade stored none of the unsafe keys (put ok: ${stored.join(', ') || 'none'})`);
			this.skip();
		}

		for (let i = 0; i < 2; i++) await syncOnce();

		const base = await browser.executeObsidian(({ app }) => (app.vault.adapter as unknown as { getBasePath(): string }).getBasePath());
		const parent = path.dirname(base);
		expect(fs.existsSync(path.join(parent, 'escaped.md'))).toBe(false);
		expect(fs.existsSync('/abs.md')).toBe(false);
		expect((await vaultFiles()).filter((f) => f.includes('..'))).toEqual([]);
	});
});
