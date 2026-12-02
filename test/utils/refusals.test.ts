/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi } from 'vitest';
import { ConnectionLimit, FailedKeyLimit, LogThrottle, addressGroup } from '../../src/utils/refusals.js';
import { logger } from '../../src/utils/logger.js';

/** A clock the test moves by hand. */
function clock(start = 0): { now: () => number; at: (t: number) => void } {
  let t = start;
  return { now: () => t, at: (next) => (t = next) };
}

describe('FailedKeyLimit', () => {
  it('lets an address send up to the limit in a window, then says how long to wait', () => {
    const c = clock(1_000);
    const limit = new FailedKeyLimit(3, 60_000, 100, c.now);
    for (let i = 0; i < 3; i++) {
      expect(limit.retryAfter('a')).toBeUndefined();
      limit.record('a');
    }
    expect(limit.retryAfter('a')).toBe(60);
    c.at(31_500);
    expect(limit.retryAfter('a')).toBe(30);
    // Other addresses have their own count.
    expect(limit.retryAfter('b')).toBeUndefined();
  });

  it('starts a new window once the old one is over', () => {
    const c = clock();
    const limit = new FailedKeyLimit(2, 60_000, 100, c.now);
    limit.record('a');
    limit.record('a');
    expect(limit.retryAfter('a')).toBe(60);
    c.at(60_000);
    expect(limit.retryAfter('a')).toBeUndefined();
    limit.record('a');
    expect(limit.retryAfter('a')).toBeUndefined();
    limit.record('a');
    expect(limit.retryAfter('a')).toBe(60);
  });

  it('tracks at most maxAddresses, and never stops counting: the oldest window makes room', () => {
    const c = clock();
    const limit = new FailedKeyLimit(1, 60_000, 2, c.now);
    limit.record('a');
    c.at(1_000);
    limit.record('b');
    // Full, and both windows still running: the new address is counted, in place of the oldest.
    c.at(2_000);
    limit.record('c');
    expect(limit.size).toBe(2);
    expect(limit.retryAfter('c')).toBe(60);
    expect(limit.retryAfter('b')).toBe(59);
    expect(limit.retryAfter('a')).toBeUndefined();

    // Windows that are over go first, all of them, before one that still runs.
    c.at(61_500);
    limit.record('d');
    expect(limit.size).toBe(2);
    expect(limit.retryAfter('c')).toBe(1);
    expect(limit.retryAfter('d')).toBe(60);

    // An address whose window is over starts again as the newest, so it is not the next to go.
    c.at(130_000);
    limit.record('c');
    c.at(131_000);
    limit.record('e');
    c.at(132_000);
    limit.record('f');
    expect(limit.size).toBe(2);
    expect(limit.retryAfter('c')).toBeUndefined();
    expect(limit.retryAfter('e')).toBe(59);
    expect(limit.retryAfter('f')).toBe(60);
  });

  it('counts the addresses of one IPv6 /64 as one caller', () => {
    const c = clock();
    const limit = new FailedKeyLimit(3, 60_000, 100, c.now);
    // One subscriber, sending from another of its addresses each time.
    limit.record('2001:db8:0:1::1');
    limit.record('2001:db8:0:1:ffff:ffff:ffff:ffff');
    limit.record('2001:0DB8:0000:0001:aaaa::7');
    expect(limit.size).toBe(1);
    expect(limit.retryAfter('2001:db8:0:1::99')).toBe(60);
    // The next /64 is another caller, and so is every IPv4 address.
    expect(limit.retryAfter('2001:db8:0:2::1')).toBeUndefined();
    limit.record('203.0.113.7');
    limit.record('::ffff:203.0.113.7');
    limit.record('203.0.113.8');
    expect(limit.size).toBe(3);
  });
});

