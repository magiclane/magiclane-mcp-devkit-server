/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Toolset } from '../../src/config/toolsets.js';

// A mutable config: each test picks MAGICLANE_TOOLSETS before it builds a server.
const env = vi.hoisted(() => ({
  configProblem: undefined,
  config: {
    MAGICLANE_SECRET_KEY: 'mlsk_' + 't'.repeat(43),
    HTTP_TIMEOUT_SECONDS: 10,
    VERBOSE: false,
    MAGICLANE_TOOLSETS: ['styles', 'projects'] as Toolset[],
  },
}));
vi.mock('../../src/config/env.js', () => env);

const { DevKitServer } = await import('../../src/devkit-server.js');
const { DevKitHTTPServer } = await import('../../src/devkit-server-http.js');

/** Connects a client to a DevKitServer built with the given toolsets. */
async function connect(toolsets: Toolset[]): Promise<Client> {
  env.config.MAGICLANE_TOOLSETS = toolsets;
  const devkit = new DevKitServer();
  const client = new Client({ name: 'toolsets-test', version: '0.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([devkit.getServer().connect(serverSide), client.connect(clientSide)]);
  return client;
}

describe('MAGICLANE_TOOLSETS on the stdio server', () => {
  let client: Client | undefined;
  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  it('styles only: 9 tools, the style resources, instructions say projects are off', async () => {
    client = await connect(['styles']);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(9);
    expect(tools.map((t) => t.name)).not.toContain('create_api_key');
    expect(client.getServerCapabilities()?.resources).toBeDefined();
    expect((await client.listResources()).resources.length).toBeGreaterThan(0);
    expect(client.getInstructions()).toContain('projects and API keys tools are turned off');
  });

  it('projects only: 8 tools, no resources capability, instructions say styles are off', async () => {
    client = await connect(['projects']);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      'list_projects',
      'get_project',
      'create_project',
      'update_project',
      'list_api_keys',
      'get_api_key',
      'create_api_key',
      'rename_api_key',
    ]);
    expect(client.getServerCapabilities()?.resources).toBeUndefined();
    expect(client.getInstructions()).toContain('Magic Lane Studio styles tools are turned off');
    expect(client.getInstructions()).not.toContain('get_style');
  });

  it('a tool of a turned-off toolset cannot be called', async () => {
    client = await connect(['projects']);
    const result = await client.callTool({ name: 'list_styles', arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/list_styles not found/);
  });

  it('every toolset: all 17 tools', async () => {
    client = await connect(['styles', 'projects']);
    expect((await client.listTools()).tools).toHaveLength(17);
  });
});

describe('MAGICLANE_TOOLSETS on the HTTP server', () => {
  it('builds the per-request server with the configured toolsets', async () => {
    env.config.MAGICLANE_TOOLSETS = ['styles'];
    // A token in the developer's .env must not decide whether the server can be built.
    const savedToken = process.env.MCP_AUTH_TOKEN;
    delete process.env.MCP_AUTH_TOKEN;
    const http = new DevKitHTTPServer(0);
    if (savedToken !== undefined) process.env.MCP_AUTH_TOKEN = savedToken;
    const server = (http as any).createMcpServer();
    const client = new Client({ name: 'toolsets-http-test', version: '0.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toHaveLength(9);
    expect(names).toContain('validate_style');
    await client.close();
  });
});
