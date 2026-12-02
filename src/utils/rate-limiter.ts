/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { RATE_LIMITS } from '../config/constants.js';

/** A request class the portal limits separately. */
export type RateClass = 'read' | 'write';

/**
 * The pacer's clock: milliseconds on a clock that only goes forward. The wall clock can be set
 * back (by NTP, by hand, or after a dual boot), and a send time recorded before that would then
 * look like a slot booked in the future, refusing every request for as long as the step. Only
 * differences between two readings are used, so where this clock starts does not matter.
 *
 * In tests: vitest's fake timers fake `performance` too, and start it again at 0, so send times
 * booked before `vi.useFakeTimers()` would look booked in the future. A test that fakes timers
 * builds its own limiter (`testDeps`), or leaves `performance` out of `toFake`.
 */
function monotonicNow(): number {
  return performance.now();
}

/**
 * Sliding-window pacer for one request class.
 *
 * Keeps the send times of the requests in the last window and, when the local budget is
 * spent, gives the next request the time the oldest one falls out of the window. The portal
 * sends no remaining-count header, so this is the only way to stay under its per-account
 * limit before it answers 429.
 *
 * A time is booked when it is handed out, before the caller waits for it: callers that wait
 * together get one slot each, in turn, instead of all waking at the same moment.
 *
 * Times come from a clock that only goes forward (`performance.now`), not the wall clock; tests
 * pass their own `now`.
 */
export class SlidingWindow {
  /** Send times, ascending: requests sent, and slots booked by callers still waiting for them. */
  private readonly sent: number[] = [];

  constructor(
    private readonly limit: number,
    private readonly windowMs: number = RATE_LIMITS.WINDOW_MS,
    private readonly now: () => number = monotonicNow
  ) {}

  /** Drops timestamps older than the window. */
  private prune(t: number): void {
    while (this.sent.length > 0 && t - this.sent[0] >= this.windowMs) {
      this.sent.shift();
    }
  }

  /**
   * The earliest time the next request may go: not before a slot already booked, and not while
   * `limit` requests fall in the window before it.
   */
  private nextSlot(t: number): number {
    this.prune(t);
    const n = this.sent.length;
    let slot = n > 0 ? Math.max(t, this.sent[n - 1]) : t;
    if (n >= this.limit) slot = Math.max(slot, this.sent[n - this.limit] + this.windowMs);
    return slot;
  }

  /** Milliseconds to wait before the next request fits in the window (0 when it fits now). */
  waitMs(): number {
    const t = this.now();
    return this.nextSlot(t) - t;
  }

  /**
   * Books the next slot, unless the caller would have to wait longer than `maxWaitMs` for it.
   *
   * @returns The milliseconds to wait for the booked slot, or undefined when nothing was booked
   */
  reserve(maxWaitMs = Number.POSITIVE_INFINITY): number | undefined {
    const t = this.now();
    const slot = this.nextSlot(t);
    if (slot - t > maxWaitMs) return undefined;
    this.sent.push(slot);
    return slot - t;
  }

  /** Records that a request was sent now (books the next slot, however far off). */
  record(): void {
    this.reserve();
  }

  /** Requests recorded in the current window. */
  get used(): number {
    this.prune(this.now());
    return this.sent.length;
  }
}

/**
 * Process-wide pacer with one window per request class. Its clock, `now` (by default one that
 * only goes forward), serves both windows.
 */
export class RateLimiter {
  private readonly windows: Record<RateClass, SlidingWindow>;

  constructor(
    limits: { read: number; write: number } = {
      read: RATE_LIMITS.READS_PER_WINDOW,
      write: RATE_LIMITS.WRITES_PER_WINDOW,
    },
    windowMs: number = RATE_LIMITS.WINDOW_MS,
    now: () => number = monotonicNow
  ) {
    this.windows = {
      read: new SlidingWindow(limits.read, windowMs, now),
      write: new SlidingWindow(limits.write, windowMs, now),
    };
  }

  /**
   * Waits until a request of the given class fits in the local budget, then records it.
   *
   * @param kind - The request class
   * @param sleep - How to wait
   * @param maxWaitMs - The longest wait the caller has time for, when that is less than
   *   RATE_LIMITS.MAX_LOCAL_WAIT_MS
   * @returns The milliseconds waited (0 when nothing had to wait)
   * @throws {RateBudgetError} When the required wait exceeds `maxWaitMs` or RATE_LIMITS.MAX_LOCAL_WAIT_MS;
   *   no slot is booked then
   */
  async acquire(
    kind: RateClass,
    sleep: (ms: number) => Promise<void> = defaultSleep,
    maxWaitMs = Number.POSITIVE_INFINITY
  ): Promise<number> {
    const wait = this.windows[kind].reserve(Math.min(maxWaitMs, RATE_LIMITS.MAX_LOCAL_WAIT_MS));
    if (wait === undefined) throw new RateBudgetError(kind, this.windows[kind].waitMs());
    if (wait > 0) await sleep(wait);
    return wait;
  }

  /**
   * {@link acquire} for a retry: waits for a slot only when it comes within `maxWaitMs`.
   *
   * @returns Whether a slot was taken (false: nothing was booked, and the retry should not go)
   */
  async tryAcquire(
    kind: RateClass,
    maxWaitMs: number,
    sleep: (ms: number) => Promise<void> = defaultSleep
  ): Promise<boolean> {
    const wait = this.windows[kind].reserve(Math.min(maxWaitMs, RATE_LIMITS.MAX_LOCAL_WAIT_MS));
    if (wait === undefined) return false;
    if (wait > 0) await sleep(wait);
    return true;
  }

  /** Requests of the class recorded in the current window. */
  used(kind: RateClass): number {
    return this.windows[kind].used;
  }
}

/** Thrown when the local pacer would have to wait longer than a tool call should. */
export class RateBudgetError extends Error {
  constructor(
    readonly kind: RateClass,
    readonly waitMs: number
  ) {
    super(`Local ${kind} budget exhausted; next slot in ${Math.ceil(waitMs / 1000)} s`);
    this.name = 'RateBudgetError';
  }
}

/** Waits `ms` milliseconds. */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The one pacer shared by every portal request of this process. */
export const rateLimiter = new RateLimiter();
