/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ListProjectsTool } from '../../../src/tools/projects/list-projects-tool.js';
import { GetProjectTool } from '../../../src/tools/projects/get-project-tool.js';
import { CreateProjectTool } from '../../../src/tools/projects/create-project-tool.js';
import { UpdateProjectTool } from '../../../src/tools/projects/update-project-tool.js';
import { ListApiKeysTool } from '../../../src/tools/projects/list-api-keys-tool.js';
import { GetApiKeyTool } from '../../../src/tools/projects/get-api-key-tool.js';
import { CreateApiKeyTool } from '../../../src/tools/projects/create-api-key-tool.js';
import { RenameApiKeyTool } from '../../../src/tools/projects/rename-api-key-tool.js';
import * as projects from '../../../src/services/projects.js';
import * as keys from '../../../src/services/api-keys.js';
import { API_KEY, PROJECT } from '../../fixtures/tool-results.js';

vi.mock('../../../src/services/projects.js');
vi.mock('../../../src/services/api-keys.js');

const PID = '7f3a9c1e-0000-4000-8000-000000000000';
const text = (r: any): any => JSON.parse(r.content[0].text);
const ERR = { error: 'portal says no', status_code: 404, code: 'project_not_found' as const };

describe('project and API key tools', () => {
  beforeEach(() => vi.clearAllMocks());

  it('annotate reads as read-only and creates as not idempotent', () => {
    for (const t of [
      new ListProjectsTool(),
      new GetProjectTool(),
      new ListApiKeysTool(),
      new GetApiKeyTool({ localFiles: false }),
    ]) {
      expect(t.annotations.readOnlyHint).toBe(true);
    }
    // On a local server get_api_key can write the key to a file, and replace one.
    expect(new GetApiKeyTool().annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    // create_api_key only adds a key, but on a local server it can also replace a file with it.
    expect(new CreateApiKeyTool().annotations.destructiveHint).toBe(true);
    expect(new CreateApiKeyTool({ localFiles: false }).annotations.destructiveHint).toBe(false);
    // rename_api_key replaces the old name.
    expect(new RenameApiKeyTool().annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    // update_project replaces the name, the description and the whole origins list.
    expect(new UpdateProjectTool().annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const t of [new CreateProjectTool(), new CreateApiKeyTool()]) {
      expect(t.annotations.readOnlyHint).toBe(false);
      expect(t.annotations.idempotentHint).toBe(false);
    }
    for (const t of [new UpdateProjectTool(), new RenameApiKeyTool()]) expect(t.annotations.idempotentHint).toBe(true);
  });

  it('say what only the portal can do', () => {
    for (const t of [new ListProjectsTool(), new CreateProjectTool(), new UpdateProjectTool()]) {
      expect(t.description).toContain('only possible in the developer portal');
    }
    expect(new ListApiKeysTool().description).toContain('Disabling or deleting keys');
  });

  it('pass inputs through and return the service result', async () => {
    vi.mocked(projects.listProjects).mockResolvedValue({ total: 0, projects: [], note: '' });
    expect(text(await new ListProjectsTool().run({})).total).toBe(0);

    vi.mocked(projects.getProject).mockResolvedValue({ ...PROJECT, id: PID });
    expect(text(await new GetProjectTool().run({ projectId: PID })).id).toBe(PID);

    vi.mocked(projects.createProject).mockResolvedValue({ project: { ...PROJECT, id: PID }, notes: [] });
    await new CreateProjectTool().run({ name: ' Fleet tracker ', origins: ['*.a.com'] });
    expect(vi.mocked(projects.createProject).mock.calls[0][0]).toEqual({ name: 'Fleet tracker', origins: ['*.a.com'] });

    vi.mocked(projects.updateProject).mockResolvedValue({ ...PROJECT, id: PID });
    await new UpdateProjectTool().run({ projectId: PID, allowEmptyOrigin: false });
    expect(vi.mocked(projects.updateProject).mock.calls[0][0]).toEqual({ projectId: PID, allowEmptyOrigin: false });

    vi.mocked(keys.listApiKeys).mockResolvedValue({ projectId: PID, active: [], disabled: [], note: '' });
    expect(text(await new ListApiKeysTool().run({ projectId: PID })).projectId).toBe(PID);

    vi.mocked(keys.renameApiKey).mockResolvedValue({ ...API_KEY, name: 'Production EU' });
    expect(text(await new RenameApiKeyTool().run({ projectId: PID, keyId: 'k1', name: 'Production EU' })).name).toBe(
      'Production EU'
    );
  });

  it('get_api_key and create_api_key forward revealToken and tokenPath only on a local server', async () => {
    vi.mocked(keys.getApiKey).mockResolvedValue({ key: API_KEY, notes: [] });
    await new GetApiKeyTool().run({ projectId: PID, keyId: 'k1', tokenPath: 'k.txt' });
    expect(vi.mocked(keys.getApiKey).mock.calls[0][1]).toEqual({
      revealToken: false,
      tokenPath: 'k.txt',
      localFiles: true,
    });
    await new GetApiKeyTool({ localFiles: false }).run({
      projectId: PID,
      keyId: 'k1',
      tokenPath: 'k.txt',
      revealToken: true,
    });
    expect(vi.mocked(keys.getApiKey).mock.calls[1][1]).toEqual({
      revealToken: false,
      tokenPath: undefined,
      localFiles: false,
    });

    vi.mocked(keys.createApiKey).mockResolvedValue({ key: API_KEY, notes: [] });
    await new CreateApiKeyTool().run({ projectId: PID, name: 'Production', tokenPath: 'k.txt' });
    expect(vi.mocked(keys.createApiKey).mock.calls[0][1]).toEqual({
      revealToken: false,
      tokenPath: 'k.txt',
      localFiles: true,
    });
    await new CreateApiKeyTool({ localFiles: false }).run({ projectId: PID, name: 'Production', tokenPath: 'k.txt' });
    expect(vi.mocked(keys.createApiKey).mock.calls[1][1]).toEqual({
      revealToken: false,
      tokenPath: undefined,
      localFiles: false,
    });

    // overwrite goes with tokenPath: forwarded locally, dropped over HTTP.
    await new GetApiKeyTool().run({ projectId: PID, keyId: 'k1', tokenPath: 'k.txt', overwrite: true });
    expect(vi.mocked(keys.getApiKey).mock.calls[2][1]).toStrictEqual({
      revealToken: false,
      tokenPath: 'k.txt',
      overwrite: true,
      localFiles: true,
    });
    await new GetApiKeyTool({ localFiles: false }).run({
      projectId: PID,
      keyId: 'k1',
      tokenPath: 'k.txt',
      overwrite: true,
      localFiles: true,
    });
    expect(vi.mocked(keys.getApiKey).mock.calls[3][1]).toStrictEqual({
      revealToken: false,
      tokenPath: undefined,
      overwrite: undefined,
      localFiles: false,
    });
    await new CreateApiKeyTool().run({ projectId: PID, name: 'Production', tokenPath: 'k.txt', overwrite: true });
    expect(vi.mocked(keys.createApiKey).mock.calls[2][1]).toStrictEqual({
      revealToken: false,
      tokenPath: 'k.txt',
      overwrite: true,
      localFiles: true,
    });
    await new CreateApiKeyTool({ localFiles: false }).run({
      projectId: PID,
      name: 'Production',
      tokenPath: 'k.txt',
      overwrite: true,
      localFiles: true,
    });
    expect(vi.mocked(keys.createApiKey).mock.calls[3][1]).toStrictEqual({
      revealToken: false,
      tokenPath: undefined,
      overwrite: undefined,
      localFiles: false,
    });
    expect(new CreateApiKeyTool({ localFiles: false }).description).not.toContain('tokenPath');
    // Over HTTP nothing would stop a client that approves read-only tools by itself from revealing a key.
    for (const t of [new GetApiKeyTool({ localFiles: false }), new CreateApiKeyTool({ localFiles: false })]) {
      expect(t.description).not.toContain('revealToken');
      expect(t.description).toContain('never shown by this server over HTTP');
      expect(JSON.stringify(t.inputSchema.shape)).not.toContain('revealToken');
    }
    await new CreateApiKeyTool({ localFiles: false }).run({ projectId: PID, name: 'Production', revealToken: true });
    expect(vi.mocked(keys.createApiKey).mock.calls[4][1]).toMatchObject({ revealToken: false });
  });

  it.each([
    [
      'get_project',
      () => vi.mocked(projects.getProject).mockResolvedValue(ERR),
      () => new GetProjectTool().run({ projectId: PID }),
    ],
    [
      'list_projects',
      () => vi.mocked(projects.listProjects).mockResolvedValue(ERR),
      () => new ListProjectsTool().run({}),
    ],
    [
      'create_project',
      () => vi.mocked(projects.createProject).mockResolvedValue(ERR),
      () => new CreateProjectTool().run({ name: 'Fleet tracker' }),
    ],
    [
      'update_project',
      () => vi.mocked(projects.updateProject).mockResolvedValue(ERR),
      () => new UpdateProjectTool().run({ projectId: PID, name: 'Fleet tracker' }),
    ],
    [
      'list_api_keys',
      () => vi.mocked(keys.listApiKeys).mockResolvedValue(ERR),
      () => new ListApiKeysTool().run({ projectId: PID }),
    ],
    [
      'get_api_key',
      () => vi.mocked(keys.getApiKey).mockResolvedValue(ERR),
      () => new GetApiKeyTool().run({ projectId: PID, keyId: 'k1' }),
    ],
    [
      'create_api_key',
      () => vi.mocked(keys.createApiKey).mockResolvedValue(ERR),
      () => new CreateApiKeyTool().run({ projectId: PID, name: 'Production' }),
    ],
    [
      'rename_api_key',
      () => vi.mocked(keys.renameApiKey).mockResolvedValue(ERR),
      () => new RenameApiKeyTool().run({ projectId: PID, keyId: 'k1', name: 'Production' }),
    ],
  ])('%s passes a service error through as isError', async (_n, arrange, act) => {
    arrange();
    const r = await act();
    expect(r.isError).toBe(true);
    expect(text(r).error).toBe('portal says no');
  });

  it('refuse invalid input without calling the services', async () => {
    expect((await new CreateProjectTool().run({ name: 'Fleet' })).isError).toBe(true);
    expect((await new GetProjectTool().run({ projectId: 'fleet' })).isError).toBe(true);
    expect((await new UpdateProjectTool().run({ projectId: PID })).isError).toBe(true);
    expect((await new ListApiKeysTool().run({})).isError).toBe(true);
    expect((await new GetApiKeyTool().run({ projectId: PID })).isError).toBe(true);
    expect((await new CreateApiKeyTool().run({ projectId: PID, name: 'Prod' })).isError).toBe(true);
    expect((await new RenameApiKeyTool().run({ projectId: PID, keyId: 'k1' })).isError).toBe(true);
    // "/keys/.." would become the project's own path: the rename never reaches the portal.
    expect((await new RenameApiKeyTool().run({ projectId: PID, keyId: '..', name: 'Production' })).isError).toBe(true);
    expect((await new GetApiKeyTool().run({ projectId: PID, keyId: '.' })).isError).toBe(true);
    expect(keys.renameApiKey).not.toHaveBeenCalled();
    expect(keys.getApiKey).not.toHaveBeenCalled();
    expect(projects.createProject).not.toHaveBeenCalled();
    expect(projects.getProject).not.toHaveBeenCalled();
    expect(keys.createApiKey).not.toHaveBeenCalled();
  });
});
