/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { callSignal, withCallSignal } from '../../src/utils/call-signal.js';
import { portalJson } from '../../src/utils/requests.js';
import { isErrorResponse } from '../../src/types/index.js';
import { fakeSleep, scriptedFetch, testDeps } from '../fixtures/fake-fetch.js';

describe('the signal of the tool call that is running', () => {
  it('is known to everything the call does, also after a wait, and to nothing outside it', async () => {
    expect(callSignal()).toBeUndefined();
    const { signal } = new AbortController();
    const seen = await withCallSignal(signal, async () => {
      const first = callSignal();
      await new Promise((resolve) => setTimeout(resolve, 1));
      return [first, callSignal()];
    });
    expect(seen).toEqual([signal, signal]);
    expect(callSignal()).toBeUndefined();
  });

  it('runs a call that has no signal as it is', () => {
    expect(withCallSignal(undefined, () => callSignal())).toBeUndefined();
    expect(withCallSignal(undefined, () => 7)).toBe(7);
  });

  it('keeps two calls that run at the same time apart', async () => {
    const a = new AbortController();
    const b = new AbortController();
    const later = (signal: AbortSignal, ms: number): Promise<AbortSignal | undefined> =>
      withCallSignal(signal, async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return callSignal();
      });
    expect(await Promise.all([later(a.signal, 5), later(b.signal, 1)])).toEqual([a.signal, b.signal]);
  });

  it('reaches a portal request made inside the call, with nothing handed down', async () => {
    const cancelled = new AbortController();
    cancelled.abort();
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: { styles: [] } }]);
    const deps = { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep };
    const res = await withCallSignal(cancelled.signal, () => portalJson({ method: 'GET', path: '/styles' }, deps));
    expect(isErrorResponse(res) && res.code).toBe('cancelled');
    expect(calls).toHaveLength(0);
    // The same request outside the call is sent.
    expect(await portalJson({ method: 'GET', path: '/styles' }, deps)).toEqual({ styles: [] });
  });
});