describe('addressGroup', () => {
  it('names an IPv6 address by its /64, and leaves any other text as it is', () => {
    expect(addressGroup('2001:db8:0:1::1')).toBe('2001:db8:0:1::/64');
    expect(addressGroup('2001:0db8:0000:0001:0000:0000:0000:0001')).toBe('2001:db8:0:1::/64');
    expect(addressGroup('2001:DB8::')).toBe('2001:db8:0:0::/64');
    expect(addressGroup('::1')).toBe('0:0:0:0::/64');
    expect(addressGroup('::')).toBe('0:0:0:0::/64');
    expect(addressGroup('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    // An IPv4 address at the end stands for the last two groups.
    expect(addressGroup('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0::/64');
    expect(addressGroup('2001:db8:1:2:3:4:192.0.2.1')).toBe('2001:db8:1:2::/64');
    // An IPv4 address, also written the IPv6 way.
    expect(addressGroup('203.0.113.7')).toBe('203.0.113.7');
    expect(addressGroup('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(addressGroup('::FFFF:203.0.113.7')).toBe('203.0.113.7');
    // An IPv4 address in its other IPv6 spellings is one caller, not part of a /64 shared with
    // every other such address, nor with this computer's own (`::1`).
    expect(addressGroup('::ffff:cb00:7107')).toBe('203.0.113.7');
    expect(addressGroup('0:0:0:0:0:ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(addressGroup('0000:0000:0000:0000:0000:FFFF:CB00:7107')).toBe('203.0.113.7');
    expect(addressGroup('::ffff:cb00:7108')).toBe('203.0.113.8');
    expect(addressGroup('::ffff:cb00:7107')).not.toBe(addressGroup('::1'));
    // No address at all.
    expect(addressGroup('undefined')).toBe('undefined');
    expect(addressGroup('')).toBe('');
  });
});

describe('FailedKeyLimit, a window that is over', () => {
  it('is taken out when the address is counted again', () => {
    const c = clock();
    const limit = new FailedKeyLimit(1, 60_000, 5, c.now);
    limit.record('a');
    c.at(60_000);
    limit.record('a');
    expect(limit.size).toBe(1);
    expect(limit.retryAfter('a')).toBe(60);
  });
});

describe('LogThrottle', () => {
  it('writes the first lines of a window and counts the rest, written with the next window', () => {
    const c = clock(Date.UTC(2026, 10, 19, 10, 0, 0));
    const lines: string[] = [];
    const throttle = new LogThrottle('refused requests', 2, 60_000, c.now, (l) => lines.push(l));
    for (let i = 1; i <= 5; i++) {
      c.at(Date.UTC(2026, 10, 19, 10, 0, i));
      throttle.warn(`refused ${i}`);
    }
    expect(lines).toEqual(['refused 1', 'refused 2']);

    c.at(Date.UTC(2026, 10, 19, 10, 5, 0));
    throttle.warn('refused 6');
    expect(lines).toEqual([
      'refused 1',
      'refused 2',
      '3 more refused requests were not logged, the last at 2026-11-19T10:00:05.000Z',
      'refused 6',
    ]);
  });

  it('writes no count when nothing was held back', () => {
    const c = clock();
    const lines: string[] = [];
    const throttle = new LogThrottle('refused requests', 2, 60_000, c.now, (l) => lines.push(l));
    throttle.warn('one');
    c.at(120_000);
    throttle.warn('two');
    expect(lines).toEqual(['one', 'two']);
  });

  it("writes to the log's warnings by default", () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      new LogThrottle('refused requests', 1, 60_000).warn('refused');
      expect(warn).toHaveBeenCalledWith('refused');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('ConnectionLimit', () => {
  it('counts connections per address and stops counting one that closed', () => {
    const limit = new ConnectionLimit<string>(2, 10);
    expect(limit.admit('a1', '203.0.113.1')).toBeUndefined();
    expect(limit.admit('b1', '203.0.113.2')).toBeUndefined();
    expect(limit.admit('a2', '203.0.113.1')).toBeUndefined();
    expect(limit.size).toBe(3);
    limit.release('a1');
    limit.release('a1');
    limit.release('never counted');
    expect(limit.size).toBe(2);
    // The place that came free is there for the same address.
    expect(limit.admit('a3', '203.0.113.1')).toBeUndefined();
  });

  it('gives a new connection the place of the oldest one of its address that showed no key', () => {
    const limit = new ConnectionLimit<string>(2, 10);
    limit.admit('other', '203.0.113.9');
    limit.admit('idle1', '203.0.113.1');
    limit.admit('idle2', '203.0.113.1');
    // Not the oldest of all, which another address holds: the oldest of this address.
    expect(limit.admit('new', '203.0.113.1')).toBe('idle1');
    expect(limit.size).toBe(3);
    // One that showed the key keeps its place and frees one of the address's: the next one gets in.
    limit.prove('idle2');
    expect(limit.admit('newer', '203.0.113.1')).toBeUndefined();
    // And the one after takes the place of the oldest that still showed no key.
    expect(limit.admit('newest', '203.0.113.1')).toBe('new');
    limit.prove('unknown');
  });

  it('stops counting a connection that showed the key against its address, so clients with the key are never kept out', () => {
    const limit = new ConnectionLimit<string>(2, 10);
    limit.admit('k1', '203.0.113.1');
    limit.admit('k2', '203.0.113.1');
    limit.prove('k1');
    limit.prove('k2');
    limit.prove('k2');
    // Two clients with the key no longer hold the address's two places: two more get in.
    expect(limit.admit('a', '203.0.113.1')).toBeUndefined();
    expect(limit.admit('b', '203.0.113.1')).toBeUndefined();
    // A third that showed no key takes the place of the oldest of them.
    expect(limit.admit('c', '203.0.113.1')).toBe('a');
    // A proven connection that closes gave back no place of the address, as it held none.
    limit.release('k1');
    expect(limit.admit('d', '203.0.113.1')).toBe('b');
    // One that showed no key gives its place back.
    limit.release('c');
    expect(limit.admit('e', '203.0.113.1')).toBeUndefined();
    expect(limit.size).toBe(3);
    // Another address is not held back by any of it.
    expect(limit.admit('elsewhere', '203.0.113.2')).toBeUndefined();
  });

  it('counts an IPv6 address with its /64', () => {
    const limit = new ConnectionLimit<string>(1, 10);
    limit.admit('one', '2001:db8:0:1::1');
    expect(limit.admit('two', '2001:db8:0:1::2')).toBe('one');
    expect(limit.admit('three', '2001:db8:0:2::1')).toBeUndefined();
  });

  it('at the total, makes room from the oldest connection of any address that showed no key', () => {
    const limit = new ConnectionLimit<string>(Infinity, 3);
    limit.admit('a', '203.0.113.1');
    limit.admit('b', '203.0.113.2');
    limit.admit('c', '203.0.113.3');
    limit.prove('a');
    expect(limit.admit('d', '203.0.113.4')).toBe('b');
    limit.prove('c');
    limit.prove('d');
    expect(limit.admit('e', '203.0.113.5')).toBe('e');
    expect(limit.size).toBe(3);
  });
});
