/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

// cspell:ignore SECONDLINE TOPSECRET
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  describeOfflineFailure,
  offlineAuthorization,
  offlineFetch,
  offlineFetchError,
  offlineJson,
  offlineUrl,
} from '../../src/utils/offline-requests.js';
import { isErrorResponse } from '../../src/types/index.js';
import { fakeSleep, scriptedFetch } from '../fixtures/fake-fetch.js';

const DEPS = { baseUrl: 'https://fake.test/api/v1/', apiKey: 'key', apiSecret: 'sec' };

describe('offline maps credentials', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('sends the API token and its secret in one Authorization header', () => {
    expect(offlineAuthorization(DEPS)).toBe('Bearer key, Secret sec');
  });

  it('reads both from the environment and names the one that is missing', () => {
    process.env.MAGICLANE_OFFLINE_MAPS_API_KEY = 'env-key';
    process.env.MAGICLANE_OFFLINE_MAPS_SECRET = 'env-secret';
    expect(offlineAuthorization()).toBe('Bearer env-key, Secret env-secret');
    delete process.env.MAGICLANE_OFFLINE_MAPS_SECRET;
    const noSecret = offlineAuthorization();
    expect(isErrorResponse(noSecret) && noSecret).toMatchObject({ code: 'config' });
    expect(isErrorResponse(noSecret) && noSecret.error).toMatch(/^MAGICLANE_OFFLINE_MAPS_SECRET is not set/);
    delete process.env.MAGICLANE_OFFLINE_MAPS_API_KEY;
    const noKey = offlineAuthorization();
    expect(isErrorResponse(noKey) && noKey.error).toMatch(/^MAGICLANE_OFFLINE_MAPS_API_KEY is not set/);
  });

  it('never sends the portal secret key', () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_portal-access-key';
    process.env.MAGICLANE_OFFLINE_MAPS_API_KEY = 'env-key';
    delete process.env.MAGICLANE_OFFLINE_MAPS_SECRET;
    expect(isErrorResponse(offlineAuthorization())).toBe(true);
    process.env.MAGICLANE_OFFLINE_MAPS_SECRET = 'env-secret';
    expect(offlineAuthorization()).not.toContain('mlsk_');
  });

  it('never puts the keys in the URL', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: {} }]);
    await offlineJson('/offline_maps/versions', { capability: 'latest', map_type: undefined }, { ...DEPS, fetchImpl });
    expect(calls[0].url).toBe('https://fake.test/api/v1/offline_maps/versions?capability=latest');
    expect(calls[0].headers.Authorization).toBe('Bearer key, Secret sec');
  });

  it('builds URLs on the production host by default', () => {
    expect(offlineUrl('/offline_maps/versions', {}).href).toBe(
      'https://api.magiclane.net/api/v1/offline_maps/versions'
    );
  });

  it('does not call the network without an API key', async () => {
    const { fetchImpl, calls } = scriptedFetch([]);
    const r = await offlineFetch('/x', {}, {}, { fetchImpl, apiKey: '', apiSecret: 's' });
    expect(calls).toHaveLength(0);
    expect(isErrorResponse(r) && r.code).toBe('config');
  });
});

describe('describeOfflineFailure', () => {
  it.each([
    [400, 'invalid_parameter', /refused the request/],
    [401, 'config', /did not find the token/],
    [403, 'key_invalid', /rejected the credentials/],
    [404, 'not_found', /Not found/],
    [503, 'internal_error', /failed \(HTTP 503\)/],
    [418, 'non_json', /failed \(HTTP 418\)/],
  ])('%i → %s', (status, code, message) => {
    const e = describeOfflineFailure(status, 'File Not Found !');
    expect(e).toMatchObject({ status_code: status, code });
    expect(e.error).toMatch(message);
  });

  it('quotes the body, but not for a 403, and nothing when there is none', () => {
    expect(describeOfflineFailure(400, 'Bad Request. Wrong/Missing download filename').error).toContain(
      'The API said: "Bad Request. Wrong/Missing download filename".'
    );
    expect(describeOfflineFailure(403, 'x').error).not.toContain('The API said');
    expect(describeOfflineFailure(404, '  ').error).not.toContain('The API said');
    expect(describeOfflineFailure(404, '<!DOCTYPE HTML><title>404</title>').error).not.toContain('The API said');
  });

  it('carries Retry-After on a 429', () => {
    expect(describeOfflineFailure(429, '', new Headers({ 'retry-after': '12' }))).toMatchObject({
      code: 'rate_limited',
      retry_after_seconds: 12,
    });
    expect(describeOfflineFailure(429, '')).not.toHaveProperty('retry_after_seconds');
  });
});

