/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type { TestContext } from 'vitest';
import type { z, ZodType } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  hasLiveSecretKey,
  hasLiveOfflineMapsKeys,
  offlineMapsLiveTestsEnabled,
  toolsetChosen,
} from '../globalSetup.js';
import { withoutResultCheck } from '../output-schema-check.js';
import { listTemplates } from '../../src/services/templates.js';
import { listStyles, getStyle } from '../../src/services/styles.js';
import { validateStyleDocument } from '../../src/services/style-validation.js';
import { isErrorResponse } from '../../src/types/index.js';
import type { ErrorResponse } from '../../src/types/index.js';
import { readStyleDoc, STYLE_DOC_PAGES } from '../../src/services/style-docs.js';
import { createTools } from '../../src/tools/index.js';
import type { Toolset } from '../../src/config/toolsets.js';
import { offlineFetch } from '../../src/utils/offline-requests.js';
import { API_KEY_LIMITS, OFFLINE_MAPS_API } from '../../src/config/constants.js';
import {
  ListOfflineMapsResultSchema,
  MapVersionsResultSchema,
} from '../../src/schemas/offline-maps/offline-maps-results.js';
import {
  ApiKeyWithNotesResultSchema,
  ListApiKeysResultSchema,
  ListProjectsResultSchema,
  ProjectResultSchema,
} from '../../src/schemas/projects/project-results.js';
import type { ApiKeyResultSchema } from '../../src/schemas/projects/project-results.js';
import { ESSENTIALS_FACTS, squash } from '../fixtures/style-essentials-facts.js';

/**
 * The first refusal of the secret key in this run (code key_invalid). The portal counts
 * requests with a bad key and, past its limit, refuses them for a while, so once the
 * key has been refused the other portal tests fail without calling it.
 */
let keyRefused: string | undefined;

function noteKeyRefused(code: string | undefined, message: string): void {
  if (code === 'key_invalid') keyRefused ??= message;
}

/** Fails a portal test before it calls the portal, when the key was already refused. */
function stopIfKeyRefused(): void {
  if (keyRefused !== undefined) {
    throw new Error(
      'Not called: the portal already refused MAGICLANE_SECRET_KEY in this run. Check the key in .env or in ' +
        'the environment (a rotated or revoked key is refused), then run the tests again.'
    );
  }
}

/**
 * Returns a successful result, or fails the test with the error the call returned (its
 * message, code and request id), so a failing live test says what went wrong.
 */
function orThrow<T>(res: T | ErrorResponse): T {
  if (isErrorResponse(res)) {
    const code = res.code ? `, code ${res.code}` : '';
    const requestId = res.request_id ? `, request id ${res.request_id}` : '';
    noteKeyRefused(res.code, res.error);
    throw new Error(`${res.error} (HTTP ${res.status_code}${code}${requestId})`);
  }
  return res;
}

// These tests call the real Styles Access API (the developer portal, STYLES_API.BASE_URL) and
// only read; they skip themselves when no live key is configured, or when MAGICLANE_TOOLSETS
// leaves their toolset out (styles here and for the reference pages, projects further down). They never write,
// because deleting a style is not possible through the API.
/** Whether the portal live tests of a toolset run: a live secret key, and the toolset offered. */
const LIVE_STYLES = hasLiveSecretKey() && toolsetChosen('styles');
const LIVE_PROJECTS = hasLiveSecretKey() && toolsetChosen('projects');

describe.skipIf(!LIVE_STYLES)('Styles Access API live read tests', () => {
  beforeEach(stopIfKeyRefused);

  it('lists the template groups', async () => {
    const res = orThrow(await listTemplates());
    expect(res.groups).toBeGreaterThan(0);
    expect(res.templates.some((t) => t.isBase)).toBe(true);
  });

  it('lists the account styles and reads one', async () => {
    const list = orThrow(await listStyles({ limit: 5 }));
    // An account without styles has nothing to read; the list call itself still had to work.
    if (list.styles.length === 0) return;
    const style = orThrow(await getStyle({ id: list.styles[0].id, includeData: true }));
    expect(style.version).toBe(list.styles[0].version);
    expect(style.sections).toEqual(expect.arrayContaining(['sources_list', 'map_schemes_section', 'icons_section']));
  });

  // A style made from a template that fails the offline check cannot be saved by update_style
  // without validateOffline: false, so every shared template must pass. Warnings are allowed:
  // the templates that have them are listed, for whoever maintains the templates, and each
  // warning must come with a guarded fix or ask the user.
  it('every shared template passes offline validation, and its warnings can be fixed', async () => {
    const templates = orThrow(await listTemplates());
    const failing: string[] = [];
    const withWarnings: string[] = [];
    for (const template of templates.templates) {
      const style = orThrow(await getStyle({ id: template.id, includeData: true }));
      const report = validateStyleDocument(style.data, 500);
      const name = `${template.group} / ${template.variation} (${template.id})`;
      if (!report.valid) {
        const where = report.problems.map((p) => `${p.path} ${p.message}`).join('; ');
        failing.push(`${name}: ${where}`);
      }
      for (const w of report.warnings) {
        // An empty filter has a guarded fix or a question for the user; any other warning says what to change.
        if (w.kind === 'empty-filter') {
          expect(w.askUser || w.fix?.[0]?.op === 'test', `${name}: ${w.message}`).toBe(true);
        } else {
          expect(w, `${name}: ${w.message}`).toMatchObject({ askUser: false });
        }
        withWarnings.push(`${name}: layer ${w.layerId ?? '?'} ${JSON.stringify(w.layerName)} ${w.kind}`);
      }
    }
    if (withWarnings.length > 0) console.info(['Templates with warnings:', ...withWarnings].join('\n'));
    expect(failing).toEqual([]);
  }, 120_000);
});

