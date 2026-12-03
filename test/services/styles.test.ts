/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi } from 'vitest';
import {
  listStyles,
  getStyle,
  createStyle,
  replaceStyleContent,
  updateStyleDetails,
} from '../../src/services/styles.js';
import { isErrorResponse } from '../../src/types/index.js';
import { fakeSleep, pacedWrites, scriptedFetch, testDeps, timedFetch } from '../fixtures/fake-fetch.js';
import {
  MINIMAL_DOCUMENT,
  STYLE_ID,
  SUMMARY_1,
  SUMMARY_2,
  TEMPLATE_BASIC_1,
  VALID_DOCUMENT,
  VERSION_1,
  VERSION_2,
} from '../fixtures/styles.js';

/** A style list with no styles: what createStyle reads first when no style has the name. */
const NO_STYLES = { status: 200, body: { styles: [] } };

describe('listStyles', () => {
  it('returns ISO dates, "never published" and applies limit and name filter', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: { styles: [SUMMARY_2, SUMMARY_1] } }]);
    const res = await listStyles({ limit: 50, nameContains: 'basic' }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res)).toBe(false);
    if (isErrorResponse(res)) return;
    expect(res.total).toBe(1);
    expect(res.styles[0].name).toBe('Basic 1');
    expect(res.styles[0].updated).toBe('2026-01-15T09:30:00.000Z');
    expect(res.styles[0].published).toBe('never published');
    expect(calls[0].url).not.toContain('resolution');
  });

  it('passes resolution to the portal and limits client-side', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: { styles: [SUMMARY_2, SUMMARY_1] } }]);
    const res = await listStyles({ limit: 1, resolution: 'low_res' }, { ...testDeps(), fetchImpl });
    expect(calls[0].url).toContain('resolution=low_res');
    expect(!isErrorResponse(res) && res.returned).toBe(1);
    expect(!isErrorResponse(res) && res.styles).toHaveLength(1);
  });

  it('passes on a style whose resolution, version and save time the portal reports as null', async () => {
    const bare = { ...SUMMARY_1, resolution: null, version: null, updated: null };
    const { fetchImpl } = scriptedFetch([{ status: 200, body: { styles: [bare] } }]);
    const res = await listStyles({ limit: 50 }, { ...testDeps(), fetchImpl });
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res.styles[0]).toMatchObject({ resolution: null, version: null, updated: null });
  });
});

describe('getStyle', () => {
  it('returns the summary, the sections and the data', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, body: { ...SUMMARY_1, data: { ...MINIMAL_DOCUMENT, metadata: {} } } },
    ]);
    const res = await getStyle({ id: STYLE_ID, includeData: true }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(res) && res.sections).toEqual([
      'sources_list',
      'map_schemes_section',
      'icons_section',
      'metadata',
    ]);
    expect(!isErrorResponse(res) && res.data).toBeDefined();
    expect(!isErrorResponse(res) && res.version).toBe(VERSION_1);
  });

  it('puts the format note just before the data', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, body: { ...SUMMARY_1, data: { ...MINIMAL_DOCUMENT, metadata: {} } } },
    ]);
    const res = await getStyle({ id: STYLE_ID, includeData: true }, { ...testDeps(), fetchImpl });
    if (isErrorResponse(res)) throw new Error(res.error);
    const keys = Object.keys(res);
    expect(keys.indexOf('dataFormat')).toBe(keys.indexOf('data') - 1);
    expect(res.dataFormat).toMatch(/ABGR integers/);
    expect(res.dataFormat).toContain('4294957738');
    expect(res.dataFormat).toContain('get_style_reference with no arguments');
    expect(res.dataFormat).toContain('magiclane://docs/style-essentials');
    expect(res.dataFormat).toMatch(/metadata\.colours/);
  });

  it('mentions metadata in the note only when the document has it', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, body: { ...SUMMARY_1, data: MINIMAL_DOCUMENT } }]);
    const res = await getStyle({ id: STYLE_ID, includeData: true }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(res) && res.dataFormat).toMatch(/ABGR/);
    expect(!isErrorResponse(res) && res.dataFormat).not.toMatch(/metadata/);
  });

  it('omits the data when includeData is false', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, body: { ...SUMMARY_1, data: MINIMAL_DOCUMENT } }]);
    const res = await getStyle({ id: STYLE_ID, includeData: false }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(res) && res.data).toBeUndefined();
    expect(!isErrorResponse(res) && res.dataFormat).toBeUndefined();
  });

  it('wraps a 404', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 404, body: { code: 'style_not_found', message: 'x' } }]);
    const res = await getStyle({ id: STYLE_ID, includeData: true }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res) && res.code).toBe('style_not_found');
    expect(isErrorResponse(res) && res.error).toMatch(/^Could not read the style/);
  });
});

