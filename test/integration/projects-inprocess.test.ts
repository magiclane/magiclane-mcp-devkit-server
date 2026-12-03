/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { startFakeProjectsApi } from './fake-projects-api.js';
import type { FakeProjectsApi } from './fake-projects-api.js';
import { asWindows } from '../fixtures/platform.js';

// The base URL is a constant; point it at the fake API started in beforeAll.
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
  };
});

vi.mock('../../src/config/env.js', () => ({
  configProblem: undefined,
  config: {
    MAGICLANE_SECRET_KEY: 'mlsk_rw_' + 'p'.repeat(40),
    HTTP_TIMEOUT_SECONDS: 10,
    VERBOSE: false,
    MAGICLANE_TOOLSETS: ['styles', 'projects'],
  },
}));

const { DevKitServer } = await import('../../src/devkit-server.js');
const { createTools } = await import('../../src/tools/index.js');

const RW = 'mlsk_rw_' + 'p'.repeat(40);
const RO = 'mlsk_ro_' + 'p'.repeat(40);
const text = (r: any): any => JSON.parse(r.content[0].text);
const call = async (client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> =>
  client.callTool({ name, arguments: args });

/**
 * Projects and API keys tools end to end: a real MCP client, the real server in-process, the
 * real HTTP layer, and an in-memory External API v1 (fake-projects-api.ts).
 */
describe('projects and API keys tools against a fake External API', () => {
  let api: FakeProjectsApi;
  let client: Client;
  const saved = { ...process.env };

  beforeAll(async () => {
    api = await startFakeProjectsApi();
    fake.baseUrl = api.baseUrl;
    const devkit = new DevKitServer();
    const [c, s] = InMemoryTransport.createLinkedPair();
    await devkit.getServer().connect(s);
    client = new Client({ name: 'projects-test', version: '0.0.0' });
    await client.connect(c);
  });

  beforeEach(() => {
    process.env.MAGICLANE_SECRET_KEY = RW;
    api.keyServiceDown = false;
  });

  afterAll(async () => {
    await client?.close();
    await api?.close();
    process.env = { ...saved };
  });

  it('advertises the eight new tools next to the style tools', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of [
      'list_projects',
      'get_project',
      'create_project',
      'update_project',
      'list_api_keys',
      'get_api_key',
      'create_api_key',
      'rename_api_key',
    ]) {
      expect(names).toContain(n);
    }
    expect(names).toHaveLength(17);
    expect(client.getInstructions()).toContain('lists, creates and updates projects');
  });

  it('creates, reads, updates and lists a project', async () => {
    const created = text(
      await call(client, 'create_project', {
        name: 'Fleet tracker',
        description: 'Driver app',
        origins: ['https://fleet.example.com', '*.example.com'],
      })
    );
    expect(created.project.allowEmptyOrigin).toBe(true);
    expect(created.project.hasOfflineMapsKey).toBe(false);
    expect(created.notes.join(' ')).toContain('No API key was created');
    const id = created.project.id;

    const read = text(await call(client, 'get_project', { projectId: id }));
    expect(read.origins).toEqual(['https://fleet.example.com', '*.example.com']);

    const updated = text(
      await call(client, 'update_project', { projectId: id, description: '', allowEmptyOrigin: false })
    );
    expect(updated.description).toBe('');
    expect(updated.allowEmptyOrigin).toBe(false);
    // Only the fields given were sent.
    expect(api.requests.at(-1)?.body).toEqual({ description: '', allowEmptyOrigin: false });

    const list = text(await call(client, 'list_projects'));
    expect(list.projects.map((p: any) => p.name)).toContain('Fleet tracker');
  });

  it('refuses invalid project input before calling the portal', async () => {
    const before = api.requests.length;
    expect((await call(client, 'create_project', { name: 'Short' })).isError).toBe(true);
    expect((await call(client, 'create_project', { name: 'Valid name', offlineMapsKey: 'has space' })).isError).toBe(
      true
    );
    expect((await call(client, 'update_project', { projectId: '7f3a9c1e-0000-4000-8000-000000000000' })).isError).toBe(
      true
    );
    expect(api.requests.length).toBe(before);
  });

  it('explains name_taken, offline maps, the plan limit and hidden projects', async () => {
    await call(client, 'create_project', { name: 'Duplicate me' });
    const dup = await call(client, 'create_project', { name: 'Duplicate me' });
    expect(text(dup).code).toBe('name_taken');

    const offline = await call(client, 'create_project', { name: 'Offline app', offlineMapsKey: 'abc-123' });
    expect(text(offline).code).toBe('offline_maps_not_allowed');

    const hidden = text(await call(client, 'create_project', { name: 'Hidden one' })).project.id;
    api.projects.get(hidden)!.visible = false;
    const notFound = await call(client, 'get_project', { projectId: hidden });
    expect(text(notFound).code).toBe('project_not_found');
    expect(text(notFound).error).toContain('Disabled and hidden projects');

    const limit = api.projectLimit;
    api.projectLimit = api.projects.size;
    const full = await call(client, 'create_project', { name: 'One too many' });
    expect(text(full).code).toBe('project_limit_reached');
    expect(text(full).error).toContain(`max ${api.projectLimit}`);
    api.projectLimit = limit;
  });

  it('adopts a project whose create response was lost, instead of creating it twice', async () => {
    api.failAfterWrite(1);
    const r = text(await call(client, 'create_project', { name: 'Lost answer' }));
    expect(r.project.name).toBe('Lost answer');
    expect(r.notes[0]).toContain('now exists');
    expect([...api.projects.values()].filter((p) => p.name === 'Lost answer')).toHaveLength(1);
  });

  describe('API keys', () => {
    let projectId: string;

    beforeAll(async () => {
      process.env.MAGICLANE_SECRET_KEY = RW;
      projectId = text(await call(client, 'create_project', { name: 'Keys project' })).project.id;
    });

    it('creates a key masked by default, and never lists the full key', async () => {
      const created = text(await call(client, 'create_api_key', { projectId, name: 'Production' }));
      expect(created.key.token).toBeUndefined();
      expect(created.key.masked).toMatch(/^….{4}$/);
      expect(created.key.active).toBe(true);
      expect(created.notes.join(' ')).toContain('revealToken');
      const realToken = api.keys.get(projectId)![0].token;
      expect(JSON.stringify(created)).not.toContain(realToken);

      const list = text(await call(client, 'list_api_keys', { projectId }));
      expect(list.active.map((k: any) => k.name)).toContain('Production');
      expect(JSON.stringify(list)).not.toContain(realToken);
    });

    it('reveals the key only when asked', async () => {
      const { id, token } = api.keys.get(projectId)![0];
      const masked = text(await call(client, 'get_api_key', { projectId, keyId: id }));
      expect(masked.key.token).toBeUndefined();
      const shown = text(await call(client, 'get_api_key', { projectId, keyId: id, revealToken: true }));
      expect(shown.key.token).toBe(token);
    });

    it('writes the key to tokenPath without putting it in the result', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'devkit-key-'));
      const path = join(dir, 'secrets', 'staging.key');
      const created = text(
        await call(client, 'create_api_key', { projectId, name: 'Staging', expiresAt: '2027-05-01', tokenPath: path })
      );
      const token = api.keys.get(projectId)!.find((k) => k.name === 'Staging')!.token;
      expect(created.key.tokenSavedTo).toBe(path);
      expect(created.key.expiresAt).toBe('2027-05-01T00:00:00.000Z');
      expect(JSON.stringify(created)).not.toContain(token);
      expect((await readFile(path, 'utf-8')).trim()).toBe(token);
      if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);

      // The file is there now: reading the key into it again needs overwrite.
      const keyId = created.key.id;
      const kept = await call(client, 'get_api_key', { projectId, keyId, tokenPath: path });
      expect(text(kept).error).toContain('already exists and was not replaced');
      const again = text(await call(client, 'get_api_key', { projectId, keyId, tokenPath: path, overwrite: true }));
      expect(again.key.tokenSavedTo).toBe(path);

      // A tokenPath on another machine is refused before any key is created.
      const before = api.requests.length;
      const refused = await asWindows(() =>
        call(client, 'create_api_key', { projectId, name: 'Shared key', tokenPath: '\\\\server\\share\\k.txt' })
      );
      expect(refused.isError).toBe(true);
      expect(text(refused).error).toContain('network or device path');
      expect(api.requests.length).toBe(before);
    });

    it('sends expiresAt as epoch seconds and refuses past or far-future dates locally', async () => {
      const before = api.requests.length;
      expect(
        (await call(client, 'create_api_key', { projectId, name: 'Past key', expiresAt: '2020-01-01' })).isError
      ).toBe(true);
      expect(
        (await call(client, 'create_api_key', { projectId, name: 'Far key', expiresAt: '2099-01-01' })).isError
      ).toBe(true);
      expect(
        (await call(client, 'create_api_key', { projectId, name: 'Bad date', expiresAt: 'next week' })).isError
      ).toBe(true);
      expect(api.requests.length).toBe(before);
      expect(api.requests.find((r) => (r.body as any)?.name === 'Staging')?.body).toEqual({
        name: 'Staging',
        expiresAt: Date.parse('2027-05-01') / 1000,
      });
    });

    it('renames a key and explains name_taken and unknown keys', async () => {
      const [prod, staging] = api.keys.get(projectId)!;
      const renamed = text(await call(client, 'rename_api_key', { projectId, keyId: prod.id, name: 'Production EU' }));
      expect(renamed.name).toBe('Production EU');
      const dup = await call(client, 'rename_api_key', { projectId, keyId: staging.id, name: 'Production EU' });
      expect(text(dup).code).toBe('name_taken');
      const missing = await call(client, 'get_api_key', { projectId, keyId: 'nope' });
      expect(text(missing).code).toBe('api_key_not_found');
    });

    it('adopts a key whose create response was lost and still honours revealToken', async () => {
      api.failAfterWrite(1);
      const r = text(await call(client, 'create_api_key', { projectId, name: 'Lost key', revealToken: true }));
      const stored = api.keys.get(projectId)!.filter((k) => k.name === 'Lost key');
      expect(stored).toHaveLength(1);
      expect(r.key.token).toBe(stored[0].token);
      expect(r.notes[0]).toContain('now exists');
    });

    it('reports the key limit and the key service being down', async () => {
      const limit = api.keyLimit;
      const keys = api.keys.get(projectId)!;
      api.keyLimit = keys.filter((k) => k.active).length;
      const over = text(await call(client, 'create_api_key', { projectId, name: 'Over limit' }));
      expect(over.code).toBe('api_key_limit_reached');
      expect(over.error).toContain('Disabled keys do not count');
      // A key disabled in the developer portal frees its place.
      const disabled = keys.find((k) => k.active)!;
      disabled.active = false;
      try {
        expect(text(await call(client, 'create_api_key', { projectId, name: 'In the freed place' })).key.name).toBe(
          'In the freed place'
        );
      } finally {
        disabled.active = true;
      }
      api.keyLimit = limit;
      api.keyServiceDown = true;
      const down = text(await call(client, 'create_api_key', { projectId, name: 'Service down' }));
      expect(down.code).toBe('api_key_not_created');
      expect(down.error).toContain('The API key was not created');
      expect(api.keys.get(projectId)!.some((k) => k.name === 'Service down')).toBe(false);
    });
  });

  it('a read-only key can read but not write, and the error names the portal level', async () => {
    process.env.MAGICLANE_SECRET_KEY = RO;
    expect((await call(client, 'list_projects')).isError).toBeUndefined();
    const r = text(await call(client, 'create_project', { name: 'Read only try' }));
    expect(r.code).toBe('insufficient_scope');
    expect(r.error).toContain('"Projects: Read & write"');
    const k = text(
      await call(client, 'create_api_key', { projectId: [...api.projects.keys()][0], name: 'Read only key' })
    );
    expect(k.error).toContain('"API keys: Read & write"');
  });

  it('over HTTP (localFiles: false) the key tools have no tokenPath', async () => {
    const server = new McpServer({ name: 'http-like', version: '0' });
    for (const t of createTools({ localFiles: false })) t.installTo(server);
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const remote = new Client({ name: 'remote', version: '0' });
    await remote.connect(c);
    const tools = (await remote.listTools()).tools;
    for (const name of ['get_api_key', 'create_api_key']) {
      const t = tools.find((x) => x.name === name)!;
      expect(Object.keys(t.inputSchema.properties ?? {})).not.toContain('tokenPath');
      expect(Object.keys(t.inputSchema.properties ?? {})).not.toContain('overwrite');
      expect(t.description).not.toContain('tokenPath');
    }
    await remote.close();
  });
});
