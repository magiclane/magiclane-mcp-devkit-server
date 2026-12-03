/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  cleanDocMarkdown,
  clearStyleDocCache,
  docOutline,
  pageOverview,
  pickSections,
  readStyleDoc,
  STYLE_DOC_PAGES,
} from '../../src/services/style-docs.js';
import { STYLE_DOCS } from '../../src/config/constants.js';
import { isErrorResponse } from '../../src/types/index.js';
import { scriptedFetch } from '../fixtures/fake-fetch.js';
import { sampleDocMarkdown } from '../fixtures/style-docs.js';
import { withCallSignal } from '../../src/utils/call-signal.js';

const SITE = 'https://docs.fake.test';
const HOUR = 60 * 60 * 1000;
const page = (status = 200, title = 'Style file format') => ({ status, text: sampleDocMarkdown(title) });

describe('reference pages', () => {
  beforeEach(() => clearStyleDocCache());

  it('lists the format, data sources and layer types pages', () => {
    expect(STYLE_DOC_PAGES.map((p) => p.uri)).toEqual([
      'magiclane://docs/style-file-format',
      'magiclane://docs/map-data-sources',
      'magiclane://docs/layer-types-reference',
    ]);
    for (const p of STYLE_DOC_PAGES) {
      expect(p.url).toBe(`https://developer.magiclane.com/docs/guides/map-studio/reference/${p.slug}/`);
      expect(p.docsPath).toBe(`/docs/guides/map-studio/reference/${p.slug}.md`);
      expect(p.description).toContain(`Read live from ${p.url}`);
    }
  });

  it('strips the site chrome and makes links absolute', () => {
    const { text, updated } = cleanDocMarkdown(sampleDocMarkdown('Style file format'), SITE);
    expect(updated).toBe('October 13, 2026');
    expect(text.startsWith('# Style file format\n\nColours are ABGR integers.')).toBe(true);
    expect(text).not.toMatch(/Last updated|minutes read|<br \/>|Direct link to|\u200b/);
    expect(text).toContain(`](${SITE}/docs/guides/map-studio/reference/map-data-sources.md)`);
    expect(text).toContain('## Colours\n');
  });

  it('downloads the .md page without the secret key and heads it with its origin', async () => {
    const { fetchImpl, calls } = scriptedFetch([page()]);
    const text = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    if (isErrorResponse(text)) throw new Error(text.error);
    expect(calls[0].url).toBe(`${SITE}/docs/guides/map-studio/reference/style-file-format.md`);
    expect(Object.keys(calls[0].headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    const [header, , title] = text.split('\n');
    expect(header).toMatch(/^> Read from https:\/\/developer\.magiclane\.com\/.+\/style-file-format\/ \(page updated/);
    expect(header).toContain('Related pages: "map-data-sources", "layer-types-reference" (get_style_reference');
    expect(header).toContain('magiclane://docs/<page>');
    expect(header).toContain('magiclane://schemas/engine-style');
    expect(header).not.toContain('"style-file-format"');
    expect(title).toBe('# Style file format');
  });

  it('accepts a page whose title follows some site chrome, and drops the chrome', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, text: 'Skip to main content\n\n' + sampleDocMarkdown('Style file format') },
    ]);
    const text = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    if (isErrorResponse(text)) throw new Error(text.error);
    expect(text).not.toContain('Skip to main content');
    expect(text.split('\n')[2]).toBe('# Style file format');
  });

  it('removes control and bidi characters from the page, which other people write', async () => {
    const hidden = `Use\u202e${String.fromCharCode(0x1b)}[2J this`;
    const { fetchImpl } = scriptedFetch([
      { status: 200, text: sampleDocMarkdown('Style file format') + `\n\n${hidden}\n` },
    ]);
    const text = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    if (isErrorResponse(text)) throw new Error(text.error);
    expect(text).toContain('Use[2J this');
    expect(text).not.toContain('\u202e');
    expect(text).not.toContain(String.fromCharCode(0x1b));
  });

  it('refuses an HTML page even when it contains a heading', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, text: '<!DOCTYPE html>\n# Style file format\n' }]);
    const res = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    expect(isErrorResponse(res) && res.error).toContain('not a Markdown page');
  });

  it('refuses a page whose title is too far down', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, text: 'x'.repeat(2500) + '\n# Style file format\n' }]);
    const res = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    expect(isErrorResponse(res) && res.error).toContain('not a Markdown page');
  });

  it('uses the page list from the constants', () => {
    expect(STYLE_DOC_PAGES.map((p) => p.slug)).toEqual([...STYLE_DOCS.PAGES]);
  });

  it('serves the cached copy within the hour and downloads again after it', async () => {
    let now = 1_000_000;
    const { fetchImpl, calls } = scriptedFetch([page(), page()]);
    const deps = { fetchImpl, siteUrl: SITE, now: () => now };
    await readStyleDoc('style-file-format', deps);
    now += HOUR - 1;
    await readStyleDoc('style-file-format', deps);
    expect(calls).toHaveLength(1);
    now += 2;
    await readStyleDoc('style-file-format', deps);
    expect(calls).toHaveLength(2);
  });

  it('serves the older copy when a new download fails', async () => {
    let now = 0;
    const { fetchImpl } = scriptedFetch([page(), { status: 503, text: 'down' }]);
    const deps = { fetchImpl, siteUrl: SITE, now: () => now };
    const first = await readStyleDoc('style-file-format', deps);
    now += 2 * HOUR;
    expect(await readStyleDoc('style-file-format', deps)).toBe(first);
  });

  it('after a failed download, serves the older copy for five minutes before it tries again', async () => {
    let now = 0;
    const newer = page().text.replace('# ', '# Newer ');
    const { fetchImpl, calls } = scriptedFetch([page(), { status: 503, text: 'down' }, { status: 200, text: newer }]);
    const deps = { fetchImpl, siteUrl: SITE, now: () => now };
    const first = await readStyleDoc('style-file-format', deps);
    now += 2 * HOUR;
    expect(await readStyleDoc('style-file-format', deps)).toBe(first);
    expect(calls).toHaveLength(2);
    // A site that hangs would cost each of these reads a whole timeout: they are not sent.
    now += 4 * 60 * 1000;
    expect(await readStyleDoc('style-file-format', deps)).toBe(first);
    expect(calls).toHaveLength(2);
    // Then the site is tried again, and the page it has now is served.
    now += 2 * 60 * 1000;
    expect(await readStyleDoc('style-file-format', deps)).toContain('# Newer ');
    expect(calls).toHaveLength(3);
  });

  it('serves the older copy when the body of a new download breaks off', async () => {
    let now = 0;
    const { fetchImpl: first } = scriptedFetch([page()]);
    const cached = await readStyleDoc('style-file-format', { fetchImpl: first, siteUrl: SITE, now: () => now });
    // The headers arrived, then the connection dropped while the body was read.
    const broken = (async () =>
      ({
        ok: true,
        status: 200,
        url: '',
        body: new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new TypeError('terminated'));
          },
        }),
      }) as unknown as Response) as typeof fetch;
    now += 2 * HOUR;
    expect(await readStyleDoc('style-file-format', { fetchImpl: broken, siteUrl: SITE, now: () => now })).toBe(cached);

    clearStyleDocCache();
    const res = await readStyleDoc('style-file-format', { fetchImpl: broken, siteUrl: SITE, now: () => now });
    expect(res).toMatchObject({ status_code: 502, code: 'network' });
    expect(isErrorResponse(res) && res.error).toContain('the answer broke off');
  });

  it('refuses a page a redirect brought from another site, and takes one from the same site', async () => {
    /** An answer that says it came from `url`, as fetch says after following a redirect. */
    const from = (url: string): typeof fetch =>
      (async () => {
        const text = new TextEncoder().encode(sampleDocMarkdown('Style file format'));
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(text);
            controller.close();
          },
          // The rest of a page from another site is not read; a cancel that fails changes nothing.
          cancel() {
            throw new Error('cannot cancel');
          },
        });
        const res = new Response(body, { status: 200 });
        Object.defineProperty(res, 'url', { value: url });
        return res;
      }) as typeof fetch;
    const other = await readStyleDoc('style-file-format', {
      fetchImpl: from('https://elsewhere.test/x.md'),
      siteUrl: SITE,
    });
    expect(isErrorResponse(other) && other.error).toContain(
      'the site sent it on to another site, https://elsewhere.test'
    );
    expect(isErrorResponse(other) && other.status_code).toBe(502);

    clearStyleDocCache();
    const same = await readStyleDoc('style-file-format', { fetchImpl: from(`${SITE}/docs/moved.md`), siteUrl: SITE });
    expect(same).toContain('# Style file format');
  });

  it('refuses a page larger than 2 MiB without reading all of it, and serves the older copy then', async () => {
    let now = 0;
    let pulled = 0;
    // An answer that never ends: 64 KiB at a time.
    const endless = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled++;
            controller.enqueue(new Uint8Array(64 * 1024).fill(0x61));
          },
          // A cancel that fails is no failure of the read: the page is refused all the same.
          cancel() {
            throw new Error('cannot cancel');
          },
        }),
        { status: 200 }
      )) as typeof fetch;
    const tooLarge = await readStyleDoc('style-file-format', { fetchImpl: endless, siteUrl: SITE, now: () => now });
    expect(isErrorResponse(tooLarge) && tooLarge.error).toContain('the answer is larger than 2 MiB');
    expect(pulled).toBeLessThan(40);

    const { fetchImpl: first } = scriptedFetch([page()]);
    const cached = await readStyleDoc('style-file-format', { fetchImpl: first, siteUrl: SITE, now: () => now });
    now += 2 * HOUR;
    expect(await readStyleDoc('style-file-format', { fetchImpl: endless, siteUrl: SITE, now: () => now })).toBe(cached);
  });

  it('takes an answer with no body as an empty page, which is not a Markdown page', async () => {
    const empty = (async () => new Response(null, { status: 200 })) as typeof fetch;
    const res = await readStyleDoc('style-file-format', { fetchImpl: empty, siteUrl: SITE });
    expect(isErrorResponse(res) && res.error).toContain('the answer was not a Markdown page');
  });

  it('reports a failed download with the page URL and the docs server path', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 404, text: 'not here' }]);
    const res = await readStyleDoc('map-data-sources', { fetchImpl, siteUrl: SITE });
    expect(isErrorResponse(res) && res.status_code).toBe(404);
    expect(isErrorResponse(res) && res.error).toContain('the site answered 404');
    expect(isErrorResponse(res) && res.error).toContain('https://developer.magiclane.com/docs/guides/map-studio/');
    expect(isErrorResponse(res) && res.error).toContain(
      'read_doc /docs/guides/map-studio/reference/map-data-sources.md'
    );
  });

  it('refuses an answer that is not a Markdown page', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, text: '<!DOCTYPE html><html></html>' }]);
    const res = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    expect(isErrorResponse(res) && res.error).toContain('not a Markdown page');
  });

  it('maps network failures and timeouts', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const { fetchImpl } = scriptedFetch([
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 0, throws: timeout },
    ]);
    const down = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    expect(isErrorResponse(down) && down.code).toBe('network');
    const slow = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    expect(isErrorResponse(slow) && slow.code).toBe('timeout');
  });

  it('waits at most the 50 s a call may take, however large HTTP_TIMEOUT_SECONDS is', async () => {
    const saved = process.env.HTTP_TIMEOUT_SECONDS;
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      // Unclamped, this made AbortSignal.timeout throw, and the read failed with a generic error.
      process.env.HTTP_TIMEOUT_SECONDS = '5000000';
      const { fetchImpl } = scriptedFetch([page()]);
      const text = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
      expect(isErrorResponse(text)).toBe(false);
      expect(timeout).toHaveBeenCalledWith(50_000);
    } finally {
      timeout.mockRestore();
      if (saved === undefined) delete process.env.HTTP_TIMEOUT_SECONDS;
      else process.env.HTTP_TIMEOUT_SECONDS = saved;
    }
  });

  it('ends the download when the tool call it belongs to is cancelled', async () => {
    const call = new AbortController();
    let given: AbortSignal | null | undefined;
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      given = init?.signal;
      call.abort();
      // As fetch does once its signal is aborted.
      if (given?.aborted) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
      return new Response(sampleDocMarkdown('Style file format'));
    }) as typeof fetch;
    const res = await withCallSignal(call.signal, () =>
      readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE })
    );
    // The signal the download got ends with the call's own, besides its timeout.
    expect(given?.aborted).toBe(true);
    expect(isErrorResponse(res)).toBe(true);
  });

  it('reports a network failure when fetch throws something that is not an Error', async () => {
    const fetchImpl = (async () => {
      throw 'offline';
    }) as unknown as typeof fetch;
    const res = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    expect(isErrorResponse(res) && res.code).toBe('network');
  });

  it('heads a page without a "Last updated" date with its source only', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, text: '# Style file format\n\nBody.\n' }]);
    const text = await readStyleDoc('style-file-format', { fetchImpl, siteUrl: SITE });
    if (isErrorResponse(text)) throw new Error(text.error);
    const header = text.split('\n')[0];
    expect(header).toMatch(/^> Read from https:\/\/developer\.magiclane\.com\/\S+\/style-file-format\/\. Links point/);
    expect(header).not.toContain('page updated');
  });

  it('knows only its three pages', async () => {
    const res = await readStyleDoc('nope', { siteUrl: SITE });
    expect(isErrorResponse(res) && res.status_code).toBe(404);
  });
});

