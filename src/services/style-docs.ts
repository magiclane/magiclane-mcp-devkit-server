/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { HTTP_CONFIG, STYLE_DOCS, STYLE_SCHEMA } from '../config/constants.js';
import type { ErrorResponse } from '../types/index.js';
import { defaultTimeoutMs } from '../utils/requests.js';
import { logger } from '../utils/logger.js';
import { withoutHiddenCharacters } from '../utils/untrusted-text.js';
import { callSignal } from '../utils/call-signal.js';

/** One Magic Lane Studio reference page served as a resource. */
export interface StyleDocPage {
  slug: string;
  uri: string;
  title: string;
  /** Website URL of the page, for people and for agents with a web tool. */
  url: string;
  /** read_doc path on the Magic Lane MCP Docs Server. */
  docsPath: string;
  description: string;
}

/** One reference page, with its resource URI, website URL and docs path. */
function page(slug: string, title: string, description: string): StyleDocPage {
  const path = `${STYLE_DOCS.REFERENCE_PATH}/${slug}`;
  return {
    slug,
    uri: `${STYLE_DOCS.RESOURCE_URI_PREFIX}${slug}`,
    title,
    url: `${STYLE_DOCS.SITE_URL}${path}/`,
    docsPath: `${path}.md`,
    description: `${description} Read live from ${STYLE_DOCS.SITE_URL}${path}/.`,
  };
}

/** The reference pages, in the order the docs list them. */
export const STYLE_DOC_PAGES: readonly StyleDocPage[] = [
  page(
    'style-file-format',
    'Style file format',
    'How a style JSON document is built: sections, drawing order, layer fields, paint stop lists, ABGR colours, ' +
      'easings, filters, text, images and fonts. Read it before editing a style.'
  ),
  page(
    'map-data-sources',
    'Map data sources',
    'Which map data a layer draws, by layer type and sourcedata_id; the POI categories by metaCategoryID; the ' +
      'fields filters can use.'
  ),
  page(
    'layer-types-reference',
    'Layer types reference',
    'Every layer type and the paint properties each one accepts, with the help text Studio shows. Long; look up ' +
      'one type rather than reading it all.'
  ),
];

/** Lets tests replace the network, the clock and the site. */
export interface StyleDocDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  siteUrl?: string;
}

interface CachedPage {
  text: string;
  expires: number;
}

const cache = new Map<string, CachedPage>();

/** Empties the in-memory page cache (tests). */
export function clearStyleDocCache(): void {
  cache.clear();
}

/**
 * Strips the site chrome from a page's Markdown ("Last updated" line, heading permalinks)
 * and makes its site-relative links absolute.
 */
