import {
	DeleteObjectCommand,
	GetObjectCommand,
	ListObjectsV2Command,
	PutObjectCommand,
	S3Client,
} from '@aws-sdk/client-s3';

// The dev facade on the shared loopback (compose.yaml). DEV_MODE accepts any
// credentials, so these are placeholders, not secrets.
export const FACADE_URL = 'http://127.0.0.1:18081';
export const BUCKET = 'notebook';

export const s3 = new S3Client({
	endpoint: FACADE_URL,
	region: 'us-east-1',
	forcePathStyle: true,
	credentials: { accessKeyId: 'e2e', secretAccessKey: 'e2e' },
	requestChecksumCalculation: 'WHEN_REQUIRED',
	responseChecksumValidation: 'WHEN_REQUIRED',
});

export async function listKeys(prefix = ''): Promise<string[]> {
	const keys: string[] = [];
	let token: string | undefined;
	do {
		const page = await s3.send(
			new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix || undefined, ContinuationToken: token }),
		);
		for (const o of page.Contents ?? []) if (o.Key) keys.push(o.Key);
		token = page.IsTruncated ? page.NextContinuationToken : undefined;
	} while (token);
	return keys;
}

/** Empties the notebook, so each session starts with no remote state. */
export async function wipeRemote(): Promise<void> {
	for (const key of await listKeys()) await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

export async function getText(key: string): Promise<string | undefined> {
	try {
		const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
		return await res.Body?.transformToString();
	} catch (e) {
		if ((e as { name?: string }).name === 'NoSuchKey') return undefined;
		throw e;
	}
}

export async function putText(key: string, body: string): Promise<void> {
	await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body, ContentType: 'text/markdown' }));
}