describe('createStyle', () => {
  it('reads the list, then sends only name and templateId and returns the summary', async () => {
    const { fetchImpl, calls } = scriptedFetch([NO_STYLES, { status: 201, body: SUMMARY_2 }]);
    const res = await createStyle({ name: 'City night', templateId: TEMPLATE_BASIC_1 }, { ...testDeps(), fetchImpl });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(calls[1].body).toEqual({ name: 'City night', templateId: TEMPLATE_BASIC_1 });
    expect(!isErrorResponse(res) && res.style.id).toBe(SUMMARY_2.id);
    expect(!isErrorResponse(res) && res.detailsApplied).toBe(false);
    expect(!isErrorResponse(res) && 'takenFromList' in res).toBe(false);
  });

  it('creates even when the list read before it fails, as long as the create answers', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 401, body: { code: 'key_invalid', message: 'x' } },
      { status: 201, body: SUMMARY_2 },
    ]);
    const res = await createStyle({ name: 'City night', templateId: TEMPLATE_BASIC_1 }, { ...testDeps(), fetchImpl });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(!isErrorResponse(res) && res.style.id).toBe(SUMMARY_2.id);
  });

  it('follows with a PATCH carrying the created version when details are given', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      NO_STYLES,
      { status: 201, body: SUMMARY_1 },
      { status: 200, body: { ...SUMMARY_1, tags: ['mcp'], version: 'v2' } },
    ]);
    const res = await createStyle(
      { name: 'Basic 1', data: MINIMAL_DOCUMENT, tags: ['mcp'] },
      { ...testDeps(), fetchImpl }
    );
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'PATCH']);
    expect(calls[2].body).toEqual({ baseVersion: VERSION_1, tags: ['mcp'] });
    expect(!isErrorResponse(res) && res.detailsApplied).toBe(true);
    expect(!isErrorResponse(res) && res.style.version).toBe('v2');
  });

  it('reports a created style even when the follow-up PATCH fails', async () => {
    const { fetchImpl } = scriptedFetch([
      NO_STYLES,
      { status: 201, body: SUMMARY_1 },
      { status: 409, body: { code: 'conflict', message: 'x', details: { version: 'v3' } } },
    ]);
    const res = await createStyle(
      { name: 'Basic 1', data: MINIMAL_DOCUMENT, description: 'd' },
      { ...testDeps(), fetchImpl }
    );
    expect(isErrorResponse(res)).toBe(false);
    if (isErrorResponse(res)) return;
    expect(res.detailsApplied).toBe(false);
    expect(res.notes[0]).toContain('edit_style_details');
  });

  it('sets the details without a version guard when the new style has no version', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      NO_STYLES,
      { status: 201, body: { ...SUMMARY_1, version: null } },
      { status: 400, body: { code: 'invalid_request', message: 'x' } },
    ]);
    const res = await createStyle(
      { name: 'Basic 1', data: MINIMAL_DOCUMENT, tags: ['mcp'] },
      { ...testDeps(), fetchImpl }
    );
    // No baseVersion: there is none to send, and null is not one.
    expect(calls[2].body).toEqual({ tags: ['mcp'] });
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res.style.version).toBeNull();
    expect(res.notes[0]).toContain(`The style was created (id ${SUMMARY_1.id}, no version)`);
  });

  it('after a timeout, takes the same-named style that was not in the list before', async () => {
    const abort = new Error('t');
    abort.name = 'AbortError';
    const older = { ...SUMMARY_2, name: 'Night', published: null };
    const added = { ...SUMMARY_1, name: 'Night' };
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { styles: [older] } },
      { status: 0, throws: abort },
      { status: 200, body: { styles: [added, older] } },
    ]);
    const res = await createStyle(
      { name: 'Night', templateId: TEMPLATE_BASIC_1 },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res.style.id).toBe(added.id);
    expect(res.takenFromList).toBe(true);
    expect(res.notes[0]).toContain('that was not in the list before the request now exists');
  });

  it('after a timeout, never takes a style that was there before, however recently it was saved', async () => {
    // The user's own "Night", saved in Studio while the request was on its way.
    const theirs = { ...SUMMARY_1, name: 'Night' };
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { styles: [theirs] } },
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: { styles: [{ ...theirs, updated: theirs.updated + 5, version: VERSION_2 }] } },
    ]);
    const res = await createStyle(
      { name: 'Night', templateId: TEMPLATE_BASIC_1, tags: ['mcp'] },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    // No PATCH: their style is left as it is.
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    expect(isErrorResponse(res) && res.code).toBe('network');
    expect(isErrorResponse(res) && res.error).toMatch(
      /^The style was probably not created: .*no style with that name that was not there before the request was in the list/
    );
    // The answer sends the model to look for the name, so it names the style that is not the new one.
    expect(isErrorResponse(res) && res.error).toMatch(
      new RegExp(
        `calling create_style again\\. One style already had this name before the request and is not the new ` +
          `style: ${theirs.id}\\. Never save into it as if it were new\\.$`
      )
    );
  });

  it('names the styles that already had the name in every answer that sends the model to look for it', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    const named = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ ...SUMMARY_1, id: `older-${i + 1}`, name: 'Night' }));
    const create = (answers: Parameters<typeof scriptedFetch>[0]) =>
      createStyle(
        { name: 'Night', templateId: TEMPLATE_BASIC_1 },
        { ...testDeps(), fetchImpl: scriptedFetch(answers).fetchImpl, sleep: fakeSleep().sleep }
      );
    const said = async (answers: Parameters<typeof scriptedFetch>[0]) => {
      const res = await create(answers);
      if (!isErrorResponse(res)) throw new Error('expected an error');
      return res.error;
    };

    // The list cannot be read after the create: the outcome is not known, and two styles are not the new one.
    const two = { status: 200, body: { styles: named(2) } };
    const unknown = await said([two, lost, { status: 401, body: { code: 'key_invalid', message: 'x' } }]);
    expect(unknown).toMatch(/^It is not known whether the style was created\./);
    expect(unknown).toMatch(
      /2 styles already had this name before the request and are not the new style: older-1, older-2\. Never save into them as if they were new\.$/
    );

    // A create the portal accepted, with no new style in the list yet: the same warning.
    const accepted = await said([two, { status: 201, text: '' }, two]);
    expect(accepted).toMatch(/^The style was created: /);
    expect(accepted).toMatch(/are not the new style: older-1, older-2\. Never save into them as if they were new\.$/);

    // Many styles of that name: ten ids, the rest counted.
    const many = { status: 200, body: { styles: named(12) } };
    const long = await said([many, lost, many]);
    expect(long).toMatch(
      /12 styles already had this name before the request and are not the new style: older-1, older-2, .*older-10 and 2 more\. Never/
    );
    expect(long).not.toContain('older-11');

    // No style had the name: nothing is added.
    const none = await said([NO_STYLES, lost, NO_STYLES]);
    expect(none).not.toContain('already had this name');
  });

  it('after a timeout, never takes a published style for the new one', async () => {
    const published = { ...SUMMARY_1, name: 'Night', published: SUMMARY_1.updated };
    const { fetchImpl } = scriptedFetch([
      NO_STYLES,
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: { styles: [published] } },
    ]);
    const res = await createStyle(
      { name: 'Night', templateId: TEMPLATE_BASIC_1 },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(isErrorResponse(res) && res.error).toMatch(/^The style was probably not created:/);
  });

  it('does not set the details of a style it took from the list', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      NO_STYLES,
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: { styles: [{ ...SUMMARY_1, name: 'Night' }] } },
    ]);
    const res = await createStyle(
      { name: 'Night', templateId: TEMPLATE_BASIC_1, description: 'd', tags: ['mcp'] },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res.style.id).toBe(SUMMARY_1.id);
    expect(res.detailsApplied).toBe(false);
    expect(res.notes).toHaveLength(2);
    expect(res.notes[1]).toContain('identified by its name only');
    expect(res.notes[1]).toContain(`edit_style_details (id ${SUMMARY_1.id}, version "${SUMMARY_1.version}")`);
  });

  it("looks for the style after the portal's internal error too, which can come after the style was saved", async () => {
    const broken = { status: 500, body: { code: 'internal_error', message: 'x', requestId: 'r-1' } };
    const create = (after: unknown[]) => {
      const scripted = scriptedFetch([NO_STYLES, broken, { status: 200, body: { styles: after } }]);
      return {
        calls: scripted.calls,
        res: createStyle(
          { name: 'Night', templateId: TEMPLATE_BASIC_1 },
          { ...testDeps(), fetchImpl: scripted.fetchImpl, sleep: fakeSleep().sleep }
        ),
      };
    };

    // The create is sent once, and the list is read: the style is there.
    const saved = create([{ ...SUMMARY_1, name: 'Night' }]);
    const found = await saved.res;
    expect(saved.calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    if (isErrorResponse(found)) throw new Error(found.error);
    expect(found.style.id).toBe(SUMMARY_1.id);
    expect(found.takenFromList).toBe(true);
    expect(found.notes[0]).toContain('The portal hit an internal error.');

    // Not there: said as probably not created, never as a plain failure to try again.
    const missing = await create([]).res;
    const said = isErrorResponse(missing) ? missing.error : '';
    expect(said).toMatch(/^The style was probably not created: .*call list_styles once more/);
    expect(said).not.toMatch(/^Could not create/);
  });

  it('after a timeout with no matching style, says it was probably not created', async () => {
    const { fetchImpl } = scriptedFetch([
      NO_STYLES,
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: { styles: [SUMMARY_1] } },
    ]);
    const res = await createStyle(
      { name: 'Night', templateId: TEMPLATE_BASIC_1 },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(isErrorResponse(res) && res.error).toMatch(
      /^The style was probably not created: .*call list_styles once more/
    );
  });

  it('writes the name it looks for into the always-printed warning cut short and in plain ASCII', async () => {
    const console_ = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { fetchImpl } = scriptedFetch([NO_STYLES, { status: 0, throws: new TypeError('fetch failed') }, NO_STYLES]);
      await createStyle({ name: 'Night\u202eDay' }, { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep });
      const lines = console_.mock.calls.map(([m]) => String(m)).filter((m) => m.includes('create_style outcome'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /\[WARN\]: create_style outcome unknown \(network\); checking the list for "Night\\u202eDay"$/
      );
    } finally {
      console_.mockRestore();
    }
  });

  it('says the style was created when the portal accepted the create but its answer could not be read', async () => {
    // A 201 whose body is empty: the work was done, whatever the lists show.
    const unread = { status: 201, text: '' };
    const run = async (script: Parameters<typeof scriptedFetch>[0]) => {
      const { fetchImpl, calls } = scriptedFetch(script);
      const res = await createStyle(
        { name: 'Night', templateId: TEMPLATE_BASIC_1 },
        { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
      );
      if (!isErrorResponse(res)) throw new Error('expected an error');
      expect(res).toMatchObject({ code: 'non_json', status_code: 201 });
      expect(res.error).toMatch(/^The style was created: the portal accepted the request \(HTTP 201\), but its answer/);
      expect(res.error).toMatch(/Do not call create_style again: call list_styles and look for the name/);
      expect(res.error).not.toMatch(/probably not created|not known whether/);
      return { said: res.error, methods: calls.map((c) => c.method) };
    };

    // The new style is not in the list yet.
    const notYet = await run([NO_STYLES, unread, NO_STYLES]);
    expect(notYet.methods).toEqual(['GET', 'POST', 'GET']);
    expect(notYet.said).toContain('was in the list read just after: it may take a moment to appear');
    // The list could not be read afterwards.
    const afterFails = await run([NO_STYLES, unread, { status: 0, throws: new TypeError('fetch failed') }]);
    expect(afterFails.said).toContain('and neither could the check that followed (');
    // The list could not be read before.
    const beforeFails = await run([{ status: 401, body: { code: 'key_invalid', message: 'x' } }, unread]);
    expect(beforeFails.methods).toEqual(['GET', 'POST']);
    expect(beforeFails.said).toContain('the style list could not be read before it (');
  });

  it('takes a list answer without its list of styles as a list that could not be read', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    const mine = { ...SUMMARY_1, name: 'Night' };
    // Before the create: read as "no style has the name", their older "Night" would look new afterwards.
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: {} },
      lost,
      { status: 200, body: { styles: [mine] } },
    ]);
    const res = await createStyle(
      { name: 'Night', templateId: TEMPLATE_BASIC_1 },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    // Nothing is taken from the list, and no second list is read.
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    const said = isErrorResponse(res) ? res.error : '';
    expect(said).toMatch(/^It is not known whether the style was created\./);
    expect(said).toContain(
      'the style list could not be read before it (The style list answer holds no list of styles)'
    );

    // After the create: the outcome is unknown, not "probably not created".
    const { fetchImpl: f2 } = scriptedFetch([NO_STYLES, lost, { status: 200, body: { styles: 'none' } }]);
    const after = await createStyle(
      { name: 'Night', templateId: TEMPLATE_BASIC_1 },
      { ...testDeps(), fetchImpl: f2, sleep: fakeSleep().sleep }
    );
    expect(isErrorResponse(after) && after.error).toMatch(
      /^It is not known whether the style was created\. .*\(The style list answer holds no list of styles\)/
    );
  });

  it('ends within one call budget: a create is not sent late, and a check with no time left says so', async () => {
    /** A scripted fetch whose calls take the given milliseconds, one entry per call, on its own clock. */
    const timed = (script: Parameters<typeof scriptedFetch>[0], elapsed: number[]) => {
      const clock = { t: 5_000_000 };
      const { fetchImpl, calls } = scriptedFetch(script);
      let i = 0;
      const slow = ((...args: Parameters<typeof fetch>) => {
        clock.t += elapsed[i++] ?? 0;
        return fetchImpl(...args);
      }) as typeof fetch;
      return { deps: { ...testDeps(), fetchImpl: slow, sleep: fakeSleep().sleep, now: () => clock.t }, calls, clock };
    };
    const create = (deps: Parameters<typeof createStyle>[1]) =>
      createStyle({ name: 'Night', templateId: TEMPLATE_BASIC_1 }, deps);

    // The list read before the create takes 48 s: the create is not sent with 2 s to go.
    const slowList = timed([NO_STYLES, { status: 201, body: SUMMARY_1 }], [48_000]);
    const notSent = await create(slowList.deps);
    expect(slowList.calls.map((c) => c.method)).toEqual(['GET']);
    expect(notSent).toMatchObject({ code: 'timeout', sent: false });
    expect(isErrorResponse(notSent) && notSent.error).toBe(
      'Could not create the style: The request was not sent: this tool call had no time left for it (a call ends ' +
        'within 50 seconds). It changed nothing.'
    );

    // The create's answer is lost after 40 s more: no time is left to look, and the outcome is reported as unknown.
    const lostLate = timed(
      [NO_STYLES, { status: 0, throws: new TypeError('fetch failed') }, { status: 200, body: { styles: [] } }],
      [8_000, 40_000]
    );
    const unknown = await create(lostLate.deps);
    expect(lostLate.calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    const said = isErrorResponse(unknown) ? unknown.error : '';
    expect(said).toMatch(/^It is not known whether the style was created\./);
    expect(said).toContain(
      'and so did the check that followed (it was not sent: this tool call had no time left for it).'
    );
    expect(said).not.toContain('It changed nothing');
    expect(said).toContain('Call list_styles and look for the name before calling create_style again.');
    // The whole call stayed inside its budget.
    expect(lostLate.clock.t - 5_000_000).toBeLessThanOrEqual(50_000);

    // With time in hand, the same sequence still reads the list afterwards.
    const lostEarly = timed(
      [NO_STYLES, { status: 0, throws: new TypeError('fetch failed') }, { status: 200, body: { styles: [] } }],
      [1_000, 5_000, 1_000]
    );
    const looked = await create(lostEarly.deps);
    expect(lostEarly.calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    expect(isErrorResponse(looked) && looked.error).toMatch(/^The style was probably not created:/);
  });

  it('keeps time to look for the style when the answer to a create sent late is lost', async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    try {
      // Writes are paced 20 s, and the create's answer never comes: it ends on its own timeout.
      const { fetchImpl, calls } = timedFetch([
        { ms: 100, status: 200, body: { styles: [] } },
        'hang',
        { ms: 1_000, status: 200, body: { styles: [] } },
      ]);
      const pending = createStyle(
        { name: 'Night', templateId: TEMPLATE_BASIC_1 },
        { ...testDeps(), limiter: pacedWrites(20_000), fetchImpl }
      );
      await vi.runAllTimersAsync();
      const res = await pending;
      // The create's timeout left 10 s, so the list was read and the answer is known.
      expect(calls).toEqual(['GET', 'POST', 'GET']);
      expect(isErrorResponse(res) && res.error).toMatch(/^The style was probably not created:/);
      expect(Date.now() - 5_000_000).toBeLessThanOrEqual(50_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the outcome is unknown when the list could not be read before a create whose answer was lost', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 401, body: { code: 'key_invalid', message: 'x' } },
      { status: 0, throws: new TypeError('fetch failed') },
    ]);
    const res = await createStyle(
      { name: 'Night', templateId: TEMPLATE_BASIC_1 },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    // Without the first list a new style cannot be told from an older one: nothing is taken.
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    const said = isErrorResponse(res) ? res.error : '';
    expect(said).toMatch(/^It is not known whether the style was created\. The create request failed \(/);
    expect(said).toContain('the style list could not be read before it (');
    expect(said).toContain('Call list_styles and look for the name before calling create_style again.');
    expect(isErrorResponse(res) && res.code).toBe('network');
  });
});

describe('replaceStyleContent and updateStyleDetails', () => {
  it('PUT sends the envelope and returns the receipt', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { id: STYLE_ID, version: 'v2', updated: 1768903233 } },
    ]);
    const res = await replaceStyleContent(
      { id: STYLE_ID, baseVersion: VERSION_1, data: MINIMAL_DOCUMENT },
      { ...testDeps(), fetchImpl }
    );
    expect(calls[0].method).toBe('PUT');
    expect(calls[0].body).toEqual({ baseVersion: VERSION_1, data: MINIMAL_DOCUMENT });
    expect(!isErrorResponse(res) && res.version).toBe('v2');
    expect(!isErrorResponse(res) && res.updated).toBe('2026-01-20T10:00:33.000Z');
  });

  it('PATCH sends only the given fields', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: { ...SUMMARY_1, description: '' } }]);
    const res = await updateStyleDetails(
      { id: STYLE_ID, baseVersion: VERSION_1, description: '' },
      { ...testDeps(), fetchImpl }
    );
    expect(calls[0].body).toEqual({ baseVersion: VERSION_1, description: '' });
    expect(!isErrorResponse(res) && res.description).toBe('');
  });

  it('PATCH surfaces a conflict with the current version', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 409, body: { code: 'conflict', message: 'x', details: { version: 'v7' } } },
    ]);
    const res = await updateStyleDetails(
      { id: STYLE_ID, baseVersion: VERSION_1, name: 'n' },
      { ...testDeps(), fetchImpl }
    );
    expect(isErrorResponse(res) && res.current_version).toBe('v7');
  });
});

