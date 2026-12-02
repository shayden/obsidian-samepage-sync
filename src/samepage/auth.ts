/**
 * Sign-in to samepage's S3 facade through Cloudflare Access managed OAuth.
 *
 * Access acts as an OAuth 2.0 authorization server for the S3 hostname: a
 * public client registers itself (RFC 7591), logs in with authorization code
 * + PKCE (S256 only), and gets an opaque 15-minute access token plus a
 * refresh token that **rotates on every refresh**. The token rides
 * `Authorization: Bearer`; Access strips it before the origin and forwards
 * its own signed assertion, so samepage never sees it. (Phase 0 spike,
 * samepage `.ai/obsidian-sync-plan.md` "Auth".)
 *
 * The callback comes back through Obsidian's protocol handler
 * (`obsidian://samepage-auth`), the only redirect URI the Access app lists.
 *
 * State lives in SecretStorage as one JSON secret: the endpoint it belongs
 * to, the registered client id and the refresh token. The access token is
 * kept in memory only; a restart refreshes it. A local dev facade
 * (`DEV_MODE`, no Access) needs no sign-in: without a token no header is
 * sent.
 */

import type { RequestAuthorizer } from '../storage/ObsidianHttpHandler';
import type { SecretStore } from '../utils/secrets';

/** Obsidian protocol-handler action; the redirect URI is `obsidian://<action>`. */
export const SAMEPAGE_AUTH_ACTION = 'samepage-auth';
export const SAMEPAGE_REDIRECT_URI = `obsidian://${SAMEPAGE_AUTH_ACTION}`;

/** SecretStorage id holding {@link StoredAuth} as JSON. */
export const SAMEPAGE_AUTH_SECRET_ID = 'samepage-sync-oauth';

/** Refresh this long before the access token's stated expiry. */
const EXPIRY_MARGIN_MS = 60_000;

/** A pending login expires so a stale `state` can't be replayed much later. */
const PENDING_TTL_MS = 15 * 60_000;

/** SigV4 headers the SDK signs with placeholder keys; they must not leave the device. */
const SIGV4_HEADERS = ['authorization', 'x-amz-date', 'x-amz-content-sha256', 'x-amz-security-token'];

/** The slice of Obsidian's `requestUrl` this module uses (eases mocking). */
export type AuthHttp = (request: {
	url: string;
	method?: string;
	contentType?: string;
	body?: string;
	throw?: boolean;
}) => Promise<{ status: number; json: unknown; text: string }>;

interface ServerMetadata {
	authorization_endpoint: string;
	token_endpoint: string;
	registration_endpoint: string;
	revocation_endpoint?: string;
}

interface StoredAuth {
	/** Origin the client and tokens were issued for; anything else is discarded. */
	resource: string;
	clientId?: string;
	refreshToken?: string;
	/** Who signed in, if the token response said (display only). */
	account?: string;
}

interface PendingLogin {
	resource: string;
	verifier: string;
	state: string;
	createdAt: number;
}

export type SamepageAuthStatus =
	/** No Access in front (or not yet asked): requests go out without a token. */
	| 'signed-out'
	| 'signed-in'
	/** Access refused and refreshing didn't help: the user must sign in again. */
	| 'needs-sign-in';

export interface SamepageAuthDeps {
	http: AuthHttp;
	secrets: SecretStore;
	/** The configured S3 endpoint (the OAuth resource). */
	endpoint: () => string;
	/** Open the login page in the system browser. */
	openUrl: (url: string) => void;
	/** Called when status changes or a sign-in is needed (refresh the UI, show a notice). */
	onStatusChange?: (status: SamepageAuthStatus) => void;
	now?: () => number;
	/** Random bytes source (tests pin it). */
	randomBytes?: (n: number) => Uint8Array;
}

