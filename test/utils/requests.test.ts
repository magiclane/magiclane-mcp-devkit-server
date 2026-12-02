/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

// cspell:ignore FIRSTHALF SECONDHALF
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  portalJson,
  portalBinary,
  filenameFromContentDisposition,
  parseJsonLenient,
  isAmbiguousOutcome,
  withCallDeadline,
  defaultTimeoutMs,
  timeoutSummary,
} from '../../src/utils/requests.js';
import { fakeSleep, pacedWrites, scriptedFetch, testDeps } from '../fixtures/fake-fetch.js';
import { isErrorResponse } from '../../src/types/index.js';
import { RateLimiter } from '../../src/utils/rate-limiter.js';
import { handleFetchError, wrapError, createErrorResponse } from '../../src/utils/requests.js';

describe('portalJson', () => {
  it('sends bearer auth, X-Request-Id and JSON body to the base URL', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: { ok: true } }]);
    const res = await portalJson(
      { method: 'POST', path: '/styles', body: { name: 'x' } },
      { ...testDeps(), fetchImpl }
    );
    expect(res).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://fake.test/apib/external/v1/styles');
    expect(calls[0].headers.Authorization).toMatch(/^Bearer mlsk_/);
    expect(calls[0].headers['X-Request-Id']).toMatch(/^devkit-[0-9a-f]{12}$/);
    expect(calls[0].headers['Content-Type']).toBe('application/json');
    expect(calls[0].body).toEqual({ name: 'x' });
  });

  it('skips undefined query parameters and encodes the rest', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: {} }]);
    await portalJson(
      { method: 'GET', path: '/styles', query: { resolution: 'low_res', x: undefined } },
      { ...testDeps(), fetchImpl }
    );
    expect(calls[0].url).toBe('https://fake.test/apib/external/v1/styles?resolution=low_res');
  });

  it('maps a portal error body to code and model-facing message', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 403, body: { code: 'insufficient_scope', message: 'nope', details: { required: 'styles:write' } } },
    ]);
    const res = await portalJson({ method: 'POST', path: '/styles', body: {} }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res)).toBe(true);
    if (isErrorResponse(res)) {
      expect(res.code).toBe('insufficient_scope');
      expect(res.status_code).toBe(403);
      expect(res.error).toContain('Studio: Read & write');
    }
  });

  it('treats a non-JSON body as a generic failure and retries a GET once', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 502, text: '<html>Bad gateway</html>' },
      { status: 200, body: { styles: [] } },
    ]);
    const { sleep, waits } = fakeSleep();
    const res = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), fetchImpl, sleep });
    expect(res).toEqual({ styles: [] });
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([750]);
  });

  it('returns the non_json error when the retry fails too', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 502, text: '<html>Bad gateway</html>' },
      { status: 503, text: '<html>Unavailable</html>' },
    ]);
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls).toHaveLength(2);
    expect(res).toMatchObject({
      code: 'non_json',
      status_code: 503,
      attempts: 2,
      error: 'The styles service is unavailable (HTTP 503, non-JSON response).',
    });
  });

  it('takes a 4xx that is not JSON as a refusal: never sent again, and the answer names the status', async () => {
    const page = (status: number) => ({ status, text: `<html>${status}</html>` });
    const ask = async (method: 'GET' | 'PUT' | 'PATCH', status: number) => {
      // A second answer is ready, and must stay unused.
      const { fetchImpl, calls } = scriptedFetch([page(status), { status: 200, body: { styles: [] } }]);
      const res = await portalJson(
        { method, path: '/styles/x', ...(method === 'GET' ? {} : { body: {} }) },
        { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
      );
      expect(calls, `${method} ${status}`).toHaveLength(1);
      if (!isErrorResponse(res)) throw new Error('expected a refusal');
      expect(res).toMatchObject({ code: 'non_json', status_code: status });
      expect(res.attempts).toBeUndefined();
      // A refusal is no ambiguous outcome: nothing is read back or looked up after it.
      expect(isAmbiguousOutcome(res)).toBe(false);
      expect(res.error).toMatch(
        new RegExp(`^The request was refused \\(HTTP ${status}\\) by a web server or proxy in front of the portal`)
      );
      expect(res.error).toMatch(
        /It was not carried out, and sending it again unchanged would be refused the same way\.$/
      );
      return res.error;
    };

    expect(await ask('PUT', 413)).toContain('The request body is larger than that server accepts');
    expect(await ask('GET', 401)).toContain('this is not the portal judging the secret key');
    expect(await ask('PATCH', 403)).toContain('That server did not let the request through');
    expect(await ask('GET', 404)).toContain('may not serve the Styles Access API');
    // Any other status says it all.
    expect(await ask('PUT', 400)).toBe(
      "The request was refused (HTTP 400) by a web server or proxy in front of the portal, not by the portal's API: " +
        "the answer is not in the portal's error format. It was not carried out, and sending it again unchanged " +
        'would be refused the same way.'
    );
  });

  it("waits out a 429 that is not the portal's own, by its Retry-After, whatever the body", async () => {
    for (const first of [
      { status: 429, text: '<html>Too many requests</html>', headers: { 'retry-after': '5' } },
      // JSON, but not the portal's error.
      { status: 429, body: { error: 'slow down' }, headers: { 'retry-after': '5' } },
    ]) {
      for (const method of ['GET', 'POST'] as const) {
        const { fetchImpl, calls } = scriptedFetch([first, { status: 200, body: { ok: true } }]);
        const { sleep, waits } = fakeSleep();
        const res = await portalJson(
          { method, path: '/styles', ...(method === 'GET' ? {} : { body: {} }) },
          { ...testDeps(), fetchImpl, sleep }
        );
        expect(res, method).toEqual({ ok: true });
        expect(calls, method).toHaveLength(2);
        expect(waits, method).toEqual([5000]);
      }
    }
  });

  it('reports such a 429 as rate_limited when the wait is too long, 60 s when the server names none', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 429, text: '<html>Too many requests</html>' },
      { status: 200, body: { styles: [] } },
    ]);
    const { sleep, waits } = fakeSleep();
    const res = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), fetchImpl, sleep });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
    if (!isErrorResponse(res)) throw new Error('expected an error');
    expect(res).toMatchObject({ code: 'rate_limited', status_code: 429, retry_after_seconds: 60 });
    expect(res.request_id).toMatch(/^devkit-/);
    expect(isAmbiguousOutcome(res)).toBe(false);
    expect(res.error).toBe(
      "A web server or proxy in front of the portal, not the portal's API, answered that too many requests were " +
        'sent (HTTP 429). The request was not carried out. Wait 60 seconds before calling again. (This tool waits ' +
        'at most 45 s inside one call, and never past the 50 s a call may take in all.)'
    );
  });

  it('reads a Retry-After of 0 as "now" and one given as a date as the time until then', async () => {
    const tooMany = (retryAfter: string) => ({
      status: 429,
      text: '<html>429</html>',
      headers: { 'retry-after': retryAfter },
    });
    const now = Date.parse('2026-11-27T10:00:00Z');
    const ask = async (answers: Parameters<typeof scriptedFetch>[0]) => {
      const { fetchImpl, calls } = scriptedFetch(answers);
      const { sleep, waits } = fakeSleep();
      const res = await portalJson(
        { method: 'GET', path: '/styles' },
        { ...testDeps(), fetchImpl, sleep, now: () => now }
      );
      return { res, calls, waits };
    };
    const ok = { status: 200, body: { styles: [] } };

    // 0 seconds: sent again at once, not after a minute.
    const atOnce = await ask([tooMany('0'), ok]);
    expect(atOnce.res).toEqual({ styles: [] });
    expect(atOnce.waits).toEqual([0]);

    // A date: the wait is the time left until it, and none when it is past.
    const dated = await ask([tooMany('Fri, 27 Nov 2026 10:00:07 GMT'), ok]);
    expect(dated.res).toEqual({ styles: [] });
    expect(dated.waits).toEqual([7000]);
    const past = await ask([tooMany('Fri, 27 Nov 2026 09:59:00 GMT'), ok]);
    expect(past.waits).toEqual([0]);

    // Refused a second time with no wait: the answer does not say "Wait 0 seconds".
    const again = await ask([tooMany('0'), tooMany('0')]);
    expect(again.calls).toHaveLength(2);
    expect(again.res).toMatchObject({ code: 'rate_limited', retry_after_seconds: 0 });
    expect(isErrorResponse(again.res) && again.res.error).toMatch(
      /The request was not carried out\. It can be called again now\.$/
    );

    // Anything else names no wait: 60 s, which is not waited out.
    for (const unread of ['soon', '5.5', '-1', 'Fri, 99 Zzz 2026 10:00:07 GMT']) {
      const none = await ask([tooMany(unread), ok]);
      expect(none.calls, unread).toHaveLength(1);
      expect(none.res, unread).toMatchObject({ code: 'rate_limited', retry_after_seconds: 60 });
    }

    // The portal's own error with no wait in its body takes the header's, 0 included.
    const own = await ask([
      { status: 429, body: { code: 'rate_limited', message: 'slow down' }, headers: { 'retry-after': '0' } },
      ok,
    ]);
    expect(own.res).toEqual({ styles: [] });
    expect(own.waits).toEqual([0]);
  });

  it("takes a 408 that is not the portal's own as a timeout: one more try, and an outcome that is not known", async () => {
    const gaveUp = { status: 408, text: '<html>Request Timeout</html>' };
    const ask = async (method: 'GET' | 'PUT' | 'POST', answers: Parameters<typeof scriptedFetch>[0]) => {
      const { fetchImpl, calls } = scriptedFetch(answers);
      const { sleep, waits } = fakeSleep();
      const res = await portalJson(
        { method, path: '/styles/x', ...(method === 'GET' ? {} : { body: {} }) },
        { ...testDeps(), fetchImpl, sleep }
      );
      return { res, calls, waits };
    };

    // A read is sent once more, and then answers.
    const read = await ask('GET', [gaveUp, { status: 200, body: { styles: [] } }]);
    expect(read.res).toEqual({ styles: [] });
    expect(read.waits).toEqual([750]);

    // A save is sent once more too; when that fails as well, its outcome is not known.
    const save = await ask('PUT', [gaveUp, gaveUp]);
    expect(save.calls).toHaveLength(2);
    if (!isErrorResponse(save.res)) throw new Error('expected an error');
    expect(save.res).toMatchObject({ code: 'timeout', status_code: 408, attempts: 2 });
    expect(save.res.error).toBe(
      "A web server or proxy in front of the portal, not the portal's API, gave up waiting (HTTP 408)"
    );
    expect(isAmbiguousOutcome(save.res)).toBe(true);

    // A create is never sent again; the services then look the item up.
    const create = await ask('POST', [gaveUp, { status: 201, body: { id: 'unused' } }]);
    expect(create.calls).toHaveLength(1);
    expect(create.res).toMatchObject({ code: 'timeout', status_code: 408 });
    expect(isErrorResponse(create.res) && isAmbiguousOutcome(create.res)).toBe(true);
  });

  it('never retries a POST on an infrastructure failure', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 500, body: { code: 'internal_error', message: 'boom', details: { requestId: 'rid' } } },
      { status: 201, body: { id: 'should-not-be-reached' } },
    ]);
    const res = await portalJson(
      { method: 'POST', path: '/styles', body: {} },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls).toHaveLength(1);
    expect(isErrorResponse(res) && res.code).toBe('internal_error');
    expect(isErrorResponse(res) && res.request_id).toBe('rid');
  });

  it('retries a PUT once on 500 (baseVersion makes it safe)', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 500, body: { code: 'internal_error', message: 'boom' } },
      { status: 200, body: { id: 'x', version: 'v2', updated: 1 } },
    ]);
    const res = await portalJson(
      { method: 'PUT', path: '/styles/x', body: { baseVersion: 'v1', data: {} } },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls).toHaveLength(2);
    expect(res).toEqual({ id: 'x', version: 'v2', updated: 1 });
  });

  it('waits retryAfter seconds once on 429 rate_limited', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      {
        status: 429,
        body: { code: 'rate_limited', message: 'slow down', details: { retryAfter: 3 } },
        headers: { 'retry-after': '3' },
      },
      { status: 200, body: { styles: [] } },
    ]);
    const { sleep, waits } = fakeSleep();
    const res = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), fetchImpl, sleep });
    expect(res).toEqual({ styles: [] });
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([3000]);
  });

  it('does not wait out a long retryAfter and reports it instead', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 429, body: { code: 'rate_limited', message: 'slow down', details: { retryAfter: 120 } } },
    ]);
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls).toHaveLength(1);
    expect(isErrorResponse(res) && res.retry_after_seconds).toBe(120);
  });

  it('never retries too_many_failed_attempts', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 429, body: { code: 'too_many_failed_attempts', message: 'locked', details: { retryAfter: 5 } } },
    ]);
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls).toHaveLength(1);
    expect(isErrorResponse(res) && res.code).toBe('too_many_failed_attempts');
  });

  it('maps a timeout to code "timeout" and a connection failure to "network"', async () => {
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    const { fetchImpl } = scriptedFetch([
      { throws: abort, status: 0 },
      { throws: abort, status: 0 },
    ]);
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(isErrorResponse(res) && res.code).toBe('timeout');

    const { fetchImpl: f2 } = scriptedFetch([{ throws: new TypeError('fetch failed'), status: 0 }]);
    const res2 = await portalJson(
      { method: 'POST', path: '/styles', body: {} },
      { ...testDeps(), fetchImpl: f2, sleep: fakeSleep().sleep }
    );
    expect(isErrorResponse(res2) && res2.code).toBe('network');
  });

  it('fails with a config error when no key is set', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: {} }]);
    const res = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), secretKey: '', fetchImpl });
    expect(calls).toHaveLength(0);
    expect(isErrorResponse(res) && res.code).toBe('config');
  });

  it('exposes the conflict version on 409', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 409, body: { code: 'conflict', message: 'changed', details: { version: 'v9' } } },
    ]);
    const res = await portalJson(
      { method: 'PATCH', path: '/styles/x', body: { baseVersion: 'v1', name: 'n' } },
      { ...testDeps(), fetchImpl }
    );
    expect(isErrorResponse(res) && res.current_version).toBe('v9');
    expect(isErrorResponse(res) && res.error).toContain('v9');
  });
});

