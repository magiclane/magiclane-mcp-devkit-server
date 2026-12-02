/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GetStyleReferenceTool } from '../../../src/tools/styles/get-style-reference-tool.js';
import * as docs from '../../../src/services/style-docs.js';
import { STYLE_ESSENTIALS } from '../../../src/resources/style-essentials.js';

vi.mock('../../../src/services/style-docs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/services/style-docs.js')>()),
  readStyleDoc: vi.fn(),
}));

const SHORT = '> Read from x.\n\n# Style file format\n\nIntro.\n\n## Colours\n\nABGR.\n\n## Fonts\n\nTTF or OTF.\n';
const body = (r: any): string => r.content[0].text;

describe('GetStyleReferenceTool', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the built-in essentials without arguments, with no download', async () => {
    const res = await new GetStyleReferenceTool().run({});
    expect(res.isError).toBeUndefined();
    expect(body(res)).toBe(STYLE_ESSENTIALS);
    expect(docs.readStyleDoc).not.toHaveBeenCalled();
  });

  it('cuts sections out of the essentials too', async () => {
    const res = await new GetStyleReferenceTool().run({ page: 'style-essentials', section: 'colours' });
    expect(body(res)).toContain('## Colours');
    expect(body(res)).toContain("## Studio's shared colours");
    expect(body(res)).not.toContain('## Paint values');
  });

  it('returns a short page whole, as plain Markdown', async () => {
    vi.mocked(docs.readStyleDoc).mockResolvedValue(SHORT);
    const res = await new GetStyleReferenceTool().run({ page: 'style-file-format' });
    expect(res.isError).toBeUndefined();
    expect(body(res)).toBe(SHORT);
    expect(docs.readStyleDoc).toHaveBeenCalledWith('style-file-format');
  });

  it('returns only the sections asked for', async () => {
    vi.mocked(docs.readStyleDoc).mockResolvedValue(SHORT);
    const res = await new GetStyleReferenceTool().run({ page: 'style-file-format', section: ' fonts ' });
    expect(body(res)).toContain('## Fonts');
    expect(body(res)).toContain('# Style file format');
    expect(body(res)).not.toContain('ABGR.');
  });

  it('lists the headings when no section matches', async () => {
    vi.mocked(docs.readStyleDoc).mockResolvedValue(SHORT);
    const res = await new GetStyleReferenceTool().run({ page: 'style-file-format', section: 'zoom' });
    expect(res.isError).toBe(true);
    const err = JSON.parse(body(res));
    expect(err.code).toBe('validation');
    expect(err.error).toContain('No heading of "style-file-format" contains "zoom"');
    expect(err.error).toContain('- Colours\n- Fonts');
  });

  it('returns the outline of a long page unless a section is asked for', async () => {
    const long = SHORT + '\n## Padding\n\n' + 'x'.repeat(61_000) + '\n';
    vi.mocked(docs.readStyleDoc).mockResolvedValue(long);
    const outline = body(await new GetStyleReferenceTool().run({ page: 'layer-types-reference' }));
    expect(outline.length).toBeLessThan(1000);
    expect(outline).toContain('- Padding');
    const section = body(await new GetStyleReferenceTool().run({ page: 'layer-types-reference', section: 'padding' }));
    expect(section.length).toBeGreaterThan(61_000);
  });

  it('passes a failed download through as an error', async () => {
    vi.mocked(docs.readStyleDoc).mockResolvedValue({
      error: 'Could not read the page',
      status_code: 502,
      code: 'network',
    });
    const res = await new GetStyleReferenceTool().run({ page: 'map-data-sources' });
    expect(res.isError).toBe(true);
    expect(JSON.parse(body(res)).code).toBe('network');
  });

  it('refuses an unknown page before downloading', async () => {
    const res = await new GetStyleReferenceTool().run({ page: 'nope' });
    expect(res.isError).toBe(true);
    expect(docs.readStyleDoc).not.toHaveBeenCalled();
  });

  it('is read-only and points to the resources', () => {
    const tool = new GetStyleReferenceTool();
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(tool.description).toContain('magiclane://docs/<page>');
    expect(tool.description).toContain('Without arguments: the style editing essentials');
    expect(tool.description).toContain('Read them before editing style JSON');
  });
});