describe('offlineFetchError', () => {
  it('tells a timeout from a connection failure', () => {
    expect(offlineFetchError(Object.assign(new Error('x'), { name: 'AbortError' }), 'r').code).toBe('timeout');
    expect(offlineFetchError(Object.assign(new Error('x'), { name: 'TimeoutError' }), 'r').code).toBe('timeout');
    expect(offlineFetchError(new Error('ECONNRESET'), 'r')).toMatchObject({ code: 'network', status_code: 503 });
  });

  it('names the kind of failure and never carries its message', () => {
    const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    expect(offlineFetchError(new TypeError('fetch failed', { cause: reset }), 'r').error).toBe(
      'The Offline Maps API could not be reached (TypeError, ECONNRESET).'
    );
    expect(offlineFetchError('socket hang up', 'r').error).toBe(
      'The Offline Maps API could not be reached (a thrown value).'
    );
  });

  it('never puts a token or secret that the HTTP client refuses into the answer or the log', async () => {
    // A token pasted over two lines: the real fetch refuses the header before it connects
    // anywhere, with a message that quotes the whole header value.
    const saved = process.env.VERBOSE;
    process.env.VERBOSE = 'true';
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await offlineFetch(
        '/offline_maps/versions',
        {},
        {},
        { baseUrl: 'https://fake.test/api/v1', apiKey: 'TOKEN\nSECONDLINE', apiSecret: 'TOPSECRET', fetchImpl: fetch }
      );
      if (!isErrorResponse(res)) throw new Error('The request with a broken token succeeded');
      expect(res.error).toBe('The Offline Maps API could not be reached (TypeError).');
      const lines = logged.mock.calls.map((c) => String(c[0])).join('\n');
      expect(lines).toMatch(/\[DEBUG\]: Offline Maps API request failed \[devkit-[0-9a-f]+\]: .*Bearer \*\*\*/);
      expect(JSON.stringify(res) + lines).not.toMatch(/TOKEN|SECONDLINE|TOPSECRET/);
    } finally {
      logged.mockRestore();
      if (saved === undefined) delete process.env.VERBOSE;
      else process.env.VERBOSE = saved;
    }
  });
});

describe('offlineFetch', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the global fetch and sends no extra headers unless given', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, text: 'ok' }]);
    vi.stubGlobal('fetch', fetchImpl);
    const res = await offlineFetch('/x', {}, {}, { apiKey: 'k', apiSecret: 's' });
    expect(!isErrorResponse(res) && res.status).toBe(200);
    expect(Object.keys(calls[0].headers).sort()).toEqual(['Authorization', 'User-Agent', 'X-Request-Id']);
  });
});

