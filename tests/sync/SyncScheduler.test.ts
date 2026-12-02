jest.mock('obsidian');

jest.mock('../../src/sync/SyncEngine', () => ({
	SyncEngine: jest.fn(),
}));

import { Plugin } from 'obsidian';
import { effectiveSyncIntervalMs, SYNC_ON_CHANGE_DEBOUNCE_MS, SyncScheduler } from '../../src/sync/SyncScheduler';
import { SyncEngine } from '../../src/sync/SyncEngine';
import { DEFAULT_SETTINGS, S3SyncBackupSettings, SyncResult } from '../../src/types';
import type { EncryptionCoordinator } from '../../src/crypto/EncryptionCoordinator';
import '../../src/samepage/profile';

interface MockPlugin {
	registerInterval: jest.Mock<number, [number]>;
}

interface MockSyncEngine {
	isInProgress: jest.Mock<boolean, []>;
	sync: jest.Mock<Promise<SyncResult>, []>;
}

interface MockEncryptionCoordinator {
	shouldBlock: jest.Mock<boolean, []>;
	getBlockReason: jest.Mock<string, []>;
}

interface SchedulerContext {
	plugin: Plugin;
	pluginMocks: MockPlugin;
	syncEngine: SyncEngine;
	syncEngineMocks: MockSyncEngine;
	encryptionCoordinator: EncryptionCoordinator;
	encryptionCoordinatorMocks: MockEncryptionCoordinator;
	scheduler: SyncScheduler;
	settings: S3SyncBackupSettings;
}

function createSettings(overrides: Partial<S3SyncBackupSettings> = {}): S3SyncBackupSettings {
	return {
		...DEFAULT_SETTINGS,
		...overrides,
	};
}

function createSyncResult(overrides: Partial<SyncResult> = {}): SyncResult {
	return {
		success: true,
		startedAt: 100,
		completedAt: 200,
		filesUploaded: 1,
		filesDownloaded: 0,
		filesDeleted: 0,
		filesAdopted: 0,
		filesForgotten: 0,
		conflicts: [],
		errors: [],
		...overrides,
	};
}

function createSchedulerContext(overrides: Partial<S3SyncBackupSettings> = {}): SchedulerContext {
	const settings = createSettings(overrides);
	const pluginMocks: MockPlugin = {
		registerInterval: jest.fn((id: number) => id),
	};
	const syncEngineMocks: MockSyncEngine = {
		isInProgress: jest.fn().mockReturnValue(false),
		sync: jest.fn().mockResolvedValue(createSyncResult()),
	};
	const encryptionCoordinatorMocks: MockEncryptionCoordinator = {
		shouldBlock: jest.fn().mockReturnValue(false),
		getBlockReason: jest.fn().mockReturnValue('Encryption transition in progress'),
	};

	const plugin = pluginMocks as unknown as Plugin;
	const syncEngine = syncEngineMocks as unknown as SyncEngine;
	const encryptionCoordinator = encryptionCoordinatorMocks as unknown as EncryptionCoordinator;
	const scheduler = new SyncScheduler(plugin, syncEngine, settings);

	return {
		plugin,
		pluginMocks,
		syncEngine,
		syncEngineMocks,
		encryptionCoordinator,
		encryptionCoordinatorMocks,
		scheduler,
		settings,
	};
}

/**
 * Covers SyncScheduler public lifecycle, interval, and callback orchestration.
 */