describe('portalBinary', () => {
  it('returns bytes, content type and filename for a binary download', async () => {
    const { fetchImpl } = scriptedFetch([
      {
        status: 200,
        text: 'BINARY',
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition':
            'attachment; filename="(Desktop) Basic 1 (abc).style"; filename*=UTF-8\'\'%28Desktop%29%20Basic%201%20%28abc%29.style',
        },
      },
    ]);
    const res = await portalBinary(
      { method: 'GET', path: '/styles/x/download', query: { format: 'proto' } },
      { ...testDeps(), fetchImpl }
    );
    expect(isErrorResponse(res)).toBe(false);
    if (!isErrorResponse(res)) {
      expect(new TextDecoder().decode(res.bytes)).toBe('BINARY');
      expect(res.contentType).toBe('application/octet-stream');
      expect(res.filename).toBe('(Desktop) Basic 1 (abc).style');
    }
  });

  it('surfaces build_failed with the compiler output', async () => {
    const { fetchImpl } = scriptedFetch([
      {
        status: 502,
        body: {
          code: 'build_failed',
          message: 'nope',
          details: 'error: layer 12: unknown paint property "line-widht"',
        },
      },
    ]);
    const res = await portalBinary(
      { method: 'GET', path: '/styles/x/download', query: { format: 'proto' } },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(isErrorResponse(res) && res.code).toBe('build_failed');
    expect(isErrorResponse(res) && res.error).toContain('line-widht');
  });
});