describe('offlineJson', () => {
  it('returns the parsed body', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, body: { capability: 15 } }]);
    expect(await offlineJson('/v', {}, { ...DEPS, fetchImpl })).toEqual({ capability: 15 });
  });

  it('retries once after a network failure or a 5xx, not after a 4xx', async () => {
    const { sleep, waits } = fakeSleep();
    const first = scriptedFetch([
      { status: 0, throws: new Error('fetch failed') },
      { status: 200, body: { ok: 1 } },
    ]);
    expect(await offlineJson('/v', {}, { ...DEPS, sleep, fetchImpl: first.fetchImpl })).toEqual({ ok: 1 });
    expect(waits).toEqual([750]);

    const twice = scriptedFetch([
      { status: 502, text: 'bad gateway' },
      { status: 502, text: 'bad gateway' },
    ]);
    const failed = await offlineJson('/v', {}, { ...DEPS, sleep, fetchImpl: twice.fetchImpl });
    expect(isErrorResponse(failed) && failed.code).toBe('internal_error');
    expect(twice.calls).toHaveLength(2);

    const bad = scriptedFetch([{ status: 400, text: 'nope' }]);
    const refused = await offlineJson('/v', {}, { ...DEPS, sleep, fetchImpl: bad.fetchImpl });
    expect(isErrorResponse(refused) && refused.code).toBe('invalid_parameter');
    expect(bad.calls).toHaveLength(1);
  });

  it('waits for real between the two attempts when no sleep is given', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 500 }, { status: 200, body: { ok: 1 } }]);
    const started = Date.now();
    expect(await offlineJson('/v', {}, { ...DEPS, fetchImpl })).toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
  });

  it('reports a body that is not JSON', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, text: '<html>' }]);
    const r = await offlineJson('/v', {}, { ...DEPS, fetchImpl });
    expect(isErrorResponse(r) && r.code).toBe('non_json');
  });

  it('reports a body that fails while being read', async () => {
    const { sleep } = fakeSleep();
    const broken = (async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      },
    })) as unknown as typeof fetch;
    const r = await offlineJson('/v', {}, { ...DEPS, sleep, fetchImpl: broken });
    expect(isErrorResponse(r) && r.code).toBe('timeout');
  });

  it('quotes the X-Request-Id it sent when the body fails, not a placeholder', async () => {
    const { sleep } = fakeSleep();
    const sent: string[] = [];
    const broken = (async (_url: unknown, init?: RequestInit) => {
      sent.push((init?.headers as Record<string, string>)['X-Request-Id']);
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => {
          throw new TypeError('terminated');
        },
      };
    }) as unknown as typeof fetch;
    const r = await offlineJson('/v', {}, { ...DEPS, sleep, fetchImpl: broken });
    expect(sent).toHaveLength(2);
    expect(sent[0]).not.toBe(sent[1]);
    expect(isErrorResponse(r) && r.request_id).toBe(sent[1]);
  });

  it('times out with HTTP_TIMEOUT_SECONDS', async () => {
    const saved = process.env.HTTP_TIMEOUT_SECONDS;
    process.env.HTTP_TIMEOUT_SECONDS = '0.01';
    const { sleep } = fakeSleep();
    const hanging = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        );
      })) as unknown as typeof fetch;
    try {
      const r = await offlineJson('/v', {}, { ...DEPS, sleep, fetchImpl: hanging });
      expect(isErrorResponse(r) && r.code).toBe('timeout');
    } finally {
      if (saved === undefined) delete process.env.HTTP_TIMEOUT_SECONDS;
      else process.env.HTTP_TIMEOUT_SECONDS = saved;
    }
  });
});

describe('offlineJson and the time one request may take in all', () => {
  it('does not start a retry that the budget cannot hold', async () => {
    const clock = { t: 0 };
    const { fetchImpl, calls } = scriptedFetch([{ status: 502, text: 'bad gateway' }]);
    const slow = ((...args: Parameters<typeof fetch>) => {
      clock.t += 48_000;
      return fetchImpl(...args);
    }) as typeof fetch;
    const { sleep, waits } = fakeSleep();
    const r = await offlineJson('/v', {}, { ...DEPS, sleep, fetchImpl: slow, now: () => clock.t });
    expect(isErrorResponse(r) && r.code).toBe('internal_error');
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });
});

describe('offlineJson in a tool call that was cancelled', () => {
  it('asks nothing when the call is cancelled already', async () => {
    const call = new AbortController();
    call.abort();
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: { capability: 15 } }]);
    const res = await offlineJson('/v', {}, { ...DEPS, fetchImpl, signal: call.signal });
    expect(calls).toHaveLength(0);
    expect(res).toEqual({
      error: 'The tool call was cancelled; the Offline Maps API was not asked again.',
      status_code: 499,
      code: 'cancelled',
    });
  });

  it('gives up the read in flight and does not ask again', async () => {
    const call = new AbortController();
    let sent = 0;
    const fetchImpl = ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }))
        );
        sent += 1;
        call.abort();
      })) as typeof fetch;
    const res = await offlineJson('/v', {}, { ...DEPS, fetchImpl, sleep: fakeSleep().sleep, signal: call.signal });
    expect(sent).toBe(1);
    expect(isErrorResponse(res) && res.code).toBe('cancelled');
  });

  it('answers as usual while the call is not cancelled', async () => {
    const call = new AbortController();
    const { fetchImpl } = scriptedFetch([{ status: 200, body: { capability: 15 } }]);
    expect(await offlineJson('/v', {}, { ...DEPS, fetchImpl, signal: call.signal })).toEqual({ capability: 15 });
  });
});