describe('sections of a page', () => {
  const PAGE = [
    '> Read from somewhere.',
    '',
    '# Layer types reference',
    '',
    'Intro text.',
    '',
    '## Labels & points',
    '',
    '### Symbol (`symbol`)',
    'Symbol body.',
    '```json',
    '## Not a heading, inside code',
    '```',
    '### Symbol Group (`symbol group`)',
    'Group body.',
    '### Street (`street`)',
    'Street body.',
    '## Lines',
    '### Line (`line`)',
    'Line body.',
  ].join('\n');

  it('returns the introduction and every section whose heading matches', () => {
    const out = pickSections(PAGE, 'SYMBOL')!;
    expect(
      out.startsWith('> Read from somewhere.\n\n# Layer types reference\n\nIntro text.\n\n### Symbol (`symbol`)')
    ).toBe(true);
    expect(out).toContain('## Not a heading, inside code');
    expect(out).toContain('Group body.');
    expect(out).not.toContain('Street body.');
    expect(out).not.toContain('Line body.');
  });

  it('takes a ## section with its ### sections once', () => {
    const out = pickSections(PAGE, 'labels')!;
    expect(out).toContain('Symbol body.');
    expect(out).toContain('Street body.');
    expect(out).not.toContain('Line body.');
    expect(out.match(/### Symbol \(`symbol`\)/g)).toHaveLength(1);
  });

  it('ignores backticks in the query and returns undefined when nothing matches', () => {
    expect(pickSections(PAGE, '`line`')).toContain('Line body.');
    expect(pickSections(PAGE, 'polygon')).toBeUndefined();
  });

  it('outlines the headings outside code blocks', () => {
    expect(docOutline(PAGE)).toBe(
      [
        '- Labels & points',
        '  - Symbol (`symbol`)',
        '  - Symbol Group (`symbol group`)',
        '  - Street (`street`)',
        '- Lines',
        '  - Line (`line`)',
      ].join('\n')
    );
    const overview = pageOverview(PAGE);
    expect(overview.startsWith('> Read from somewhere.\n\n# Layer types reference\n\nIntro text.\n\n')).toBe(true);
    expect(overview).toContain('pass one as "section"');
    expect(overview).not.toContain('Symbol body.');
  });

  it('treats a page without ## headings as all introduction', () => {
    const flat = '> Read from somewhere.\n\n# Glossary\n\nOnly a paragraph.';
    expect(docOutline(flat)).toBe('');
    expect(pickSections(flat, 'paragraph')).toBeUndefined();
    expect(pageOverview(flat).startsWith(`${flat}\n\n`)).toBe(true);
  });
});