describe('createStyle ambiguous outcomes', () => {
  it('treats a non-JSON 5xx on POST as ambiguous and checks the list', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      NO_STYLES,
      { status: 502, text: '<html>Bad gateway</html>' },
      { status: 200, body: { styles: [{ ...SUMMARY_1, name: 'Late' }] } },
    ]);
    const res = await createStyle(
      { name: 'Late', templateId: TEMPLATE_BASIC_1 },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    expect(!isErrorResponse(res) && res.style.name).toBe('Late');
  });

  it('does not treat a non-JSON 4xx as ambiguous', async () => {
    const { fetchImpl, calls } = scriptedFetch([NO_STYLES, { status: 413, text: '<html>Too large</html>' }]);
    const res = await createStyle({ name: 'x', data: MINIMAL_DOCUMENT }, { ...testDeps(), fetchImpl });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(isErrorResponse(res) && res.error).toMatch(/^Could not create the style:/);
  });

  it('says the outcome is unknown, not that a retry is safe, when the list check itself fails', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      NO_STYLES,
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 401, body: { code: 'key_invalid', message: 'x' } },
    ]);
    const res = await createStyle(
      { name: 'x', templateId: TEMPLATE_BASIC_1 },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    // Styles can share a name and cannot be deleted here: a second create on a guess could
    // leave a duplicate for good.
    const said = isErrorResponse(res) ? res.error : '';
    expect(said).toMatch(/^It is not known whether the style was created\./);
    expect(said).toContain('The create request failed (The Magic Lane portal could not be reached)');
    expect(said).toContain('MAGICLANE_SECRET_KEY');
    expect(said).toContain('Call list_styles and look for the name before calling create_style again.');
    expect(said).not.toContain('safe to call');
    // The create's own failure stays the code, and nothing was written after it.
    expect(isErrorResponse(res) && res.code).toBe('network');
    expect(isErrorResponse(res) && res.status_code).toBe(503);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
  });

  it('reports a list answer without a styles array as an error, not as no styles', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, body: {} },
      { status: 200, body: { styles: null } },
      { status: 200, body: { styles: [] } },
    ]);
    for (let i = 0; i < 2; i++) {
      const res = await listStyles({ limit: 5 }, { ...testDeps(), fetchImpl });
      expect(isErrorResponse(res) && res.error).toBe(
        'Could not list styles: The style list answer holds no list of styles'
      );
      expect(isErrorResponse(res) && res.code).toBe('non_json');
    }
    // An empty list is an account with no styles.
    const none = await listStyles({ limit: 5 }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(none) && none.total).toBe(0);
  });

  it('reports PUT and get failures with context', async () => {
    const { fetchImpl } = scriptedFetch([
      {
        status: 400,
        body: {
          code: 'invalid_style',
          message: 'x',
          details: { keyword: 'required', args: { missing: 'icons_section' } },
        },
      },
      { status: 200, body: { ...SUMMARY_1 } },
    ]);
    const put = await replaceStyleContent(
      { id: STYLE_ID, baseVersion: VERSION_1, data: MINIMAL_DOCUMENT },
      { ...testDeps(), fetchImpl }
    );
    expect(isErrorResponse(put) && put.error).toMatch(/^Could not save the style: .*icons_section/);
    const got = await getStyle({ id: STYLE_ID, includeData: true }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(got) && got.sections).toEqual([]);
  });

  it('PATCH sends name, tags and purposes when given', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: SUMMARY_1 }]);
    await updateStyleDetails(
      { id: STYLE_ID, baseVersion: VERSION_1, name: 'n', tags: ['a'], purposes: ['browse'] },
      { ...testDeps(), fetchImpl }
    );
    expect(calls[0].body).toEqual({ baseVersion: VERSION_1, name: 'n', tags: ['a'], purposes: ['browse'] });
  });
});

