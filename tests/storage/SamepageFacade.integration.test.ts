/**
 * samepage notebook S3 facade: the plugin's real {@link S3Provider} against a
 * local samepage dev server (`DEV_MODE=1 S3_ADDR=127.0.0.1:18081`).
 *
 * The generic provider suites write `.txt`, random binaries and dotfiles,
 * which the facade refuses on purpose (a notebook holds Markdown pages,
 * `.json` and raster images; hidden keys are never synced). This suite
 * covers the same operations with keys the facade accepts, and pins the
 * refusals so a change to them is deliberate.
 *
 * Runs only when `SP_URL`, `SP_BUCKET_NAME` (`notebook`), `SP_ACCESS_KEY` and
 * `SP_SECRET_ACCESS_KEY` are set (credentials are ignored by the facade).
 */

import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { S3Provider } from '../../src/storage/S3Provider';
import { TEST_PROVIDERS, createTestS3Client, createTestSettings, getTestPrefix, hasS3Credentials } from '../helpers/s3-test-utils';

const SP = TEST_PROVIDERS.find(p => p.id === 'sp')!;
const describeSp = SP && hasS3Credentials(SP) ? describe : describe.skip;

// 1x1 transparent PNG.
const PNG_1PX = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));

describeSp('samepage facade', () => {
    let s3: S3Provider;
    let prefix: string;
    const created: string[] = [];
    const key = (rel: string): string => { const k = `${prefix}/${rel}`; created.push(k); return k; };

    beforeAll(() => {
        s3 = new S3Provider(createTestSettings(SP), createTestS3Client(SP));
        prefix = getTestPrefix('sp');
    });

    afterAll(async () => {
        try { await s3.deleteFiles(created); } catch { console.warn('samepage facade: cleanup failed'); }
        s3.destroy();
    });

    it('connects (HeadBucket)', async () => {
        expect(await s3.testConnection()).toContain('notebook');
    });

    describe('pages', () => {
        it('round-trips Markdown and reports a matching ETag', async () => {
            const k = key('Notes/hello.md');
            const body = '# Hello\n\nA [[link]] and #tag.\n';
            const etag = await s3.uploadFile(k, body, 'text/markdown');
            const got = await s3.downloadFileAsTextWithEtag(k);
            expect(got?.text).toBe(body);
            expect(got?.etag).toBe(etag);
            expect(await s3.getFileEtag(k)).toBe(etag);
        });

        it('round-trips Unicode', async () => {
            const k = key('Notes/unicode-日本.md');
            const body = 'café — 日本語 — 🐉\n';
            await s3.uploadFile(k, body);
            expect(await s3.downloadFileAsText(k)).toBe(body);
        });

        it('accepts a large page under the limits (90k runes)', async () => {
            const k = key('Notes/large.md');
            const body = ('x'.repeat(89) + '\n').repeat(1000);
            await s3.uploadFile(k, body);
            expect(await s3.downloadFileAsText(k)).toBe(body);
        });

        it('round-trips the plugin metadata on HEAD and GET', async () => {
            const k = key('Notes/meta.md');
            await s3.uploadFile(k, 'meta\n', { metadata: {
                'obsidian-mtime': '1700000000000',
                'obsidian-fingerprint': 'deadbeefcafe',
                'obsidian-device-id': 'dev-1',
            } });
            for (const got of [await s3.headObject(k), await s3.downloadFileWithMetadata(k)]) {
                expect(got?.clientMtime).toBe(1700000000000);
                expect(got?.fingerprint).toBe('deadbeefcafe');
                expect(got?.deviceId).toBe('dev-1');
            }
        });

        it('overwrites in place and changes the ETag', async () => {
            const k = key('Notes/edit.md');
            const e1 = await s3.uploadFile(k, 'v1\n');
            const e2 = await s3.uploadFile(k, 'v2\n');
            expect(e2).not.toBe(e1);
            expect(await s3.downloadFileAsText(k)).toBe('v2\n');
        });

        it('round-trips a .json sidecar', async () => {
            const k = key('World/data.json');
            await s3.uploadFile(k, '{"a":1}', 'application/json');
            expect(await s3.downloadFileAsText(k)).toBe('{"a":1}');
        });
    });

    describe('images', () => {
        it('round-trips a PNG byte for byte', async () => {
            const k = key('attachments/px.png');
            await s3.uploadFile(k, PNG_1PX, 'image/png');
            expect(Buffer.from(await s3.downloadFile(k)).equals(Buffer.from(PNG_1PX))).toBe(true);
        });
    });

    describe('conditional writes', () => {
        it('If-None-Match: * refuses an existing key', async () => {
            const k = key('Cond/create.md');
            await s3.uploadFile(k, 'first\n', { ifNoneMatch: '*' });
            await expect(s3.uploadFile(k, 'second\n', { ifNoneMatch: '*' })).rejects.toThrow();
            expect(await s3.downloadFileAsText(k)).toBe('first\n');
        });

        it('If-Match succeeds on the current ETag and fails on a stale one', async () => {
            const k = key('Cond/update.md');
            const e1 = await s3.uploadFile(k, 'one\n');
            const e2 = await s3.uploadFile(k, 'two\n', { ifMatch: e1 });
            await expect(s3.uploadFile(k, 'three\n', { ifMatch: e1 })).rejects.toThrow();
            expect(await s3.getFileEtag(k)).toBe(e2);
        });
    });

    describe('listing', () => {
        const rels = ['L/a.md', 'L/b.md', 'L/sub/c.md', 'L/sub/deep/d.md', 'L/e.md'];

        beforeAll(async () => {
            for (const r of rels) await s3.uploadFile(key(r), `${r}\n`);
        });

        it('lists recursively under a prefix', async () => {
            const keys = (await s3.listObjects(`${prefix}/L/`, true)).map(o => o.key).sort();
            expect(keys).toEqual(rels.map(r => `${prefix}/${r}`).sort());
        });

        it('pages with continuation tokens', async () => {
            const client = createTestS3Client(SP);
            const seen: string[] = [];
            let token: string | undefined;
            let pages = 0;
            do {
                const r = await client.send(new ListObjectsV2Command({
                    Bucket: 'notebook', Prefix: `${prefix}/L/`, MaxKeys: 2, ContinuationToken: token,
                }));
                seen.push(...(r.Contents ?? []).map(o => o.Key!));
                token = r.IsTruncated ? r.NextContinuationToken : undefined;
                pages++;
            } while (token);
            client.destroy();
            expect(pages).toBe(3);
            expect(seen.sort()).toEqual(rels.map(r => `${prefix}/${r}`).sort());
        });

        it('rolls folders into CommonPrefixes with a delimiter', async () => {
            const client = createTestS3Client(SP);
            const r = await client.send(new ListObjectsV2Command({
                Bucket: 'notebook', Prefix: `${prefix}/L/`, Delimiter: '/',
            }));
            client.destroy();
            expect((r.Contents ?? []).map(o => o.Key).sort()).toEqual(
                ['L/a.md', 'L/b.md', 'L/e.md'].map(r => `${prefix}/${r}`));
            expect((r.CommonPrefixes ?? []).map(p => p.Prefix)).toEqual([`${prefix}/L/sub/`]);
        });

        it('returns nothing for an absent prefix', async () => {
            expect(await s3.listObjects(`${prefix}/nope/`, true)).toEqual([]);
        });
    });

    describe('delete', () => {
        it('deletes one object; a missing key is not an error', async () => {
            const k = key('D/one.md');
            await s3.uploadFile(k, 'x\n');
            await s3.deleteFile(k);
            expect(await s3.fileExists(k)).toBe(false);
            await expect(s3.deleteFile(k)).resolves.toBeUndefined();
        });

        it('deletes many with DeleteObjects', async () => {
            const ks = ['D/m1.md', 'D/m2.md', 'D/sub/m3.md'].map(key);
            for (const k of ks) await s3.uploadFile(k, 'x\n');
            expect(await s3.deleteFiles(ks)).toBe(ks.length);
            expect(await s3.listObjects(`${prefix}/D/`, true)).toEqual([]);
        });
    });

    describe('refusals (by design)', () => {
        it('refuses non-raster binaries and other extensions', async () => {
            await expect(s3.uploadFile(key('R/a.txt'), 'plain\n')).rejects.toThrow(/PNG, JPEG, GIF, or WebP/);
            await expect(s3.uploadFile(key('R/b.pdf'), new Uint8Array([0x25, 0x50, 0x44, 0x46]))).rejects.toThrow();
        });

        it('refuses hidden keys on write but answers 404 on read', async () => {
            await expect(s3.uploadFile(key('.obsidian/app.json'), '{}')).rejects.toThrow(/usable file name/);
            // The encryption-marker probe must see "absent", not an error.
            expect(await s3.fileExists(`${prefix}/.obsidian-s3-sync/.vault.enc`)).toBe(false);
        });

        it('refuses an over-limit page rather than truncating it', async () => {
            await expect(s3.uploadFile(key('R/huge.md'), 'y'.repeat(100_001))).rejects.toThrow();
            await expect(s3.uploadFile(key('R/lines.md'), 'z\n'.repeat(4_001))).rejects.toThrow();
            expect(await s3.fileExists(`${prefix}/R/huge.md`)).toBe(false);
        });

        it('refuses invalid UTF-8 in a page', async () => {
            await expect(s3.uploadFile(key('R/bad.md'), new Uint8Array([0x23, 0x20, 0xff, 0xfe]))).rejects.toThrow();
        });
    });
});
