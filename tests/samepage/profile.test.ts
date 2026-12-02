import { DEFAULT_SETTINGS, type S3SyncBackupSettings } from '../../src/types';
import {
	isSamepageProfile, samepageAcceptsPath, samepageAcceptsSize,
	SAMEPAGE_BUCKET, SAMEPAGE_DEFAULT_ENDPOINT, SAMEPAGE_PROFILE,
} from '../../src/samepage/profile';
import {
	applyProfilePins, getProviderProfile, PLACEHOLDER_CREDENTIALS, resolveCredentials,
} from '../../src/storage/ProviderProfile';
import { isSafeVaultPath } from '../../src/utils/paths';

function settings(overrides: Partial<S3SyncBackupSettings> = {}): S3SyncBackupSettings {
	return { ...DEFAULT_SETTINGS, ...overrides };
}

describe('samepage profile', () => {
	it('is registered for the samepage provider', () => {
		expect(getProviderProfile('samepage')).toBe(SAMEPAGE_PROFILE);
	});

	describe('applyProfilePins', () => {
		it('forces the facade settings and reports the change once', () => {
			const s = settings({
				provider: 'samepage', endpoint: '  ', bucket: 'other', syncPrefix: 'vault',
				encryptionEnabled: true, pendingEncryptedConnection: true, rememberPassphrase: true,
				backupEnabled: true, forcePathStyle: false, region: 'us-east-1',
			});
			expect(applyProfilePins(s)).toBe(true);
			expect(s).toMatchObject({
				endpoint: SAMEPAGE_DEFAULT_ENDPOINT, bucket: SAMEPAGE_BUCKET, syncPrefix: '', region: 'auto',
				forcePathStyle: true, encryptionEnabled: false, pendingEncryptedConnection: false,
				rememberPassphrase: false, backupEnabled: false,
			});
			expect(applyProfilePins(s)).toBe(false);
		});

		it('keeps a custom endpoint (local dev)', () => {
			const s = settings({ provider: 'samepage', endpoint: 'http://127.0.0.1:18081' });
			applyProfilePins(s);
			expect(s.endpoint).toBe('http://127.0.0.1:18081');
		});

		it('leaves other providers alone', () => {
			const s = settings({ provider: 'r2', backupEnabled: true, syncPrefix: 'vault' });
			expect(applyProfilePins(s)).toBe(false);
			expect(getProviderProfile(s.provider).pins(s)).toEqual({});
			expect(s.backupEnabled).toBe(true);
			expect(isSamepageProfile(s)).toBe(false);
		});
	});

	describe('samepageAcceptsPath', () => {
		it.each([
			'Page.md', 'World/Town/Inn.md', 'data.json', 'img.png', 'img.JPG', 'img.jpeg', 'img.gif',
			'_assets/x.webp', 'Name with spaces/é page.md',
		])('accepts %s', (path) => expect(samepageAcceptsPath(path)).toBe(true));

		it.each([
			'', 'World/', 'notes.txt', 'scan.pdf', 'drawing.svg', 'Board.canvas', 'noext',
			'.obsidian/app.json', '.obsidian-s3-sync/.sync.lock.json', 'World/.samepage/folder.json',
			'.hidden.md', 'a//b.md', 'a/ /b.md', 'a/../b.md', `back${String.fromCharCode(92)}slash.md`, `tab${String.fromCharCode(9)}here.md`,
			`${'a/'.repeat(16)}x.md`, `${'x'.repeat(1025)}.md`,
		])('refuses %j', (path) => expect(samepageAcceptsPath(path)).toBe(false));

		// The profile only narrows the vault check: whatever isSafeVaultPath
		// refuses, the profile refuses too.
		it.each([
			'', '/abs.md', 'C:/x.md', 'c:x.md', 'a//b.md', 'a/./b.md', 'a/../b.md', '../b.md', 'World/',
			`back${String.fromCharCode(92)}slash.md`, `nul${String.fromCharCode(0)}.md`, `del${String.fromCharCode(127)}.md`,
		])('agrees with isSafeVaultPath on %j', (path) => {
			expect(isSafeVaultPath(path)).toBe(false);
			expect(samepageAcceptsPath(path)).toBe(false);
		});

		it.each(['Page.md', 'World/Town/Inn.md', 'img.png'])('%s is a safe vault path too', (path) => {
			expect(isSafeVaultPath(path)).toBe(true);
			expect(samepageAcceptsPath(path)).toBe(true);
		});
	});

	describe('samepageAcceptsSize', () => {
		it('caps rasters at 4 MiB and JSON at 64 KiB, never Markdown', () => {
			expect(samepageAcceptsSize('a.png', 4 * 1024 * 1024)).toBe(true);
			expect(samepageAcceptsSize('a.png', 4 * 1024 * 1024 + 1)).toBe(false);
			expect(samepageAcceptsSize('a.json', 64 * 1024)).toBe(true);
			expect(samepageAcceptsSize('a.json', 64 * 1024 + 1)).toBe(false);
			expect(samepageAcceptsSize('a.md', 50 * 1024 * 1024)).toBe(true);
		});
	});

	describe('S3 config', () => {
		it('uses the default endpoint, path style and no access keys', () => {
			const s = settings({ provider: 'samepage', endpoint: '' });
			expect(SAMEPAGE_PROFILE.endpoint(s)).toBe(SAMEPAGE_DEFAULT_ENDPOINT);
			const creds = { accessKeyId: '', secretAccessKey: '' };
			const config = SAMEPAGE_PROFILE.clientConfig(s, creds);
			expect(config).toMatchObject({ endpoint: SAMEPAGE_DEFAULT_ENDPOINT, forcePathStyle: true });
			expect(SAMEPAGE_PROFILE.validate({ ...s, bucket: '' }, creds)).toEqual([]);
			expect(SAMEPAGE_PROFILE.validate({ ...s, bucket: 'x' }, creds)).toEqual(['The samepage bucket is "notebook"']);
		});

		it('resolves placeholder credentials without touching SecretStorage', () => {
			const stored = jest.fn();
			expect(resolveCredentials(settings({ provider: 'samepage', accessKeyIdSecret: 'id' }), stored))
				.toEqual(PLACEHOLDER_CREDENTIALS);
			expect(stored).not.toHaveBeenCalled();
		});
	});
});