describe('helpers', () => {
  it('parseJsonLenient strips a BOM and returns null for non-JSON', async () => {
    expect(await parseJsonLenient('﻿{"a":1}')).toEqual({ a: 1 });
    expect(await parseJsonLenient('<html>')).toBeNull();
    expect(await parseJsonLenient('')).toBeNull();
  });

  it('filenameFromContentDisposition handles plain and RFC 5987 forms', () => {
    expect(filenameFromContentDisposition('attachment; filename="a (1).json"')).toBe('a (1).json');
    expect(filenameFromContentDisposition("attachment; filename*=UTF-8''caf%C3%A9.json")).toBe('café.json');
    expect(filenameFromContentDisposition(null)).toBeUndefined();
  });
});

describe('portalJson edge cases', () => {
  it('reports an empty 200 body as non_json', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, text: '' }]);
    const res = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res) && res.code).toBe('non_json');
  });

  it('uses the Retry-After header when the body has no retryAfter', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 429, body: { code: 'too_many_failed_attempts', message: 'locked' }, headers: { 'retry-after': '17' } },
    ]);
    const res = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res) && res.retry_after_seconds).toBe(17);
    expect(isErrorResponse(res) && res.error).toContain('17 seconds');
  });

  it('refuses locally when this process has spent its write budget', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 201, body: {} }]);
    const limiter = new RateLimiter({ read: 10, write: 1 }, 60_000);
    await limiter.acquire('write');
    const res = await portalJson({ method: 'POST', path: '/styles', body: {} }, { ...testDeps(), limiter, fetchImpl });
    expect(calls).toHaveLength(0);
    expect(isErrorResponse(res) && res.code).toBe('rate_limited');
    expect(isErrorResponse(res) && res.retry_after_seconds).toBe(60);
  });

  it('counts a retry against the pacing budget', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: {} },
    ]);
    const deps = { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep };
    expect(isErrorResponse(await portalJson({ method: 'GET', path: '/styles' }, deps))).toBe(false);
    expect(calls).toHaveLength(2);
    expect(deps.limiter.used('read')).toBe(2);
  });

  it('sends no retry that the pacing budget has no slot for within the call', async () => {
    const network = { status: 0, throws: new TypeError('fetch failed') };
    const limited = { status: 429, body: { code: 'rate_limited', message: 'slow', details: { retryAfter: 1 } } };
    const broken = { status: 500, body: { code: 'internal_error', message: 'x' } };
    for (const first of [network, limited, broken]) {
      // One read a minute: the first request takes it, a retry would wait about 60 s.
      const limiter = new RateLimiter({ read: 1, write: 1 }, 60_000);
      const { fetchImpl, calls } = scriptedFetch([first, { status: 200, body: {} }]);
      const res = await portalJson(
        { method: 'GET', path: '/styles' },
        { ...testDeps(), limiter, fetchImpl, sleep: fakeSleep().sleep }
      );
      expect(calls, JSON.stringify(first)).toHaveLength(1);
      expect(isErrorResponse(res) && res.attempts).toBeUndefined();
      expect(limiter.used('read')).toBe(1);
    }
  });

  it('rethrows unexpected limiter failures', async () => {
    const limiter = {
      acquire: async () => {
        throw new Error('boom');
      },
    } as unknown as RateLimiter;
    await expect(portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), limiter })).rejects.toThrow('boom');
  });

  it('retries a GET once after a network error', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: { ok: 1 } },
    ]);
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls).toHaveLength(2);
    expect(res).toEqual({ ok: 1 });
  });

  it('uses the real backoff timer when no sleep is injected', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 500, body: { code: 'internal_error', message: 'x' } },
      { status: 200, body: { ok: 2 } },
    ]);
    const res = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), fetchImpl });
    expect(res).toEqual({ ok: 2 });
  });

  it('uses the constant base URL (ignoring the environment) and reads key and timeout from it', async () => {
    const saved = { ...process.env };
    process.env.MAGICLANE_STYLES_API_URL = 'https://env.test/apib/external/v1/';
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_env';
    process.env.HTTP_TIMEOUT_SECONDS = '5';
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: {} }]);
    await portalJson({ method: 'GET', path: '/styles' }, { fetchImpl, limiter: testDeps().limiter });
    process.env = saved;
    expect(calls[0].url).toBe('https://developer.magiclane.com/apib/external/v1/styles');
    expect(calls[0].headers.Authorization).toBe('Bearer mlsk_env');
  });

  it('returns JSON bodies of a binary download as bytes', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, body: { a: 1 } }]);
    const res = await portalBinary({ method: 'GET', path: '/styles/x/download' }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(res) && new TextDecoder().decode(res.bytes)).toBe('{"a":1}');
    expect(!isErrorResponse(res) && res.filename).toBeUndefined();
  });
});