export function cleanDocMarkdown(markdown: string, siteUrl: string): { text: string; updated: string | null } {
  const updated = /Last updated:[\s\S]*?([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(markdown)?.[1] ?? null;
  const text = markdown
    .replace(/\r\n/g, '\n')
    .replace(/^Last updated:[\s\S]*?minutes? read\s*(?:<br \/>\s*)*/m, '')
    .replace(/\[\u200b?\]\(#[^)\s]*(?: "[^"]*")?\)/g, '')
    .replace(/\]\(\/docs\//g, `](${siteUrl}/docs/`)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, updated };
}

/** The error of a page that could not be read, with where else to read it. */
function failure(doc: StyleDocPage, reason: string, status: number, code?: 'network' | 'timeout'): ErrorResponse {
  return {
    error:
      `Could not read the "${doc.title}" page from the Magic Lane website (${reason}). Open ${doc.url} with a ` +
      `web tool, or read_doc ${doc.docsPath} on the Magic Lane MCP Docs Server.`,
    status_code: status,
    ...(code ? { code } : {}),
  };
}

/**
 * Returns the Markdown of one reference page, headed by where it came from. Downloads it on
 * the first read and again once the cached copy is older than CACHE_TTL_MS; when a download
 * fails, an older copy is served if there is one, and goes on being served for
 * RETRY_AFTER_FAILURE_MS before the next try, so that a site that hangs costs one timeout in that
 * time, not one for every read. Sends no secret key.
 */
export async function readStyleDoc(slug: string, deps: StyleDocDeps = {}): Promise<string | ErrorResponse> {
  const doc = STYLE_DOC_PAGES.find((p) => p.slug === slug);
  if (!doc) return { error: `There is no reference page "${slug}".`, status_code: 404 };

  const site = (deps.siteUrl ?? STYLE_DOCS.SITE_URL).replace(/\/+$/, '');
  const now = (deps.now ?? Date.now)();
  const key = `${site}|${slug}`;
  const cached = cache.get(key);
  if (cached && cached.expires > now) return cached.text;

  const fetched = await download(doc, site, deps.fetchImpl ?? fetch);
  if (typeof fetched !== 'string') {
    if (cached) {
      logger.warn(`Serving an older copy of ${doc.slug}: ${fetched.error}`);
      cache.set(key, { text: cached.text, expires: now + STYLE_DOCS.RETRY_AFTER_FAILURE_MS });
      return cached.text;
    }
    return fetched;
  }
  cache.set(key, { text: fetched, expires: now + STYLE_DOCS.CACHE_TTL_MS });
  return fetched;
}

/**
 * The body of an answer as text, read up to STYLE_DOCS.MAX_PAGE_BYTES, or 'too large' when it is
 * longer. Read as UTF-8, as `Response.text()` reads it. A read that fails throws, as `text()` does.
 */
async function cappedText(res: Response): Promise<string | 'too large'> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > STYLE_DOCS.MAX_PAGE_BYTES) {
      // Nothing more of it is wanted: the rest of the answer is not read.
      void reader.cancel().catch(() => {});
      return 'too large';
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The origin an answer came from when a redirect took it away from `site`, or undefined. The
 * page is the website's own text, read by the model: a page from another site is not taken.
 */
function otherOrigin(res: Response, site: string): string | undefined {
  // A response a test builds has no address; a real fetch always says where the answer came from.
  if (!res.url) return undefined;
  const origin = new URL(res.url).origin;
  return origin === new URL(site).origin ? undefined : origin;
}

/** Downloads one page and returns its Markdown, cleaned and headed by its origin. */
async function download(doc: StyleDocPage, site: string, fetchImpl: typeof fetch): Promise<string | ErrorResponse> {
  const url = `${site}${doc.docsPath}`;
  // The read ends at its timeout, or when the tool call it belongs to is cancelled.
  const cancel = callSignal();
  const timeout = AbortSignal.timeout(defaultTimeoutMs());
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'text/markdown, text/plain;q=0.9', 'User-Agent': HTTP_CONFIG.USER_AGENT },
      signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout,
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'AbortError' || name === 'TimeoutError') return failure(doc, 'timed out', 408, 'timeout');
    return failure(doc, 'the site could not be reached', 502, 'network');
  }
  if (!res.ok) return failure(doc, `the site answered ${res.status}`, res.status);
  const elsewhere = otherOrigin(res, site);
  if (elsewhere !== undefined) {
    void res.body?.cancel().catch(() => {});
    return failure(doc, `the site sent it on to another site, ${elsewhere}`, 502);
  }
  let body: string;
  try {
    const text = await cappedText(res);
    if (text === 'too large') {
      return failure(doc, `the answer is larger than ${STYLE_DOCS.MAX_PAGE_BYTES / (1024 * 1024)} MiB`, 502);
    }
    body = text;
  } catch {
    // A body that broke off is a failed download too, so an older copy can still be served.
    return failure(doc, 'the answer broke off', 502, 'network');
  }

  const { text: cleaned, updated } = cleanDocMarkdown(body, site);
  // The page's "# Title" may follow some site chrome; it marks where the page starts.
  const titleAt = cleaned.search(/^# \S/m);
  if (/^\s*<(?:!doctype|html)/i.test(cleaned) || titleAt < 0 || titleAt > TITLE_SEARCH_CHARS) {
    return failure(doc, 'the answer was not a Markdown page', 502);
  }
  // The page is written by other people and reaches the model: no hidden or reordering characters.
  const text = withoutHiddenCharacters(cleaned.slice(titleAt));

  const others = STYLE_DOC_PAGES.filter((p) => p !== doc).map((p) => `"${p.slug}"`);
  const header =
    `> Read from ${doc.url}${updated ? ` (page updated ${updated})` : ''}. Links point to the website. ` +
    `Related pages: ${others.join(', ')} (get_style_reference, or resources ${STYLE_DOCS.RESOURCE_URI_PREFIX}<page>); ` +
    `the JSON Schema is resource ${STYLE_SCHEMA.RESOURCE_URI}.`;
  return `${header}\n\n${text}\n`;
}

/** How far into a downloaded page its "# Title" heading may sit. */
const TITLE_SEARCH_CHARS = 2000;

interface DocHeading {
  level: number;
  text: string;
  line: number;
}

/** The ## and ### headings of a page, ignoring lines inside code blocks. */
function headingsOf(lines: string[]): DocHeading[] {
  const found: DocHeading[] = [];
  let inCode = false;
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) {
      inCode = !inCode;
      return;
    }
    const m = inCode ? null : /^(#{2,3}) (.+)$/.exec(line);
    if (m) found.push({ level: m[1].length, text: m[2].trim(), line: i });
  });
  return found;
}

/** Everything up to the first ## heading: the source line, the title and the introduction. */
function introOf(lines: string[], headings: DocHeading[]): string[] {
  return lines.slice(0, headings[0]?.line ?? lines.length);
}

/** The page's ## and ### headings, one per line, indented by level. */
export function docOutline(page: string): string {
  return headingsOf(page.split('\n'))
    .map((h) => `${h.level === 3 ? '  ' : ''}- ${h.text}`)
    .join('\n');
}

/**
 * The page's introduction followed by every ## or ### section whose heading contains
 * `query` (case-insensitive, backticks ignored), each up to the next heading of the same or
 * a higher level. Undefined when no heading matches.
 */
export function pickSections(page: string, query: string): string | undefined {
  const lines = page.split('\n');
  const headings = headingsOf(lines);
  const norm = (s: string): string => s.replace(/`/g, '').trim().toLowerCase();
  const wanted = norm(query);
  const picked: string[] = [];
  let coveredUntil = -1;
  headings.forEach((h, i) => {
    if (h.line < coveredUntil || !norm(h.text).includes(wanted)) return;
    const next = headings.slice(i + 1).find((n) => n.level <= h.level);
    const end = next?.line ?? lines.length;
    picked.push(lines.slice(h.line, end).join('\n').trimEnd());
    coveredUntil = end;
  });
  if (picked.length === 0) return undefined;
  return `${introOf(lines, headings).join('\n').trimEnd()}\n\n${picked.join('\n\n')}\n`;
}

/** The page's introduction followed by its outline, for pages too long to return whole. */
export function pageOverview(page: string): string {
  const lines = page.split('\n');
  const intro = introOf(lines, headingsOf(lines)).join('\n').trimEnd();
  return `${intro}\n\nThis page is long. Its sections are listed below; pass one as "section" to read it.\n\n${docOutline(page)}\n`;
}
