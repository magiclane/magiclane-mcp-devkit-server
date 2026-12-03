/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { LoggingMessageNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { startFakeStylesApi } from './fake-styles-api.js';
import type { FakeStylesApi } from './fake-styles-api.js';
import { TEMPLATE_BASIC_1 } from '../fixtures/styles.js';

// The base URL is a constant; point it at the fake Styles API started in beforeAll.
const fake = vi.hoisted(() => ({ baseUrl: 'http://127.0.0.1:1/apib/external/v1' }));
vi.mock('../../src/config/constants.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/config/constants.js')>();
  return {
    ...real,
    STYLES_API: {
      ...real.STYLES_API,
      get BASE_URL(): string {
        return fake.baseUrl;
      },
    },
    STYLE_DOCS: {
      ...real.STYLE_DOCS,
      get SITE_URL(): string {
        return new URL(fake.baseUrl).origin;
      },
    },
  };
});

vi.mock('../../src/config/env.js', () => ({
  configProblem: undefined,
  config: {
    MAGICLANE_SECRET_KEY: 'mlsk_rw_' + 'x'.repeat(40),
    HTTP_TIMEOUT_SECONDS: 10,
    VERBOSE: false,
    MAGICLANE_TOOLSETS: ['styles', 'projects', 'offline_maps'],
  },
}));

const { DevKitServer } = await import('../../src/devkit-server.js');

const text = (r: any): any => JSON.parse(r.content[0].text);

/**
 * Drives DevKitServer in-process over the SDK's in-memory transport, so coverage
 * includes the entry point, tool registration (BaseTool.installTo), resources and
 * logging - the subprocess test in devkit-server.test.ts cannot be measured.
 */
