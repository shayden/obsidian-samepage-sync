/**
 * Obsidian glue for the samepage profile: the `obsidian://samepage-auth`
 * callback, the sign-in/out commands, and the notices that point the user at
 * a login. The OAuth logic itself is in `auth.ts`; the settings rows read
 * {@link SamepageSession} for status and call its `signIn` / `signOut`.
 */

import { Notice, type Plugin, requestUrl } from 'obsidian';
import type { S3SyncBackupSettings } from '../types';
import type { SecretStore } from '../utils/secrets';
import { SAMEPAGE_AUTH_ACTION, SamepageAuth, type SamepageAuthStatus } from './auth';
import { isSamepageProfile, samepageEndpoint } from './profile';

export interface SamepageHost {
	plugin: Plugin;
	secrets: SecretStore;
	settings: () => S3SyncBackupSettings;
	/** Run a sync now (after a successful sign-in). */
	syncNow: () => Promise<void>;
}

export class SamepageSession {
	readonly auth: SamepageAuth;
	private readonly listeners = new Set<() => void>();
	/** The last sign-in link, shown in settings when the browser didn't open. */
	private signInUrl: string | null = null;

	constructor(private readonly host: SamepageHost) {
		this.auth = new SamepageAuth({
			http: (request) => requestUrl(request),
			secrets: host.secrets,
			endpoint: () => {
				const settings = host.settings();
				return isSamepageProfile(settings) ? samepageEndpoint(settings) : '';
			},
			openUrl: (url) => { window.open(url); },
			onStatusChange: (status) => { this.onStatusChange(status); },
		});
	}

	/** Register the protocol handler and commands. Call once from `onload`. */
	install(): void {
		const { plugin } = this.host;
		plugin.registerObsidianProtocolHandler(SAMEPAGE_AUTH_ACTION, (params) => {
			void this.finishSignIn(params);
		});
		plugin.addCommand({
			id: 'samepage-sign-in',
			name: 'Sign in to samepage',
			checkCallback: (checking) => {
				if (!this.active()) return false;
				if (!checking) void this.signIn();
				return true;
			},
		});
		plugin.addCommand({
			id: 'samepage-sign-out',
			name: 'Sign out of samepage',
			checkCallback: (checking) => {
				if (!this.active() || this.auth.getStatus() === 'signed-out') return false;
				if (!checking) void this.signOut();
				return true;
			},
		});
	}

	/** Subscribe to status changes (settings re-render). @returns An unsubscribe function. */
	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	}

	/** Settings were applied: the endpoint, and so the sign-in status, may have changed. */
	settingsChanged(): void {
		this.auth.endpointChanged();
	}

	getSignInUrl(): string | null {
		return this.signInUrl;
	}

	async signIn(): Promise<void> {
		try {
			this.signInUrl = await this.auth.startSignIn();
			this.notifyListeners();
			new Notice(linkFragment(
				'Finish signing in to samepage in your browser, then allow it to open Obsidian. ',
				'Open the sign-in page',
				this.signInUrl,
			), 15000);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'Unable to start the samepage sign-in', 10000);
		}
	}

	async signOut(): Promise<void> {
		this.signInUrl = null;
		await this.auth.signOut();
		this.notifyListeners();
		new Notice('Signed out of samepage');
	}

	/**
	 * Whether scheduled syncs should wait: samepage refused us and only a
	 * sign-in fixes that, so polling would just repeat the refusal.
	 */
	syncBlocked(): boolean {
		return this.active() && this.auth.getStatus() === 'needs-sign-in';
	}

	private active(): boolean {
		return isSamepageProfile(this.host.settings());
	}

	private async finishSignIn(params: Record<string, string>): Promise<void> {
		try {
			await this.auth.handleCallback(params);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'samepage sign-in failed', 10000);
			return;
		}
		this.signInUrl = null;
		this.notifyListeners();
		new Notice('Signed in to samepage');
		try {
			await this.host.syncNow();
		} catch (error) {
			// Runs from the protocol handler, where nothing awaits it.
			console.error('[S3 Sync] Sync after samepage sign-in failed:', error);
		}
	}

	private onStatusChange(status: SamepageAuthStatus): void {
		this.notifyListeners();
		if (status === 'needs-sign-in' && this.active()) {
			const text = this.auth.signInLapsed()
				? 'samepage needs you to sign in again. '
				: 'Sign in to samepage to start syncing. ';
			new Notice(actionFragment(text, 'Sign in', () => {
				void this.signIn();
			}), 0);
		}
	}

	private notifyListeners(): void {
		for (const listener of this.listeners) listener();
	}
}

function linkFragment(text: string, label: string, href: string): DocumentFragment {
	return createFragment((fragment) => {
		fragment.appendText(text);
		fragment.createEl('a', { text: label, href });
	});
}

function actionFragment(text: string, label: string, onClick: () => void): DocumentFragment {
	return createFragment((fragment) => {
		fragment.appendText(text);
		fragment.createEl('button', { text: label }).addEventListener('click', onClick);
	});
}