describe('SyncScheduler', () => {
	let setIntervalSpy: jest.SpiedFunction<typeof globalThis.setInterval>;
	let clearIntervalSpy: jest.SpiedFunction<typeof globalThis.clearInterval>;
	let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

	beforeEach(() => {
		jest.useFakeTimers();
		jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
		jest.clearAllMocks();
		Object.defineProperty(globalThis, 'window', {
			value: globalThis,
			configurable: true,
			writable: true,
		});
		setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
		clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');
		consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
	});


	describe('sync on change and samepage polling', () => {
		it('syncs once after the vault goes quiet, restarting the wait on each edit', async () => {
			const { scheduler, syncEngineMocks } = createSchedulerContext({ syncIntervalMinutes: 30 });
			scheduler.start();

			scheduler.notifyLocalChange();
			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS - 1);
			scheduler.notifyLocalChange();
			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS - 1);
			expect(syncEngineMocks.sync).not.toHaveBeenCalled();

			jest.advanceTimersByTime(1);
			await Promise.resolve();
			expect(syncEngineMocks.sync).toHaveBeenCalledTimes(1);
		});

		it('waits out a running sync instead of dropping the edit', async () => {
			const { scheduler, syncEngineMocks } = createSchedulerContext({ syncIntervalMinutes: 30 });
			scheduler.start();
			let finish!: (result: SyncResult) => void;
			let running = false;
			syncEngineMocks.isInProgress.mockImplementation(() => running);
			syncEngineMocks.sync.mockImplementationOnce(() => {
				running = true;
				return new Promise<SyncResult>((resolve) => { finish = resolve; });
			});
			const manual = scheduler.triggerSync('manual');
			expect(syncEngineMocks.sync).toHaveBeenCalledTimes(1);

			scheduler.notifyLocalChange();
			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS);
			expect(scheduler.hasPendingChange()).toBe(true);
			// No polling while the sync runs: the held edit sets no timer.
			expect(jest.getTimerCount()).toBe(1); // the periodic interval only
			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS * 5);
			expect(syncEngineMocks.sync).toHaveBeenCalledTimes(1);

			running = false;
			finish(createSyncResult());
			await manual;
			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS);
			await Promise.resolve();
			expect(syncEngineMocks.sync).toHaveBeenCalledTimes(2);

			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS * 5);
			await Promise.resolve();
			expect(syncEngineMocks.sync).toHaveBeenCalledTimes(2);
			expect(scheduler.hasPendingChange()).toBe(false);
		});

		it('drops a held edit on stop', async () => {
			const { scheduler, syncEngineMocks } = createSchedulerContext({ syncIntervalMinutes: 30 });
			scheduler.start();
			let finish!: (result: SyncResult) => void;
			syncEngineMocks.sync.mockImplementationOnce(() => new Promise<SyncResult>((resolve) => { finish = resolve; }));
			const run = scheduler.triggerSync('scheduled');
			syncEngineMocks.isInProgress.mockReturnValue(true);
			scheduler.notifyLocalChange();
			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS);
			scheduler.stop();
			expect(scheduler.hasPendingChange()).toBe(false);

			syncEngineMocks.isInProgress.mockReturnValue(false);
			finish(createSyncResult());
			await run;
			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS);
			expect(jest.getTimerCount()).toBe(0);
		});

		it('does nothing when stopped, paused, or turned off', () => {
			const off = createSchedulerContext({ syncIntervalMinutes: 30, syncOnChange: false });
			off.scheduler.start();
			off.scheduler.notifyLocalChange();

			const paused = createSchedulerContext({ syncIntervalMinutes: 30 });
			paused.scheduler.start();
			paused.scheduler.pause();
			paused.scheduler.notifyLocalChange();

			const stopped = createSchedulerContext({ syncIntervalMinutes: 30 });
			stopped.scheduler.start();
			stopped.scheduler.notifyLocalChange();
			stopped.scheduler.stop();

			const never = createSchedulerContext({ syncIntervalMinutes: 30 });
			never.scheduler.notifyLocalChange();

			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS * 2);
			for (const ctx of [off, paused, stopped, never]) expect(ctx.syncEngineMocks.sync).not.toHaveBeenCalled();
		});

		it('polls every 15 s for samepage but clamps other providers to a minute', () => {
			expect(effectiveSyncIntervalMs(createSettings({ provider: 'samepage', syncIntervalMinutes: 0.25 }))).toBe(15_000);
			expect(effectiveSyncIntervalMs(createSettings({ provider: 'r2', syncIntervalMinutes: 0.25 }))).toBe(60_000);
			expect(effectiveSyncIntervalMs(createSettings({ provider: 'r2', syncIntervalMinutes: 5 }))).toBe(300_000);
		});
	});

	afterEach(() => {
		setIntervalSpy.mockRestore();
		clearIntervalSpy.mockRestore();
		consoleErrorSpy.mockRestore();
		jest.useRealTimers();
	});

	/**
	 * Verifies scheduler start and stop behavior around enablement guards and intervals.
	 */
	describe('start and stop', () => {
		it('does not start when syncEnabled is false', () => {
			const { scheduler, pluginMocks } = createSchedulerContext({ syncEnabled: false });

			scheduler.start();

			expect(pluginMocks.registerInterval).not.toHaveBeenCalled();
			expect(setIntervalSpy).not.toHaveBeenCalled();
			expect(scheduler.getNextSyncTime()).toBeNull();
		});

		it('does not start when autoSyncEnabled is false', () => {
			const { scheduler, pluginMocks } = createSchedulerContext({ autoSyncEnabled: false });

			scheduler.start();

			expect(pluginMocks.registerInterval).not.toHaveBeenCalled();
			expect(setIntervalSpy).not.toHaveBeenCalled();
			expect(scheduler.getNextSyncTime()).toBeNull();
		});

		it('does not register a second interval when start is called twice', () => {
			const { scheduler, pluginMocks } = createSchedulerContext();

			scheduler.start();
			scheduler.start();

			expect(pluginMocks.registerInterval).toHaveBeenCalledTimes(1);
			expect(setIntervalSpy).toHaveBeenCalledTimes(1);
		});

		it('registers the interval using syncIntervalMinutes converted to milliseconds', () => {
			const { scheduler, pluginMocks } = createSchedulerContext({ syncIntervalMinutes: 10 });

			scheduler.start();
			const registeredIntervalId = setIntervalSpy.mock.results[0]?.value;

			expect(setIntervalSpy).toHaveBeenCalledTimes(1);
			expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 600000);
			expect(pluginMocks.registerInterval).toHaveBeenCalledTimes(1);
			expect(pluginMocks.registerInterval).toHaveBeenCalledWith(registeredIntervalId as number);
		});

		it('clears the active interval and resets the scheduler state when stopped', () => {
			const { scheduler } = createSchedulerContext();

			scheduler.start();
			scheduler.pause();
			scheduler.stop();

			expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
			expect(scheduler.getIsPaused()).toBe(false);
			expect(scheduler.getNextSyncTime()).toBeNull();
		});

		it('does nothing when stop is called while the scheduler is not running', () => {
			const { scheduler } = createSchedulerContext();

			scheduler.stop();

			expect(clearIntervalSpy).not.toHaveBeenCalled();
			expect(scheduler.getNextSyncTime()).toBeNull();
		});
	});

	/**
	 * Verifies pause state and triggerSync guard behavior without asserting engine internals.
	 */
	describe('pause and trigger guards', () => {
		it('suppresses scheduled ticks while paused and resumes scheduled ticks after resume', () => {
			const { scheduler, settings } = createSchedulerContext();
			const triggerSyncSpy = jest.spyOn(scheduler, 'triggerSync').mockResolvedValue(null);

			scheduler.start();
			scheduler.pause();
			jest.advanceTimersByTime(settings.syncIntervalMinutes * 60 * 1000);
			expect(scheduler.getIsPaused()).toBe(true);
			expect(triggerSyncSpy).not.toHaveBeenCalled();

			scheduler.resume();
			jest.advanceTimersByTime(settings.syncIntervalMinutes * 60 * 1000);

			expect(scheduler.getIsPaused()).toBe(false);
			expect(triggerSyncSpy).toHaveBeenCalledTimes(1);
			expect(triggerSyncSpy).toHaveBeenCalledWith('scheduled');
		});

		it('reports the current paused state through getIsPaused', () => {
			const { scheduler } = createSchedulerContext();

			expect(scheduler.getIsPaused()).toBe(false);
			scheduler.pause();
			expect(scheduler.getIsPaused()).toBe(true);
			scheduler.resume();
			expect(scheduler.getIsPaused()).toBe(false);
		});

		it('skips triggerSync when the sync engine reports an in-progress run', async () => {
			const { scheduler, syncEngineMocks } = createSchedulerContext();
			syncEngineMocks.isInProgress.mockReturnValue(true);

			const result = await scheduler.triggerSync('manual');

			expect(result).toBeNull();
			expect(syncEngineMocks.sync).not.toHaveBeenCalled();
		});

		it('skips triggerSync when the encryption coordinator blocks sync execution', async () => {
			const { scheduler, syncEngineMocks, encryptionCoordinator, encryptionCoordinatorMocks } = createSchedulerContext();
			encryptionCoordinatorMocks.shouldBlock.mockReturnValue(true);
			scheduler.setEncryptionCoordinator(encryptionCoordinator);

			const result = await scheduler.triggerSync('scheduled');

			expect(result).toBeNull();
			expect(encryptionCoordinatorMocks.shouldBlock).toHaveBeenCalledTimes(1);
			expect(syncEngineMocks.sync).not.toHaveBeenCalled();
		});
	});

	/**
	 * Verifies callback ordering, error forwarding, and triggerSync return values.
	 */
	describe('triggerSync callbacks', () => {
		it('calls onSyncStart before syncing and onSyncComplete after a successful sync', async () => {
			const { scheduler, syncEngineMocks } = createSchedulerContext();
			const events: string[] = [];
			const result = createSyncResult({ filesUploaded: 2 });
			syncEngineMocks.sync.mockImplementation(async () => {
				events.push('sync');
				return result;
			});

			scheduler.setCallbacks({
				onSyncStart: () => {
					events.push('start');
				},
				onSyncComplete: (syncResult: SyncResult) => {
					events.push(`complete:${syncResult.filesUploaded}`);
				},
			});

			await scheduler.triggerSync('manual');

			expect(events).toEqual(['start', 'sync', 'complete:2']);
		});

		it('calls onSyncError when the sync engine throws an exception', async () => {
			const { scheduler, syncEngineMocks } = createSchedulerContext();
			const onSyncError = jest.fn<void, [string]>();
			syncEngineMocks.sync.mockRejectedValue(new Error('Sync exploded'));

			scheduler.setCallbacks({ onSyncError });

			const result = await scheduler.triggerSync('manual');

			expect(result).toBeNull();
			expect(onSyncError).toHaveBeenCalledTimes(1);
			expect(onSyncError).toHaveBeenCalledWith('Sync exploded');
		});

		it('returns the SyncResult on success and null when the sync is skipped', async () => {
			const { scheduler, syncEngineMocks } = createSchedulerContext();
			const successResult = createSyncResult({ filesDownloaded: 3 });
			syncEngineMocks.sync.mockResolvedValue(successResult);

			await expect(scheduler.triggerSync('startup')).resolves.toEqual(successResult);

			syncEngineMocks.isInProgress.mockReturnValue(true);
			await expect(scheduler.triggerSync('startup')).resolves.toBeNull();
		});
	});

	/**
	 * Verifies settings-driven restart behavior and next-sync-time reporting.
	 */
	describe('settings updates and next sync time', () => {
		it('restarts the scheduler with the updated settings when updateSettings is called while running', () => {
			const { scheduler } = createSchedulerContext({ syncIntervalMinutes: 5 });

			scheduler.start();
			scheduler.updateSettings(createSettings({ syncIntervalMinutes: 10 }));

			expect(setIntervalSpy).toHaveBeenCalledTimes(2);
			expect(setIntervalSpy).toHaveBeenNthCalledWith(1, expect.any(Function), 300000);
			expect(setIntervalSpy).toHaveBeenNthCalledWith(2, expect.any(Function), 600000);
			expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
		});

		it('returns null when disabled or paused and returns a Date when the scheduler is running', () => {
			const { scheduler } = createSchedulerContext({ syncIntervalMinutes: 5 });

			expect(scheduler.getNextSyncTime()).toBeNull();

			scheduler.start();
			const nextSyncTime = scheduler.getNextSyncTime();

			expect(nextSyncTime).toBeInstanceOf(Date);
			expect(nextSyncTime?.toISOString()).toBe('2026-01-01T00:05:00.000Z');

			scheduler.pause();
			expect(scheduler.getNextSyncTime()).toBeNull();
		});

		// B3: every settings save calls updateSettings; it must not drop a pending edit.
		it('keeps a pending sync-on-change across a settings save', async () => {
			const { scheduler, settings, syncEngineMocks } = createSchedulerContext({ syncIntervalMinutes: 30 });
			scheduler.start();
			scheduler.notifyLocalChange();
			settings.debugLogging = true; // the shared object is mutated in place, as the plugin does
			scheduler.updateSettings(settings);

			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS);
			await Promise.resolve();
			expect(syncEngineMocks.sync).toHaveBeenCalledTimes(1);
			expect(scheduler.hasPendingChange()).toBe(false);
		});

		it('drops the pending sync-on-change when sync-on-change is turned off', () => {
			const { scheduler, settings, syncEngineMocks } = createSchedulerContext({ syncIntervalMinutes: 30 });
			scheduler.start();
			scheduler.notifyLocalChange();
			settings.syncOnChange = false;
			scheduler.updateSettings(settings);

			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS * 2);
			expect(syncEngineMocks.sync).not.toHaveBeenCalled();
		});

		it('leaves the interval alone when its period did not change', () => {
			const { scheduler, settings } = createSchedulerContext({ syncIntervalMinutes: 5 });
			scheduler.start();
			settings.debugLogging = true;
			scheduler.updateSettings(settings);

			expect(setIntervalSpy).toHaveBeenCalledTimes(1);
			expect(clearIntervalSpy).not.toHaveBeenCalled();
		});

		it('restarts the interval once when the period changed in place, keeping a pending edit', async () => {
			const { scheduler, settings, syncEngineMocks } = createSchedulerContext({ syncIntervalMinutes: 5 });
			scheduler.start();
			scheduler.notifyLocalChange();
			settings.syncIntervalMinutes = 10;
			scheduler.updateSettings(settings);

			expect(setIntervalSpy).toHaveBeenCalledTimes(2);
			expect(setIntervalSpy).toHaveBeenLastCalledWith(expect.any(Function), 600000);
			expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
			jest.advanceTimersByTime(SYNC_ON_CHANGE_DEBOUNCE_MS);
			await Promise.resolve();
			expect(syncEngineMocks.sync).toHaveBeenCalledTimes(1);
		});

		it('stops when auto-sync is turned off while running', () => {
			const { scheduler, settings } = createSchedulerContext({ syncIntervalMinutes: 5 });
			scheduler.start();
			settings.autoSyncEnabled = false;
			scheduler.updateSettings(settings);

			expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
			expect(scheduler.getNextSyncTime()).toBeNull();
		});

		// B5: the estimate uses the same clamp as the timer.
		it('reports the clamped interval as the next sync time for paid providers', () => {
			const { scheduler } = createSchedulerContext({ provider: 'custom', syncIntervalMinutes: 0.25 });
			scheduler.start();
			expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60000);
			expect(scheduler.getNextSyncTime()?.toISOString()).toBe('2026-01-01T00:01:00.000Z');
		});
	});
});
