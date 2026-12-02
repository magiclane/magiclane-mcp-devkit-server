/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListStylesTool } from '../../../src/tools/styles/list-styles-tool.js';
import { ListTemplatesTool } from '../../../src/tools/styles/list-templates-tool.js';
import { GetStyleTool } from '../../../src/tools/styles/get-style-tool.js';
import { DownloadStyleTool } from '../../../src/tools/styles/download-style-tool.js';
import { CreateStyleTool } from '../../../src/tools/styles/create-style-tool.js';
import { UpdateStyleTool } from '../../../src/tools/styles/update-style-tool.js';
import { EditStyleDetailsTool } from '../../../src/tools/styles/edit-style-details-tool.js';
import { ValidateStyleTool } from '../../../src/tools/styles/validate-style-tool.js';
import { createTools } from '../../../src/tools/index.js';
import { clearTemplateCheckCache } from '../../../src/services/style-validation.js';
import { STYLE_VALIDATION } from '../../../src/config/constants.js';
import { StyleSummaryResultSchema } from '../../../src/schemas/styles/style-results.js';
import * as styles from '../../../src/services/styles.js';
import * as templates from '../../../src/services/templates.js';
import * as download from '../../../src/services/style-download.js';
import { MINIMAL_DOCUMENT, STYLE_ID, TEMPLATE_BASIC_1, VERSION_1, VALID_DOCUMENT } from '../../fixtures/styles.js';
import { JSON_DOWNLOAD, STYLE_SUMMARY } from '../../fixtures/tool-results.js';
import { asWindows } from '../../fixtures/platform.js';

vi.mock('../../../src/services/styles.js');
vi.mock('../../../src/services/templates.js');
vi.mock('../../../src/services/style-download.js');

const text = (r: any): any => JSON.parse(r.content[0].text);

