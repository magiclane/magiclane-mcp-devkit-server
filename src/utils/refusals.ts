/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { isIPv6 } from 'node:net';
import { logger } from './logger.js';

/**
 * How the HTTP server keeps callers without the key from costing anything: a limit on the
 * requests each address may send with a missing or wrong key, and a cap on the warnings
 * such requests write to the log, and a limit on the connections open at once.
 */

/**
 * Counts the requests each address sends with a missing or wrong key, in fixed windows.
 *
 * Only refused requests are counted, and the count is asked only for a request whose key is
 * wrong, so an address over the limit is refused nothing it could have had: a request with
 * the right key passes whatever the count says. Behind a proxy every client may share one
 * address; a caller without the key then exhausts only the budget of callers without the key.
 *
 * An IPv6 address is counted with the rest of its /64 ({@link addressGroup}): one subscriber
 * holds a whole /64, and counted one by one its addresses would never reach the limit.
 *
 * At most `maxAddresses` addresses are tracked. When that many are in their window, the one
 * whose window started first makes room for a new address: counting never stops, however many
 * addresses a caller sends from.
 */
export class FailedKeyLimit {
  /** The windows, in the order they started in: a new window is always added at the end. */
  private readonly windows = new Map<string, { start: number; count: number }>();

  /**
   * @param max - Refused requests an address may send in one window
   * @param windowMs - The window, in milliseconds
   * @param maxAddresses - Most addresses tracked at once
   * @param now - The clock; a parameter so tests need not wait
   */
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxAddresses: number,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * The seconds `address` must wait before it may send another request with a missing or
   * wrong key, or undefined when it may send one now.
   */
  retryAfter(address: string): number | undefined {
    const window = this.windows.get(addressGroup(address));
    if (!window || window.count < this.max) return undefined;
    const left = window.start + this.windowMs - this.now();
    return left > 0 ? Math.ceil(left / 1000) : undefined;
  }

  /** Counts one refused request from `address`. */
  record(address: string): void {
    const group = addressGroup(address);
    const t = this.now();
    const window = this.windows.get(group);
    if (window && t - window.start < this.windowMs) {
      window.count++;
      return;
    }
    // A window that is over is taken out, so that the new one goes to the end.
    this.windows.delete(group);
    if (this.windows.size >= this.maxAddresses) {
      // From the oldest: every window that is over, then as many as it takes to make room.
      for (const [key, w] of this.windows) {
        if (t - w.start < this.windowMs && this.windows.size < this.maxAddresses) break;
        this.windows.delete(key);
      }
    }
    this.windows.set(group, { start: t, count: 1 });
  }

  /** The addresses tracked now (tests). */
  get size(): number {
    return this.windows.size;
  }
}

/**
 * Bounds the connections open at once, per address and in all, without letting a caller who
 * has shown no key keep out one who has.
 *
 * A connection is "proven" once a request with the right key has come over it. When a limit is
 * reached, a new connection takes the place of the oldest one that is not proven: a caller that
 * only holds connections open loses them one by one to whoever connects next, and a client with
 * the key is in at once.
 *
 * An address may have `maxPerAddress` connections that are not proven (an IPv6 address counts
 * with its /64, see {@link addressGroup}); at that limit the place is taken from the same
 * address, so a caller who opens many loses only its own. A proven connection no longer counts
 * against its address, so clients with the key on one address (every local client shares
 * 127.0.0.1) are never kept out by each other's open connections. Every connection counts toward
 * `maxTotal`: there the oldest unproven connection of any address makes room, and only when every
 * connection counted is proven is the new one refused.
 *
 * @template T - The connection: a socket, or anything else in tests
 */
export class ConnectionLimit<T> {
  /** The open connections, oldest first. */
  private readonly open = new Map<T, { group: string; proven: boolean }>();
  /** The connections of each address group that are not proven. */
  private readonly perGroup = new Map<string, number>();

  /**
   * @param maxPerAddress - Connections one address may have open that are not proven; Infinity for no such limit
   * @param maxTotal - Connections open in all
   */
  constructor(
    private readonly maxPerAddress: number,
    private readonly maxTotal: number
  ) {}

  /**
   * Counts a new connection, and says which connection the caller must close for it: none, an
   * older one that showed no key (the new one has its place), or `conn` itself, which is then
   * not counted.
   *
   * @param conn - The new connection
   * @param address - The address it comes from
   */
  admit(conn: T, address: string): T | undefined {
    const group = addressGroup(address);
    // The address holds maxPerAddress unproven connections, so it always has one to give up.
    const closed =
      (this.perGroup.get(group) ?? 0) >= this.maxPerAddress
        ? this.oldestUnproven(group)
        : this.open.size >= this.maxTotal
          ? this.oldestUnproven(undefined)
          : undefined;
    if (closed === undefined && this.open.size >= this.maxTotal) return conn;
    if (closed !== undefined) this.release(closed);
    this.open.set(conn, { group, proven: false });
    this.perGroup.set(group, (this.perGroup.get(group) ?? 0) + 1);
    return closed;
  }

