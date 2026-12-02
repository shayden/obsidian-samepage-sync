/**
 * samepage profile end to end: two simulated devices run the real SyncEngine
 * against a samepage dev facade (`DEV_MODE=1 S3_ADDR=...`, provider `sp`; see
 * CLAUDE.md). Skipped unless the `SP_*` env vars are set.
 *
 * It checks what the unit tests can't: the facade's refusals never surface as
 * sync errors (the profile skips them client-side), server-only keys
 * (`.samepage/folder.json`, folder markers) survive repeated syncs, and the
 * usual edit / delete / conflict flows work through the facade's ETags.
 *
 * The empty sync prefix makes the whole (scratch) notebook the namespace, so
 * each test starts by emptying it.
 */

import { TFile } from 'obsidian';

import '../../src/samepage/profile';
import { applyProfilePins } from '../../src/storage/ProviderProfile';
import {
	createDevice, getConfiguredProviders, initDevice, teardownDevice, type E2EDevice,
} from './helpers/e2e-harness';

const provider = getConfiguredProviders().find((p) => p.id === 'sp');
const describeSamepage = provider ? describe : describe.skip;

/** A valid 1x1 PNG (the facade decodes rasters, so random bytes won't do). */
const PNG = Uint8Array.from(atob(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
), (c) => c.charCodeAt(0));

function newDevice(deviceId: string): E2EDevice {
	const device = createDevice({ provider: provider!, deviceId, testPrefix: '' });
	applyProfilePins(device.settings);
	device.settings.excludePatterns = [];
	device.pathCodec.updatePrefix(device.settings.syncPrefix);
	device.syncEngine.updateSettings(device.settings);
	return device;
}

async function remoteKeys(device: E2EDevice): Promise<string[]> {
	return (await device.s3Provider.listObjects('')).map((o) => o.key).sort();
}

async function emptyNotebook(device: E2EDevice): Promise<void> {
	const keys = await remoteKeys(device);
	if (keys.length) await device.s3Provider.deleteFiles(keys);
}

async function text(device: E2EDevice, path: string): Promise<string> {
	const file = device.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) throw new Error(`missing ${path}`);
	return device.vault.read(file);
}

async function syncOk(device: E2EDevice) {
	const result = await device.syncEngine.sync();
	expect(result.errors).toEqual([]);
	return result;
}

describeSamepage('samepage profile E2E', () => {
	let a: E2EDevice;
	let b: E2EDevice;

	beforeEach(async () => {
		a = newDevice('device-a');
		b = newDevice('device-b');
		await initDevice(a);
		await initDevice(b);
		await emptyNotebook(a);
	});

	afterEach(async () => {
		await emptyNotebook(a);
		await teardownDevice(a);
		await teardownDevice(b);
	});

	it('uploads only what the facade accepts, without errors', async () => {
		a.vault.seed('World/Town.md', '# Town\n\n- inn\n');
		a.vault.seed('World/data.json', '{"a":1}');
		a.vault.seed('World/map.png', PNG);
		a.vault.seed('World/scan.pdf', '%PDF-1.4');
		a.vault.seed('World/notes.txt', 'plain');
		a.vault.seed('World/huge.png', new Uint8Array(4 * 1024 * 1024 + 1));

		const result = await syncOk(a);

		expect(result.filesUploaded).toBe(3);
		expect(await remoteKeys(a)).toEqual(['World/Town.md', 'World/data.json', 'World/map.png']);
	});

	it('leaves server-only keys alone across repeated syncs on two devices', async () => {
		await a.s3Provider.uploadFile('World/.samepage/folder.json', '{"world":"w1"}', { contentType: 'application/json' });
		await a.s3Provider.uploadFile('Empty/', '', { contentType: 'application/x-directory' });
		a.vault.seed('World/Town.md', '# Town\n');

		await syncOk(a);
		await syncOk(b);
		await syncOk(a);
		await syncOk(b);

		expect(b.vault.has('World/Town.md')).toBe(true);
		expect(b.vault.has('World/.samepage/folder.json')).toBe(false);
		expect(await remoteKeys(a)).toEqual(['Empty/', 'World/.samepage/folder.json', 'World/Town.md']);
	});

	it('carries edits, images and deletes between devices', async () => {
		a.vault.seed('World/Town.md', '# Town\n');
		a.vault.seed('World/map.png', PNG);
		await syncOk(a);
		await syncOk(b);
		expect(new Uint8Array(await b.vault.readBinary(b.vault.getAbstractFileByPath('World/map.png') as TFile))).toEqual(PNG);

		const town = b.vault.getAbstractFileByPath('World/Town.md') as TFile;
		await b.vault.modify(town, '# Town\n\n- edited on B\n');
		await syncOk(b);
		await syncOk(a);
		expect(await text(a, 'World/Town.md')).toBe('# Town\n\n- edited on B\n');

		await a.vault.delete(a.vault.getAbstractFileByPath('World/map.png') as TFile);
		await syncOk(a);
		await syncOk(b);
		expect(b.vault.has('World/map.png')).toBe(false);
		expect(await remoteKeys(a)).toEqual(['World/Town.md']);
	});

	it('turns concurrent edits into a conflict instead of a clobber', async () => {
		a.vault.seed('Page.md', 'base\n');
		await syncOk(a);
		await syncOk(b);

		await a.vault.modify(a.vault.getAbstractFileByPath('Page.md') as TFile, 'from A\n');
		await b.vault.modify(b.vault.getAbstractFileByPath('Page.md') as TFile, 'from B\n');
		await syncOk(a);
		const result = await b.syncEngine.sync();

		expect(result.conflicts.length).toBe(1);
		const remote = await a.s3Provider.downloadFileWithMetadata('Page.md');
		expect(new TextDecoder().decode(remote!.content)).toBe('from A\n');
	});
});
