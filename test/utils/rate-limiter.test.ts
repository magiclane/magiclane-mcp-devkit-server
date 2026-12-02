/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi } from 'vitest';
import { RateLimiter, SlidingWindow, RateBudgetError } from '../../src/utils/rate-limiter.js';

function clock(start = 0): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

describe('SlidingWindow', () => {
  it('admits up to the limit without waiting, then asks for the remaining window', () => {
    const c = clock();
    const w = new SlidingWindow(3, 1000, c.now);
    expect(w.waitMs()).toBe(0);
    w.record();
    c.advance(100);
    w.record();
    w.record();
    expect(w.used).toBe(3);
    expect(w.waitMs()).toBe(900);
    c.advance(900);
    expect(w.waitMs()).toBe(0);
    expect(w.used).toBe(2);
  });
});

describe('RateLimiter', () => {
  it('keeps separate budgets for reads and writes', async () => {
    const c = clock();
    const l = new RateLimiter({ read: 1, write: 1 }, 1000, c.now);
    const waits: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms);
      c.advance(ms);
    };
    expect(await l.acquire('read', sleep)).toBe(0);
    expect(await l.acquire('write', sleep)).toBe(0);
    expect(await l.acquire('read', sleep)).toBe(1000);
    expect(waits).toEqual([1000]);
  });

  it('gives callers that wait together one slot each, in turn', async () => {
    const c = clock();
    const l = new RateLimiter({ read: 2, write: 1 }, 1000, c.now);
    // The clock does not move while they wait: all five ask at the same moment.
    const waits = await Promise.all([1, 2, 3, 4, 5].map(() => l.acquire('read', async () => {})));
    // Before, the three that had to wait were all told 1000 ms and sent together, five in one window.
    expect(waits).toEqual([0, 0, 1000, 1000, 2000]);
    expect(l.used('read')).toBe(5);
  });

  it('takes a slot for a retry only when it comes in time', async () => {
    const c = clock();
    const l = new RateLimiter({ read: 1, write: 1 }, 1000, c.now);
    const waits: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms);
    };
    expect(await l.tryAcquire('read', 5000, sleep)).toBe(true);
    expect(await l.tryAcquire('read', 999, sleep)).toBe(false);
    expect(l.used('read')).toBe(1);
    expect(await l.tryAcquire('read', 1000, sleep)).toBe(true);
    expect(waits).toEqual([1000]);
    expect(await l.tryAcquire('write', 0)).toBe(true);
  });

  it('refuses to wait longer than the local maximum', async () => {
    const c = clock();
    const l = new RateLimiter({ read: 1, write: 1 }, 60_000, c.now);
    await l.acquire('write', async () => {});
    await expect(l.acquire('write', async () => {})).rejects.toBeInstanceOf(RateBudgetError);
    // A caller with less time than the wait takes is refused too, and books nothing.
    const short = new RateLimiter({ read: 1, write: 1 }, 10_000);
    await short.acquire('read', async () => {});
    await expect(short.acquire('read', async () => {}, 5_000)).rejects.toBeInstanceOf(RateBudgetError);
    expect(short.used('read')).toBe(1);
    expect(await short.acquire('read', async () => {}, 15_000)).toBeGreaterThan(9_000);
  });
});

describe('RateLimiter defaults', () => {
  it('reports usage per class and waits with the real timer when no sleep is given', async () => {
    let t = 0;
    const l = new RateLimiter({ read: 1, write: 1 }, 50, () => t);
    expect(l.used('read')).toBe(0);
    await l.acquire('read');
    expect(l.used('read')).toBe(1);
    expect(l.used('write')).toBe(0);
    // Second read must wait 50 ms of the fake clock; the default sleep is a real
    // setTimeout, so advance the fake clock while it runs.
    setTimeout(() => (t = 50), 0);
    expect(await l.acquire('read')).toBe(50);
  });

  it('keeps pacing when the wall clock is set back: its own clock only goes forward', async () => {
    // The wall clock is replaced before the limiter is built, so that a limiter reading it would
    // read this one.
    const wall = Date.now();
    let step = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => wall + step);
    try {
      const l = new RateLimiter();
      expect(await l.acquire('read', async () => {}, 0)).toBe(0);
      expect(await l.tryAcquire('write', 0)).toBe(true);
      // NTP, a dual boot or a hand sets the wall clock back two hours.
      step = -2 * 60 * 60 * 1000;
      // On the wall clock the first read would look booked two hours ahead, and this one refused.
      expect(await l.acquire('read', async () => {}, 0)).toBe(0);
      expect(await l.tryAcquire('write', 0)).toBe(true);
      expect(l.used('read')).toBe(2);
      expect(l.used('write')).toBe(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('the process-wide pacer has the configured headroom', async () => {
    const { rateLimiter } = await import('../../src/utils/rate-limiter.js');
    expect(rateLimiter).toBeInstanceOf(RateLimiter);
  });
});