describe('error helpers', () => {
  it('handleFetchError maps TimeoutError, unknown errors and non-Error values', () => {
    const t = new Error('t');
    t.name = 'TimeoutError';
    expect(handleFetchError(t).code).toBe('timeout');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // The message goes to the log, never into the answer.
      expect(handleFetchError(new Error('weird')).error).toBe(
        'Unexpected error while calling the Magic Lane portal (Error); the server log has the cause.'
      );
      expect(handleFetchError('plain string').error).toBe(
        'Unexpected error while calling the Magic Lane portal (a thrown value); the server log has the cause.'
      );
      expect(logged.mock.calls.map((c) => String(c[0]))).toEqual([
        expect.stringMatching(/\[ERROR\]: Unexpected error calling the portal \[no request id\]: weird$/),
        expect.stringMatching(/\[no request id\]: plain string$/),
      ]);
    } finally {
      logged.mockRestore();
    }
  });

  it('never puts a secret key that the HTTP client refuses into the answer or the log', async () => {
    // A key pasted over two lines: the real fetch refuses the header before it connects
    // anywhere, with a message that quotes the whole header value.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await portalJson(
        { method: 'GET', path: '/styles' },
        { ...testDeps(), secretKey: 'mlsk_FIRSTHALF\nSECONDHALF', fetchImpl: fetch, sleep: fakeSleep().sleep }
      );
      if (!isErrorResponse(res)) throw new Error('The request with a broken key succeeded');
      expect(res.error).toBe(
        'Unexpected error while calling the Magic Lane portal (TypeError); the server log has the cause.'
      );
      const lines = logged.mock.calls.map((c) => String(c[0])).join('\n');
      expect(lines).toMatch(/Unexpected error calling the portal \[devkit-[0-9a-f]+\]: .*Bearer \*\*\*/);
      expect(JSON.stringify(res) + lines).not.toMatch(/FIRSTHALF|SECONDHALF/);
    } finally {
      logged.mockRestore();
    }
  });

  it('wrapError keeps code and defaults a missing status to 500', () => {
    const e = wrapError('Ctx', { error: 'inner', status_code: 0, code: 'network' });
    expect(e).toMatchObject({ error: 'Ctx: inner', status_code: 500, code: 'network' });
    expect(createErrorResponse('m', 418)).toEqual({ error: 'm', status_code: 418 });
  });

  it('filenameFromContentDisposition falls back to the plain name on a bad RFC 5987 value', () => {
    expect(filenameFromContentDisposition('attachment; filename*=UTF-8\'\'%E0%A4%A; filename="ok.json"')).toBe(
      'ok.json'
    );
    expect(filenameFromContentDisposition('attachment; filename=bare.style')).toBe('bare.style');
    expect(filenameFromContentDisposition('attachment')).toBeUndefined();
  });
});

describe('isAmbiguousOutcome', () => {
  const err = (status_code: number, code?: string): Parameters<typeof isAmbiguousOutcome>[0] =>
    createErrorResponse('x', status_code, code ? { code: code as never } : {});

  it('is true when no answer came back or a 5xx was not the portal JSON', () => {
    expect(isAmbiguousOutcome(err(408, 'timeout'))).toBe(true);
    expect(isAmbiguousOutcome(err(502, 'network'))).toBe(true);
    expect(isAmbiguousOutcome(err(502, 'non_json'))).toBe(true);
  });

  it('is true for a 2xx whose answer could not be read: the portal did the work', () => {
    expect(isAmbiguousOutcome(err(200, 'non_json'))).toBe(true);
    expect(isAmbiguousOutcome(err(201, 'non_json'))).toBe(true);
  });

  it("is true for the portal's own internal error: it can fail after it has saved", () => {
    expect(isAmbiguousOutcome(err(500, 'internal_error'))).toBe(true);
    expect(isAmbiguousOutcome({ ...err(500, 'internal_error'), sent: false })).toBe(false);
  });

  it('is false for a definite answer', () => {
    expect(isAmbiguousOutcome(err(404, 'non_json'))).toBe(false);
    expect(isAmbiguousOutcome(err(302, 'non_json'))).toBe(false);
    expect(isAmbiguousOutcome(err(409, 'name_taken'))).toBe(false);
    expect(isAmbiguousOutcome(err(500))).toBe(false);
  });
});

