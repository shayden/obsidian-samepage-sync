/**
 * Provider profiles: the one seam for provider-specific behaviour.
 *
 * Upstream providers (AWS, R2, B2, RustFS, other) share {@link defaultProfile},
 * which wraps the switch statements in `S3Config`. A fork-specific provider
 * registers its own profile with {@link registerProviderProfile} from its own
 * module, so `storage/`, `sync/` and `utils/` never import it.
 *
 * Registration happens when that module is imported (the plugin entry point
 * imports it); a test that needs such a provider's behaviour imports it too.
 */

import type { S3ClientConfig } from '@aws-sdk/client-s3';
import { S3_PROVIDER_NAMES, type S3ProviderType, type S3SyncBackupSettings } from '../types';
import type { S3Credentials } from '../utils/secrets';
import type { RequestAuthorizer } from './ObsidianHttpHandler';
import { buildS3ClientConfig, getEndpointForProvider, validateConnectionSettings } from './S3Config';

export interface ProviderProfile {
	/** Name shown in settings and messages. */
	readonly displayName: string;
	/** The endpoint requests go to; `undefined` lets the SDK derive it (AWS). Throws when one is required and missing. */
	endpoint(settings: S3SyncBackupSettings): string | undefined;
	/** The `S3Client` config. `auth` replaces SigV4 only for a profile that authenticates another way. */
	clientConfig(settings: S3SyncBackupSettings, credentials: S3Credentials, auth?: RequestAuthorizer): S3ClientConfig;
	/** Client-side checks before any request; human-readable errors, empty when valid. */
	validate(settings: S3SyncBackupSettings, credentials: S3Credentials): string[];
	/** Whether the user supplies an access key pair (otherwise the plugin passes placeholders). */
	readonly requiresAccessKeys: boolean;
	/** Settings the provider forces, merged over the user's on load, save and connection save. */
	pins(settings: S3SyncBackupSettings): Partial<S3SyncBackupSettings>;
	/** Whether a vault path may sync at all (shape and type, not size). */
	acceptsPath(path: string): boolean;
	/** Whether a local file of this size may sync; a refused file is left out of every pass. */
	acceptsSize(path: string, size: number): boolean;
	/** Floor for the periodic sync interval (a third-party bucket bills per request). */
	readonly minSyncIntervalMinutes: number;
	/** Set when the profile pins encryption off: why, for the settings tab. */
	readonly encryptionOff?: string;
	/** Set when the profile pins backups off: why, for the settings tab. */
	readonly backupsOff?: string;
}

/** Intervals below this are offered only to a profile that lowers its floor. */
export const MIN_THIRD_PARTY_SYNC_INTERVAL_MINUTES = 1;

/**
 * Placeholder credentials for a profile without access keys: the SDK refuses
 * to build a client without a pair, and that profile's `RequestAuthorizer`
 * strips the SigV4 headers signed with it.
 */
export const PLACEHOLDER_CREDENTIALS: Readonly<S3Credentials> = Object.freeze({
	accessKeyId: 'placeholder',
	secretAccessKey: 'placeholder',
});

/** The profile every upstream provider uses: today's `S3Config` behaviour. */
export function defaultProfile(provider: S3ProviderType): ProviderProfile {
	return {
		displayName: S3_PROVIDER_NAMES[provider] ?? 'Unknown',
		endpoint: getEndpointForProvider,
		clientConfig: (settings, credentials) => buildS3ClientConfig(settings, credentials),
		validate: validateConnectionSettings,
		requiresAccessKeys: true,
		pins: () => ({}),
		acceptsPath: () => true,
		acceptsSize: () => true,
		minSyncIntervalMinutes: MIN_THIRD_PARTY_SYNC_INTERVAL_MINUTES,
	};
}

const registered = new Map<string, ProviderProfile>();

/** Give `provider` its own profile in place of the default. */
export function registerProviderProfile(provider: S3ProviderType, profile: ProviderProfile): void {
	registered.set(provider, profile);
}

export function getProviderProfile(provider: S3ProviderType): ProviderProfile {
	return registered.get(provider) ?? defaultProfile(provider);
}

/**
 * Force the profile's pins onto `settings` in place (the plugin shares one
 * settings object across subsystems). Idempotent.
 *
 * @returns `true` when anything changed.
 */
export function applyProfilePins(settings: S3SyncBackupSettings): boolean {
	const pins = getProviderProfile(settings.provider).pins(settings);
	let changed = false;
	for (const key of Object.keys(pins) as (keyof S3SyncBackupSettings)[]) {
		if (settings[key] !== pins[key]) {
			setSetting(settings, key, pins[key]);
			changed = true;
		}
	}
	return changed;
}

function setSetting<K extends keyof S3SyncBackupSettings>(
	settings: S3SyncBackupSettings, key: K, value: S3SyncBackupSettings[K],
): void {
	settings[key] = value;
}

/** The credentials to build a client with: SecretStorage's, or placeholders for a profile without keys. */
export function resolveCredentials(settings: S3SyncBackupSettings, stored: () => S3Credentials): S3Credentials {
	return getProviderProfile(settings.provider).requiresAccessKeys ? stored() : { ...PLACEHOLDER_CREDENTIALS };
}
