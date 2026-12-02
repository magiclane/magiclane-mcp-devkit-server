/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

// cspell:ignore TOPSECRET
import { describe, it, expect } from 'vitest';
import { SECRET_ENV, redactSecrets, secretProblem } from '../../src/config/secrets.js';

describe('secretProblem', () => {
  it('accepts visible ASCII characters, punctuation included', () => {
    expect(secretProblem('MAGICLANE_SECRET_KEY', 'mlsk_' + 'a'.repeat(43))).toBeUndefined();
    expect(secretProblem('MAGICLANE_OFFLINE_MAPS_API_KEY', 'eyJhbGciOi.J9-x_y~z+/=')).toBeUndefined();
  });

  it('refuses a space or a line break anywhere, saying where and never quoting the value', () => {
    const cases: [string, number][] = [
      ['TOKEN\nSECOND', 6],
      ['TOKEN\r\n', 6],
      [' TOKEN', 1],
      ['TOKEN ', 6],
      ['TO\tKEN', 3],
    ];
    for (const [value, at] of cases) {
      const problem = secretProblem('MAGICLANE_OFFLINE_MAPS_API_KEY', value);
      expect(problem, JSON.stringify(value)).toContain(
        `MAGICLANE_OFFLINE_MAPS_API_KEY has a space or a line break in it (character ${at} of ${value.length})`
      );
      expect(problem, JSON.stringify(value)).not.toContain('TOKEN');
      expect(problem, JSON.stringify(value)).not.toContain('SECOND');
    }
  });

  it('refuses a control character and a character outside ASCII', () => {
    for (const value of ['TOP\0SECRET', 'TOP\x7fSECRET', 'TOPéSECRET', 'TOP😀SECRET']) {
      const problem = secretProblem('MAGICLANE_OFFLINE_MAPS_SECRET', value);
      expect(problem, JSON.stringify(value)).toContain(
        'MAGICLANE_OFFLINE_MAPS_SECRET has a control character or a character outside plain ASCII in it (character 4 of'
      );
      expect(problem, JSON.stringify(value)).not.toContain('TOP');
    }
  });
});

describe('redactSecrets', () => {
  const env = {
    MAGICLANE_SECRET_KEY: 'mlsk_portal',
    MAGICLANE_OFFLINE_MAPS_API_KEY: 'TOKEN\nX',
    MAGICLANE_OFFLINE_MAPS_SECRET: 'TOPSECRET',
    MCP_AUTH_TOKEN: 'client-token-0123456789abcdef0123',
  };

  it('names the four secrets of the environment, the HTTP client token included', () => {
    expect(SECRET_ENV).toEqual(Object.keys(env));
  });

  it('masks every configured secret wherever it stands', () => {
    expect(redactSecrets('key mlsk_portal twice mlsk_portal, token TOKEN\nX, secret TOPSECRET.', env)).toBe(
      'key *** twice ***, token ***, secret ***.'
    );
    expect(redactSecrets('client client-token-0123456789abcdef0123 refused', env)).toBe('client *** refused');
  });

  it('masks what follows Bearer in a quoted header, a secret it does not know included', () => {
    expect(redactSecrets('Headers.append: "Bearer other\nkey, Secret hidden" is an invalid header value.', {})).toBe(
      'Headers.append: "Bearer ***" is an invalid header value.'
    );
  });

  it('leaves a text without secrets as it is, and reads the real environment by default', () => {
    expect(redactSecrets('fetch failed', {})).toBe('fetch failed');
    expect(redactSecrets('fetch failed', { MAGICLANE_SECRET_KEY: '' })).toBe('fetch failed');
    expect(redactSecrets('fetch failed')).toBe('fetch failed');
  });
});