describe('answers that cannot be read', () => {
  /** A fetch whose answer starts (status and headers arrive) and then breaks off with `err`. */
  const breakingFetch = (status: number, err: unknown, headers = { 'content-type': 'application/json' }) => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'));
          controller.error(err);
        },
      });
      return new Response(body, { status, headers });
    }) as typeof fetch;
    return { fetchImpl, count: () => calls };
  };

  it('a create answered 201 with an empty body may have landed', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 201, text: '' }]);
    const res = await portalJson({ method: 'POST', path: '/styles', body: {} }, { ...testDeps(), fetchImpl });
    if (!isErrorResponse(res)) throw new Error('expected an error');
    expect(res.error).toBe('The portal accepted the request (HTTP 201) but its answer was empty or not JSON');
    expect(res).toMatchObject({ code: 'non_json', status_code: 201 });
    expect(isAmbiguousOutcome(res)).toBe(true);
  });

  it('a body that breaks off is a lost answer, not an unexplained error', async () => {
    const { fetchImpl, count } = breakingFetch(200, new TypeError('terminated'));
    const res = await portalJson({ method: 'POST', path: '/styles', body: {} }, { ...testDeps(), fetchImpl });
    if (!isErrorResponse(res)) throw new Error('expected an error');
    expect(res.error).toBe("The portal's answer (HTTP 200) broke off after it had started");
    expect(res).toMatchObject({ code: 'network', status_code: 503 });
    expect(res.request_id).toMatch(/^devkit-/);
    // A create is never sent twice.
    expect(count()).toBe(1);
    expect(res).not.toHaveProperty('attempts');
  });

  it('a body cut by the timeout is a timeout, and a read is sent again', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const { fetchImpl, count } = breakingFetch(200, abort);
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    if (!isErrorResponse(res)) throw new Error('expected an error');
    expect(res.error).toBe("The portal's answer (HTTP 200) did not arrive in time after it had started");
    expect(res).toMatchObject({ code: 'timeout', status_code: 408, attempts: 2 });
    expect(count()).toBe(2);
  });

  it('a binary download that breaks off is a lost answer too', async () => {
    const { fetchImpl } = breakingFetch(200, new TypeError('terminated'), {
      'content-type': 'application/octet-stream',
    });
    const res = await portalBinary(
      { method: 'GET', path: '/styles/x/download' },
      {
        ...testDeps(),
        fetchImpl,
        sleep: fakeSleep().sleep,
      }
    );
    expect(isErrorResponse(res) && res.code).toBe('network');

    // A stream may break off with something that is not an Error.
    const { fetchImpl: odd } = breakingFetch(200, 'cut');
    const oddRes = await portalJson({ method: 'POST', path: '/styles', body: {} }, { ...testDeps(), fetchImpl: odd });
    expect(isErrorResponse(oddRes) && oddRes.code).toBe('network');
  });
});

describe('attempts', () => {
  it('says how many times a request was sent when it was sent again', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    const conflict = { status: 409, body: { code: 'conflict', message: 'x', details: { version: 'v2' } } };
    const put = (script: Parameters<typeof scriptedFetch>[0]) =>
      portalJson(
        { method: 'PUT', path: '/styles/x', body: { baseVersion: 'v1', data: {} } },
        { ...testDeps(), fetchImpl: scriptedFetch(script).fetchImpl, sleep: fakeSleep().sleep }
      );

    // The conflict may be the first attempt's own save: the caller must be able to tell.
    expect(await put([lost, conflict])).toMatchObject({ code: 'conflict', attempts: 2 });
    expect(await put([lost, lost])).toMatchObject({ code: 'network', attempts: 2 });
    expect(await put([{ status: 500, body: { code: 'internal_error', message: 'x' } }, lost])).toMatchObject({
      attempts: 2,
    });
    expect(
      await put([lost, { status: 429, body: { code: 'rate_limited', message: 'x', details: { retryAfter: 600 } } }])
    ).toMatchObject({ code: 'rate_limited', attempts: 2 });

    // Sent once: no count.
    expect(await put([conflict])).not.toHaveProperty('attempts');
  });
});

describe('portal requests, remaining paths', () => {
  /** A fetch that answers raw bytes with the given headers (no content-type unless given). */
  const bytesFetch = (status: number, bytes: Uint8Array, headers: Record<string, string> = {}): typeof fetch =>
    (async () => new Response(bytes, { status, headers })) as typeof fetch;

  it('aborts a request that outlives its timeout', async () => {
    const hanging = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        );
      })) as typeof fetch;
    const r = await portalJson(
      { method: 'POST', path: '/styles', body: {}, timeoutMs: 5 },
      { ...testDeps(), fetchImpl: hanging }
    );
    expect(isErrorResponse(r) && r.code).toBe('timeout');
  });

  it('a binary download without a content type is returned as octet-stream bytes', async () => {
    const r = await portalBinary(
      { method: 'GET', path: '/styles/x/download' },
      { ...testDeps(), fetchImpl: bytesFetch(200, new Uint8Array([1, 2, 3])) }
    );
    expect(!isErrorResponse(r) && [...r.bytes]).toEqual([1, 2, 3]);
    expect(!isErrorResponse(r) && r.contentType).toBe('application/octet-stream');
  });

  it('a binary request answered with JSON returns the JSON text as bytes', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, body: { a: 1 } }]);
    const r = await portalBinary({ method: 'GET', path: '/styles/x/download' }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(r) && new TextDecoder().decode(r.bytes)).toBe('{"a":1}');
    expect(!isErrorResponse(r) && r.contentType).toMatch(/^application\/json/);
  });

  it('logs when the local pacer delayed a request', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, body: { ok: true } }]);
    const paced = { acquire: async (): Promise<number> => 250 } as unknown as RateLimiter;
    const r = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), limiter: paced, fetchImpl });
    expect(r).toEqual({ ok: true });
  });

  it('does not wait on a 429 that asks for longer than a tool call allows (60 s when unnamed or 0)', async () => {
    const { fetchImpl: f60 } = scriptedFetch([{ status: 429, body: { code: 'rate_limited', message: 'slow down' } }]);
    const tooLong = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), fetchImpl: f60 });
    expect(isErrorResponse(tooLong) && tooLong.retry_after_seconds).toBe(60);

    const { fetchImpl, calls } = scriptedFetch([
      { status: 429, body: { code: 'rate_limited', message: 'slow down', details: { retryAfter: 0 } } },
    ]);
    const { sleep, waits } = fakeSleep();
    const r = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), fetchImpl, sleep });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(isErrorResponse(r) && r.code).toBe('rate_limited');
  });
});