/** base64url without padding (RFC 4648 §5), as PKCE and `state` require. */
export function base64url(bytes: ArrayBuffer | Uint8Array): string {
	let binary = '';
	for (const b of new Uint8Array(bytes)) binary += String.fromCharCode(b);
	return btoa(binary).replace(/=+$/u, '').replace(/\+/gu, '-').replace(/\//gu, '_');
}

/** The PKCE S256 challenge for a verifier (RFC 7636 §4.2). */
export async function pkceChallenge(verifier: string): Promise<string> {
	return base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The OAuth resource (RFC 8707) for an endpoint: its origin. It must be
 * HTTPS: discovery and the bearer token travel to it, so over plain HTTP a
 * network attacker could read the token or swap the OAuth endpoints.
 * Loopback HTTP stays allowed for a local DEV_MODE facade.
 *
 * @throws When the endpoint is not an HTTPS (or loopback HTTP) URL.
 */
export function resourceFor(endpoint: string): string {
	const url = new URL(endpoint);
	if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
		throw new Error('The samepage endpoint must use HTTPS');
	}
	return url.origin;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value ? value : undefined;
}

export class SamepageAuth implements RequestAuthorizer {
	private accessToken: string | null = null;
	/** The resource the cached access token is for: it must never reach another endpoint. */
	private accessResource: string | null = null;
	private accessExpiresAt = 0;
	private metadata: { resource: string; value: ServerMetadata } | null = null;
	private pending: PendingLogin | null = null;
	/** One refresh at a time: the refresh token rotates, so a second concurrent use would fail. */
	private refreshing: Promise<boolean> | null = null;
	/** The resource whose sign-in Access refused; other endpoints are unaffected. */
	private needsSignInFor: string | null = null;
	/** Whether `needsSignInFor` came from a lapsed sign-in (true) or a first request (false). */
	private needsSignInLapsed = false;
	/** The status last reported through `onStatusChange`. */
	private reportedStatus: SamepageAuthStatus;
	private readonly now: () => number;
	private readonly randomBytes: (n: number) => Uint8Array;

	constructor(private readonly deps: SamepageAuthDeps) {
		this.now = deps.now ?? (() => Date.now());
		this.randomBytes = deps.randomBytes ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
		this.reportedStatus = this.getStatus();
	}

	/** Derived from the stored state for the current endpoint, so it follows endpoint changes. */
	getStatus(): SamepageAuthStatus {
		const resource = this.tryResource();
		if (resource && resource === this.needsSignInFor) return 'needs-sign-in';
		return this.load()?.refreshToken ? 'signed-in' : 'signed-out';
	}

	/** The endpoint may have changed: report the status if that changed it. */
	endpointChanged(): void {
		this.reportStatus();
	}

	/** The signed-in account, when the token response named one. */
	getAccount(): string | undefined {
		return this.load()?.account;
	}

	// ---------------------------------------------------------------------
	// RequestAuthorizer (called by ObsidianHttpHandler for every S3 request)
	// ---------------------------------------------------------------------

	async authorize(headers: Record<string, string>, url: string): Promise<void> {
		for (const key of Object.keys(headers)) {
			if (SIGV4_HEADERS.includes(key.toLowerCase())) delete headers[key];
		}
		// A draft connection under test may point elsewhere: never send it our token.
		if (!this.isOurs(url)) return;
		const token = await this.currentAccessToken();
		if (token) headers['authorization'] = `Bearer ${token}`;
	}

	async onUnauthorized(url: string): Promise<boolean> {
		if (!this.isOurs(url)) return false;
		// A token Access just refused is useless even if it hasn't expired.
		this.accessToken = null;
		const hadSignIn = Boolean(this.load()?.refreshToken);
		if (hadSignIn && await this.refresh()) return true;
		this.markNeedsSignIn(this.tryResource(), hadSignIn);
		return false;
	}

	/** After an unfixable 401 from our endpoint: the reason a request must wait for sign-in. */
	signInRequired(url: string): string | null {
		return this.isOurs(url) && this.getStatus() === 'needs-sign-in' ? 'Sign in to samepage to sync' : null;
	}

	/** Whether the current needs-sign-in follows a sign-in that lapsed, not a first run. */
	signInLapsed(): boolean {
		return this.needsSignInLapsed;
	}

	// ---------------------------------------------------------------------
	// Sign-in
	// ---------------------------------------------------------------------

	/**
	 * Register (once per endpoint), then open the Access login with PKCE.
	 *
	 * @returns The login URL, so the UI can also show it as a link: opening a
	 *   browser can silently fail (the spike's "login fallback").
	 */
	async startSignIn(): Promise<string> {
		const resource = this.resource();
		const meta = await this.getMetadata(resource);
		const clientId = await this.ensureClient(resource, meta);
		const verifier = base64url(this.randomBytes(32));
		const state = base64url(this.randomBytes(16));
		this.pending = { resource, verifier, state, createdAt: this.now() };
		const query = new URLSearchParams({
			response_type: 'code',
			client_id: clientId,
			redirect_uri: SAMEPAGE_REDIRECT_URI,
			state,
			code_challenge: await pkceChallenge(verifier),
			code_challenge_method: 'S256',
			resource,
		});
		const url = `${meta.authorization_endpoint}?${query.toString()}`;
		this.deps.openUrl(url);
		return url;
	}

	/**
	 * Finish a login from the `obsidian://samepage-auth` callback.
	 *
	 * @throws {Error} On an Access error, a state mismatch, or a failed exchange.
	 */
	async handleCallback(params: Record<string, string>): Promise<void> {
		const pending = this.pending;
		if (params.error) {
			throw new Error(`samepage sign-in failed: ${params.error_description || params.error}`);
		}
		if (!pending || !params.state || params.state !== pending.state ||
			this.now() - pending.createdAt > PENDING_TTL_MS) {
			throw new Error('That sign-in link is stale. Start the sign-in again from settings.');
		}
		this.pending = null;
		if (pending.resource !== this.resource()) {
			throw new Error('The samepage address changed during sign-in. Sign in again.');
		}
		if (!params.code) throw new Error('samepage sign-in returned no code');
		const meta = await this.getMetadata(pending.resource);
		const stored = this.load();
		if (!stored?.clientId) throw new Error('samepage sign-in lost its client registration. Sign in again.');
		const response = await this.postForm(meta.token_endpoint, {
			grant_type: 'authorization_code',
			code: params.code,
			redirect_uri: SAMEPAGE_REDIRECT_URI,
			client_id: stored.clientId,
			code_verifier: pending.verifier,
			resource: pending.resource,
		});
		if (response.status !== 200) {
			throw new Error(`samepage sign-in failed (token exchange HTTP ${response.status})`);
		}
		if (!this.acceptTokens(pending.resource, response.json)) {
			throw new Error('samepage sign-in returned no access token');
		}
	}

	/** Forget the tokens (and revoke the refresh token when Access offers it). */
	async signOut(): Promise<void> {
		const stored = this.load();
		this.accessToken = null;
		this.pending = null;
		if (stored) this.save({ resource: stored.resource, clientId: stored.clientId });
		this.needsSignInFor = null;
		this.reportStatus();
		if (!stored?.refreshToken || !stored.clientId) return;
		try {
			const meta = await this.getMetadata(stored.resource);
			if (meta.revocation_endpoint) {
				await this.postForm(meta.revocation_endpoint, {
					token: stored.refreshToken,
					token_type_hint: 'refresh_token',
					client_id: stored.clientId,
				});
			}
		} catch {
			// Best effort: the local copy is already gone and the grant session expires anyway.
		}
	}

	// ---------------------------------------------------------------------
	// Internals
	// ---------------------------------------------------------------------

	private resource(): string {
		return resourceFor(this.deps.endpoint());
	}

	private tryResource(): string | null {
		try {
			return this.resource();
		} catch {
			return null;
		}
	}

	/** Whether `url` is on the configured endpoint's origin (the token's audience). */
	private isOurs(url: string): boolean {
		try {
			return new URL(url).origin === this.resource();
		} catch {
			return false;
		}
	}

	private async currentAccessToken(): Promise<string | null> {
		if (this.accessToken && this.accessResource === this.tryResource() &&
			this.now() < this.accessExpiresAt - EXPIRY_MARGIN_MS) {
			return this.accessToken;
		}
		this.accessToken = null;
		if (this.load()?.refreshToken && await this.refresh()) return this.accessToken;
		return null;
	}

	private refresh(): Promise<boolean> {
		this.refreshing ??= this.doRefresh().finally(() => { this.refreshing = null; });
		return this.refreshing;
	}

	private async doRefresh(): Promise<boolean> {
		const stored = this.load();
		if (!stored?.refreshToken || !stored.clientId) return false;
		let response;
		try {
			const meta = await this.getMetadata(stored.resource);
			response = await this.postForm(meta.token_endpoint, {
				grant_type: 'refresh_token',
				refresh_token: stored.refreshToken,
				client_id: stored.clientId,
				resource: stored.resource,
			});
		} catch {
			// Offline or Access unreachable: keep the refresh token for the next try.
			return false;
		}
		if (response.status !== 200) {
			// 400 invalid_grant means the grant session ended (or the token was reused);
			// 401 means the client is unknown. Anything else (a 429 rate limit, a
			// transient 403 or 5xx) may pass, so keep the refresh token for the next try.
			if (response.status === 400 || response.status === 401) {
				this.save({ resource: stored.resource, clientId: stored.clientId, account: stored.account });
				this.markNeedsSignIn(stored.resource);
			}
			return false;
		}
		try {
			if (this.acceptTokens(stored.resource, response.json)) return true;
		} catch {
			// Never reject: callers treat a failed refresh as "not signed in".
		}
		this.markNeedsSignIn(stored.resource);
		return false;
	}

	/**
	 * Store a token response.
	 *
	 * @returns False when the body has no access token. A rotated refresh token
	 *   in it is still saved, because the old one is already spent.
	 */
	private acceptTokens(resource: string, body: unknown): boolean {
		if (!isRecord(body)) return false;
		const stored = this.load();
		const accessToken = str(body.access_token);
		this.save({
			resource,
			clientId: stored?.clientId,
			// The refresh token rotates: always keep the newest one.
			refreshToken: str(body.refresh_token) ?? stored?.refreshToken,
			account: str(body.email) ?? stored?.account,
		});
		if (!accessToken) return false;
		const expiresIn = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 900;
		this.accessToken = accessToken;
		this.accessResource = resource;
		this.accessExpiresAt = this.now() + expiresIn * 1000;
		if (this.needsSignInFor === resource) this.needsSignInFor = null;
		this.reportStatus();
		return true;
	}

	private async ensureClient(resource: string, meta: ServerMetadata): Promise<string> {
		const stored = this.load();
		if (stored?.clientId) return stored.clientId;
		const response = await this.deps.http({
			url: meta.registration_endpoint,
			method: 'POST',
			contentType: 'application/json',
			throw: false,
			body: JSON.stringify({
				client_name: 'samepage Sync (Obsidian)',
				redirect_uris: [SAMEPAGE_REDIRECT_URI],
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
				token_endpoint_auth_method: 'none',
			}),
		});
		const clientId = isRecord(response.json) ? str(response.json.client_id) : undefined;
		if (response.status >= 300 || !clientId) {
			throw new Error(`samepage sign-in: client registration failed (HTTP ${response.status})`);
		}
		this.save({ resource, clientId });
		return clientId;
	}

	private async getMetadata(resource: string): Promise<ServerMetadata> {
		if (this.metadata?.resource === resource) return this.metadata.value;
		const response = await this.deps.http({
			url: `${resource}/.well-known/oauth-authorization-server`,
			throw: false,
		});
		const body = isRecord(response.json) ? response.json : {};
		const authorization_endpoint = str(body.authorization_endpoint);
		const token_endpoint = str(body.token_endpoint);
		const registration_endpoint = str(body.registration_endpoint);
		if (response.status !== 200 || !authorization_endpoint || !token_endpoint || !registration_endpoint) {
			throw new Error(`samepage sign-in isn't available at ${resource} (HTTP ${response.status})`);
		}
		const value: ServerMetadata = {
			authorization_endpoint,
			token_endpoint,
			registration_endpoint,
			revocation_endpoint: str(body.revocation_endpoint),
		};
		for (const url of Object.values(value) as (string | undefined)[]) {
			if (url !== undefined && new URL(url).protocol !== 'https:') {
				throw new Error('samepage sign-in metadata must use HTTPS endpoints');
			}
		}
		this.metadata = { resource, value };
		return value;
	}

	private postForm(url: string, form: Record<string, string>) {
		return this.deps.http({
			url,
			method: 'POST',
			contentType: 'application/x-www-form-urlencoded',
			body: new URLSearchParams(form).toString(),
			throw: false,
		});
	}

	/** Stored state for the current endpoint; state for another endpoint is ignored. */
	private load(): StoredAuth | null {
		let resource: string;
		try {
			resource = this.resource();
		} catch {
			return null;
		}
		const raw = this.deps.secrets.getSecret(SAMEPAGE_AUTH_SECRET_ID);
		if (!raw) return null;
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!isRecord(parsed) || parsed.resource !== resource) return null;
			return {
				resource,
				clientId: str(parsed.clientId),
				refreshToken: str(parsed.refreshToken),
				account: str(parsed.account),
			};
		} catch {
			return null;
		}
	}

	private save(state: StoredAuth): void {
		this.deps.secrets.setSecret(SAMEPAGE_AUTH_SECRET_ID, JSON.stringify(state));
	}

	private markNeedsSignIn(resource: string | null, hadSignIn = true): void {
		if (!resource) return;
		this.needsSignInFor = resource;
		this.needsSignInLapsed = hadSignIn;
		this.reportStatus();
	}

	private reportStatus(): void {
		const status = this.getStatus();
		if (status === this.reportedStatus) return;
		this.reportedStatus = status;
		this.deps.onStatusChange?.(status);
	}
}