describe('tool registry', () => {
  it('exposes the nine style tools, then the project and API key tools, then the offline maps tools', () => {
    expect(createTools().map((t) => t.name)).toEqual([
      'list_styles',
      'list_templates',
      'get_style',
      'download_style',
      'create_style',
      'update_style',
      'edit_style_details',
      'validate_style',
      'get_style_reference',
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
    ]);
  });

  it('marks read tools read-only and write tools as not read-only', () => {
    const readOnly = [
      'list_styles',
      'list_templates',
      'get_style',
      'validate_style',
      'get_style_reference',
      'list_projects',
      'get_project',
      'list_api_keys',
      'list_offline_map_versions',
      'list_offline_maps',
    ];
    // download_style and get_api_key can write a file on a local server, so they are
    // read-only only over HTTP, where they have no file input.
    const writesFilesLocally = ['download_style', 'get_api_key'];
    for (const t of createTools()) {
      expect(t.annotations.readOnlyHint, t.name).toBe(readOnly.includes(t.name));
    }
    for (const t of createTools({ localFiles: false })) {
      expect(t.annotations.readOnlyHint, t.name).toBe([...readOnly, ...writesFilesLocally].includes(t.name));
    }
    // Every tool states both hints, on both servers, so a client never falls back to the
    // spec default (destructiveHint: true) for a tool that only reads.
    for (const t of [...createTools(), ...createTools({ localFiles: false })]) {
      expect(typeof t.annotations.readOnlyHint, t.name).toBe('boolean');
      expect(typeof t.annotations.destructiveHint, t.name).toBe('boolean');
      if (t.annotations.readOnlyHint) expect(t.annotations.destructiveHint, t.name).toBe(false);
    }
    expect(new UpdateStyleTool().annotations.destructiveHint).toBe(true);
    // edit_style_details replaces the name, the description and the whole tags and purposes lists.
    expect(new EditStyleDetailsTool().annotations.destructiveHint).toBe(true);
    // validate_style reads a style from the portal when given an id.
    expect(new ValidateStyleTool().annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
    expect(new CreateStyleTool().annotations.idempotentHint).toBe(false);
  });

  it('no tool schema uses a list of types, which single-type dialects such as Gemini refuse', () => {
    const typeLists = (node: unknown, path: string): string[] => {
      if (node === null || typeof node !== 'object') return [];
      const here = !Array.isArray(node) && Array.isArray((node as { type?: unknown }).type) ? [path] : [];
      return here.concat(Object.entries(node).flatMap(([key, inner]) => typeLists(inner, `${path}.${key}`)));
    };

    const tools = [
      ...createTools({ toolsets: ['styles', 'projects', 'offline_maps'] }),
      ...createTools({ toolsets: ['styles', 'projects', 'offline_maps'], localFiles: false }),
    ];
    expect(tools.length).toBeGreaterThan(30);
    for (const t of tools) {
      const schemas = {
        inputSchema: z.toJSONSchema(t.inputSchema, { io: 'input' }),
        outputSchema: z.toJSONSchema(t.outputSchema, { io: 'output' }),
      };
      expect(typeLists(schemas, t.name), t.name).toEqual([]);
    }
  });

  it('write tools say what cannot be done here', () => {
    for (const t of [new CreateStyleTool(), new UpdateStyleTool(), new EditStyleDetailsTool()]) {
      expect(t.description).toContain('Studio actions');
    }
  });
});

describe('ListStylesTool', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the service result', async () => {
    vi.mocked(styles.listStyles).mockResolvedValue({ total: 0, returned: 0, styles: [] });
    const r = await new ListStylesTool().run({ limit: 50 });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toEqual({ total: 0, returned: 0, styles: [] });
    expect(vi.mocked(styles.listStyles).mock.calls[0][0]).toEqual({ limit: 50 });
  });

  it('accepts a style whose resolution, version and save time are null', async () => {
    // The External API v1 reference allows all three to be null; the result must not be refused.
    const bare = { ...STYLE_SUMMARY, resolution: null, version: null, updated: null };
    vi.mocked(styles.listStyles).mockResolvedValue({ total: 1, returned: 1, styles: [bare] });
    const r = await new ListStylesTool().run({ limit: 50 });
    expect(r.isError).toBeUndefined();
    expect(text(r).styles[0]).toMatchObject({ resolution: null, version: null, updated: null });
  });

  it('advertises the nullable strings as a union, not as a list of types', () => {
    const { properties } = z.toJSONSchema(StyleSummaryResultSchema, { io: 'output' });
    for (const field of ['resolution', 'version'] as const) {
      expect(properties?.[field], field).toMatchObject({ anyOf: [{ type: 'string' }, { type: 'null' }] });
    }
  });

  it('flags a service error', async () => {
    vi.mocked(styles.listStyles).mockResolvedValue({ error: 'nope', status_code: 401, code: 'key_invalid' });
    const r = await new ListStylesTool().run({ limit: 50 });
    expect(r.isError).toBe(true);
    expect(text(r).code).toBe('key_invalid');
  });

  it('rejects invalid input without calling the service', async () => {
    const r = await new ListStylesTool().run({ limit: 0 });
    expect(r.isError).toBe(true);
    expect(styles.listStyles).not.toHaveBeenCalled();
  });
});

describe('ListTemplatesTool / GetStyleTool / DownloadStyleTool', () => {
  beforeEach(() => vi.clearAllMocks());

  it('list_templates passes through', async () => {
    vi.mocked(templates.listTemplates).mockResolvedValue({ groups: 0, templates: [], note: '' });
    expect(text(await new ListTemplatesTool().run({})).groups).toBe(0);
  });

  it('get_style requires a UUID', async () => {
    const r = await new GetStyleTool().run({ id: 'x' });
    expect(r.isError).toBe(true);
    expect(styles.getStyle).not.toHaveBeenCalled();
    vi.mocked(styles.getStyle).mockResolvedValue(STYLE_SUMMARY);
    expect(text(await new GetStyleTool().run({ id: STYLE_ID })).id).toBe(STYLE_ID);
    expect(vi.mocked(styles.getStyle).mock.calls[0][0]).toEqual({ id: STYLE_ID, includeData: true });
  });

  it('download_style defaults the format', async () => {
    vi.mocked(download.downloadStyle).mockResolvedValue(JSON_DOWNLOAD);
    await new DownloadStyleTool().run({ id: STYLE_ID });
    expect(vi.mocked(download.downloadStyle).mock.calls[0][0]).toEqual({ id: STYLE_ID, format: 'json' });
  });
});

