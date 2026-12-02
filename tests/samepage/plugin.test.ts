import { Notice, type Plugin } from 'obsidian';
import { SAMEPAGE_AUTH_ACTION, SAMEPAGE_AUTH_SECRET_ID } from '../../src/samepage/auth';
import { SamepageSession } from '../../src/samepage/plugin';
import { DEFAULT_SETTINGS, type S3SyncBackupSettings } from '../../src/types';

jest.mock('obsidian', () => ({
	...jest.requireActual<object>('obsidian'),
	Notice: jest.fn(),
}));

interface Command { id: string; checkCallback: (checking: boolean) => boolean }

function createSession(overrides: Partial<S3SyncBackupSettings> = {}, stored?: object) {
	const settings: S3SyncBackupSettings = { ...DEFAULT_SETTINGS, provider: 'samepage', endpoint: 'https://a.example', ...overrides };
	const map = new Map<string, string>();
	if (stored) map.set(SAMEPAGE_AUTH_SECRET_ID, JSON.stringify(stored));
	const commands: Command[] = [];
	let handler: ((params: Record<string, string>) => void) | undefined;
	const plugin = {
		registerObsidianProtocolHandler: jest.fn((action: string, h: typeof handler) => {
			expect(action).toBe(SAMEPAGE_AUTH_ACTION);
			handler = h;
		}),
		addCommand: jest.fn((command: Command) => { commands.push(command); }),
	};
	const syncNow = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
	const session = new SamepageSession({
		plugin: plugin as unknown as Plugin,
		secrets: { getSecret: (id: string) => map.get(id) ?? null, setSecret: (id: string, v: string) => { map.set(id, v); } } as never,
		settings: () => settings,
		syncNow,
	});
	const command = (id: string) => {
		const found = commands.find((c) => c.id === id);
		if (!found) throw new Error(`no command ${id}`);
		return found;
	};
	return { session, settings, plugin, commands, command, syncNow, handler: () => handler };
}

const signedIn = { resource: 'https://a.example', refreshToken: 'r' };
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('SamepageSession', () => {
	beforeEach(() => {
		jest.mocked(Notice).mockClear();
		(globalThis as unknown as { createFragment: unknown }).createFragment = (build: (f: unknown) => void) => {
			const fragment = { appendText: jest.fn(), createEl: () => ({ addEventListener: jest.fn() }) };
			build(fragment);
			return fragment;
		};
	});

	// B2: an endpoint change re-renders the settings tab, because the sign-in
	// status belongs to the endpoint.
	it('notifies listeners when a settings change moves the endpoint', () => {
		const { session, settings } = createSession({}, signedIn);
		const listener = jest.fn();
		session.onChange(listener);
		expect(session.auth.getStatus()).toBe('signed-in');

		session.settingsChanged();
		expect(listener).not.toHaveBeenCalled();

		settings.endpoint = 'https://b.example';
		session.settingsChanged();
		expect(listener).toHaveBeenCalledTimes(1);
		expect(session.auth.getStatus()).toBe('signed-out');
	});

	it('stops notifying after unsubscribe', () => {
		const { session, settings } = createSession({}, signedIn);
		const listener = jest.fn();
		session.onChange(listener)();
		settings.endpoint = 'https://b.example';
		session.settingsChanged();
		expect(listener).not.toHaveBeenCalled();
	});

	describe('install', () => {
		it('registers the protocol handler and two commands', () => {
			const { session, plugin, commands } = createSession();
			session.install();
			expect(plugin.registerObsidianProtocolHandler).toHaveBeenCalledTimes(1);
			expect(commands.map((c) => c.id)).toEqual(['samepage-sign-in', 'samepage-sign-out']);
		});

		it('offers sign-in only under the samepage profile', () => {
			const { session, settings, command } = createSession();
			session.install();
			expect(command('samepage-sign-in').checkCallback(true)).toBe(true);
			settings.provider = 'aws';
			expect(command('samepage-sign-in').checkCallback(true)).toBe(false);
		});

		it('hides sign-out while signed out or off the profile', () => {
			const out = createSession();
			out.session.install();
			expect(out.command('samepage-sign-out').checkCallback(true)).toBe(false);

			const signed = createSession({}, signedIn);
			signed.session.install();
			expect(signed.command('samepage-sign-out').checkCallback(true)).toBe(true);
			signed.settings.provider = 'aws';
			expect(signed.command('samepage-sign-out').checkCallback(true)).toBe(false);
		});
	});

	describe('finishing sign-in', () => {
		it('on success sends one notice, clears the link and syncs', async () => {
			const { session, syncNow, handler } = createSession();
			session.install();
			jest.spyOn(session.auth, 'startSignIn').mockResolvedValue('https://login.example/x');
			await session.signIn();
			expect(session.getSignInUrl()).toBe('https://login.example/x');
			jest.mocked(Notice).mockClear();

			jest.spyOn(session.auth, 'handleCallback').mockResolvedValue(undefined);
			handler()?.({ code: 'c', state: 's' });
			await flush();

			expect(Notice).toHaveBeenCalledTimes(1);
			expect(Notice).toHaveBeenCalledWith('Signed in to samepage');
			expect(session.getSignInUrl()).toBeNull();
			expect(syncNow).toHaveBeenCalledTimes(1);
		});

		it('on failure sends a notice and does not sync', async () => {
			const { session, syncNow, handler } = createSession();
			session.install();
			jest.spyOn(session.auth, 'handleCallback').mockRejectedValue(new Error('state mismatch'));
			handler()?.({ code: 'c', state: 's' });
			await flush();

			expect(Notice).toHaveBeenCalledWith('state mismatch', 10000);
			expect(syncNow).not.toHaveBeenCalled();
		});

		it('does not reject when the follow-up sync fails', async () => {
			const { session, syncNow } = createSession();
			jest.spyOn(session.auth, 'handleCallback').mockResolvedValue(undefined);
			syncNow.mockRejectedValue(new Error('offline'));
			const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

			await expect(session['finishSignIn']({ code: 'c', state: 's' })).resolves.toBeUndefined();
			expect(error).toHaveBeenCalled();
			error.mockRestore();
		});
	});

	describe('needs-sign-in', () => {
		it('shows a persistent notice under the samepage profile', () => {
			const { session } = createSession();
			const listener = jest.fn();
			session.onChange(listener);
			session['onStatusChange']('needs-sign-in');
			expect(listener).toHaveBeenCalledTimes(1);
			expect(Notice).toHaveBeenCalledTimes(1);
			expect(jest.mocked(Notice).mock.calls[0]?.[1]).toBe(0);
		});

		it('stays quiet off the profile', () => {
			const { session } = createSession({ provider: 'aws' });
			session['onStatusChange']('needs-sign-in');
			expect(Notice).not.toHaveBeenCalled();
		});
	});
});
