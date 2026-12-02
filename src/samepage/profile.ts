/**
 * The `samepage` provider profile.
 *
 * samepage's S3 facade serves one owner's notebook as the bucket `notebook`.
 * It authenticates with Cloudflare Access (a bearer token, see
 * `SamepageAuth`), not SigV4. It accepts only Markdown, JSON, folder markers
 * and raster images, and refuses hidden keys. This module pins the settings
 * the facade needs and filters what the plugin tries to sync, so a refusal
 * is never retried every cycle.
 */

import type { S3SyncBackupSettings } from '../types';
import { isSafeVaultPath } from '../utils/paths';
import { ObsidianHttpHandler } from '../storage/ObsidianHttpHandler';
import { PLACEHOLDER_CREDENTIALS, registerProviderProfile, type ProviderProfile } from '../storage/ProviderProfile';
import { buildS3ClientConfig, validateConnectionSettings } from '../storage/S3Config';

/** Production S3 hostname (its own Cloudflare Access app with managed OAuth). */
export const SAMEPAGE_DEFAULT_ENDPOINT = 'https://samepage-s3.pagefault.page';

/** The facade's only bucket. */
export const SAMEPAGE_BUCKET = 'notebook';

/**
 * What this fork changes in upstream's `DEFAULT_SETTINGS` for a fresh
 * install (no `data.json`, or an empty one): it exists to sync with samepage,
 * so it starts there, polling every 15 s on top of syncing after edits.
 * Existing settings are never touched.
 */
export const FORK_DEFAULTS: Readonly<Partial<S3SyncBackupSettings>> = {
	provider: 'samepage',
	syncIntervalMinutes: 0.25,
};

/** Raster formats the facade accepts (it decodes them, so the extension is only a hint). */
const RASTER_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

/** Facade caps (samepage `session/raster.go` and `notebook_s3.go`). */
export const SAMEPAGE_MAX_RASTER_BYTES = 4 * 1024 * 1024;
export const SAMEPAGE_MAX_JSON_BYTES = 64 * 1024;
const MAX_PATH_BYTES = 1024;
const MAX_PATH_DEPTH = 16;

export function isSamepageProfile(settings: Pick<S3SyncBackupSettings, 'provider'>): boolean {
	return settings.provider === 'samepage';
}

/** The configured endpoint, or production when it is blank. */
export function samepageEndpoint(settings: Pick<S3SyncBackupSettings, 'endpoint'>): string {
	return settings.endpoint.trim() || SAMEPAGE_DEFAULT_ENDPOINT;
}

/** The fields the facade requires (see {@link ProviderProfile.pins}). */
function samepagePins(settings: S3SyncBackupSettings): Partial<S3SyncBackupSettings> {
	return {
		endpoint: samepageEndpoint(settings),
		bucket: SAMEPAGE_BUCKET,
		region: 'auto',
		forcePathStyle: true,
		syncPrefix: '',
		encryptionEnabled: false,
		pendingEncryptedConnection: false,
		rememberPassphrase: false,
		backupEnabled: false,
	};
}

function extension(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/**
 * Whether this path syncs under the profile: the facade would accept it
 * (path shape and file type, not size) and Obsidian can see it.
 *
 * - Folder markers (`dir/`) are not vault files.
 * - Hidden segments never sync. The facade accepts one, `.samepage/` (a
 *   world folder's `folder.json`), but Obsidian's vault API doesn't list
 *   dot-folders: a downloaded copy would read as deleted next cycle, and
 *   the plugin would delete it remotely. samepage keeps it server-side.
 */
export function samepageAcceptsPath(path: string): boolean {
	// The shared shape rules (empty, absolute, control characters, backslashes,
	// empty or dot segments, so also folder markers) come from the vault check.
	if (!isSafeVaultPath(path)) return false;
	if (new TextEncoder().encode(path).length > MAX_PATH_BYTES) return false;
	const segments = path.split('/');
	if (segments.length > MAX_PATH_DEPTH) return false;
	if (segments.some((segment) => !segment.trim() || segment.startsWith('.'))) return false;
	const ext = extension(path);
	return ext === 'md' || ext === 'json' || RASTER_EXTENSIONS.has(ext);
}

/**
 * Whether the facade would accept a local file of this size. Markdown has a
 * rune and line cap that only the server checks; an over-long page fails
 * loudly instead of being skipped, because skipping would hide it.
 */
export function samepageAcceptsSize(path: string, size: number): boolean {
	const ext = extension(path);
	if (ext === 'json') return size <= SAMEPAGE_MAX_JSON_BYTES;
	if (RASTER_EXTENSIONS.has(ext)) return size <= SAMEPAGE_MAX_RASTER_BYTES;
	return true;
}

export const SAMEPAGE_PROFILE: ProviderProfile = {
	displayName: 'samepage notebook',
	endpoint: samepageEndpoint,
	clientConfig(settings, credentials, auth) {
		const config = buildS3ClientConfig(
			{ ...settings, endpoint: samepageEndpoint(settings), forcePathStyle: true }, credentials);
		// The Access bearer token replaces SigV4 (the authorizer strips its headers).
		return { ...config, requestHandler: new ObsidianHttpHandler({ requestTimeout: 30000, auth }) };
	},
	validate(settings) {
		// The bucket is pinned and the bearer token replaces access keys.
		const errors = settings.bucket && settings.bucket !== SAMEPAGE_BUCKET
			? [`The samepage bucket is "${SAMEPAGE_BUCKET}"`]
			: [];
		return errors.concat(validateConnectionSettings({ ...settings, bucket: SAMEPAGE_BUCKET }, PLACEHOLDER_CREDENTIALS));
	},
	requiresAccessKeys: false,
	pins: samepagePins,
	acceptsPath: samepageAcceptsPath,
	acceptsSize: samepageAcceptsSize,
	// Listing our own server is cheap, so the 15 s poll is allowed.
	minSyncIntervalMinutes: 0,
	encryptionOff: 'Off for samepage: the notebook keeps pages as plain text so samepage can show and search them.',
	backupsOff: 'Off for samepage: the notebook accepts only pages, JSON and images, not backup archives.',
};

registerProviderProfile('samepage', SAMEPAGE_PROFILE);