describe('CreateStyleTool', () => {
  beforeEach(() => vi.clearAllMocks());

  it('enforces exactly one of templateId / data', async () => {
    const r = await new CreateStyleTool().run({ name: 'n' });
    expect(r.isError).toBe(true);
    expect(text(r).error).toContain('exactly one');
    expect(styles.createStyle).not.toHaveBeenCalled();
  });

  it('calls the service with de-duplicated tags', async () => {
    clearTemplateCheckCache();
    vi.mocked(styles.getStyle).mockResolvedValue({ ...STYLE_SUMMARY, data: VALID_DOCUMENT } as any);
    vi.mocked(styles.createStyle).mockResolvedValue({
      style: STYLE_SUMMARY,
      detailsApplied: true,
      notes: [],
    });
    const r = await new CreateStyleTool().run({ name: ' n ', templateId: TEMPLATE_BASIC_1, tags: ['a', 'a'] });
    expect(r.isError).toBeUndefined();
    expect(vi.mocked(styles.createStyle).mock.calls[0][0]).toEqual({
      name: 'n',
      templateId: TEMPLATE_BASIC_1,
      tags: ['a'],
    });
  });
});

/** VALID_DOCUMENT with an empty "all" filter on its first layer, which Studio flags. */
const flagged = (): any => {
  const doc = structuredClone(VALID_DOCUMENT) as any;
  doc.map_schemes_section.map_schemes[0].definition.layers[0].filter = { condition: 'all', expression: [] };
  return doc;
};

