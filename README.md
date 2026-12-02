<p align="center">
  <img src="docs/samepage-icon.svg" alt="samepage icon: a white squiggle on a blue square" width="96" height="96">
</p>

# samepage Sync

An [Obsidian](https://obsidian.md) plugin that keeps a vault in sync with a
**samepage notebook**. Edit your notes in Obsidian or in samepage and the
changes show up in the other within seconds.

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Obsidian](https://img.shields.io/badge/Obsidian-1.11.5+-purple.svg)

samepage Sync is a fork of
[S3 Sync + Backup](https://github.com/sathinduga/obsidian-s3-sync-and-backup)
by Sathindu. It talks to samepage's S3-compatible endpoint and signs you in
with Cloudflare Access. The upstream providers (AWS S3, Cloudflare R2,
Backblaze B2, RustFS) still work: see [their guide](docs/upstream-guide.md).

> **Status:** early (0.1.x). It isn't in Obsidian's Community plugins list,
> so you install it from this repository.

## Contents

- [What you need](#what-you-need)
- [Install](#install)
- [Connect to samepage](#connect-to-samepage)
- [What syncs, and when](#what-syncs-and-when)
- [Conflicts](#conflicts)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [Building and testing](#building-and-testing)
- [Credits and license](#credits-and-license)

## What you need

- Obsidian 1.11.5 or later.
- A samepage account that can sign in to the notebook.
- To build it: [Node.js](https://nodejs.org) (current LTS) and git. The
  install script also needs [PowerShell 7](https://aka.ms/powershell), on
  Windows, macOS or Linux.

## Install

### From a release

1. From the [latest release](https://github.com/shayden/obsidian-samepage-sync/releases/latest),
   download `main.js`, `manifest.json` and `styles.css`.
2. Optionally, check them against `SHA256SUMS` in the same release, for
   example with `sha256sum -c SHA256SUMS` (Linux),
   `shasum -a 256 -c SHA256SUMS` (macOS) or `Get-FileHash` (Windows).
3. Create the folder `<vault>/.obsidian/plugins/samepage-sync/` and put the
   three files in it.
4. In Obsidian, open **Settings → Community plugins**, reload the list and
   enable **samepage Sync**.

### From source, with the install script

```sh
git clone https://github.com/shayden/obsidian-samepage-sync.git
cd obsidian-samepage-sync
pwsh ./scripts/Build-SamepageSync.ps1 -Vault "/path/to/your/vault"
```

The script:

1. Installs dependencies without running their install scripts
   (`npm ci --ignore-scripts`).
2. Refuses to go on unless `npm audit` is clean.
3. Lints, runs the unit tests and builds.
4. Copies the plugin into `<vault>/.obsidian/plugins/samepage-sync/`, and
   keeps a copy of the build in `dist/<version>/`.

Then, in Obsidian, open **Settings → Community plugins**, reload the list
and enable **samepage Sync**.

### From source, by hand

```sh
npm ci --ignore-scripts
npm audit
npm run build
```

Copy `main.js`, `manifest.json` and `styles.css` into
`<vault>/.obsidian/plugins/samepage-sync/`, then enable the plugin as above.

### On other devices

Copy the same three files into each vault's `.obsidian/plugins/samepage-sync/`
folder, from a release or from `dist/<version>/`. Each device signs in separately.

### Updating

Run `git pull`, then run the script again, and reload Obsidian (or turn the
plugin off and on). Your settings and sign-in are kept.

## Connect to samepage

1. A fresh install starts on the **samepage notebook** provider. Open the
   plugin's settings and choose **Sign in**. (You can also run **Sign in to
   samepage** from the command palette.)
2. Your browser opens the samepage login (Cloudflare Access). Sign in there.
3. Obsidian reopens and the first sync starts.

If the browser doesn't open, use the link in the notice or in settings.
Sign-ins last a long time but not forever. When one lapses, a notice asks
you to sign in again, and syncing resumes once you do.

To disconnect a device, run **Sign out of samepage**. The plugin also
cancels the sign-in with samepage, so this device can't sync until you
sign in again.

## What syncs, and when

| Syncs | Stays on this device |
|---|---|
| Markdown (`.md`) | Other file types (PDF, audio, `.canvas`…) |
| JSON (`.json`), up to 64 KB | Hidden files and folders (names starting with `.`) |
| Images: PNG, JPEG, GIF, WebP, up to 4 MB each | Obsidian's settings folder (`.obsidian/`) |

- **When:** about 3 seconds after you stop typing. The plugin also checks
  samepage for changes every 15 seconds while Obsidian is open.
- **Deletes sync too.** Deleting a note in Obsidian deletes it in samepage,
  and the other way round. Locally deleted files go to Obsidian's trash.
- **Not available for samepage:** the upstream plugin's encryption, scheduled
  backups and sync prefix. samepage needs to read your notes to show them,
  and it keeps its own history.
- Files that samepage won't take are skipped quietly instead of failing on
  every sync. A Markdown page that's too long for samepage shows an error,
  so it is never skipped without you knowing.

## Conflicts

If the same note changes in Obsidian and in samepage before either has
synced (for example, while you were offline), the plugin keeps both
versions. They appear next to the note as `LOCAL_<name>.md` and
`REMOTE_<name>.md`.

To resolve a conflict:

1. Merge what you want into the original note.
2. Delete the `LOCAL_` and `REMOTE_` copies.

The conflict clears on the next sync.

## Privacy and security

- **Where your data goes:** only to the samepage endpoint you configure
  (by default `https://samepage-s3.pagefault.page`), plus Cloudflare Access
  for signing in and renewing the sign-in. There's no telemetry, no
  analytics and no update server, and the plugin never downloads code.
- **HTTPS only:** the plugin refuses a plain-HTTP endpoint. The only
  exception is a local development server on `localhost`/`127.0.0.1`.
- **Sign-in tokens** are kept in Obsidian's secret storage (the Keychain),
  never in the plugin's `data.json`. The short-lived access token is kept
  only in memory. The plugin sends it only to your samepage endpoint, never
  to any other server.
- **Your vault is protected from the server side too:** the plugin won't
  write anything the server lists that could escape the vault or touch
  `.obsidian/`. This covers paths with `..`, absolute paths and hidden
  folders.
- **Supply chain:** builds install dependencies with `--ignore-scripts` and
  stop on any `npm audit` finding. Changes from upstream are reviewed by hand
  before they are merged, never pulled in automatically.

To report a security problem, open a
[GitHub issue](https://github.com/shayden/obsidian-samepage-sync/issues) that
asks for a private contact, and leave the details out of the issue itself.

## Troubleshooting

- **"samepage needs you to sign in again":** choose **Sign in** in the
  notice or in settings.
- **The browser didn't open:** use the sign-in link shown in the notice or
  in settings.
- **Sign-in finished but Obsidian didn't reopen:** your system needs to send
  `obsidian://` links to Obsidian. Reinstalling Obsidian registers it again.
  Then sign in again.
- **A file doesn't sync:** check it against the table in
  [What syncs](#what-syncs-and-when). Hidden folders, other file types and
  oversized files stay local on purpose.
- **"The samepage endpoint must use HTTPS":** the endpoint in settings starts
  with `http://`. Change it to `https://`, or clear it to use the default.

## Building and testing

```sh
npm ci --ignore-scripts
npm run lint
npm run test:unit
npm run build
```

[AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md) cover the
code's conventions; [CLAUDE.md](CLAUDE.md) covers the fork's rules.

### Local samepage server

For local development, point the endpoint setting at a samepage `DEV_MODE`
S3 listener (for example `http://127.0.0.1:18081`). It needs no sign-in.

## Credits and license

samepage Sync is maintained by [Page Hayden](https://github.com/shayden).
It builds on [S3 Sync + Backup](https://github.com/sathinduga/obsidian-s3-sync-and-backup)
by [Sathindu](https://github.com/sathinduga), which provides the sync engine,
the conflict handling and the S3 support.

MIT: see [LICENSE](LICENSE).
