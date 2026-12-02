/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * A scripted `fetch` replacement for unit tests: each call consumes the next
 * scripted response in order and records what was sent.
 */
export interface Scripted {
  status: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
  /** Throw this instead of answering (network error, AbortError, ...). */
  throws?: Error;
}

export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

export function scriptedFetch(script: Scripted[]): { fetchImpl: typeof fetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const next = script.shift();
    if (!next) throw new Error('scriptedFetch: no response scripted for this call');
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    calls.push({
      method: init?.method ?? 'GET',
      url: String(input),
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    if (next.throws) throw next.throws;
    const isJson = next.body !== undefined;
    const text = isJson ? JSON.stringify(next.body) : (next.text ?? '');
    return new Response(text, {
      status: next.status,
      headers: { 'content-type': isJson ? 'application/json; charset=utf-8' : 'text/html', ...(next.headers ?? {}) },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** A sleep that records waits and never actually waits. */
export function fakeSleep(): { sleep: (ms: number) => Promise<void>; waits: number[] } {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number): Promise<void> => {
      waits.push(ms);
    },
  };
}

import { RateLimiter } from '../../src/utils/rate-limiter.js';

/**
 * One answer of {@link timedFetch}: JSON after `ms` milliseconds of the fake clock, or `'hang'`,
 * an answer that never comes, so the request ends only when its own timeout aborts it.
 */
export type TimedAnswer = { ms: number; status: number; body: unknown } | 'hang';

/**
 * A fetch that answers on vitest's fake timers, one answer per call, for tests of how a tool
 * call spends its time: what a request's timeout is shows in when a hanging one ends.
 */
export function timedFetch(answers: TimedAnswer[]): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) => {
    calls.push(init?.method ?? 'GET');
    const next = answers.shift();
    if (next === undefined) throw new Error('timedFetch: no answer left');
    if (next === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
        );
      });
    }
    return new Promise<Response>((resolve) =>
      setTimeout(
        () =>
          resolve(
            new Response(JSON.stringify(next.body), {
              status: next.status,
              headers: { 'content-type': 'application/json; charset=utf-8' },
            })
          ),
        next.ms
      )
    );
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** A pacer that makes every write wait `writeWaitMs` and lets reads through, on the given sleep. */
export function pacedWrites(writeWaitMs: number): RateLimiter {
  const pacer = new RateLimiter({ read: 100_000, write: 100_000 });
  const acquire = pacer.acquire.bind(pacer);
  pacer.acquire = async (kind, sleep, maxWaitMs) => {
    if (kind !== 'write') return acquire(kind, sleep, maxWaitMs);
    await (sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(writeWaitMs);
    return writeWaitMs;
  };
  return pacer;
}

/** Base deps for service tests: fake host, well-formed key, a pacer that never waits. */
export function testDeps(): { baseUrl: string; secretKey: string; limiter: RateLimiter } {
  return {
    baseUrl: 'https://fake.test/apib/external/v1',
    secretKey: 'mlsk_' + 'a'.repeat(43),
    limiter: new RateLimiter({ read: 100_000, write: 100_000 }),
  };
}