describe('warnings after a save', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTemplateCheckCache();
  });
  const created = { style: STYLE_SUMMARY, detailsApplied: true, notes: ['n1'] };

  it('create_style from data lists them with a note naming the new version', async () => {
    vi.mocked(styles.createStyle).mockResolvedValue(created);
    const out = text(await new CreateStyleTool().run({ name: 'x', data: flagged() }));
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toMatchObject({ kind: 'empty-filter', askUser: false });
    expect(out.warnings[0].fix.map((o: any) => o.op)).toEqual(['test', 'remove']);
    expect(out.warnings[0].message).toContain('"Filter unreadable"');
    expect(out.warningsTruncated).toBeUndefined();
    expect(out.notes[0]).toBe('n1');
    expect(out.notes[1]).toContain(`with update_style (id ${STYLE_SUMMARY.id}, baseVersion ${STYLE_SUMMARY.version})`);
    expect(styles.getStyle).not.toHaveBeenCalled();
  });

  it('create_style asks to check a style taken from the list before its warnings are fixed', async () => {
    vi.mocked(styles.createStyle).mockResolvedValue({ ...created, takenFromList: true });
    const out = text(await new CreateStyleTool().run({ name: 'x', data: flagged() }));
    expect(out.takenFromList).toBe(true);
    expect(out.notes[1]).toContain(
      `save again once get_style has shown that style ${STYLE_SUMMARY.id} is the one just created, with update_style`
    );
  });

  it('create_style from data leaves a clean style alone, and omits a missing version', async () => {
    vi.mocked(styles.createStyle).mockResolvedValue(created);
    const clean = text(await new CreateStyleTool().run({ name: 'x', data: VALID_DOCUMENT }));
    expect(clean.warnings).toBeUndefined();
    expect(clean.notes).toEqual(['n1']);
    vi.mocked(styles.createStyle).mockResolvedValue({ ...created, style: { ...STYLE_SUMMARY, version: null } });
    const out = text(await new CreateStyleTool().run({ name: 'x', data: flagged() }));
    expect(out.notes[1]).toContain(`with update_style (id ${STYLE_SUMMARY.id})`);
  });

  it('create_style from a template checks the template once, then answers from memory', async () => {
    vi.mocked(styles.createStyle).mockResolvedValue(created);
    vi.mocked(styles.getStyle).mockResolvedValue({ ...STYLE_SUMMARY, data: flagged() } as any);
    const out = text(await new CreateStyleTool().run({ name: 'x', templateId: TEMPLATE_BASIC_1 }));
    expect(vi.mocked(styles.getStyle).mock.calls[0][0]).toEqual({ id: TEMPLATE_BASIC_1, includeData: true });
    expect(out.warnings).toHaveLength(1);
    const again = text(await new CreateStyleTool().run({ name: 'y', templateId: TEMPLATE_BASIC_1 }));
    expect(again.warnings).toHaveLength(1);
    expect(styles.getStyle).toHaveBeenCalledTimes(1);
  });

  it('create_style counts the warnings it does not list', async () => {
    const extra = 2;
    const doc = flagged();
    const first = doc.map_schemes_section.map_schemes[0].definition.layers[0];
    doc.map_schemes_section.map_schemes[0].definition.layers = [
      // Ids that go down to 1, as the layers of a style do.
      ...Array.from({ length: STYLE_VALIDATION.MAX_LAYER_WARNINGS + extra }, (_, i) => ({
        ...first,
        id: STYLE_VALIDATION.MAX_LAYER_WARNINGS + extra - i,
      })),
      ...doc.map_schemes_section.map_schemes[0].definition.layers.slice(1),
    ];
    vi.mocked(styles.createStyle).mockResolvedValue(created);
    const out = text(await new CreateStyleTool().run({ name: 'x', data: doc }));
    expect(out.warnings).toHaveLength(STYLE_VALIDATION.MAX_LAYER_WARNINGS);
    expect(out.warningsTruncated).toBe(extra);
    expect(out.notes[1]).toContain(`${STYLE_VALIDATION.MAX_LAYER_WARNINGS + extra} warnings are left`);
  });

  it('create_style from a template says how to check when the template cannot be read, and still succeeds', async () => {
    vi.mocked(styles.createStyle).mockResolvedValue(created);
    vi.mocked(styles.getStyle).mockResolvedValue({ error: 'down', status_code: 503 });
    const r = await new CreateStyleTool().run({ name: 'x', templateId: TEMPLATE_BASIC_1 });
    expect(r.isError).toBeUndefined();
    expect(text(r).notes[1]).toContain(`run validate_style with id ${STYLE_SUMMARY.id}`);
  });

  it('update_style lists them with a note naming the new version, after any note of the save', async () => {
    const saved = { id: STYLE_ID, version: 'v2', updated: null, saved: true as const, note: '' };
    vi.mocked(styles.replaceStyleContent).mockResolvedValue(saved);
    const out = text(await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, data: flagged() }));
    expect(out.warnings).toHaveLength(1);
    expect(out.note).toMatch(/^Saved, but 1 warning is left .*baseVersion v2\)/);
    vi.mocked(styles.replaceStyleContent).mockResolvedValue({ ...saved, note: 'Confirmed.' });
    const again = text(await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, data: flagged() }));
    expect(again.note).toMatch(/^Confirmed\. Saved, but/);
  });
});

describe('UpdateStyleTool', () => {
  beforeEach(() => vi.clearAllMocks());

  it('validates offline first and does not call the portal on schema problems', async () => {
    const r = await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, data: MINIMAL_DOCUMENT });
    expect(r.isError).toBe(true);
    expect(text(r).code).toBe('invalid_style');
    expect(text(r).details.problems.length).toBeGreaterThan(0);
    expect(styles.replaceStyleContent).not.toHaveBeenCalled();
  });

  it('sends a document that passes offline validation', async () => {
    vi.mocked(styles.replaceStyleContent).mockResolvedValue({
      id: STYLE_ID,
      version: 'v2',
      updated: null,
      saved: true,
      note: '',
    });
    const r = await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, data: VALID_DOCUMENT });
    expect(r.isError).toBeUndefined();
    expect(vi.mocked(styles.replaceStyleContent).mock.calls[0][0]).toMatchObject({
      id: STYLE_ID,
      data: VALID_DOCUMENT,
    });
  });

  it('sends when offline validation is disabled', async () => {
    vi.mocked(styles.replaceStyleContent).mockResolvedValue({
      id: STYLE_ID,
      version: 'v2',
      updated: null,
      saved: true,
      note: '',
    });
    const r = await new UpdateStyleTool().run({
      id: STYLE_ID,
      baseVersion: VERSION_1,
      data: MINIMAL_DOCUMENT,
      validateOffline: false,
    });
    expect(r.isError).toBeUndefined();
    expect(text(r).version).toBe('v2');
  });

  it('requires baseVersion', async () => {
    const r = await new UpdateStyleTool().run({ id: STYLE_ID, data: MINIMAL_DOCUMENT });
    expect(r.isError).toBe(true);
    expect(text(r).error).toContain('baseVersion');
  });
});

