/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { asciiJson, loggedName, loggedText, logger } from '../../src/utils/logger.js';

describe('text from outside the server in a log line', () => {
  it('writes a name cut short, quoted, and in plain ASCII', () => {
    expect(loggedName('tools/list')).toBe('"tools/list"');
    expect(loggedName(7)).toBe('(number)');
    expect(loggedName(undefined)).toBe('(undefined)');
    // A line break and a quote, as before; and what quoting alone left as it was: a C1 control
    // character, one that turns the line's direction, and anything else outside ASCII.
    expect(loggedName('a\nb"c')).toBe('"a\\nb\\"c"');
    expect(loggedName('x\u0085y\u009bz')).toBe('"x\\u0085y\\u009bz"');
    expect(loggedName('abc\u202edef')).toBe('"abc\\u202edef"');
    expect(loggedName('café 😀')).toBe('"caf\\u00e9 \\ud83d\\ude00"');
    expect(loggedName('\u007f')).toBe('"\\u007f"');
    expect(loggedName('a\u2028b\u2029c')).toBe('"a\\u2028b\\u2029c"');
    // 60 characters at most, with the mark that more followed.
    expect(loggedName('a'.repeat(60))).toBe(`"${'a'.repeat(60)}"`);
    expect(loggedName('a'.repeat(61))).toBe(`"${'a'.repeat(60)}..."`);
    expect(loggedName('\u009b'.repeat(61))).toBe(`"${'\\u009b'.repeat(60)}..."`);
    // A cut through a character outside the basic plane leaves half of it, escaped too.
    expect(loggedName(`${'a'.repeat(59)}😀`)).toBe(`"${'a'.repeat(59)}\\ud83d..."`);
  });

  it('writes the mark of a cut after the escaped part, never escaped itself', () => {
    expect(loggedText('\u202e'.repeat(5), 3, '...(5 chars)')).toBe('"\\u202e\\u202e\\u202e...(5 chars)"');
    expect(loggedText('abc', 3, '...')).toBe('"abc"');
  });

  it('writes a short list as JSON in plain ASCII', () => {
    expect(asciiJson(['a', 1, true])).toBe('["a",1,true]');
    expect(asciiJson(['\u0085', '\u202e'])).toBe('["\\u0085","\\u202e"]');
    expect(asciiJson('tab\there')).toBe('"tab\\there"');
  });
});

describe('logger (VERBOSE gating)', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const originalVerbose = process.env.VERBOSE;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    if (originalVerbose === undefined) {
      delete process.env.VERBOSE;
    } else {
      process.env.VERBOSE = originalVerbose;
    }
  });

  describe('when VERBOSE is disabled', () => {
    beforeEach(() => {
      delete process.env.VERBOSE;
    });

    it('should suppress info and debug logs', () => {
      logger.info('info message');
      logger.debug('debug message');

      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('should always print warnings: a risky setting must not need a debugging switch to be seen', () => {
      logger.warn('warn message');

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toContain('[WARN]: warn message');
    });

    it('should always print error logs', () => {
      logger.error('boom');

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toContain('[ERROR]: boom');
    });

    it('should treat the literal string "false" as disabled', () => {
      process.env.VERBOSE = 'false';

      logger.info('info message');

      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  describe('when VERBOSE is enabled', () => {
    it.each(['true', 'TRUE', '1', 'yes', 'on'])('should print all levels when VERBOSE=%s', (value) => {
      process.env.VERBOSE = value;

      logger.info('info message');
      logger.warn('warn message');
      logger.debug('debug message');
      logger.error('error message');

      expect(errorSpy).toHaveBeenCalledTimes(4);
      const output = errorSpy.mock.calls.map((c: unknown[]) => c[0]).join('\n');
      expect(output).toContain('[INFO]: info message');
      expect(output).toContain('[WARN]: warn message');
      expect(output).toContain('[DEBUG]: debug message');
      expect(output).toContain('[ERROR]: error message');
    });
  });
});
