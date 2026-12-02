/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { errorKind, errorMessage } from '../../src/utils/errors.js';

describe('errorKind', () => {
  it("names the error and the system's code, its own or its cause's, never the message", () => {
    expect(errorKind(new TypeError('Headers.append: "Bearer mlsk_x" is an invalid header value.'))).toBe('TypeError');
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' });
    expect(errorKind(new TypeError('fetch failed', { cause: refused }))).toBe('TypeError, ECONNREFUSED');
    expect(errorKind(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }))).toBe(
      'Error, ENOSPC'
    );
  });

  it('says each word once, and takes no code from a cause that has none', () => {
    const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    expect(errorKind(Object.assign(new Error('x', { cause: reset }), { code: 'ECONNRESET' }))).toBe(
      'Error, ECONNRESET'
    );
    expect(errorKind(new Error('x', { cause: 'a string' }))).toBe('Error');
    expect(errorKind(new Error('x', { cause: null }))).toBe('Error');
  });

  it('uses only names and codes that are plain words', () => {
    const odd = Object.assign(new Error('x'), { name: 'Bearer mlsk_x', code: 404 });
    expect(errorKind(odd)).toBe('Error');
    expect(errorKind(Object.assign(new Error('x'), { code: 'not a code' }))).toBe('Error');
  });

  it('says nothing of a thrown value that is not an Error', () => {
    expect(errorKind('Bearer mlsk_x')).toBe('a thrown value');
    expect(errorKind(undefined)).toBe('a thrown value');
  });
});

describe('errorMessage', () => {
  it("returns an Error's message", () => {
    expect(errorMessage(new TypeError('fetch failed'))).toBe('fetch failed');
  });

  it('turns anything else thrown into text', () => {
    expect(errorMessage('EACCES: permission denied')).toBe('EACCES: permission denied');
    expect(errorMessage(42)).toBe('42');
    expect(errorMessage(undefined)).toBe('undefined');
    expect(errorMessage({ code: 'E' })).toBe('[object Object]');
  });
});
