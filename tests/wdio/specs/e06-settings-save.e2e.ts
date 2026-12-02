import { browser } from '@wdio/globals';
import { getText } from '../helpers/facade.js';
import { patchSettings, waitForFirstSync, writeNote } from '../helpers/obsidian.js';

// E6 (B3 regression): saving any setting while a sync-on-change is pending
// must not drop it. The poll is moved to 5 min first, so only the
// sync-on-change (3 s debounce) can deliver the edit inside the window.
describe('E6 settings save during a pending sync-on-change', () => {
	before(async () => {
		await waitForFirstSync();
		await patchSettings({ syncIntervalMinutes: 5 });
	});

	// saveSettings alone (applySettings), and saveSettings plus onSettingsChanged,
	// which the settings tab's toggles call and which restarts the sync services.
	for (const restart of [false, true]) {
		it(`an edit followed by a settings save within 3 s still reaches the facade (restart: ${restart})`, async () => {
			const body = `# Welcome\n\nEdited before a settings save (${restart}), ${Date.now()}\n`;
			await writeNote('Welcome.md', body);
			await browser.pause(500);
			await patchSettings({ debugLogging: !restart }, restart);
			await browser.waitUntil(async () => (await getText('Welcome.md')) === body, {
				timeout: 15_000, interval: 500, timeoutMsg: 'the pending sync-on-change was dropped by the settings save',
			});
		});
	}
});
