import {
	base64url, pkceChallenge, resourceFor, SamepageAuth, SAMEPAGE_AUTH_SECRET_ID, SAMEPAGE_REDIRECT_URI,
	type AuthHttp, type SamepageAuthStatus,
} from '../../src/samepage/auth';

const ENDPOINT = 'https://sp.example';
const TEAM = 'https://team.cloudflareaccess.com/cdn-cgi/access/oauth';
const OBJECT_URL = `${ENDPOINT}/notebook/Page.md`;

interface Call { url: string; method?: string; body?: string }

/** A fake Access managed-OAuth server with rotating refresh tokens. */
function fakeAccess() {
	const calls: Call[] = [];
	let issued = 0;
	let validRefresh = new Set<string>();
	const state = { refreshStatus: 200, metadataStatus: 200, httpMetadata: false };
	const http: AuthHttp = async (req) => {
		calls.push({ url: req.url, method: req.method, body: req.body });
		const form = new URLSearchParams(req.body ?? '');
		if (req.url === `${ENDPOINT}/.well-known/oauth-authorization-server`) {
			const base = state.httpMetadata ? TEAM.replace('https:', 'http:') : TEAM;
			return { status: state.metadataStatus, text: '', json: {
				authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`,
				registration_endpoint: `${base}/register`, revocation_endpoint: `${base}/revoke`,
			} };
		}
		if (req.url === `${TEAM}/register`) return { status: 201, text: '', json: { client_id: 'client-1' } };
		if (req.url === `${TEAM}/revoke`) return { status: 200, text: '', json: {} };
		if (req.url === `${TEAM}/token`) {
			if (form.get('grant_type') === 'refresh_token') {
				const token = form.get('refresh_token') ?? '';
				if (state.refreshStatus !== 200 || !validRefresh.has(token)) {
					return { status: state.refreshStatus === 200 ? 400 : state.refreshStatus, text: '', json: { error: 'invalid_grant' } };
				}
			}
			issued += 1;
			validRefresh = new Set([`refresh-${issued}`]);
			return { status: 200, text: '', json: {
				access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, expires_in: 900, token_type: 'Bearer',
			} };
		}
		return { status: 404, text: '', json: null };
	};
	return { http: jest.fn(http), calls, state };
}

function memorySecrets() {
	const map = new Map<string, string>();
	return { map, getSecret: (id: string) => map.get(id) ?? null, setSecret: (id: string, v: string) => { map.set(id, v); } };
}

function setup(endpoint = ENDPOINT) {
	const access = fakeAccess();
	const secrets = memorySecrets();
	let now = 1_000_000;
	const statuses: SamepageAuthStatus[] = [];
	const opened: string[] = [];
	let counter = 0;
	let current = endpoint;
	const auth = new SamepageAuth({
		http: access.http,
		secrets,
		endpoint: () => current,
		openUrl: (u) => { opened.push(u); },
		onStatusChange: (s) => { statuses.push(s); },
		now: () => now,
		randomBytes: (n) => new Uint8Array(n).fill(++counter),
	});
	const setEndpoint = (e: string) => { current = e; auth.endpointChanged(); };
	return { auth, access, secrets, statuses, opened, setEndpoint, advance: (ms: number) => { now += ms; } };
}

async function signIn(ctx: ReturnType<typeof setup>) {
	const url = new URL(await ctx.auth.startSignIn());
	await ctx.auth.handleCallback({ action: 'samepage-auth', code: 'code-1', state: url.searchParams.get('state')! });
	return url;
}

async function headersFor(auth: SamepageAuth, url = OBJECT_URL) {
	const headers: Record<string, string> = {
		Authorization: 'AWS4-HMAC-SHA256 Credential=samepage', 'X-Amz-Date': 'x', 'x-amz-content-sha256': 'y', 'content-type': 'text/markdown',
	};
	await auth.authorize(headers, url);
	return headers;
}

describe('SamepageAuth', () => {
	it('builds a PKCE S256 login for the endpoint origin and registers the client once', async () => {
		const ctx = setup(`${ENDPOINT}/`);
		const url = new URL(await ctx.auth.startSignIn());
		await ctx.auth.startSignIn();

		expect(url.origin + url.pathname).toBe(`${TEAM}/authorize`);
		const q = url.searchParams;
		expect(q.get('response_type')).toBe('code');
		expect(q.get('client_id')).toBe('client-1');
		expect(q.get('redirect_uri')).toBe(SAMEPAGE_REDIRECT_URI);
		expect(q.get('code_challenge_method')).toBe('S256');
		expect(q.get('resource')).toBe(ENDPOINT);
		expect(q.get('code_challenge')).toBe(await pkceChallenge(base64url(new Uint8Array(32).fill(1))));
		expect(ctx.opened).toHaveLength(2);
		expect(ctx.access.calls.filter((c) => c.url.endsWith('/register'))).toHaveLength(1);
		const reg = JSON.parse(ctx.access.calls.find((c) => c.url.endsWith('/register'))!.body!) as Record<string, unknown>;
		expect(reg).toMatchObject({ redirect_uris: [SAMEPAGE_REDIRECT_URI], token_endpoint_auth_method: 'none' });
	});

	it('exchanges the callback code with the verifier and stores only the refresh token', async () => {
		const ctx = setup();
		await signIn(ctx);

		const exchange = new URLSearchParams(ctx.access.calls.find((c) => c.body?.includes('grant_type=authorization_code'))!.body);
		expect(exchange.get('code')).toBe('code-1');
		expect(exchange.get('code_verifier')).toBe(base64url(new Uint8Array(32).fill(1)));
		expect(exchange.get('resource')).toBe(ENDPOINT);
		expect(ctx.auth.getStatus()).toBe('signed-in');
		expect(ctx.statuses).toEqual(['signed-in']);
		const stored = JSON.parse(ctx.secrets.map.get(SAMEPAGE_AUTH_SECRET_ID)!) as Record<string, unknown>;
		expect(stored).toEqual({ resource: ENDPOINT, clientId: 'client-1', refreshToken: 'refresh-1' });
		expect(JSON.stringify(stored)).not.toContain('access-1');
	});

	it('rejects a callback with a wrong or stale state, or an Access error', async () => {
		const ctx = setup();
		await expect(ctx.auth.handleCallback({ code: 'c', state: 'nope' })).rejects.toThrow(/stale/);
		const url = new URL(await ctx.auth.startSignIn());
		await expect(ctx.auth.handleCallback({ error: 'access_denied' })).rejects.toThrow(/access_denied/);
		ctx.advance(16 * 60_000);
		await expect(ctx.auth.handleCallback({ code: 'c', state: url.searchParams.get('state')! })).rejects.toThrow(/stale/);
		expect(ctx.auth.getStatus()).toBe('signed-out');
	});

	it('swaps SigV4 for the bearer token, only toward the endpoint origin', async () => {
		const ctx = setup();
		await signIn(ctx);

		const ours = await headersFor(ctx.auth);
		expect(ours).toEqual({ 'content-type': 'text/markdown', authorization: 'Bearer access-1' });

		const elsewhere = await headersFor(ctx.auth, 'https://evil.example/notebook/Page.md');
		expect(elsewhere).toEqual({ 'content-type': 'text/markdown' });
	});

	it('sends no token before sign-in (a DEV_MODE facade needs none)', async () => {
		const ctx = setup('http://127.0.0.1:18081');
		expect(await headersFor(ctx.auth, 'http://127.0.0.1:18081/notebook/a.md')).toEqual({ 'content-type': 'text/markdown' });
		expect(ctx.access.calls).toHaveLength(0);
	});

	it('refreshes before expiry, saves the rotated refresh token, and never refreshes twice at once', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.advance(900_000 - 30_000);

		const [a, b] = await Promise.all([headersFor(ctx.auth), headersFor(ctx.auth)]);
		expect(a.authorization).toBe('Bearer access-2');
		expect(b.authorization).toBe('Bearer access-2');
		expect(ctx.access.calls.filter((c) => c.body?.includes('grant_type=refresh_token'))).toHaveLength(1);
		expect(JSON.parse(ctx.secrets.map.get(SAMEPAGE_AUTH_SECRET_ID)!)).toMatchObject({ refreshToken: 'refresh-2' });
	});

	it('survives a restart: a new instance refreshes from the stored token', async () => {
		const ctx = setup();
		await signIn(ctx);
		const again = new SamepageAuth({
			http: ctx.access.http, secrets: ctx.secrets, endpoint: () => ENDPOINT, openUrl: jest.fn(),
		});
		expect(again.getStatus()).toBe('signed-in');
		expect((await headersFor(again)).authorization).toBe('Bearer access-2');
	});

	it('on a 401, refreshes and asks for a resend; when the grant is gone, asks for sign-in', async () => {
		const ctx = setup();
		await signIn(ctx);

		expect(await ctx.auth.onUnauthorized(OBJECT_URL)).toBe(true);
		expect((await headersFor(ctx.auth)).authorization).toBe('Bearer access-2');

		ctx.access.state.refreshStatus = 400;
		expect(await ctx.auth.onUnauthorized(OBJECT_URL)).toBe(false);
		expect(ctx.auth.getStatus()).toBe('needs-sign-in');
		expect(ctx.statuses).toEqual(['signed-in', 'needs-sign-in']);
		expect(JSON.parse(ctx.secrets.map.get(SAMEPAGE_AUTH_SECRET_ID)!)).toEqual({ resource: ENDPOINT, clientId: 'client-1' });
		expect(await headersFor(ctx.auth)).toEqual({ 'content-type': 'text/markdown' });
	});

	it.each([403, 429, 503])('keeps the refresh token after a transient %i on refresh', async (status) => {
		const ctx = setup();
		await signIn(ctx);
		ctx.access.state.refreshStatus = status;
		ctx.advance(900_000);
		expect((await headersFor(ctx.auth)).authorization).toBeUndefined();
		expect(ctx.auth.getStatus()).toBe('signed-in');
		expect(JSON.parse(ctx.secrets.map.get(SAMEPAGE_AUTH_SECRET_ID)!).refreshToken).toBe('refresh-1');

		ctx.access.state.refreshStatus = 200;
		expect((await headersFor(ctx.auth)).authorization).toBe('Bearer access-2');
	});

	it('refuses a plain-HTTP endpoint: no discovery, no token', async () => {
		const ctx = setup('http://sp.example');
		await expect(ctx.auth.startSignIn()).rejects.toThrow('must use HTTPS');
		expect(await headersFor(ctx.auth, 'http://sp.example/notebook/Page.md')).toEqual({ 'content-type': 'text/markdown' });
		expect(ctx.access.calls).toHaveLength(0);
	});

	it.each(['http://localhost:18081', 'http://127.0.0.1:18081', 'http://[::1]:18081'])(
		'allows loopback HTTP for a dev facade (%s)', (endpoint) => {
			expect(resourceFor(endpoint)).toBe(endpoint);
		});

	it('keeps the refresh token when Access is unreachable', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.access.http.mockRejectedValueOnce(new Error('offline'));
		ctx.advance(900_000);
		expect((await headersFor(ctx.auth)).authorization).toBeUndefined();
		expect(ctx.auth.getStatus()).toBe('signed-in');
		expect((await headersFor(ctx.auth)).authorization).toBe('Bearer access-2');
	});

	// B1: a 200 refresh without an access token must not throw out of authorize.
	it('asks for sign-in when a refresh returns 200 with no access token', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.access.http.mockResolvedValueOnce({ status: 200, text: '', json: { token_type: 'Bearer' } });
		ctx.advance(900_000);
		await expect(headersFor(ctx.auth)).resolves.toEqual({ 'content-type': 'text/markdown' });
		expect(ctx.auth.getStatus()).toBe('needs-sign-in');
		expect(ctx.statuses).toEqual(['signed-in', 'needs-sign-in']);
	});

	it('keeps a rotated refresh token even when the access token is missing', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.access.http.mockResolvedValueOnce({ status: 200, text: '', json: { refresh_token: 'refresh-rotated' } });
		ctx.advance(900_000);
		expect((await headersFor(ctx.auth)).authorization).toBeUndefined();
		expect(JSON.parse(ctx.secrets.map.get(SAMEPAGE_AUTH_SECRET_ID)!).refreshToken).toBe('refresh-rotated');
		expect(ctx.auth.getStatus()).toBe('needs-sign-in');
	});

	it('asks for sign-in when a refresh returns a non-JSON 200', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.access.http.mockResolvedValueOnce({ status: 200, text: '<html>', json: null });
		ctx.advance(900_000);
		await expect(ctx.auth.onUnauthorized(OBJECT_URL)).resolves.toBe(false);
		expect(ctx.auth.getStatus()).toBe('needs-sign-in');
	});

	// B2: the status follows the endpoint instead of a cached value.
	it('reports the status for the current endpoint after it changes', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.setEndpoint('https://other.example');
		expect(ctx.auth.getStatus()).toBe('signed-out');
		ctx.setEndpoint(ENDPOINT);
		expect(ctx.auth.getStatus()).toBe('signed-in');
		expect(ctx.statuses).toEqual(['signed-in', 'signed-out', 'signed-in']);
	});

	it('never sends a cached access token to a new endpoint', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.setEndpoint('https://other.example');
		expect(await headersFor(ctx.auth, 'https://other.example/notebook/Page.md')).toEqual({ 'content-type': 'text/markdown' });
	});

	it('keeps needs-sign-in to the endpoint that was refused', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.access.state.refreshStatus = 400;
		expect(await ctx.auth.onUnauthorized(OBJECT_URL)).toBe(false);
		ctx.setEndpoint('https://other.example');
		expect(ctx.auth.getStatus()).toBe('signed-out');
		ctx.setEndpoint(ENDPOINT);
		expect(ctx.auth.getStatus()).toBe('needs-sign-in');
	});

	it('ignores a 401 from another origin', async () => {
		const ctx = setup();
		await signIn(ctx);
		expect(await ctx.auth.onUnauthorized('https://other.example/x')).toBe(false);
		expect(ctx.auth.getStatus()).toBe('signed-in');
	});

	it('asks for sign-in on a 401 with no stored grant', async () => {
		const ctx = setup();
		expect(await ctx.auth.onUnauthorized(OBJECT_URL)).toBe(false);
		expect(ctx.statuses).toEqual(['needs-sign-in']);
	});

	it('reports a first-run refusal as needing sign-in, not a lapsed one (B7)', async () => {
		const ctx = setup();
		expect(ctx.auth.signInRequired(OBJECT_URL)).toBeNull();
		await ctx.auth.onUnauthorized(OBJECT_URL);
		expect(ctx.auth.signInRequired(OBJECT_URL)).toBe('Sign in to samepage to sync');
		expect(ctx.auth.signInRequired('https://other.example/x')).toBeNull();
		expect(ctx.auth.signInLapsed()).toBe(false);
	});

	it('reports a refused refresh as a lapsed sign-in (B7)', async () => {
		const ctx = setup();
		await signIn(ctx);
		ctx.access.state.refreshStatus = 400;
		await ctx.auth.onUnauthorized(OBJECT_URL);
		expect(ctx.auth.getStatus()).toBe('needs-sign-in');
		expect(ctx.auth.signInLapsed()).toBe(true);
	});

	it('discards stored state that belongs to another endpoint', async () => {
		const ctx = setup();
		ctx.secrets.setSecret(SAMEPAGE_AUTH_SECRET_ID, JSON.stringify({ resource: 'https://old.example', clientId: 'x', refreshToken: 'r' }));
		const auth = new SamepageAuth({ http: ctx.access.http, secrets: ctx.secrets, endpoint: () => ENDPOINT, openUrl: jest.fn() });
		expect(auth.getStatus()).toBe('signed-out');
		expect(await headersFor(auth)).toEqual({ 'content-type': 'text/markdown' });
		expect(ctx.access.calls).toHaveLength(0);
	});

	it('signs out: revokes the refresh token and keeps only the client registration', async () => {
		const ctx = setup();
		await signIn(ctx);
		await ctx.auth.signOut();
		const revoke = ctx.access.calls.find((c) => c.url.endsWith('/revoke'));
		expect(new URLSearchParams(revoke!.body).get('token')).toBe('refresh-1');
		expect(JSON.parse(ctx.secrets.map.get(SAMEPAGE_AUTH_SECRET_ID)!)).toEqual({ resource: ENDPOINT, clientId: 'client-1' });
		expect(ctx.auth.getStatus()).toBe('signed-out');
		expect(await headersFor(ctx.auth)).toEqual({ 'content-type': 'text/markdown' });
	});

	it('refuses metadata without HTTPS endpoints or a failed discovery', async () => {
		const ctx = setup();
		ctx.access.state.httpMetadata = true;
		await expect(ctx.auth.startSignIn()).rejects.toThrow(/HTTPS/);
		const other = setup();
		other.access.state.metadataStatus = 401;
		await expect(other.auth.startSignIn()).rejects.toThrow(/isn't available/);
	});
});
