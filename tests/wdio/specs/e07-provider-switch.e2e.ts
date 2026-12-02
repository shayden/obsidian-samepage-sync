import { browser, expect } from '@wdio/globals';
import { intervalsSetBy, syncOnce, waitForFirstSync } from '../helpers/obsidian.js';

const pinned = () => browser.executeObsidian(({ plugins }) => {
	const s = (plugins.samepageSync as unknown as { settings: Record<string, unknown> }).settings;
	return { provider: s.provider, bucket: s.bucket, forcePathStyle: s.forcePathStyle, syncPrefix: s.syncPrefix, endpoint: s.endpoint };
});

// E7: switching to a paid provider clamps the 15 s samepage poll to a minute;
// switching back re-applies the samepage pins and the 15 s poll, and sync
// still works. (Drives the settings object as the provider dropdown's save
// does; the connection form's validation is covered by unit tests.)
describe('E7 provider switch', () => {
	before(waitForFirstSync);

	it('clamps the poll to a minute on custom', async () => {
		const delays = await intervalsSetBy({ provider: 'custom', bucket: 'elsewhere', syncPrefix: 'vault' });
		expect(delays.length).toBeGreaterThan(0);
		expect(Math.min(...delays)).toBeGreaterThanOrEqual(60_000);
		expect((await pinned()).provider).toBe('custom');
	});

	it('re-applies the samepage pins and the 15 s poll on switching back', async () => {
		const delays = await intervalsSetBy({ provider: 'samepage' });
		expect(delays).toContain(15_000);
		expect(await pinned()).toEqual({
			provider: 'samepage',
			bucket: 'notebook',
			forcePathStyle: true,
			syncPrefix: '',
			endpoint: 'http://127.0.0.1:18081',
		});
		const r = await syncOnce();
		expect(r.errors).toEqual([]);
	});
});