describe('defaultTimeoutMs', () => {
  // Set and restore the variable here: a developer's .env (loaded by the test setup) may
  // define HTTP_TIMEOUT_SECONDS, and the result must not depend on it.
  const saved = process.env.HTTP_TIMEOUT_SECONDS;
  afterEach(() => {
    if (saved === undefined) delete process.env.HTTP_TIMEOUT_SECONDS;
    else process.env.HTTP_TIMEOUT_SECONDS = saved;
  });

  it('reads HTTP_TIMEOUT_SECONDS in milliseconds', () => {
    process.env.HTTP_TIMEOUT_SECONDS = '12';
    expect(defaultTimeoutMs()).toBe(12_000);
  });

  it('never goes past the 50 s a call may take in all, nor overflows the timers', () => {
    // 3,000,000 s overflowed Node's timer (it fired at once); 5,000,000 s made AbortSignal.timeout throw.
    for (const value of ['50', '51', '120', '3000000', '5000000', '1e308']) {
      process.env.HTTP_TIMEOUT_SECONDS = value;
      expect(defaultTimeoutMs(), value).toBe(50_000);
    }
    process.env.HTTP_TIMEOUT_SECONDS = '49';
    expect(defaultTimeoutMs()).toBe(49_000);
  });

  it('falls back to 30 s when the variable is unset, zero, negative or not a number', () => {
    for (const value of [undefined, '', '0', '-5', 'soon']) {
      if (value === undefined) delete process.env.HTTP_TIMEOUT_SECONDS;
      else process.env.HTTP_TIMEOUT_SECONDS = value;
      expect(defaultTimeoutMs(), String(value)).toBe(30_000);
    }
  });
});

describe('timeoutSummary', () => {
  it('logs the timeout a request uses, and says when HTTP_TIMEOUT_SECONDS is larger than that', () => {
    expect(timeoutSummary(30)).toBe('30 seconds');
    expect(timeoutSummary(50)).toBe('50 seconds');
    expect(timeoutSummary(120)).toBe('50 seconds (HTTP_TIMEOUT_SECONDS is 120; at most 50 is used)');
  });
});

