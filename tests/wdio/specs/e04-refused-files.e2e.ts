import { browser, expect } from '@wdio/globals';
import { listKeys, s3, BUCKET } from '../helpers/facade.js';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { syncOnce, syncStatus, waitForFirstSync } from '../helpers/obsidian.js';

const remoteSize = async (key: string): Promise<number | undefined> => {
	try {
		return (await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }))).ContentLength;
	} catch {
		return undefined;
	}
};

// E4: what the facade would refuse (a PDF, a hidden folder, a raster over
// 4 MiB) is skipped client-side, so no cycle reports an error, and an image
// that outgrows the cap keeps its last remote copy instead of being deleted.
describe('E4 refused and oversize files', () => {
	before(waitForFirstSync);

	it('never uploads the PDF, the hidden note or the oversize PNG', async () => {
		for (let i = 0; i < 2; i++) {
			const r = await syncOnce();
			expect(r.errors).toEqual([]);
		}
		const keys = await listKeys();
		expect(keys).toContain('Attachments/small.png');
		expect(keys).not.toContain('Attachments/manual.pdf');
		expect(keys).not.toContain('Attachments/oversize.png');
		expect(keys.filter((k) => k.startsWith('.'))).toEqual([]);
		expect(await syncStatus()).toBe('synced');
	});

	it('keeps the remote copy of an image that grows past the cap', async () => {
		await browser.executeObsidian(async ({ app }) => {
			const small = await app.vault.adapter.readBinary('Attachments/small.png');
			await app.vault.createBinary('Attachments/grow.png', small);
		});
		await browser.waitUntil(async () => (await remoteSize('Attachments/grow.png')) !== undefined, {
			timeout: 30_000, interval: 1_000, timeoutMsg: 'grow.png never uploaded',
		});
		const before = await remoteSize('Attachments/grow.png');

		await browser.executeObsidian(async ({ app, obsidian }) => {
			const big = await app.vault.adapter.readBinary('Attachments/oversize.png');
			const f = app.vault.getAbstractFileByPath('Attachments/grow.png');
			if (f instanceof obsidian.TFile) await app.vault.modifyBinary(f, big);
		});
		for (let i = 0; i < 2; i++) {
			const r = await syncOnce();
			expect(r.errors).toEqual([]);
		}
		expect(await remoteSize('Attachments/grow.png')).toBe(before);
		expect(await syncStatus()).toBe('synced');
	});
});
