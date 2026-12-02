/**
 * ProviderProfile contract: what each provider resolves to (client config,
 * validation, pins, path filter, poll floor, encryption and backups). The
 * snapshot was recorded from the switch statements the profiles replaced
 * (phase 3, before R2), so a profile that drifts from them fails here.
 */
import { DEFAULT_SETTINGS, S3_PROVIDER_NAMES, type S3ProviderType, type S3SyncBackupSettings } from '../../src/types';
import type { S3Credentials } from '../../src/utils/secrets';
import { SecretVault } from '../../src/utils/secrets';
import type { RequestAuthorizer } from '../../src/storage/ObsidianHttpHandler';
import { getProviderProfile, resolveCredentials } from '../../src/storage/ProviderProfile';
import { effectiveSyncIntervalMs } from '../../src/sync/SyncScheduler';
import '../../src/samepage/profile';

const PROVIDERS = Object.keys(S3_PROVIDER_NAMES) as S3ProviderType[];

const VARIANTS: Record<string, Partial<S3SyncBackupSettings>> = {
	blank: { endpoint: '', region: '', bucket: '', forcePathStyle: false },
	padded: { endpoint: ' https://s3.example.com ', region: 'us-east-1', bucket: 'notebook', forcePathStyle: false },
	pathStyle: { endpoint: 'https://s3.example.com', region: 'eu', bucket: 'other', forcePathStyle: true },
	badEndpoint: { endpoint: 'ftp://user:pw@s3.example.com', region: 'auto', bucket: 'b', forcePathStyle: false },
};

const PATHS = ['a.md', 'dir/b.json', 'img.png', 'doc.pdf', 'dir/', '.obsidian/app.json', '.samepage/folder.json'];
const SIZES: [string, number][] = [['a.png', 4 * 1024 * 1024 + 1], ['a.json', 64 * 1024 + 1], ['a.md', 50 * 1024 * 1024]];
const VALID: S3Credentials = { accessKeyId: 'AKIA', secretAccessKey: 'secret' };
const AUTH: RequestAuthorizer = { authorize: async () => {}, onUnauthorized: async () => false };

function settings(provider: S3ProviderType, variant: Partial<S3SyncBackupSettings>): S3SyncBackupSettings {
	return { ...DEFAULT_SETTINGS, ...variant, provider, accessKeyIdSecret: 'id', secretAccessKeySecret: 'key' };
}

/** Credentials the plugin would resolve from an empty SecretStorage. */
function storedCredentials(s: S3SyncBackupSettings): S3Credentials {
	return new SecretVault({ getSecret: () => null, setSecret: () => {} }).getCredentials(s);
}

function attempt<T>(fn: () => T): T | { throws: string } {
	try {
		return fn();
	} catch (error) {
		return { throws: (error as Error).message };
	}
}

/** Each value read the way its call site reads it. */
function observe(provider: S3ProviderType, variant: Partial<S3SyncBackupSettings>) {
	const s = settings(provider, variant);
	const profile = getProviderProfile(provider);
	const config = attempt(() => {
		const c = profile.clientConfig(s, VALID, AUTH);
		const handler = c.requestHandler as unknown as { auth?: RequestAuthorizer };
		return { endpoint: c.endpoint, forcePathStyle: c.forcePathStyle, region: c.region, bearer: handler.auth === AUTH };
	});
	return {
		displayName: profile.displayName,
		config,
		validateWithKeys: profile.validate(s, VALID),
		validateStored: profile.validate(s, resolveCredentials(s, () => storedCredentials(s))),
		pins: profile.pins(s),
		accepted: PATHS.filter((path) => profile.acceptsPath(path)),
		oversize: SIZES.filter(([path, size]) => !profile.acceptsSize(path, size)).map(([path]) => path),
		pollMs: [0.25, 5].map((minutes) => effectiveSyncIntervalMs({ ...s, syncIntervalMinutes: minutes })),
		encryptionAllowed: !profile.encryptionOff,
		backupsAllowed: !profile.backupsOff,
	};
}

describe('ProviderProfile contract', () => {
	it.each(PROVIDERS)('%s', (provider) => {
		const seen = Object.fromEntries(Object.entries(VARIANTS).map(([name, v]) => [name, observe(provider, v)]));
		expect(seen).toMatchSnapshot();
	});
});