describe('EditStyleDetailsTool', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires at least one field', async () => {
    const r = await new EditStyleDetailsTool().run({ id: STYLE_ID, baseVersion: VERSION_1 });
    expect(r.isError).toBe(true);
    expect(styles.updateStyleDetails).not.toHaveBeenCalled();
  });

  it('rejects an unknown purpose client-side', async () => {
    const r = await new EditStyleDetailsTool().run({ id: STYLE_ID, baseVersion: VERSION_1, purposes: ['testing'] });
    expect(r.isError).toBe(true);
    expect(styles.updateStyleDetails).not.toHaveBeenCalled();
  });

  it('passes a valid patch through', async () => {
    vi.mocked(styles.updateStyleDetails).mockResolvedValue({ ...STYLE_SUMMARY, name: 'N' });
    const r = await new EditStyleDetailsTool().run({
      id: STYLE_ID,
      baseVersion: VERSION_1,
      name: 'N',
      purposes: ['browse'],
    });
    expect(text(r).name).toBe('N');
  });
});

describe('ValidateStyleTool', () => {
  it('validates inline data without the portal', async () => {
    const r = await new ValidateStyleTool().run({ data: {} });
    expect(r.isError).toBeUndefined();
    const report = text(r);
    expect(report.valid).toBe(false);
    expect(report.problems[0].path).toBe('');
  });
});

describe('tools pass service errors through as isError results', () => {
  beforeEach(() => vi.clearAllMocks());
  const err = { error: 'portal says no', status_code: 404, code: 'style_not_found' as const };

  it.each([
    [
      'list_templates',
      () => vi.mocked(templates.listTemplates).mockResolvedValue(err),
      () => new ListTemplatesTool().run({}),
    ],
    [
      'get_style',
      () => vi.mocked(styles.getStyle).mockResolvedValue(err),
      () => new GetStyleTool().run({ id: STYLE_ID }),
    ],
    [
      'download_style',
      () => vi.mocked(download.downloadStyle).mockResolvedValue(err),
      () => new DownloadStyleTool().run({ id: STYLE_ID }),
    ],
    [
      'create_style',
      () => vi.mocked(styles.createStyle).mockResolvedValue(err),
      () => new CreateStyleTool().run({ name: 'n', templateId: TEMPLATE_BASIC_1 }),
    ],
    [
      'update_style',
      () => vi.mocked(styles.replaceStyleContent).mockResolvedValue(err),
      () =>
        new UpdateStyleTool().run({
          id: STYLE_ID,
          baseVersion: VERSION_1,
          data: MINIMAL_DOCUMENT,
          validateOffline: false,
        }),
    ],
    [
      'edit_style_details',
      () => vi.mocked(styles.updateStyleDetails).mockResolvedValue(err),
      () => new EditStyleDetailsTool().run({ id: STYLE_ID, baseVersion: VERSION_1, name: 'n' }),
    ],
  ])('%s', async (_name, arrange, act) => {
    arrange();
    const r = await act();
    expect(r.isError).toBe(true);
    expect(text(r).error).toBe('portal says no');
  });

  it('rejects invalid input before calling the service', async () => {
    expect((await new DownloadStyleTool().run({ id: STYLE_ID, format: 'xml' })).isError).toBe(true);
    expect((await new ValidateStyleTool().run({})).isError).toBe(true);
    expect((await new UpdateStyleTool().run({ id: 'nope' })).isError).toBe(true);
    expect(download.downloadStyle).not.toHaveBeenCalled();
  });

  it('validate_style reports an unreadable file as an error result', async () => {
    const r = await new ValidateStyleTool().run({ path: '/definitely/missing.json' });
    expect(r.isError).toBe(true);
    expect(text(r).code).toBe('validation');
  });

  it('update_style marks truncated problem lists', async () => {
    const many: Record<string, unknown> = { sources_list: {}, map_schemes_section: {}, icons_section: {} };
    for (let i = 0; i < 60; i++) many[`junk${i}`] = 1;
    (many.sources_list as Record<string, unknown>) = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`x${i}`, i])
    );
    const r = await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, data: many });
    expect(r.isError).toBe(true);
    expect(text(r).error).toMatch(/\(50\+ problem\(s\)\)/);
    expect(text(r).details.truncated).toBeGreaterThan(0);
  });
});