describe('the time one request may take in all (HTTP_CONFIG.CALL_BUDGET_MS)', () => {
  /** A scripted fetch whose every call takes `elapsedMs` on the clock it returns. */
  function timed(script: Parameters<typeof scriptedFetch>[0], elapsedMs: number) {
    const clock = { t: 1_000_000 };
    const { fetchImpl, calls } = scriptedFetch(script);
    const slow = ((...args: Parameters<typeof fetch>) => {
      clock.t += elapsedMs;
      return fetchImpl(...args);
    }) as typeof fetch;
    return { fetchImpl: slow, calls, now: () => clock.t };
  }

  it('does not start a retry that the budget cannot hold', async () => {
    // 48 s gone on the first attempt: 2 s are left, less than a retry is worth.
    const failed = timed([{ status: 502, text: '<html>Bad gateway</html>' }], 48_000);
    const { sleep, waits } = fakeSleep();
    const r = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), ...failed, sleep });
    expect(isErrorResponse(r) && r.code).toBe('non_json');
    expect(isErrorResponse(r) && r.attempts).toBeUndefined();
    expect(failed.calls).toHaveLength(1);
    expect(waits).toEqual([]);

    const lost = timed([{ status: 0, throws: new Error('fetch failed') }], 48_000);
    const n = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), ...lost, sleep });
    expect(isErrorResponse(n) && n.code).toBe('network');
    expect(lost.calls).toHaveLength(1);
  });

  it('still retries when the first attempt left room, with what is left as the timeout', async () => {
    const timeouts: number[] = [];
    const spy = vi.spyOn(globalThis, 'setTimeout');
    const twice = timed(
      [
        { status: 502, text: '<html>Bad gateway</html>' },
        { status: 200, body: { styles: [] } },
      ],
      30_000
    );
    const { sleep } = fakeSleep();
    try {
      const r = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), ...twice, sleep });
      expect(r).toEqual({ styles: [] });
      for (const call of spy.mock.calls) if (typeof call[1] === 'number') timeouts.push(call[1]);
    } finally {
      spy.mockRestore();
    }
    expect(twice.calls).toHaveLength(2);
    // The first attempt has its 30 s; the second only the 20 s the budget still holds.
    expect(timeouts).toEqual([30_000, 20_000]);
  });

  it('does not begin a 429 wait that would end past the budget', async () => {
    const limited = timed(
      [{ status: 429, body: { code: 'rate_limited', message: 'slow down', details: { retryAfter: 20 } } }],
      30_000
    );
    const { sleep, waits } = fakeSleep();
    const r = await portalJson({ method: 'GET', path: '/styles' }, { ...testDeps(), ...limited, sleep });
    expect(isErrorResponse(r) && r.code).toBe('rate_limited');
    expect(isErrorResponse(r) && r.error).toContain('never past the 50 s a call may take in all');
    expect(limited.calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('gives the requests of one tool call one deadline between them', async () => {
    // Each request takes 30 s: the first uses most of the call's 50 s, the second gets what is left.
    const two = timed(
      [
        { status: 200, body: { styles: [] } },
        { status: 200, body: { styles: [] } },
        { status: 200, body: { styles: [] } },
      ],
      30_000
    );
    const deps = withCallDeadline({ ...testDeps(), ...two, sleep: fakeSleep().sleep });
    expect(deps.deadline).toBe(1_000_000 + 50_000);
    // A deadline already set, by the tool that started the call, is kept.
    expect(withCallDeadline(deps).deadline).toBe(deps.deadline);
    expect(withCallDeadline().deadline).toBeGreaterThan(Date.now());

    expect(await portalJson({ method: 'GET', path: '/styles' }, deps)).toEqual({ styles: [] });
    // 20 s are left: enough for one more attempt, which then takes the clock past the deadline.
    expect(await portalJson({ method: 'GET', path: '/styles' }, deps)).toEqual({ styles: [] });
    expect(two.calls).toHaveLength(2);

    // No time is left: the third request is not sent, and says so.
    const late = await portalJson({ method: 'POST', path: '/styles', body: {} }, deps);
    expect(two.calls).toHaveLength(2);
    expect(late).toEqual({
      error:
        'The request was not sent: this tool call had no time left for it (a call ends within 50 seconds). ' +
        'It changed nothing.',
      status_code: 408,
      code: 'timeout',
      sent: false,
    });
    // Its outcome is not in doubt, unlike that of a request whose answer was lost.
    expect(isErrorResponse(late) && isAmbiguousOutcome(late)).toBe(false);
    expect(isAmbiguousOutcome({ error: 'x', status_code: 408, code: 'timeout' })).toBe(true);

    // Without a deadline, every request has the whole budget to itself, as before.
    const alone = timed(
      [
        { status: 200, body: { styles: [] } },
        { status: 200, body: { styles: [] } },
        { status: 200, body: { styles: [] } },
      ],
      30_000
    );
    const own = { ...testDeps(), ...alone, sleep: fakeSleep().sleep };
    for (let i = 0; i < 3; i++) {
      expect(await portalJson({ method: 'GET', path: '/styles' }, own)).toEqual({ styles: [] });
    }
    expect(alone.calls).toHaveLength(3);
  });

  it('keeps the time a request reserves free: a shorter retry, or none, and no wait that would use it', async () => {
    const lost = { status: 0, throws: new Error('fetch failed') };
    const save = { method: 'PUT', path: '/styles/x', body: {}, reserveMs: 10_000 } as const;

    // 30 s gone on the first attempt: of the 20 s left, 10 s are kept, so the retry gets 10 s.
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const twice = timed([lost, { status: 200, body: { ok: true } }], 30_000);
    try {
      expect(await portalJson(save, { ...testDeps(), ...twice, sleep: fakeSleep().sleep })).toEqual({ ok: true });
      const delays = timers.mock.calls.map(([, ms]) => ms).filter((ms) => typeof ms === 'number');
      expect(delays).toEqual([30_000, 10_000]);
    } finally {
      timers.mockRestore();
    }
    expect(twice.calls).toHaveLength(2);

    // 38 s gone: the 2 s that are left beside the kept 10 s are too few for a retry.
    const once = timed([lost, { status: 200, body: { ok: true } }], 38_000);
    const r = await portalJson(save, { ...testDeps(), ...once, sleep: fakeSleep().sleep });
    expect(once.calls).toHaveLength(1);
    expect(r).toMatchObject({ code: 'network' });
    expect(isErrorResponse(r) && r.attempts).toBeUndefined();

    // A 429 that asks for 8 s after 30 s would end inside the kept time: it is not waited for.
    const limited = timed(
      [{ status: 429, body: { code: 'rate_limited', message: 'slow', details: { retryAfter: 8 } } }],
      30_000
    );
    const { sleep, waits } = fakeSleep();
    const held = await portalJson(save, { ...testDeps(), ...limited, sleep });
    expect(isErrorResponse(held) && held.code).toBe('rate_limited');
    expect(waits).toEqual([]);

    // With less of the call left than the kept time and one attempt need, the request is not sent.
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: {} }]);
    const tight = { ...testDeps(), fetchImpl, now: () => 1_000_000, deadline: 1_014_000 };
    const unsent = await portalJson(save, tight);
    expect(calls).toHaveLength(0);
    expect(unsent).toMatchObject({ code: 'timeout', sent: false });
  });

  it('does not wait for a pacing slot that comes too late for the call, and takes none', async () => {
    const clock = { t: 1_000_000 };
    const now = (): number => clock.t;
    // One read every 10 s: the first request takes the slot, the next one would wait 10 s.
    const limiter = new RateLimiter({ read: 1, write: 1 }, 10_000, now);
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { n: 1 } },
      { status: 200, body: { n: 2 } },
    ]);
    const { sleep, waits } = fakeSleep();
    // The call ends in 12 s: after a 10 s wait, 2 s would be left, less than an attempt needs.
    const deps = { ...testDeps(), limiter, fetchImpl, sleep, now, deadline: clock.t + 12_000 };
    expect(await portalJson({ method: 'GET', path: '/styles' }, deps)).toEqual({ n: 1 });

    const paced = await portalJson({ method: 'GET', path: '/styles' }, deps);
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(paced).toMatchObject({ code: 'rate_limited', status_code: 429, retry_after_seconds: 10 });
    // No slot was booked for the request that was not sent.
    expect(limiter.used('read')).toBe(1);

    // A call with time for the wait takes the slot and is sent.
    const roomy = { ...deps, deadline: clock.t + 40_000 };
    expect(await portalJson({ method: 'GET', path: '/styles' }, roomy)).toEqual({ n: 2 });
    expect(waits).toEqual([10_000]);

    // With no time left at all, the request is not sent and no slot is asked for.
    const late = await portalJson({ method: 'GET', path: '/styles' }, { ...deps, deadline: clock.t + 4_000 });
    expect(late).toMatchObject({ code: 'timeout', sent: false });
    expect(limiter.used('read')).toBe(2);
  });

  it('gives the last attempt of a call only the time that is left', async () => {
    // The deadline is 8 s away: more than the least an attempt needs, less than its usual 30 s.
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: { styles: [] } }]);
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      const deps = { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep, now: () => 1_000_000, deadline: 1_008_000 };
      expect(await portalJson({ method: 'GET', path: '/styles' }, deps)).toEqual({ styles: [] });
      expect(calls).toHaveLength(1);
      const delays = timers.mock.calls.map(([, ms]) => ms);
      // The attempt's own timer was set to the 8 s that were left, not to the usual timeout.
      expect(delays).toContain(8_000);
      expect(delays).not.toContain(30_000);
    } finally {
      timers.mockRestore();
    }
  });
});