describe('styles service, remaining paths', () => {
  it('wraps a list failure', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 401, body: { code: 'key_invalid', message: 'x' } }]);
    const r = await listStyles({ limit: 50 }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(r) && r.error).toMatch(/^Could not list styles: /);
    expect(isErrorResponse(r) && r.code).toBe('key_invalid');
  });

  it('create sends purposes in the follow-up PATCH', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      NO_STYLES,
      { status: 201, body: SUMMARY_1 },
      { status: 200, body: { ...SUMMARY_1, purposes: ['browse'], version: 'v2' } },
    ]);
    const res = await createStyle(
      { name: 'Basic 1', templateId: TEMPLATE_BASIC_1, purposes: ['browse'] },
      { ...testDeps(), fetchImpl }
    );
    expect(calls[2].body).toEqual({ baseVersion: VERSION_1, purposes: ['browse'] });
    expect(!isErrorResponse(res) && res.detailsApplied).toBe(true);
  });
});

describe('saves whose outcome is unclear are settled by reading the style back', () => {
  const lost = { status: 0, throws: new TypeError('fetch failed') };
  const conflict = { status: 409, body: { code: 'conflict', message: 'x', details: { version: VERSION_2 } } };
  const deps = (script: Parameters<typeof scriptedFetch>[0]) => {
    const { fetchImpl, calls } = scriptedFetch(script);
    return { deps: { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }, calls };
  };
  const put = (d: ReturnType<typeof deps>['deps']) =>
    replaceStyleContent({ id: STYLE_ID, baseVersion: VERSION_1, data: VALID_DOCUMENT }, d);
  // The same document with its keys in another order: the portal need not keep the order.
  const reordered = Object.fromEntries(Object.entries(VALID_DOCUMENT).reverse());

  it('a PUT whose answer was lost twice is reported saved when the style holds the document', async () => {
    const { deps: d, calls } = deps([
      lost,
      lost,
      { status: 200, body: { ...SUMMARY_1, version: VERSION_2, data: reordered } },
    ]);
    const res = await put(d);
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'PUT', 'GET']);
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res).toMatchObject({ id: STYLE_ID, version: VERSION_2, saved: true });
    expect(res.note).toMatch(/^The answer was lost \(.*\), but reading the style back confirmed the change\. Saved/);
  });

  it('settles a save within the time of one call: the read-back is not left for after the client gave up', async () => {
    /** A fetch whose answers take the given times on a clock of its own. */
    const timed = (script: Parameters<typeof scriptedFetch>[0], took: number[]) => {
      const clock = { t: 5_000_000 };
      const { fetchImpl, calls } = scriptedFetch(script);
      const slow = ((...args: Parameters<typeof fetch>) => {
        clock.t += took.shift() ?? 0;
        return fetchImpl(...args);
      }) as typeof fetch;
      return { clock, calls, deps: { ...testDeps(), fetchImpl: slow, sleep: fakeSleep().sleep, now: () => clock.t } };
    };
    const holds = { status: 200, body: { ...SUMMARY_1, version: VERSION_2, data: VALID_DOCUMENT } };

    // The save times out at 30 s and its retry 9 s later: the read-back still fits, and settles it.
    const slowSave = timed([lost, lost, holds], [30_000, 9_000, 5_000]);
    const settled = await put(slowSave.deps);
    expect(slowSave.calls.map((c) => c.method)).toEqual(['PUT', 'PUT', 'GET']);
    expect(settled).toMatchObject({ saved: true, version: VERSION_2 });
    expect(slowSave.clock.t - 5_000_000).toBeLessThanOrEqual(50_000);

    // The save's answer is lost after 38 s: no retry is sent, so that the read-back has its time.
    const noRetry = timed([lost, holds], [38_000, 5_000]);
    expect(await put(noRetry.deps)).toMatchObject({ saved: true });
    expect(noRetry.calls.map((c) => c.method)).toEqual(['PUT', 'GET']);

    // No time is left for the read-back: the outcome is not known, and the answer does not say "nothing changed".
    const none = timed([lost, holds], [47_000]);
    const unknown = await put(none.deps);
    expect(none.calls.map((c) => c.method)).toEqual(['PUT']);
    if (!isErrorResponse(unknown)) throw new Error('expected an error');
    expect(unknown.code).toBe('network');
    expect(unknown.sent).toBeUndefined();
    expect(unknown.error).toMatch(/^It is not known whether the change was saved: /);
    expect(unknown.error).toContain(
      'reading the style back failed too (it was not sent: this tool call had no time left for it). Read it with ' +
        'get_style and compare before saving again.'
    );
    expect(unknown.error).not.toContain('It changed nothing');

    // The same holds for the details: one deadline for the PATCH and its read-back.
    const details = timed([lost, { status: 200, body: { ...SUMMARY_1, name: 'Night II' } }], [38_000, 5_000]);
    const renamed = await updateStyleDetails({ id: STYLE_ID, baseVersion: VERSION_1, name: 'Night II' }, details.deps);
    expect(details.calls.map((c) => c.method)).toEqual(['PATCH', 'GET']);
    expect(!isErrorResponse(renamed) && renamed.name).toBe('Night II');
  });

  it('knows a saved document whose keys come back in another order, also keys that a language sorts as equal', async () => {
    // The same letter written in two ways: different keys, which a comparison by language calls equal.
    const composed = '\u00e0';
    const combined = 'a\u0300';
    expect(composed.localeCompare(combined)).toBe(0);
    const sent = { ...VALID_DOCUMENT, metadata: { [composed]: 1, [combined]: 2, b: 3 } };
    const back = { ...VALID_DOCUMENT, metadata: { b: 3, [combined]: 2, [composed]: 1 } };
    const { deps: d } = deps([lost, lost, { status: 200, body: { ...SUMMARY_1, version: VERSION_2, data: back } }]);
    const res = await replaceStyleContent({ id: STYLE_ID, baseVersion: VERSION_1, data: sent }, d);
    expect(res).toMatchObject({ saved: true, version: VERSION_2 });

    // Another value under one of them is another document.
    const other = { ...VALID_DOCUMENT, metadata: { b: 3, [combined]: 1, [composed]: 2 } };
    const { deps: d2 } = deps([lost, lost, { status: 200, body: { ...SUMMARY_1, version: VERSION_2, data: other } }]);
    const differs = await replaceStyleContent({ id: STYLE_ID, baseVersion: VERSION_1, data: sent }, d2);
    expect(isErrorResponse(differs) && differs.error).toContain('probably not saved');
  });

  it('a PUT whose answer was lost is reported probably not saved when the style differs', async () => {
    const { deps: d } = deps([lost, lost, { status: 200, body: { ...SUMMARY_1, data: MINIMAL_DOCUMENT } }]);
    const res = await put(d);
    const said = isErrorResponse(res) ? res.error : '';
    expect(said).toMatch(/^Could not save the style: /);
    expect(said).toContain('Reading the style back did not show the change, so it was probably not saved');
    expect(isErrorResponse(res) && res.code).toBe('network');
  });

  it('a PUT refused by a server in front of the portal is reported as refused: sent once, not read back', async () => {
    // A style too large for a proxy's body limit: a web page with 413, not the portal's JSON.
    const { deps: d, calls } = deps([
      { status: 413, text: '<html><h1>413 Request Entity Too Large</h1></html>' },
      { status: 200, body: { ...SUMMARY_1, data: MINIMAL_DOCUMENT } },
    ]);
    const res = await put(d);
    expect(calls.map((c) => c.method)).toEqual(['PUT']);
    const said = isErrorResponse(res) ? res.error : '';
    expect(said).toMatch(/^Could not save the style: The request was refused \(HTTP 413\)/);
    expect(said).toContain('The request body is larger than that server accepts');
    expect(said).toContain('It was not carried out');
    expect(said).not.toMatch(/probably not saved|slow save/);
    expect(res).toMatchObject({ code: 'non_json', status_code: 413 });
    expect(isErrorResponse(res) && res.attempts).toBeUndefined();
  });

  it('a style without a version is not taken as saved', async () => {
    const { deps: d } = deps([
      lost,
      lost,
      { status: 200, body: { ...SUMMARY_1, version: null, data: VALID_DOCUMENT } },
    ]);
    expect(isErrorResponse(await put(d))).toBe(true);
  });

  it('a conflict on the second attempt is the first attempt’s own save when the style holds the document', async () => {
    const { deps: d, calls } = deps([
      lost,
      conflict,
      { status: 200, body: { ...SUMMARY_1, version: VERSION_2, data: VALID_DOCUMENT } },
    ]);
    const res = await put(d);
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'PUT', 'GET']);
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res.version).toBe(VERSION_2);
    expect(res.note).toMatch(/^The first attempt failed and was sent again; the second was refused as a conflict/);
  });

  it('after a conflict on the second attempt, never says that nothing was saved: the first attempt may have saved', async () => {
    // The style read back does not hold the document, and is at a version of its own.
    const other = { ...SUMMARY_1, version: 'v9', data: MINIMAL_DOCUMENT };
    const { deps: d, calls } = deps([lost, conflict, { status: 200, body: other }]);
    const res = await put(d);
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'PUT', 'GET']);
    if (!isErrorResponse(res)) throw new Error('expected an error');
    expect(res.code).toBe('conflict');
    expect(res.attempts).toBe(2);
    // The version to read and save with is the one the style has now.
    expect(res.current_version).toBe('v9');
    expect(res.error).toBe(
      'Could not save the style: the request was sent twice, and the second attempt was refused as a conflict. The ' +
        'style does not hold the change now: either it was never saved, or the first attempt saved it and someone ' +
        'saved over it since. Read the style again with get_style (it is at version "v9"), check what it holds, and ' +
        'save again with its version as baseVersion.'
    );
    expect(res.error).not.toContain('Nothing was saved');

    // A style read back without a version: the conflict's own is given.
    const { deps: d2 } = deps([lost, conflict, { status: 200, body: { ...other, version: null } }]);
    const unversioned = await put(d2);
    expect(isErrorResponse(unversioned) && unversioned.current_version).toBe(VERSION_2);
    expect(isErrorResponse(unversioned) && unversioned.error).toContain(`(it is at version "${VERSION_2}")`);

    // Neither names a version: none is quoted.
    const bare = { status: 409, body: { code: 'conflict', message: 'x' } };
    const { deps: d3 } = deps([lost, bare, { status: 200, body: { ...other, version: null } }]);
    const none = await put(d3);
    if (!isErrorResponse(none)) throw new Error('expected an error');
    expect(none.current_version).toBeUndefined();
    expect(none.error).toContain('Read the style again with get_style, check what it holds');
    expect(none.error).not.toContain('Nothing was saved');
  });

  it('a conflict on the first attempt is certain and is not read back', async () => {
    const { deps: d, calls } = deps([conflict]);
    const res = await put(d);
    expect(calls.map((c) => c.method)).toEqual(['PUT']);
    expect(isErrorResponse(res) && res.code).toBe('conflict');
  });

  it('says the outcome is not known when the style cannot be read back', async () => {
    const notFound = { status: 404, body: { code: 'style_not_found', message: 'x' } };
    const { deps: d1 } = deps([lost, lost, notFound]);
    const once = await put(d1);
    const said = isErrorResponse(once) ? once.error : '';
    expect(said).toMatch(/^It is not known whether the change was saved: the request was sent twice: /);
    expect(said).toContain('and reading the style back failed too (');
    expect(said).not.toContain('Nothing was saved');
    expect(isErrorResponse(once) && once.code).toBe('network');

    // A PATCH answered with an empty 2xx was not retried: it was sent once.
    const { deps: d2 } = deps([{ status: 200, text: '' }, notFound]);
    const patched = await updateStyleDetails({ id: STYLE_ID, baseVersion: VERSION_1, name: 'Night' }, d2);
    expect(isErrorResponse(patched) && patched.error).toMatch(
      /^It is not known whether the change was saved: the attempt to edit the style details failed \(The portal accepted/
    );
  });

  it('a PATCH whose answer was lost is confirmed by the fields sent: tags in their order, purposes as a set', async () => {
    const saved = { ...SUMMARY_1, name: 'Night', tags: ['a', 'b'], purposes: ['browse'], version: VERSION_2 };
    const { deps: d, calls } = deps([lost, lost, { status: 200, body: { ...saved, data: MINIMAL_DOCUMENT } }]);
    const res = await updateStyleDetails(
      { id: STYLE_ID, baseVersion: VERSION_1, name: 'Night', tags: ['a', 'b'], purposes: ['browse', 'browse'] },
      d
    );
    expect(calls.map((c) => c.method)).toEqual(['PATCH', 'PATCH', 'GET']);
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res).toMatchObject({ name: 'Night', version: VERSION_2 });
    expect(res.note).toMatch(/^The answer was lost/);
    expect(res).not.toHaveProperty('data');

    const { deps: d2 } = deps([lost, lost, { status: 200, body: { ...saved, name: 'Day' } }]);
    const notSaved = await updateStyleDetails({ id: STYLE_ID, baseVersion: VERSION_1, name: 'Night' }, d2);
    expect(isErrorResponse(notSaved) && notSaved.error).toMatch(/^Could not edit the style details: .*probably not/);

    // Tags in another order are a change of their own: the style still has the old order.
    const { deps: d3 } = deps([lost, lost, { status: 200, body: saved }]);
    const reorder = await updateStyleDetails({ id: STYLE_ID, baseVersion: VERSION_1, tags: ['b', 'a'] }, d3);
    expect(isErrorResponse(reorder) && reorder.error).toContain('it was probably not saved');
    // Purposes in another order are the same purposes; a style that shows none does not hold them.
    const both = { ...saved, purposes: ['satellite', 'browse'] };
    const { deps: d4 } = deps([lost, lost, { status: 200, body: both }]);
    const same = await updateStyleDetails(
      { id: STYLE_ID, baseVersion: VERSION_1, purposes: ['browse', 'satellite'] },
      d4
    );
    expect(isErrorResponse(same)).toBe(false);
    const { deps: d5 } = deps([lost, lost, { status: 200, body: { ...saved, purposes: undefined } }]);
    const none = await updateStyleDetails({ id: STYLE_ID, baseVersion: VERSION_1, purposes: ['browse'] }, d5);
    expect(isErrorResponse(none) && none.error).toContain('it was probably not saved');
  });

  it("confirms a save the style holds after a refusal on the second attempt, without the refusal's verdict", async () => {
    const invalid = {
      status: 400,
      body: { code: 'invalid_style', message: 'x', details: { missing: ['icons_section'] } },
    };
    const { deps: d } = deps([
      lost,
      invalid,
      { status: 200, body: { ...SUMMARY_1, version: VERSION_2, data: VALID_DOCUMENT } },
    ]);
    const res = await put(d);
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res).toMatchObject({ saved: true, version: VERSION_2 });
    // The style holds the document, so the note must not say that nothing was saved.
    expect(res.note).toMatch(/^The answer was lost \(/);
    expect(res.note).not.toContain('Nothing was saved');
    expect(res.note).toContain('), but reading the style back confirmed the change.');
  });

  it("cuts the verdict off a long message of the portal's without a slow search", async () => {
    // A message of spaces: a pattern that looks for the verdict at its end would take minutes on it.
    const long = { status: 400, body: { code: 'invalid_request', message: `x${' '.repeat(200_000)}y` } };
    const { deps: d } = deps([lost, long, { status: 200, body: { ...SUMMARY_1, data: MINIMAL_DOCUMENT } }]);
    const started = Date.now();
    const res = await put(d);
    // Seconds to spare: the slow search took over twenty on this message.
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(isErrorResponse(res) && res.error).toContain('it was probably not saved');
  });

  it('says once that a change was probably not saved, with one full stop and no verdict against it', async () => {
    // The answer was lost twice, and the style read back does not hold the document.
    const { deps: d1 } = deps([lost, lost, { status: 200, body: { ...SUMMARY_1, data: MINIMAL_DOCUMENT } }]);
    const twice = await put(d1);
    const ending =
      '. Reading the style back did not show the change, so it was probably not saved; a slow save can still ' +
      'land, so read it with get_style before saving again.';
    if (!isErrorResponse(twice)) throw new Error('expected an error');
    expect(twice.error).toMatch(
      /^Could not save the style: the request was sent twice, and the second attempt failed \(/
    );
    expect(twice.error.endsWith(`)${ending}`)).toBe(true);
    expect(twice.error).not.toContain('..');

    // Sent once: an answer the portal accepted but that could not be read, whose message ends with no full stop.
    const { deps: d2 } = deps([
      { status: 200, text: '' },
      { status: 200, body: { ...SUMMARY_1, name: 'Day' } },
    ]);
    const once = await updateStyleDetails({ id: STYLE_ID, baseVersion: VERSION_1, name: 'Night' }, d2);
    if (!isErrorResponse(once)) throw new Error('expected an error');
    expect(once.error).toMatch(/^Could not edit the style details: The portal accepted the request \(HTTP 200\)/);
    expect(once.error.endsWith(`not JSON${ending}`)).toBe(true);
    expect(once.error).not.toContain('..');

    // Refused as invalid on the second attempt: "Nothing was saved" is not said beside "a slow save can still land".
    const invalid = {
      status: 400,
      body: { code: 'invalid_style', message: 'x', details: { missing: ['icons_section'] } },
    };
    const { deps: d3 } = deps([lost, invalid, { status: 200, body: { ...SUMMARY_1, data: MINIMAL_DOCUMENT } }]);
    const refused = await put(d3);
    if (!isErrorResponse(refused)) throw new Error('expected an error');
    expect(refused.code).toBe('invalid_style');
    expect(refused.error).toMatch(
      /^Could not save the style: the request was sent twice, and the second attempt failed \(/
    );
    expect(refused.error).not.toContain('Nothing was saved');
    expect(refused.error).not.toContain('..');
    expect(refused.error.endsWith(`)${ending}`)).toBe(true);
  });

  it('a definite PATCH failure is reported as it is', async () => {
    const { deps: d, calls } = deps([{ status: 404, body: { code: 'style_not_found', message: 'x' } }]);
    const res = await updateStyleDetails({ id: STYLE_ID, baseVersion: VERSION_1, name: 'Night' }, d);
    expect(calls).toHaveLength(1);
    expect(isErrorResponse(res) && res.error).toMatch(/^Could not edit the style details: /);
  });

  it('after a create, a details write that may have landed is not reported as failed', async () => {
    const { deps: d } = deps([NO_STYLES, { status: 201, body: SUMMARY_1 }, lost, conflict]);
    const res = await createStyle({ name: 'Basic 1', templateId: TEMPLATE_BASIC_1, tags: ['mcp'] }, d);
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res.detailsApplied).toBe(false);
    expect(res.notes[0]).toMatch(/^The style was created \(id .*\) but it is not known whether its details were set/);
    expect(res.notes[0]).not.toContain('Nothing was saved');
  });
});

describe('a conflict after a first attempt that may have saved', () => {
  it('is not quoted as "Nothing was saved" when the style cannot be read back', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 409, body: { code: 'conflict', message: 'x', details: { version: VERSION_2 } } },
      { status: 404, body: { code: 'style_not_found', message: 'x' } },
    ]);
    const res = await replaceStyleContent(
      { id: STYLE_ID, baseVersion: VERSION_1, data: VALID_DOCUMENT },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    const said = isErrorResponse(res) ? res.error : '';
    expect(said).toContain('the second failed (a conflict: the style had changed since it was read)');
    expect(said).not.toContain('Nothing was saved');
    expect(isErrorResponse(res) && res.code).toBe('conflict');
  });
});
