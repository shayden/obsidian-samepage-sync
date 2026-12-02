/**
 * Unit tests for ObsidianHttpHandler.
 *
 * Verifies URL construction, header filtering, body handling, error wrapping,
 * and response body format for AWS SDK stream deserialization.
 */

import { requestUrl } from 'obsidian';
import { HttpRequest } from '@smithy/protocol-http';
import { ObsidianHttpHandler, SignInRequiredError } from '../../src/storage/ObsidianHttpHandler';

jest.mock('obsidian', () => ({
	requestUrl: jest.fn(),
}));

const mockedRequestUrl = jest.mocked(requestUrl);

function mockSuccessResponse(body = 'ok'): void {
	const payload = new TextEncoder().encode(body);
	mockedRequestUrl.mockResolvedValue({
		status: 200,
		headers: { 'content-type': 'text/plain' },
		arrayBuffer: payload.buffer.slice(
			payload.byteOffset,
			payload.byteOffset + payload.byteLength,
		),
		json: JSON.parse,
		text: body,
	});
}

describe('ObsidianHttpHandler', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	describe('request authorizer (samepage bearer)', () => {
		function response(status: number) {
			const payload = new TextEncoder().encode('');
			return { status, headers: {}, arrayBuffer: payload.buffer, json: null, text: '' };
		}
		const request = () => new HttpRequest({
			protocol: 'https:', hostname: 'sp.example', method: 'PUT', path: '/notebook/a.md',
			headers: { authorization: 'AWS4-HMAC-SHA256 x', 'x-amz-date': 'd' }, body: 'hi',
		});

		it('rewrites headers through the authorizer and passes the destination URL', async () => {
			mockedRequestUrl.mockResolvedValue(response(200) as never);
			const auth = {
				authorize: jest.fn(async (h: Record<string, string>) => { h.authorization = 'Bearer t1'; }),
				onUnauthorized: jest.fn(),
			};
			await new ObsidianHttpHandler({ auth }).handle(request());
			expect(auth.authorize).toHaveBeenCalledWith(expect.any(Object), 'https://sp.example/notebook/a.md');
			expect(mockedRequestUrl.mock.calls[0]![0]).toMatchObject({ headers: { authorization: 'Bearer t1' } });
			expect(auth.onUnauthorized).not.toHaveBeenCalled();
		});

		it('resends once after a 401 when the authorizer refreshed, starting from the original headers', async () => {
			mockedRequestUrl.mockResolvedValueOnce(response(401) as never).mockResolvedValueOnce(response(200) as never);
			let n = 0;
			const auth = {
				authorize: jest.fn(async (h: Record<string, string>) => {
					expect(h['x-amz-date']).toBe('d');
					h.authorization = `Bearer t${++n}`;
				}),
				onUnauthorized: jest.fn().mockResolvedValue(true),
			};
			const { response: r } = await new ObsidianHttpHandler({ auth }).handle(request());
			expect(r.statusCode).toBe(200);
			expect(mockedRequestUrl).toHaveBeenCalledTimes(2);
			expect(mockedRequestUrl.mock.calls[1]![0]).toMatchObject({ headers: { authorization: 'Bearer t2' }, body: 'hi' });
		});

		it('returns the 401 when the authorizer cannot recover', async () => {
			mockedRequestUrl.mockResolvedValue(response(401) as never);
			const auth = { authorize: jest.fn(async () => {}), onUnauthorized: jest.fn().mockResolvedValue(false) };
			const { response: r } = await new ObsidianHttpHandler({ auth }).handle(request());
			expect(r.statusCode).toBe(401);
			expect(mockedRequestUrl).toHaveBeenCalledTimes(1);
		});

		it('throws SignInRequiredError, unwrapped, when the authorizer says a sign-in is needed (B7)', async () => {
			mockedRequestUrl.mockResolvedValue(response(401) as never);
			const auth = {
				authorize: jest.fn(async () => {}),
				onUnauthorized: jest.fn().mockResolvedValue(false),
				signInRequired: jest.fn().mockReturnValue('Sign in to samepage to sync'),
			};
			const handled = new ObsidianHttpHandler({ auth }).handle(request());
			await expect(handled).rejects.toBeInstanceOf(SignInRequiredError);
			await expect(handled).rejects.toThrow(/^Sign in to samepage to sync$/);
			expect(auth.signInRequired).toHaveBeenCalledWith('https://sp.example/notebook/a.md');
		});

		it('does not ask about sign-in for a status other than 401', async () => {
			mockedRequestUrl.mockResolvedValue(response(403) as never);
			const auth = { authorize: jest.fn(async () => {}), onUnauthorized: jest.fn(), signInRequired: jest.fn() };
			const { response: r } = await new ObsidianHttpHandler({ auth }).handle(request());
			expect(r.statusCode).toBe(403);
			expect(auth.signInRequired).not.toHaveBeenCalled();
		});
	});

	/** Verifies the core response body format contract with the AWS SDK. */
	describe('response body format', () => {
		it('returns ReadableStream bodies for successful responses when available', async () => {
			const payload = new TextEncoder().encode('hello world');
			mockedRequestUrl.mockResolvedValue({
				status: 200,
				headers: { 'content-type': 'text/plain' },
				arrayBuffer: payload.buffer,
				json: JSON.parse,
				text: 'hello world',
			});

			const handler = new ObsidianHttpHandler();
			const { response } = await handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'example.com',
				method: 'GET',
				path: '/test.txt',
				headers: {},
			}));

			expect(response.statusCode).toBe(200);
			if (typeof ReadableStream === 'function') {
				expect(response.body).toBeInstanceOf(ReadableStream);
				const reader = (response.body as ReadableStream<Uint8Array>).getReader();
				const chunks: Uint8Array[] = [];

				// eslint-disable-next-line no-constant-condition
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					if (value) chunks.push(value);
				}

				const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
				const collected = new Uint8Array(totalLength);
				let offset = 0;
				for (const chunk of chunks) {
					collected.set(chunk, offset);
					offset += chunk.length;
				}

				expect(new TextDecoder().decode(collected)).toBe('hello world');
				return;
			}

			expect(response.body).toBeInstanceOf(Blob);
			expect(await (response.body as Blob).text()).toBe('hello world');
		});
	});

	/** Verifies URL construction from decomposed HttpRequest fields. */
	describe('URL building', () => {
		it('assembles a full URL with query parameters', async () => {
			mockSuccessResponse();
			const handler = new ObsidianHttpHandler();

			await handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'bucket.s3.amazonaws.com',
				method: 'GET',
				path: '/key.txt',
				query: { 'list-type': '2', prefix: 'vault/' },
				headers: {},
			}));

			const calledUrl = mockedRequestUrl.mock.calls[0]?.[0]?.url as string;
			expect(calledUrl).toContain('https://bucket.s3.amazonaws.com/key.txt');
			expect(calledUrl).toContain('list-type=2');
			expect(calledUrl).toContain('prefix=vault%2F');
		});

		it('omits default ports (80 for HTTP, 443 for HTTPS)', async () => {
			mockSuccessResponse();
			const handler = new ObsidianHttpHandler();

			await handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'example.com',
				port: 443,
				method: 'GET',
				path: '/',
				headers: {},
			}));

			const calledUrl = mockedRequestUrl.mock.calls[0]?.[0]?.url as string;
			expect(calledUrl).toBe('https://example.com/');
			expect(calledUrl).not.toContain(':443');
		});

		it('includes non-default ports in the URL', async () => {
			mockSuccessResponse();
			const handler = new ObsidianHttpHandler();

			await handler.handle(new HttpRequest({
				protocol: 'http:',
				hostname: 'localhost',
				port: 9000,
				method: 'GET',
				path: '/test',
				headers: {},
			}));

			const calledUrl = mockedRequestUrl.mock.calls[0]?.[0]?.url as string;
			expect(calledUrl).toBe('http://localhost:9000/test');
		});
	});

	/** Verifies that problematic headers are filtered before sending. */
	describe('header filtering', () => {
		it('filters out content-length and host headers', async () => {
			mockSuccessResponse();
			const handler = new ObsidianHttpHandler();

			await handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'example.com',
				method: 'PUT',
				path: '/file.txt',
				headers: {
					'Content-Length': '42',
					'Host': 'example.com',
					'x-amz-content-sha256': 'abc123',
				},
			}));

			const sentHeaders = mockedRequestUrl.mock.calls[0]?.[0]?.headers as Record<string, string>;
			expect(sentHeaders['Content-Length']).toBeUndefined();
			expect(sentHeaders['Host']).toBeUndefined();
			expect(sentHeaders['x-amz-content-sha256']).toBe('abc123');
		});
	});

	/** Verifies request body handling for different HTTP methods and content types. */
	describe('request body handling', () => {
		it('skips body for GET requests even when body is present', async () => {
			mockSuccessResponse();
			const handler = new ObsidianHttpHandler();

			await handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'example.com',
				method: 'GET',
				path: '/test',
				headers: {},
				body: 'should-be-ignored',
			}));

			const params = mockedRequestUrl.mock.calls[0]?.[0];
			expect(params?.body).toBeUndefined();
		});

		it('converts Uint8Array body to ArrayBuffer for PUT requests', async () => {
			mockSuccessResponse();
			const handler = new ObsidianHttpHandler();
			const bodyBytes = new Uint8Array([1, 2, 3]);

			await handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'example.com',
				method: 'PUT',
				path: '/upload',
				headers: {},
				body: bodyBytes,
			}));

			const params = mockedRequestUrl.mock.calls[0]?.[0];
			expect(params?.body).toBeInstanceOf(ArrayBuffer);
			const sent = new Uint8Array(params?.body as ArrayBuffer);
			expect(sent).toEqual(bodyBytes);
		});

		it('passes string body directly for POST requests', async () => {
			mockSuccessResponse();
			const handler = new ObsidianHttpHandler();

			await handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'example.com',
				method: 'POST',
				path: '/api',
				headers: {},
				body: '<xml>data</xml>',
			}));

			const params = mockedRequestUrl.mock.calls[0]?.[0];
			expect(params?.body).toBe('<xml>data</xml>');
		});
	});

	/** Verifies error wrapping for network-level failures. */
	describe('error handling', () => {
		it('wraps network errors with a descriptive message', async () => {
			mockedRequestUrl.mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'));
			const handler = new ObsidianHttpHandler();
			const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

			await expect(handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'example.com',
				method: 'GET',
				path: '/',
				headers: {},
			}))).rejects.toThrow('Request failed: net::ERR_CONNECTION_REFUSED');

			consoleSpy.mockRestore();
		});

		it('wraps non-Error thrown values', async () => {
			mockedRequestUrl.mockRejectedValue('string error');
			const handler = new ObsidianHttpHandler();
			const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

			await expect(handler.handle(new HttpRequest({
				protocol: 'https:',
				hostname: 'example.com',
				method: 'GET',
				path: '/',
				headers: {},
			}))).rejects.toThrow('Request failed: string error');

			consoleSpy.mockRestore();
		});
	});

	/** Verifies the Smithy interface stubs behave correctly. */
	describe('Smithy interface', () => {
		it('returns requestTimeout in httpHandlerConfigs', () => {
			const handler = new ObsidianHttpHandler({ requestTimeout: 5000 });
			expect(handler.httpHandlerConfigs()).toEqual({ requestTimeout: 5000 });
		});

		it('uses default requestTimeout of 30000', () => {
			const handler = new ObsidianHttpHandler();
			expect(handler.httpHandlerConfigs()).toEqual({ requestTimeout: 30000 });
		});
	});
});