describe('DevKitServer in-process', () => {
  let api: FakeStylesApi;
  let client: Client;
  let devkit: InstanceType<typeof DevKitServer>;
  const logs: unknown[] = [];
  const saved = { ...process.env };

  beforeAll(async () => {
    api = await startFakeStylesApi();
    // utils/requests.ts reads the key per call.
    fake.baseUrl = api.baseUrl;
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_rw_' + 'x'.repeat(40);

    devkit = new DevKitServer();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await devkit.getServer().connect(serverSide);
    client = new Client({ name: 'in-process-test', version: '0.0.0' });
    client.setNotificationHandler(LoggingMessageNotificationSchema, (n) => {
      logs.push(n.params);
    });
    await client.connect(clientSide);
  });

  afterAll(async () => {
    await client?.close();
    await api?.close();
    process.env = { ...saved };
  });

  it('reports the package name, version and instructions', () => {
    const info = client.getServerVersion();
    expect(info?.name).toBe('@magiclane/mcp-devkit-server');
    expect(info?.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(client.getInstructions()).toContain('cannot publish');
    expect(client.getServerCapabilities()?.logging).toBeDefined();
  });

  it('registers the tools with titles, annotations and JSON input schemas', async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(20);
    const create = tools.find((t) => t.name === 'create_style')!;
    expect(create.title).toBe('Create Style');
    expect(create.annotations?.idempotentHint).toBe(false);
    expect(create.inputSchema.properties).toHaveProperty('templateId');
    const edit = tools.find((t) => t.name === 'edit_style_details')!;
    expect(edit.inputSchema.required).toEqual(expect.arrayContaining(['id', 'baseVersion']));
    const download = tools.find((t) => t.name === 'download_offline_map')!;
    expect(download.inputSchema.required).toEqual(expect.arrayContaining(['mapVersion', 'path']));
    expect(download.inputSchema.properties?.capability).toMatchObject({ anyOf: expect.any(Array), default: 'latest' });
    expect(JSON.stringify(download.inputSchema)).not.toMatch(/token|secret/i);
  });

  it('uses only portable regex syntax in every advertised pattern', async () => {
    // Clients forward these schemas to their model provider; OpenAI (and so GitHub
    // Copilot) rejects the whole tool list over one pattern it cannot parse, such as a
    // Unicode property escape. Keep patterns to syntax every engine shares.
    const { tools } = await client.listTools();
    const patterns: { tool: string; path: string; pattern: string }[] = [];
    const walk = (node: unknown, tool: string, path: string): void => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, tool, `${path}/${i}`));
      if (!node || typeof node !== 'object') return;
      for (const [k, v] of Object.entries(node)) {
        if (k === 'pattern' && typeof v === 'string') patterns.push({ tool, path, pattern: v });
        else walk(v, tool, `${path}/${k}`);
      }
    };
    for (const t of tools) walk(t.inputSchema, t.name, '');
    expect(patterns.length).toBeGreaterThan(0);
    const nonPortable = /\\[pP]\{|\(\?<[=!]|\(\?<[A-Za-z]|\\k<|\(\?[a-z]+\)/; // property escapes, lookbehind, named groups, inline flags
    for (const p of patterns) {
      expect(nonPortable.test(p.pattern), `${p.tool}${p.path}: ${p.pattern}`).toBe(false);
      expect(() => new RegExp(p.pattern), `${p.tool}${p.path}`).not.toThrow();
    }
  });

  it('gives every advertised schema a type: no bare {} anywhere, extra fields only as `true`', async () => {
    // A schema with no type, enum or union reaches the model as "any", and some MCP clients
    // refuse or mishandle it. That includes the extra fields of an object and array items:
    // an open object must say `additionalProperties: true`, not `{}`.
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(20);
    const untyped: string[] = [];
    const typed = (n: Record<string, unknown>): boolean =>
      'type' in n || 'anyOf' in n || 'oneOf' in n || 'allOf' in n || 'enum' in n || 'const' in n || '$ref' in n;
    const walk = (node: unknown, path: string): void => {
      if (node === true) return;
      if (!node || typeof node !== 'object') {
        untyped.push(`${path} = ${JSON.stringify(node)}`);
        return;
      }
      const n = node as Record<string, unknown>;
      if (!typed(n)) untyped.push(path);
      for (const [k, v] of Object.entries((n.properties as Record<string, unknown>) ?? {})) walk(v, `${path}.${k}`);
      if ('items' in n) walk(n.items, `${path}[]`);
      if ('additionalProperties' in n && n.additionalProperties !== false) walk(n.additionalProperties, `${path}{*}`);
      for (const v of (n.anyOf as unknown[]) ?? []) walk(v, `${path}|`);
    };
    for (const t of tools) {
      walk(t.inputSchema, t.name);
      walk(t.outputSchema, `${t.name} (output)`);
    }
    expect(untyped).toEqual([]);
  });

  it('gives every tool an output schema: an object that stays open to fields added later', async () => {
    const { tools } = await client.listTools();
    for (const t of tools) {
      expect(t.outputSchema, t.name).toMatchObject({ type: 'object', additionalProperties: true });
      expect(Object.keys(t.outputSchema!.properties ?? {}).length, t.name).toBeGreaterThan(0);
    }
  });

  it('declares the open objects of a style document with additionalProperties: true', async () => {
    const { tools } = await client.listTools();
    const props = (name: string): any => tools.find((t) => t.name === name)!.inputSchema.properties;
    const data = props('create_style').data;
    expect(data.additionalProperties).toBe(true);
    expect(data.properties.sources_list.additionalProperties).toBe(true);
    expect(data.properties.map_schemes_section.properties.map_schemes.items.additionalProperties).toBe(true);
    expect(data.properties.metadata.additionalProperties).toBe(true);
    expect(props('update_style').data.additionalProperties).toBe(true);
    expect(props('validate_style').data).toMatchObject({ type: 'object', additionalProperties: true });
  });

  it('types the sections of a style document', async () => {
    const { tools } = await client.listTools();
    const data = (tools.find((t) => t.name === 'update_style')!.inputSchema.properties as any).data;
    expect(data.type).toBe('object');
    expect(data.required).toEqual(['sources_list', 'map_schemes_section', 'icons_section']);
    expect(data.properties.map_schemes_section.properties.map_schemes.type).toBe('array');
    expect(data.properties.map_schemes_section.properties.map_schemes.items.type).toBe('object');
    expect(data.properties.icons_section.properties.icons.items.type).toBe('object');
    expect(data.properties.fonts_section.properties.regular.type).toBe('string');
    expect(data.properties.map_schemes_section.properties.slippytiles.type).toBe('integer');
  });

  it('serves the schema, the templates and the reference pages', async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([
      'magiclane://docs/layer-types-reference',
      'magiclane://docs/map-data-sources',
      'magiclane://docs/style-essentials',
      'magiclane://docs/style-file-format',
      'magiclane://schemas/engine-style',
      'magiclane://studio/templates',
    ]);

    const essentials = await client.readResource({ uri: 'magiclane://docs/style-essentials' });
    expect((essentials.contents[0] as { text: string }).text).toMatch(/^# Style editing essentials\n/);
    const essentialsViaTool = await client.callTool({ name: 'get_style_reference', arguments: {} });
    expect((essentialsViaTool.content as { text: string }[])[0].text).toMatch(/^# Style editing essentials\n/);

    const format = await client.readResource({ uri: 'magiclane://docs/style-file-format' });
    const page = format.contents[0] as { text: string; mimeType?: string };
    expect(page.mimeType).toBe('text/markdown');
    expect(page.text).toMatch(/^> Read from /);
    expect(page.text).toContain('\n# Style file format\n');
    expect(page.text).toContain('ABGR');
    expect(page.text).not.toContain('Direct link to');

    const viaTool = await client.callTool({
      name: 'get_style_reference',
      arguments: { page: 'style-file-format', section: 'colours' },
    });
    const section = (viaTool.content as { text: string }[])[0].text;
    expect(viaTool.isError).toBeFalsy();
    expect(section).toContain('\n# Style file format\n');
    expect(section).toContain('## Colours\n');

    const schema = await client.readResource({ uri: 'magiclane://schemas/engine-style' });
    expect(JSON.parse((schema.contents[0] as { text: string }).text).$id).toMatch(/engine-style/);

    const templates = await client.readResource({ uri: 'magiclane://studio/templates' });
    const body = JSON.parse((templates.contents[0] as { text: string }).text);
    expect(body.templates.some((t: any) => t.id === TEMPLATE_BASIC_1)).toBe(true);
  });

  it('turns a failing template fetch into a resource error', async () => {
    api.failNext(2, 503);
    await expect(client.readResource({ uri: 'magiclane://studio/templates' })).rejects.toThrow(/unavailable/);
  });

  it('runs tools end to end and sends log notifications', async () => {
    await client.setLoggingLevel('debug');
    const created = text(
      await client.callTool({ name: 'create_style', arguments: { name: 'in-process', templateId: TEMPLATE_BASIC_1 } })
    );
    expect(created.style.name).toBe('in-process');
    const listed = text(await client.callTool({ name: 'list_styles', arguments: { nameContains: 'in-process' } }));
    expect(listed.total).toBe(1);
    await vi.waitFor(() => expect(logs.length).toBeGreaterThan(0));
  });

  it('reports a write to a template as read-only, not as an unknown style', async () => {
    const template = text(
      await client.callTool({ name: 'get_style', arguments: { id: TEMPLATE_BASIC_1, includeData: false } })
    );
    expect(template.isTemplate).toBe(true);
    const renamed = await client.callTool({
      name: 'edit_style_details',
      arguments: { id: TEMPLATE_BASIC_1, baseVersion: template.version, name: 'Mine now' },
    });
    expect(renamed.isError).toBe(true);
    expect(text(renamed).code).toBe('template_read_only');
    expect(text(renamed).error).toContain('Create a style from the template with create_style');
  });

  it('sets the details of a new style with fields the portal knows: it refuses any other', async () => {
    // The fake, like the portal, answers an unknown PATCH field with 400, so this passes only
    // while the follow-up write of create_style sends nothing but the documented fields.
    const created = text(
      await client.callTool({
        name: 'create_style',
        arguments: { name: 'with details', templateId: TEMPLATE_BASIC_1, description: 'd', tags: ['a'] },
      })
    );
    expect(created.detailsApplied).toBe(true);
    expect(created.style).toMatchObject({ description: 'd', tags: ['a'] });
  });

  it('shutdown closes the server and exits with the given code', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const extra = new DevKitServer();
    await extra.shutdown(0);
    expect(exit).toHaveBeenCalledWith(0);
    exit.mockRestore();
  });
});
