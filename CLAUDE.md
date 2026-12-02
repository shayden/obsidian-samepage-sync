# samepage Sync (fork of S3 Sync + Backup)

Fork of `sathinduga/obsidian-s3-sync-and-backup` (remote `upstream`), based on
v5.1.2. It syncs an Obsidian vault with a samepage notebook through
samepage's S3 facade. The design lives in samepage's local plan
(`../samepage/.ai/obsidian-sync-plan.md`, §3 and the phase 3 milestones).
Upstream conventions are in [`AGENTS.md`](AGENTS.md); they still apply.

## Fork rules

- **Published** as the public repo `shayden/obsidian-samepage-sync` (remote
  `origin`), default branch `samepage`. Don't push `main` there: upstream's
  workflows run on `main` and would fire with no secrets.
- **Branch `samepage`** carries the fork. Pull from upstream deliberately
  and review the diff (`git fetch upstream && git log samepage..upstream/main`).
  Never auto-update.
- **Install without scripts**: `npm ci --ignore-scripts`, then `npm audit`
  must be clean, as samepage's deploy requires.
- **The `samepage` provider profile** pins its own settings: bucket
  `notebook`, path style, an empty sync prefix, and no encryption, backups,
  or access keys. Auth is Cloudflare Access managed OAuth with a bearer
  token, never SigV4. Keep the other providers working so upstream merges
  stay small.
- **The facade refuses** hidden keys (`.obsidian/`, `.obsidian-s3-sync/`)
  and anything that is not `.md`, `.json`, a `<dir>/` marker or a raster
  image. The profile skips those client-side, so it never retries a refusal.
- **Tokens live in SecretStorage**, never in `data.json`. The refresh token
  rotates on every refresh, so save the new one each time.

## Tests

- `npm run lint`, `npm run test:unit`, `npm run build`.
- The facade conformance suite
  (`tests/storage/SamepageFacade.integration.test.ts`) needs a samepage dev
  server with `DEV_MODE=1 S3_ADDR=127.0.0.1:18081`, then
  `NODE_OPTIONS=--experimental-vm-modules` and `SP_URL`,
  `SP_BUCKET_NAME=notebook`, `SP_ACCESS_KEY`, `SP_SECRET_ACCESS_KEY` (any
  values) for `npx jest --config jest.integration.config.cjs SamepageFacade`.
