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
import type { S3Credentials } from '../utils/secrets';
import { isSafeVaultPath } from '../utils/paths';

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

/**
 * Placeholder credentials. The SDK refuses to build a client without some,
 * and the bearer handler strips the SigV4 headers it signs with them.
 */
export const SAMEPAGE_DUMMY_CREDENTIALS: S3Credentials = Object.freeze({
	accessKeyId: 'samepage',
	secretAccessKey: 'samepage',
});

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

/**
 * Force the settings the facade requires. Mutates in place (the plugin shares
 * one settings object across subsystems) and is idempotent.
 *
 * @returns `true` when anything changed.
 */
export function pinSamepageProfile(settings: S3SyncBackupSettings): boolean {
	let changed = false;
	const pins = samepagePins(settings);
	for (const key of Object.keys(pins) as (keyof S3SyncBackupSettings)[]) {
		if (settings[key] !== pins[key]) {
			setSetting(settings, key, pins[key]);
			changed = true;
		}
	}
	return changed;
}

/** Type-checked single-field write, for loops over setting keys. */
function setSetting<K extends keyof S3SyncBackupSettings>(
	settings: S3SyncBackupSettings, key: K, value: S3SyncBackupSettings[K],
): void {
	settings[key] = value;
}

/**
 * The fields the profile forces, for callers that must merge them without
 * overwriting unrelated settings. Empty for other providers.
 */
export function samepagePins(settings: S3SyncBackupSettings): Partial<S3SyncBackupSettings> {
	if (!isSamepageProfile(settings)) return {};
	return {
		endpoint: settings.endpoint.trim() || SAMEPAGE_DEFAULT_ENDPOINT,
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