describe('file paths, local and over HTTP', () => {
  let dir: string;
  const receipt = { id: STYLE_ID, version: 'v2', updated: null, saved: true as const, note: '' };

  beforeEach(async () => {
    vi.clearAllMocks();
    dir = await mkdtemp(join(tmpdir(), 'devkit-tools-'));
  });

  it('update_style saves the document read from the file and says where it came from', async () => {
    const path = join(dir, 'night.json');
    await writeFile(path, JSON.stringify({ ...MINIMAL_DOCUMENT, metadata: { edited: true } }), 'utf-8');
    vi.mocked(styles.replaceStyleContent).mockResolvedValue(receipt);
    const r = await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, path, validateOffline: false });
    expect(r.isError).toBeUndefined();
    expect(vi.mocked(styles.replaceStyleContent).mock.calls[0][0]).toEqual({
      id: STYLE_ID,
      baseVersion: VERSION_1,
      data: { ...MINIMAL_DOCUMENT, metadata: { edited: true } },
    });
    expect(text(r).version).toBe('v2');
    expect(text(r).from).toBe(path);
  });

  it('update_style checks the file content offline and names the file in the problems', async () => {
    const path = join(dir, 'minimal.json');
    await writeFile(path, JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    const r = await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, path });
    expect(r.isError).toBe(true);
    expect(text(r).code).toBe('invalid_style');
    expect(text(r).details.from).toBe(path);
    expect(styles.replaceStyleContent).not.toHaveBeenCalled();
  });

  it('update_style refuses a file that is missing or not a style document, without calling the portal', async () => {
    const missing = await new UpdateStyleTool().run({
      id: STYLE_ID,
      baseVersion: VERSION_1,
      path: join(dir, 'x.json'),
    });
    expect(text(missing).code).toBe('validation');
    const path = join(dir, 'list.json');
    await writeFile(path, '[1, 2, 3]', 'utf-8');
    const notStyle = await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, path });
    expect(text(notStyle).error).toMatch(/does not hold a style document/);
    expect(styles.replaceStyleContent).not.toHaveBeenCalled();
  });

  it('update_style refuses data and path together', async () => {
    const r = await new UpdateStyleTool().run({
      id: STYLE_ID,
      baseVersion: VERSION_1,
      data: MINIMAL_DOCUMENT,
      path: 'x',
    });
    expect(r.isError).toBe(true);
    expect(text(r).error).toMatch(/exactly one of data and path/);
  });

  it('create_style creates the style from the file and sends no path to the portal', async () => {
    const path = join(dir, 'new.json');
    await writeFile(path, JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    vi.mocked(styles.createStyle).mockResolvedValue({
      style: STYLE_SUMMARY,
      detailsApplied: false,
      notes: [],
    });
    const r = await new CreateStyleTool().run({ name: 'From a file', path, tags: ['night'] });
    expect(r.isError).toBeUndefined();
    expect(vi.mocked(styles.createStyle).mock.calls[0][0]).toEqual({
      name: 'From a file',
      data: MINIMAL_DOCUMENT,
      tags: ['night'],
    });
    expect(text(r).from).toBe(path);
  });

  it('create_style from a file passes a portal error through', async () => {
    const path = join(dir, 'refused.json');
    await writeFile(path, JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    vi.mocked(styles.createStyle).mockResolvedValue({
      error: 'portal says no',
      status_code: 400,
      code: 'invalid_style',
    });
    const r = await new CreateStyleTool().run({ name: 'x', path });
    expect(r.isError).toBe(true);
    expect(text(r).error).toBe('portal says no');
  });

  it('create_style passes a file error through without calling the portal', async () => {
    const r = await new CreateStyleTool().run({ name: 'x', path: join(dir, 'missing.json') });
    expect(text(r).code).toBe('validation');
    expect(styles.createStyle).not.toHaveBeenCalled();
  });

  // Every tool that takes a file locally, with the sentence its description adds for it (if any).
  const FILE_TOOLS = ['create_style', 'update_style', 'download_style', 'validate_style'];
  const FILE_SENTENCE: Record<string, RegExp> = {
    create_style: /as the path of a JSON file on this computer/,
    // The version is read before the download, so a save made in Studio meanwhile is refused.
    update_style: /send a file instead of data: first read the "version" with get_style/,
    download_style: /Give a path to write the file to disk/,
  };

  it('over HTTP no tool offers a path or mentions one', async () => {
    const tools = createTools({ localFiles: false });
    for (const tool of tools) {
      expect('path' in (tool.inputSchema as any).shape, tool.name).toBe(false);
      expect('overwrite' in (tool.inputSchema as any).shape, tool.name).toBe(false);
      if (FILE_SENTENCE[tool.name]) expect(tool.description, tool.name).not.toMatch(FILE_SENTENCE[tool.name]);
    }
    const r = await new UpdateStyleTool({ localFiles: false }).run({ id: STYLE_ID, baseVersion: VERSION_1, path: 'x' });
    expect(r.isError).toBe(true);
    expect(styles.replaceStyleContent).not.toHaveBeenCalled();
  });

  it('over HTTP validate_style refuses a path instead of reading a file on the server', async () => {
    const path = join(dir, 'style.json');
    await writeFile(path, JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    const r = await new ValidateStyleTool({ localFiles: false }).run({ path });
    expect(r.isError).toBe(true);
    expect(text(r).error).toContain('exactly one of data and id');
  });

  it('over HTTP download_style drops a path and tells the service to answer inline', async () => {
    vi.mocked(download.downloadStyle).mockResolvedValue(JSON_DOWNLOAD);
    await new DownloadStyleTool({ localFiles: false }).run({ id: STYLE_ID, path: join(dir, 'out.json') });
    const [params, , options] = vi.mocked(download.downloadStyle).mock.calls[0];
    expect(params).toEqual({ id: STYLE_ID, format: 'json' });
    expect(options).toEqual({ localFiles: false });
  });

  it('locally download_style passes the path and overwrite to the service', async () => {
    vi.mocked(download.downloadStyle).mockResolvedValue(JSON_DOWNLOAD);
    await new DownloadStyleTool().run({ id: STYLE_ID, path: 'night.json', overwrite: true });
    const [params, , options] = vi.mocked(download.downloadStyle).mock.calls[0];
    expect(params).toEqual({ id: STYLE_ID, format: 'json', path: 'night.json', overwrite: true });
    expect(options).toEqual({ localFiles: true });
    expect(new DownloadStyleTool().description).toContain('overwrite: true');
  });

  it('the file tools refuse a network path without reading it or calling the portal', async () => {
    const results = await asWindows(async () => [
      await new ValidateStyleTool().run({ path: '\\\\server\\share\\style.json' }),
      await new CreateStyleTool().run({ name: 'From a share', path: '\\\\server\\share\\style.json' }),
      await new UpdateStyleTool().run({ id: STYLE_ID, baseVersion: VERSION_1, path: '\\\\server\\share\\style.json' }),
    ]);
    for (const r of results) {
      expect(r.isError).toBe(true);
      expect(text(r).code).toBe('validation');
      expect(text(r).error).toContain('network or device path');
    }
    expect(styles.createStyle).not.toHaveBeenCalled();
    expect(styles.replaceStyleContent).not.toHaveBeenCalled();
  });

  it('locally the file tools offer a path and say what it is for', () => {
    const tools = createTools();
    for (const name of FILE_TOOLS) {
      const tool = tools.find((t) => t.name === name)!;
      expect('path' in (tool.inputSchema as any).shape, name).toBe(true);
      if (FILE_SENTENCE[name]) expect(tool.description, name).toMatch(FILE_SENTENCE[name]);
    }
  });
});