  /**
   * Marks a connection as one a request with the right key came over: it keeps its place, and no
   * longer counts against its address.
   */
  prove(conn: T): void {
    const entry = this.open.get(conn);
    if (!entry || entry.proven) return;
    entry.proven = true;
    this.uncount(entry.group);
  }

  /** Stops counting a connection that has closed. One that is not counted is left alone. */
  release(conn: T): void {
    const entry = this.open.get(conn);
    if (!entry) return;
    this.open.delete(conn);
    if (!entry.proven) this.uncount(entry.group);
  }

  /** One unproven connection fewer for an address group. */
  private uncount(group: string): void {
    const left = (this.perGroup.get(group) as number) - 1;
    if (left > 0) this.perGroup.set(group, left);
    else this.perGroup.delete(group);
  }

  /** The connections counted now (tests). */
  get size(): number {
    return this.open.size;
  }

  /** The oldest connection that showed no key, of one address group or of all. */
  private oldestUnproven(group: string | undefined): T | undefined {
    for (const [conn, entry] of this.open) {
      if (!entry.proven && (group === undefined || entry.group === group)) return conn;
    }
    return undefined;
  }
}

/**
 * What an address is counted under: itself, or for an IPv6 address its /64, the part a network
 * gives to one subscriber, written as its first four groups (`2001:db8:0:1::/64`). An IPv4
 * address written the IPv6 way (`::ffff:203.0.113.7`) is counted as that IPv4 address. Anything
 * that is no address is counted as the text it is.
 *
 * @param address - The address of a connection, as the server reports it
 */
export function addressGroup(address: string): string {
  // A zone (`fe80::1%eth0`) names the interface, not the caller.
  const zoneless = address.replace(/%.*$/, '');
  if (!isIPv6(zoneless)) return address;
  // An IPv4 address at the end stands for the last two groups: written as those two groups.
  const plain = zoneless.replace(
    /(\d+)\.(\d+)\.(\d+)\.(\d+)$/,
    (_, a: string, b: string, c: string, d: string) =>
      `${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`
  );
  // `::` stands for the groups left out: an address has eight, and the first four are the /64.
  const [head, tail] = plain.split('::');
  const first = head === '' ? [] : head.split(':');
  const last = tail === undefined || tail === '' ? [] : tail.split(':');
  const groups = [...first, ...Array<string>(Math.max(8 - first.length - last.length, 0)).fill('0'), ...last].map(
    (group) => parseInt(group, 16)
  );
  // An IPv4 address written the IPv6 way, in any of its spellings, is that IPv4 address: one
  // caller, not part of a /64 shared with every other such address.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`;
}

/**
 * Writes at most `maxLines` warnings of one kind per window, and counts the rest.
 *
 * The first warnings of a window are written whole, so a misconfigured client is easy to
 * see; past that, a flood of them costs one counter. The count is written with the first
 * warning of a later window, as "N more … were not logged, the last at <time>". A count
 * that no later warning follows is not written.
 */
export class LogThrottle {
  private windowStart = Number.NEGATIVE_INFINITY;
  private written = 0;
  private skipped = 0;
  private lastSkipped = 0;

  /**
   * @param what - What the warnings are about, plural, for the count ("refused requests")
   * @param maxLines - Warnings written per window
   * @param windowMs - The window, in milliseconds
   * @param now - The clock; a parameter so tests need not wait
   * @param write - Where a line goes; the log's warnings by default
   */
  constructor(
    private readonly what: string,
    private readonly maxLines: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly write: (line: string) => void = (line) => logger.warn(line)
  ) {}

  /** Writes `line`, unless this window's lines are used up. */
  warn(line: string): void {
    const t = this.now();
    if (t - this.windowStart >= this.windowMs) {
      if (this.skipped > 0) {
        this.write(
          `${this.skipped} more ${this.what} were not logged, the last at ${new Date(this.lastSkipped).toISOString()}`
        );
      }
      this.windowStart = t;
      this.written = 0;
      this.skipped = 0;
    }
    if (this.written < this.maxLines) {
      this.written++;
      this.write(line);
      return;
    }
    this.skipped++;
    this.lastSkipped = t;
  }
}
