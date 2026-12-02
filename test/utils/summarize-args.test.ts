/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { SECRET_ARGS, summarizeArgs } from '../../src/utils/summarize-args.js';
import { createTools } from '../../src/tools/index.js';

describe('summarizeArgs', () => {
  it('shows scalars as they are', () => {
    expect(summarizeArgs({ id: 'abc', includeData: false, limit: 5 })).toBe('id="abc" includeData=false limit=5');
  });

  it('summarizes objects by key count instead of dumping them', () => {
    const data = { sources_list: {}, map_schemes_section: {}, icons_section: { icons: 'x'.repeat(200_000) } };
    expect(summarizeArgs({ id: 'abc', data })).toBe('id="abc" data={3 keys}');
  });

  it('shows short scalar arrays inline and long or nested ones by length', () => {
    expect(summarizeArgs({ tags: ['night', 'dark'] })).toBe('tags=["night","dark"]');
    expect(summarizeArgs({ tags: Array.from({ length: 20 }, (_, i) => `tag-number-${i}`) })).toBe('tags=[20 items]');
    expect(summarizeArgs({ list: [{ a: 1 }] })).toBe('list=[1 items]');
  });

  it('truncates long strings and says how long they were', () => {
    const out = summarizeArgs({ description: 'd'.repeat(100) });
    expect(out).toBe(`description="${'d'.repeat(60)}...(100 chars)"`);
  });

  it('masks a secret argument, whatever it holds', () => {
    expect(summarizeArgs({ projectId: 'abc', offlineMapsKey: 'OFFLINE-SECRET' })).toBe(
      'projectId="abc" offlineMapsKey="***"'
    );
    expect(summarizeArgs({ offlineMapsKey: { nested: 'OFFLINE-SECRET' } })).toBe('offlineMapsKey="***"');
    expect(summarizeArgs({ offlineMapsKey: undefined })).toBe('(no arguments)');
  });

  it('masks every input the tools describe as write-only', () => {
    const writeOnly: string[] = [];
    for (const tool of createTools()) {
      const schema = z.toJSONSchema(tool.inputSchema, { io: 'input' }) as {
        properties?: Record<string, { description?: string }>;
      };
      for (const [name, field] of Object.entries(schema.properties ?? {})) {
        if (/write-only/i.test(field.description ?? '')) writeOnly.push(name);
      }
    }
    // update_project and create_project both take the offline maps key.
    expect(writeOnly).toContain('offlineMapsKey');
    for (const name of writeOnly) expect(SECRET_ARGS.has(name), name).toBe(true);
  });

  it('never looks inside a nested value, so a deeply nested argument cannot overflow the stack', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 20_000; i++) deep = [deep];
    expect(summarizeArgs({ x: deep })).toBe('x=[1 items]');
    expect(summarizeArgs(deep)).toBe('[1 items]');
    let nested: unknown = 1;
    for (let i = 0; i < 20_000; i++) nested = { a: nested };
    expect(summarizeArgs({ x: nested })).toBe('x={1 keys}');
  });

  it('writes out only a short list of short scalars', () => {
    expect(summarizeArgs({ n: [1, 2, 3], flags: [true, false] })).toBe('n=[1,2,3] flags=[true,false]');
    // Too many items to fit, a long string inside, a null inside: described by length.
    expect(summarizeArgs({ n: Array.from({ length: 31 }, () => 1) })).toBe('n=[31 items]');
    expect(summarizeArgs({ s: ['x'.repeat(61)] })).toBe('s=[1 items]');
    expect(summarizeArgs({ s: [null] })).toBe('s=[1 items]');
  });

  it('shows at most twenty arguments and counts the rest', () => {
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, i]));
    const out = summarizeArgs(many);
    expect(out.startsWith('k0=0 k1=1 ')).toBe(true);
    expect(out.endsWith('k19=19 ...(5 more)')).toBe(true);
    expect(summarizeArgs(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i])))).not.toContain('more');
  });

  it('quotes a name that is not a plain identifier, so it cannot forge a log line', () => {
    expect(summarizeArgs({ 'a\n[ERROR]: forged': 1 })).toBe('"a\\n[ERROR]: forged"=1');
    expect(summarizeArgs({ 'has space': 1, '': 2 })).toBe('"has space"=1 ""=2');
    expect(summarizeArgs({ ['n'.repeat(100)]: 1 })).toBe(`"${'n'.repeat(60)}...(100 chars)"=1`);
    expect(summarizeArgs({ 'layer.id-2_x': 1 })).toBe('layer.id-2_x=1');
  });

  it('writes every character outside printable ASCII as its escape, so an argument cannot act on a terminal', () => {
    // C1 control characters, a line separator and a character that turns the line's direction:
    // quoting alone left them as they were.
    expect(summarizeArgs({ name: 'a\u009bb\u0085c\u2028d\u202ee' })).toBe('name="a\\u009bb\\u0085c\\u2028d\\u202ee"');
    expect(summarizeArgs({ name: 'Café' })).toBe('name="Caf\\u00e9"');
    // A long one: the escaped start, and its length after it, which is not escaped.
    expect(summarizeArgs({ name: '\u202e'.repeat(100) })).toBe(`name="${'\\u202e'.repeat(60)}...(100 chars)"`);
    // In a list written out, and in an odd name.
    expect(summarizeArgs({ tags: ['\u0085', 'x'] })).toBe('tags=["\\u0085","x"]');
    expect(summarizeArgs({ 'a\u202eb': 1 })).toBe('"a\\u202eb"=1');
    // A list fits by its escaped text: ten such characters take 60, with the brackets and quotes more.
    expect(summarizeArgs({ tags: ['\u202e'.repeat(10)] })).toBe('tags=[1 items]');
    expect(summarizeArgs({ tags: ['\u202e'.repeat(9)] })).toBe(`tags=["${'\\u202e'.repeat(9)}"]`);
    // The whole line, the marks of a cut included, is printable ASCII.
    const crowded = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, '\u00e9'.repeat(100)]));
    expect(summarizeArgs({ ...crowded, ['\u00f1'.repeat(100)]: 'x' })).toMatch(/^[\x20-\x7e]+$/);
    expect(summarizeArgs('\u0085')).toBe('"\\u0085"');
  });

  it('skips undefined values and handles empty or non-object input', () => {
    expect(summarizeArgs({ a: undefined })).toBe('(no arguments)');
    expect(summarizeArgs({})).toBe('(no arguments)');
    expect(summarizeArgs(undefined)).toBe('undefined');
    expect(summarizeArgs(null)).toBe('null');
    expect(summarizeArgs(['x'])).toBe('["x"]');
  });
});