// The reference pages come from the public website; this checks that the cleanup still
// matches how the site serves them. Runs with the other live tests.
describe.skipIf(!LIVE_STYLES)('reference pages live read', () => {
  it.each(STYLE_DOC_PAGES.map((p) => p.slug))('reads %s from the website', async (slug) => {
    const text = orThrow(await readStyleDoc(slug));
    expect(text).toMatch(/^> Read from https:\/\/developer\.magiclane\.com\//);
    expect(text).toMatch(/\n# \S/);
    expect(text).not.toMatch(/Last updated:|Direct link to|\u200b|\]\(\/docs\//);
  });

  // The built-in essentials repeat facts from these pages; a failure here means the website
  // changed and src/resources/style-essentials.ts (and the fact list) need the same change.
  it.each(['style-file-format', 'map-data-sources'] as const)(
    'still says what the essentials take from %s',
    async (slug) => {
      const live = squash(orThrow(await readStyleDoc(slug)));
      for (const fact of ESSENTIALS_FACTS.filter((f) => f.page === slug)) {
        expect(live, `${slug} no longer matches ${fact.live}`).toMatch(fact.live);
      }
    }
  );
});

/**
 * The tools of one toolset as a client sees them: registered on an MCP server and called
 * through the SDK client. After listTools the client checks every structured result against
 * the tool's advertised output schema, formats such as date-time included, which a test of
 * the services alone cannot do.
 */
async function connectTools(toolset: Toolset): Promise<Client> {
  const server = new McpServer({ name: 'live-test', version: '0.0.0' });
  for (const tool of createTools({ toolsets: [toolset] })) tool.installTo(server);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'live-test', version: '0.0.0' });
  await client.connect(clientSide);
  await client.listTools();
  return client;
}

/** The error a tool returned, read from its text. */
function toolError(res: CallToolResult): ErrorResponse {
  const first = res.content[0];
  const text = first?.type === 'text' ? first.text : '';
  try {
    return JSON.parse(text) as ErrorResponse;
  } catch {
    return { error: text, status_code: 0 };
  }
}

/**
 * Calls a tool and returns its structured result, read with the tool's output schema. A
 * missing scope skips the test: the secret key decides which portal modules these tests can
 * reach. Any other tool error fails it with the error's message and code and, for a result
 * that does not match its schema, the fields concerned (never their values).
 */
async function callTool<S extends ZodType>(
  ctx: TestContext,
  client: Client,
  name: string,
  schema: S,
  args: Record<string, unknown> = {}
): Promise<z.infer<S>> {
  // The production result check: a mismatch comes back as a result_mismatch error naming the
  // fields, instead of the test setup's throw, which would end as an unexpected internal error.
  const res = (await withoutResultCheck(() => client.callTool({ name, arguments: args }))) as CallToolResult;
  if (res.isError) {
    const error = toolError(res);
    const details = (error.details ?? {}) as { required?: unknown; problems?: unknown };
    if (error.code === 'insufficient_scope') ctx.skip(`the secret key lacks the scope ${String(details.required)}`);
    const problems = Array.isArray(details.problems) ? `: ${details.problems.join('; ')}` : '';
    const requestId = error.request_id ? `, request id ${error.request_id}` : '';
    noteKeyRefused(error.code, error.error);
    throw new Error(`${name}: ${error.error} (code ${error.code ?? 'none'}${requestId})${problems}`);
  }
  return schema.parse(res.structuredContent);
}

/** A key in a result shows only its last characters: these tests never ask for the full key. */
function expectMasked(key: z.infer<typeof ApiKeyResultSchema>): void {
  expect(key.token).toBeUndefined();
  expect(key.masked).toMatch(new RegExp(`^….{0,${API_KEY_LIMITS.MASK_VISIBLE_CHARS}}$`));
}

// Reads only, like the tests above: projects and API keys cannot be deleted or disabled
// through the API, so anything a test created would stay. Each test skips itself when the
// key lacks "Projects: Read" or "API keys: Read".
describe.skipIf(!LIVE_PROJECTS)('projects and API keys live read tests (through the MCP tools)', () => {
  let client: Client;

  beforeEach(stopIfKeyRefused);

  beforeAll(async () => {
    client = await connectTools('projects');
  });

  afterAll(async () => {
    await client?.close();
  });

  it('lists the projects and reads one', async (ctx) => {
    const list = await callTool(ctx, client, 'list_projects', ListProjectsResultSchema);
    expect(list.total).toBeGreaterThanOrEqual(list.projects.length);
    // An account without projects has nothing to read; the list call itself still had to work.
    if (list.projects.length === 0) return;
    const [first] = list.projects;
    const project = await callTool(ctx, client, 'get_project', ProjectResultSchema, { projectId: first.id });
    expect(project).toMatchObject({ id: first.id, name: first.name });
  });

  it('lists the API keys of a project and reads one, masked', async (ctx) => {
    const projects = await callTool(ctx, client, 'list_projects', ListProjectsResultSchema);
    if (projects.projects.length === 0) ctx.skip('the account has no projects');
    const projectId = projects.projects[0].id;

    const list = await callTool(ctx, client, 'list_api_keys', ListApiKeysResultSchema, { projectId });
    expect(list.projectId).toBe(projectId);
    const keys = [...list.active, ...list.disabled];
    keys.forEach(expectMasked);
    // A project without keys has nothing to read; the list call itself still had to work.
    if (keys.length === 0) return;

    const read = await callTool(ctx, client, 'get_api_key', ApiKeyWithNotesResultSchema, {
      projectId,
      keyId: keys[0].id,
    });
    expect(read.key.id).toBe(keys[0].id);
    expectMasked(read.key);
  });
});

// The Offline Maps API (api.magiclane.net), one test per endpoint. They only read: the catalog
// tests go through the MCP tools, and the download test asks for the first kilobyte of the
// world basemap with a Range request, so no map file is fetched whole or written to disk.
// They run when MAGICLANE_TOOLSETS names offline_maps, or when it is unset or "all" and both
// MAGICLANE_OFFLINE_MAPS_API_KEY and MAGICLANE_OFFLINE_MAPS_SECRET are set; otherwise they are skipped (see
// offlineMapsLiveTestsEnabled). When they run they do not skip for a missing key: without
// MAGICLANE_OFFLINE_MAPS_API_KEY and MAGICLANE_OFFLINE_MAPS_SECRET (the application's API token and its
// secret) every test here fails, so a green run means the API was called.
describe.skipIf(!offlineMapsLiveTestsEnabled())('Offline Maps API live read tests', () => {
  let client: Client;

  // In beforeEach, not beforeAll, so that each test is reported as failed, not skipped.
  beforeEach(() => {
    if (!hasLiveOfflineMapsKeys()) {
      throw new Error(
        "The Offline Maps API live tests need MAGICLANE_OFFLINE_MAPS_API_KEY (an application's API token) and " +
          'MAGICLANE_OFFLINE_MAPS_SECRET (its secret). Set both in .env or in the environment.'
      );
    }
  });

  beforeAll(async () => {
    client = await connectTools('offline_maps');
  });

  afterAll(async () => {
    await client?.close();
  });

  it('versions: lists the map versions of the latest capability', async (ctx) => {
    const res = await callTool(ctx, client, 'list_offline_map_versions', MapVersionsResultSchema);
    expect(res.capability).toBeGreaterThan(0);
    expect(res.versions.length).toBeGreaterThan(0);
    expect(res.latest).toBe(res.versions[0]);
    for (const version of res.versions) expect(version).toMatch(/^\d+\.\d+$/);
  });

  it('file_list: reads the catalog of the latest version, with its basemap and maps', async (ctx) => {
    const versions = await callTool(ctx, client, 'list_offline_map_versions', MapVersionsResultSchema);
    const res = await callTool(ctx, client, 'list_offline_maps', ListOfflineMapsResultSchema, {
      mapVersion: versions.latest,
      limit: 5,
      includeChecksums: true,
    });
    expect(res.mapVersion).toBe(versions.latest);
    expect(res.basemap.path).toMatch(/\.map$/);
    expect(res.basemap.sizeBytes).toBeGreaterThan(0);
    expect(res.totalMaps).toBeGreaterThan(0);
    expect(res.matched).toBe(res.totalMaps);
    expect(res.maps).toHaveLength(Math.min(5, res.totalMaps));
    expect(Object.values(res.continents).reduce((a, b) => a + b, 0)).toBe(res.totalMaps);
    for (const map of res.maps) {
      expect(map.path).toBeTruthy();
      expect(map.sizeBytes).toBeGreaterThan(0);
    }
  });

  it('download: serves the first kilobyte of the basemap for a Range request', async (ctx) => {
    const catalog = await callTool(ctx, client, 'list_offline_maps', ListOfflineMapsResultSchema, { limit: 1 });
    const res = orThrow(
      await offlineFetch(
        OFFLINE_MAPS_API.ROUTES.DOWNLOAD,
        { capability: String(catalog.capability), map_version: catalog.mapVersion, download: 'basemap' },
        { headers: { Range: 'bytes=0-1023' } }
      )
    );
    const body = new Uint8Array(await res.arrayBuffer());
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 0-1023/${catalog.basemap.sizeBytes}`);
    expect(body.byteLength).toBe(1024);
  });
});
