import type { Plugin } from 'obsidian';
import { SAMEPAGE_AUTH_SECRET_ID } from '../../src/samepage/auth';
import { SamepageSession } from '../../src/samepage/plugin';
import { DEFAULT_SETTINGS, type S3SyncBackupSettings } from '../../src/types';

// B2: an endpoint change re-renders the settings tab, because the sign-in
// status belongs to the endpoint.
describe('SamepageSession', () => {
	it('notifies listeners when a settings change moves the endpoint', () => {
		const settings: S3SyncBackupSettings = { ...DEFAULT_SETTINGS, provider: 'samepage', endpoint: 'https://a.example' };
		const map = new Map([[SAMEPAGE_AUTH_SECRET_ID, JSON.stringify({ resource: 'https://a.example', refreshToken: 'r' })]]);
		const session = new SamepageSession({
			plugin: {} as Plugin,
			secrets: { getSecret: (id: string) => map.get(id) ?? null, setSecret: (id: string, v: string) => { map.set(id, v); } } as never,
			settings: () => settings,
			syncNow: jest.fn(),
		});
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
});
