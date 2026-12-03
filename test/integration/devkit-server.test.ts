/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeStylesApi } from './fake-styles-api.js';
import type { FakeStylesApi } from './fake-styles-api.js';
import { MINIMAL_DOCUMENT, TEMPLATE_BASIC_1, TEMPLATE_BASIC_1_MODERN } from '../fixtures/styles.js';
import { STYLES_API } from '../../src/config/constants.js';

/**
 * End-to-end: a real MCP client talks over stdio to the real server entry point
 * (src/bin/devkit-server.ts via tsx), which talks HTTP to the fake Styles API. The base
 * URL is a constant, so test/fixtures/redirect-fetch.mjs rewrites it to the fake.
 */
const RW_KEY = 'mlsk_rw_' + 'x'.repeat(40);
const RO_KEY = 'mlsk_ro_' + 'x'.repeat(40);

async function connect(api: FakeStylesApi, key: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', '--import', './test/fixtures/redirect-fetch.mjs', 'src/bin/devkit-server.ts'],
    env: {
      ...(process.env as Record<string, string>),
      MAGICLANE_SECRET_KEY: key,
      REDIRECT_FETCH_FROM: STYLES_API.BASE_URL,
      REDIRECT_FETCH_TO: api.baseUrl,
      HTTP_TIMEOUT_SECONDS: '10',
      VERBOSE: 'false',
      // Every tool, whatever the developer's own environment or .env selects: the offline maps
      // toolset is offered only with its two credentials, so fixed fake ones are set here.
      MAGICLANE_TOOLSETS: 'all',
      MAGICLANE_OFFLINE_MAPS_API_KEY: 'test-api-token',
      MAGICLANE_OFFLINE_MAPS_SECRET: 'test-api-secret',
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'devkit-test', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

const text = (r: any): any => JSON.parse(r.content[0].text);

describe('MCP DevKit server over stdio against a fake Styles API', () => {
  let api: FakeStylesApi;
  let rw: Client;
  let ro: Client;

  beforeAll(async () => {
    api = await startFakeStylesApi();
    rw = await connect(api, RW_KEY);
    ro = await connect(api, RO_KEY);
  }, 40000);

  afterAll(async () => {
    await rw?.close();
    await ro?.close();
    await api?.close();
  });

  it('initializes with instructions, all twenty tools and the resources', async () => {
    expect(rw.getInstructions()).toContain('cannot publish');
    const tools = await rw.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual(
      [
        'create_style',
        'download_style',
        'edit_style_details',
        'get_style',
        'get_style_reference',
        'list_styles',
        'list_templates',
        'update_style',
        'validate_style',
        'list_projects',
        'get_project',
        'create_project',
        'update_project',
        'list_api_keys',
        'get_api_key',
        'create_api_key',
        'rename_api_key',
        'list_offline_map_versions',
        'list_offline_maps',
        'download_offline_map',
      ].sort()
    );
    const update = tools.tools.find((t) => t.name === 'update_style')!;
    expect(update.inputSchema.required).toEqual(expect.arrayContaining(['id', 'baseVersion']));
    expect(Object.keys(update.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['data', 'path']));
    const resources = await rw.listResources();
    expect(resources.resources.map((r) => r.uri)).toContain('magiclane://schemas/engine-style');
  });

  it('serves the engine style schema as a resource', async () => {
    const r = await rw.readResource({ uri: 'magiclane://schemas/engine-style' });
    const schema = JSON.parse((r.contents[0] as { text: string }).text);
    expect(schema.$id).toMatch(/^urn:magiclane:schema:engine-style/);
  });

  it('walks the full read → create → edit → save → download flow', async () => {
    const templates = text(await rw.callTool({ name: 'list_templates', arguments: {} }));
    expect(templates.templates.some((t: any) => t.id === TEMPLATE_BASIC_1 && t.isBase)).toBe(true);

    const created = text(
      await rw.callTool({
        name: 'create_style',
        arguments: { name: 'Night mode', templateId: TEMPLATE_BASIC_1, tags: ['night', 'night'], purposes: ['browse'] },
      })
    );
    expect(created.detailsApplied).toBe(true);
    expect(created.style.tags).toEqual(['night']);
    const id: string = created.style.id;
    let version: string = created.style.version;

    const listed = text(await rw.callTool({ name: 'list_styles', arguments: {} }));
    expect(listed.styles[0].id).toBe(id);
    expect(listed.styles[0].published).toBe('never published');

    const read = text(await rw.callTool({ name: 'get_style', arguments: { id } }));
    expect(read.version).toBe(version);
    expect(read.data.metadata.template).toBe('Basic 1');

    const edited = text(
      await rw.callTool({
        name: 'edit_style_details',
        arguments: { id, baseVersion: version, name: 'Night mode v2', description: '' },
      })
    );
    expect(edited.name).toBe('Night mode v2');
    expect(edited.version).not.toBe(version);
    version = edited.version;

    // Studio saves in between → our next write must be refused.
    api.touch(id);
    const conflict = await rw.callTool({
      name: 'edit_style_details',
      arguments: { id, baseVersion: version, tags: [] },
    });
    expect(conflict.isError).toBe(true);
    expect(text(conflict).code).toBe('conflict');
    expect(text(conflict).current_version).toBe(api.styles.get(id)!.version);
    version = text(conflict).current_version;

    const saved = text(
      await rw.callTool({
        name: 'update_style',
        arguments: {
          id,
          baseVersion: version,
          data: { ...MINIMAL_DOCUMENT, metadata: { edited: true } },
          validateOffline: false,
        },
      })
    );
    expect(saved.saved).toBe(true);
    expect(api.styles.get(id)!.data.metadata).toEqual({ edited: true });

    const dir = await mkdtemp(join(tmpdir(), 'devkit-it-'));
    const dl = text(
      await rw.callTool({ name: 'download_style', arguments: { id, format: 'proto', path: join(dir, 'x.style') } })
    );
    expect(dl.bytes).toBeGreaterThan(0);
    expect(dl.filename).toContain('.style');

    const json = text(await rw.callTool({ name: 'download_style', arguments: { id } }));
    expect(json.data.metadata).toEqual({ edited: true });
  });

  it('saves a style from a file it downloaded and edited, and creates one from a file', async () => {
    const created = text(
      await rw.callTool({ name: 'create_style', arguments: { name: 'File round trip', templateId: TEMPLATE_BASIC_1 } })
    );
    const id: string = created.style.id;
    const dir = await mkdtemp(join(tmpdir(), 'devkit-path-'));
    const path = join(dir, 'style.json');

    const dl = text(await rw.callTool({ name: 'download_style', arguments: { id, path } }));
    expect(dl.path).toBe(path);
    const doc = JSON.parse(await readFile(path, 'utf-8'));
    await writeFile(path, JSON.stringify({ ...doc, metadata: { editedOnDisk: true } }), 'utf-8');

    const saved = text(
      await rw.callTool({
        name: 'update_style',
        arguments: { id, baseVersion: created.style.version, path, validateOffline: false },
      })
    );
    expect(saved.saved).toBe(true);
    expect(saved.from).toBe(path);
    expect(api.styles.get(id)!.data.metadata).toEqual({ editedOnDisk: true });

    const copy = text(await rw.callTool({ name: 'create_style', arguments: { name: 'From the file', path } }));
    expect(copy.from).toBe(path);
    expect(api.styles.get(copy.style.id)!.data.metadata).toEqual({ editedOnDisk: true });

    // The file exists now: downloading over it needs overwrite.
    const kept = await rw.callTool({ name: 'download_style', arguments: { id, path } });
    expect(kept.isError).toBe(true);
    expect(text(kept).error).toContain('already exists and was not replaced');
    const again = text(await rw.callTool({ name: 'download_style', arguments: { id, path, overwrite: true } }));
    expect(again.path).toBe(path);
    expect(JSON.parse(await readFile(path, 'utf-8')).metadata).toEqual({ editedOnDisk: true });

    // A path on another machine is refused by every file input, without being opened. Only
    // Windows reads such a path that way, and this server is a separate process, so the
    // check runs there; the rule itself is tested on every system in test/utils.
    const fileInputs = process.platform === 'win32' ? ['validate_style', 'download_style', 'update_style'] : [];
    for (const [name, args] of [
      ['validate_style', { path: '\\\\server\\share\\style.json' }],
      ['download_style', { id, path: '\\\\server\\share\\style.json' }],
      ['update_style', { id, baseVersion: saved.version, path: '\\\\server\\share\\style.json' }],
    ] as [string, Record<string, unknown>][]) {
      if (!fileInputs.includes(name)) continue;
      const refused = await rw.callTool({ name, arguments: args });
      expect(refused.isError, name).toBe(true);
      expect(text(refused).error, name).toContain('network or device path');
    }
  });

  it("lists a template's warnings on create, with a guarded fix, and reads the template once", async () => {
    const templateReads = () =>
      api.requests.filter((q) => q.method === 'GET' && q.path.endsWith(`/styles/${TEMPLATE_BASIC_1_MODERN}`)).length;
    const before = templateReads();
    const first = text(
      await rw.callTool({ name: 'create_style', arguments: { name: 'Modern 1', templateId: TEMPLATE_BASIC_1_MODERN } })
    );
    expect(first.warnings).toHaveLength(1);
    expect(first.warnings[0]).toMatchObject({
      kind: 'empty-filter',
      layerId: 212,
      layerName: 'Service',
      askUser: false,
    });
    expect(first.warnings[0].fix).toEqual([
      {
        op: 'test',
        path: '/map_schemes_section/map_schemes/0/definition/layers/0/filter',
        value: { condition: 'all', expression: [] },
      },
      { op: 'remove', path: '/map_schemes_section/map_schemes/0/definition/layers/0/filter' },
    ]);
    expect(first.notes.join(' ')).toContain(
      `with update_style (id ${first.style.id}, baseVersion ${first.style.version})`
    );
    const second = text(
      await rw.callTool({ name: 'create_style', arguments: { name: 'Modern 2', templateId: TEMPLATE_BASIC_1_MODERN } })
    );
    expect(second.warnings).toHaveLength(1);
    expect(templateReads() - before).toBe(1);
  });

  it('refuses writes with a read-only key and explains the scope', async () => {
    const r = await ro.callTool({ name: 'create_style', arguments: { name: 'x', templateId: TEMPLATE_BASIC_1 } });
    expect(r.isError).toBe(true);
    expect(text(r).code).toBe('insufficient_scope');
    expect(text(r).error).toContain('Studio: Read & write');
    const ok = text(await ro.callTool({ name: 'list_templates', arguments: {} }));
    expect(ok.groups).toBe(1);
  });

  it('validates offline before saving and reports every problem with a path', async () => {
    const created = text(
      await rw.callTool({ name: 'create_style', arguments: { name: 'v', templateId: TEMPLATE_BASIC_1 } })
    );
    const putsBefore = api.requests.filter((q) => q.method === 'PUT').length;
    const r = await rw.callTool({
      name: 'update_style',
      arguments: { id: created.style.id, baseVersion: created.style.version, data: MINIMAL_DOCUMENT },
    });
    expect(r.isError).toBe(true);
    expect(text(r).code).toBe('invalid_style');
    expect(text(r).details.problems.length).toBeGreaterThan(0);
    expect(api.requests.filter((q) => q.method === 'PUT')).toHaveLength(putsBefore); // nothing was sent
  });

  it('surfaces the compiler diagnostics on a failed proto build', async () => {
    const created = text(
      await rw.callTool({ name: 'create_style', arguments: { name: 'broken', templateId: TEMPLATE_BASIC_1 } })
    );
    const r = await rw.callTool({ name: 'download_style', arguments: { id: created.style.id, format: 'proto' } });
    expect(r.isError).toBe(true);
    expect(text(r).code).toBe('build_failed');
    expect(text(r).error).toContain('line-widht');
  });

  it('retries a read once through a non-JSON 502 and sends X-Request-Id', async () => {
    api.failNext(1);
    const r = text(await rw.callTool({ name: 'list_templates', arguments: {} }));
    expect(r.groups).toBe(1);
    const last = api.requests.slice(-2);
    expect(last.every((q) => q.requestId?.startsWith('devkit-'))).toBe(true);
  });

  it('reports a non-UUID id as a tool validation error, not a portal 404', async () => {
    // The SDK validates the input shape (uuid) before the handler runs, so the
    // error arrives as a tool-level error with the Zod message; either way the
    // portal is never called with a non-UUID path.
    const r = await rw.callTool({ name: 'get_style', arguments: { id: 'basic-1' } });
    expect(r.isError).toBe(true);
    expect((r.content as any)[0].text).toMatch(/UUID/i);
    expect(api.requests.some((q) => q.path.includes('basic-1'))).toBe(false);
  });
});

describe('MCP DevKit server over stdio with a configuration problem', () => {
  let client: Client;

  beforeAll(async () => {
    // No secret key and no offline maps credentials: nothing could be offered, which is a
    // configuration problem. The variables are removed, whatever the developer's .env sets.
    const env = { ...(process.env as Record<string, string>) };
    for (const name of ['MAGICLANE_SECRET_KEY', 'MAGICLANE_OFFLINE_MAPS_API_KEY', 'MAGICLANE_OFFLINE_MAPS_SECRET']) {
      delete env[name];
    }
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/bin/devkit-server.ts'],
      env: { ...env, MAGICLANE_TOOLSETS: 'all', VERBOSE: 'false' },
      stderr: 'pipe',
    });
    client = new Client({ name: 'devkit-test', version: '0.0.0' });
    // The server answers initialize instead of exiting before it.
    await client.connect(transport);
  }, 40000);

  afterAll(async () => {
    await client?.close();
  });

  it('offers only configuration_status, which says what is missing', async () => {
    expect(client.getInstructions()).toContain('MAGICLANE_SECRET_KEY is required');
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(['configuration_status']);
    const r = await client.callTool({ name: 'configuration_status', arguments: {} });
    expect(r.isError).toBe(true);
    expect((r.content as any)[0].text).toMatch(/configuration has a problem:\n\nMAGICLANE_SECRET_KEY is required/);
  });
});