describe('a tool call that was cancelled', () => {
  /** A fetch that answers only when its request is given up: it then fails as fetch does. */
  const untilGivenUp = (started: () => void): typeof fetch =>
    ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }))
        );
        started();
      })) as typeof fetch;

  it('sends nothing more: the request is not sent, and says that it changed nothing', async () => {
    const call = new AbortController();
    call.abort();
    for (const method of ['GET', 'POST', 'PUT'] as const) {
      const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: { ok: true } }]);
      const res = await portalJson(
        { method, path: '/styles', ...(method === 'GET' ? {} : { body: {} }) },
        { ...testDeps(), fetchImpl, signal: call.signal }
      );
      expect(calls, method).toHaveLength(0);
      expect(res, method).toEqual({
        error: 'The tool call was cancelled, so the request was not sent. It changed nothing.',
        status_code: 499,
        code: 'cancelled',
        sent: false,
      });
      // Nothing to look up or read back afterwards.
      expect(isErrorResponse(res) && isAmbiguousOutcome(res)).toBe(false);
    }
  });

  it('gives up a read that is in flight, and does not send it again', async () => {
    const call = new AbortController();
    let sent = 0;
    const { sleep, waits } = fakeSleep();
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      {
        ...testDeps(),
        sleep,
        signal: call.signal,
        fetchImpl: untilGivenUp(() => {
          sent += 1;
          call.abort();
        }),
      }
    );
    expect(sent).toBe(1);
    expect(waits).toEqual([]);
    expect(res).toEqual({
      error: 'The tool call was cancelled while it read from the portal.',
      status_code: 499,
      code: 'cancelled',
    });
  });

  it('lets a write that was sent finish: cut off, its outcome could not be known', async () => {
    const call = new AbortController();
    let givenUp: boolean | undefined;
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      // The client goes while the portal works on the save.
      call.abort();
      givenUp = init?.signal?.aborted;
      return Response.json({ id: 'x', version: 'v2', updated: 1 });
    }) as typeof fetch;
    const res = await portalJson(
      { method: 'PUT', path: '/styles/x', body: { baseVersion: 'v1', data: {} } },
      { ...testDeps(), fetchImpl, signal: call.signal }
    );
    expect(givenUp).toBe(false);
    expect(res).toEqual({ id: 'x', version: 'v2', updated: 1 });
  });

  it('starts no retry and no second attempt after a wait during which the call was cancelled', async () => {
    const ask = async (first: Parameters<typeof scriptedFetch>[0][number]) => {
      const call = new AbortController();
      const { fetchImpl, calls } = scriptedFetch([first, { status: 200, body: { styles: [] } }]);
      const waits: number[] = [];
      const res = await portalJson(
        { method: 'GET', path: '/styles' },
        {
          ...testDeps(),
          fetchImpl,
          signal: call.signal,
          // The call is cancelled while the request waits to be sent again.
          sleep: async (ms) => {
            waits.push(ms);
            call.abort();
          },
        }
      );
      return { res, calls, waits };
    };

    // No answer, a failing server, and a rate limit that names a short wait: each is what it was, sent once.
    const lost = await ask({ status: 0, throws: new TypeError('fetch failed') });
    expect(lost.calls).toHaveLength(1);
    expect(lost.waits).toEqual([750]);
    expect(lost.res).toMatchObject({ code: 'network' });
    expect(isErrorResponse(lost.res) && lost.res.attempts).toBeUndefined();

    const failing = await ask({ status: 502, text: '<html>Bad gateway</html>' });
    expect(failing.calls).toHaveLength(1);
    expect(failing.res).toMatchObject({ code: 'non_json', status_code: 502 });

    const limited = await ask({
      status: 429,
      body: { code: 'rate_limited', message: 'slow down', details: { retryAfter: 2 } },
    });
    expect(limited.calls).toHaveLength(1);
    expect(limited.waits).toEqual([2000]);
    expect(limited.res).toMatchObject({ code: 'rate_limited', retry_after_seconds: 2 });
  });

  it('answers as usual while the call is not cancelled', async () => {
    const call = new AbortController();
    const { fetchImpl } = scriptedFetch([
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: { styles: [] } },
    ]);
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep, signal: call.signal }
    );
    expect(res).toEqual({ styles: [] });
  });
});

describe('a tool call cancelled while a request waits or its answer arrives', () => {
  it('sends nothing after a pacing wait during which the call was cancelled', async () => {
    const call = new AbortController();
    const { fetchImpl, calls } = scriptedFetch([{ status: 201, body: { id: 'x' } }]);
    const res = await portalJson(
      { method: 'POST', path: '/styles', body: {} },
      {
        ...testDeps(),
        fetchImpl,
        signal: call.signal,
        // Writes are paced, and the call is cancelled while this one waits for its turn.
        limiter: pacedWrites(1_000),
        sleep: async () => call.abort(),
      }
    );
    expect(calls).toHaveLength(0);
    expect(res).toMatchObject({ code: 'cancelled', sent: false });
  });

  it('does not send again when the call is cancelled while the retry waits for its slot', async () => {
    const call = new AbortController();
    const { fetchImpl, calls } = scriptedFetch([
      { status: 502, text: '<html>Bad gateway</html>' },
      { status: 200, body: { styles: [] } },
    ]);
    const limiter = new RateLimiter({ read: 100, write: 100 });
    limiter.tryAcquire = async () => {
      call.abort();
      return true;
    };
    const res = await portalJson(
      { method: 'PUT', path: '/styles/x', body: { baseVersion: 'v1', data: {} } },
      { ...testDeps(), fetchImpl, limiter, sleep: fakeSleep().sleep, signal: call.signal }
    );
    // The save was sent once: its failure stands, and no second attempt went out.
    expect(calls).toHaveLength(1);
    expect(res).toMatchObject({ code: 'non_json', status_code: 502 });
    expect(isErrorResponse(res) && res.attempts).toBeUndefined();
  });

  it('gives up a read whose answer has started, as cancelled and not as a timeout to try again', async () => {
    const call = new AbortController();
    const { sleep, waits } = fakeSleep();
    let sent = 0;
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      sent += 1;
      // The head of the answer arrives; its body never ends, and breaks off when the read is given up.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"styles":['));
          init?.signal?.addEventListener('abort', () =>
            controller.error(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }))
          );
          setTimeout(() => call.abort(), 5);
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep, signal: call.signal }
    );
    expect(sent).toBe(1);
    expect(waits).toEqual([]);
    expect(res).toEqual({
      error: 'The tool call was cancelled while it read from the portal.',
      status_code: 499,
      code: 'cancelled',
    });
  });

  it('reads a Retry-After of more digits than a wait can have as naming none', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 429, text: '<html>429</html>', headers: { 'retry-after': '9'.repeat(400) } },
    ]);
    const res = await portalJson(
      { method: 'GET', path: '/styles' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(res).toMatchObject({ code: 'rate_limited', retry_after_seconds: 60 });
    expect(isErrorResponse(res) && res.error).toContain('Wait 60 seconds before calling again.');
  });
});
