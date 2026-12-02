/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import type { Request, Response } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { StyleDocument, StyleSummary, TemplateList } from '../../src/types/index.js';
import { MINIMAL_DOCUMENT, TEMPLATES, TEMPLATE_BASIC_1, TEMPLATE_BASIC_1_MODERN } from '../fixtures/styles.js';
import { sampleDocMarkdown } from '../fixtures/style-docs.js';

/**
 * An in-memory Styles Access API that follows the real one
 * closely enough for the integration tests: routes, status codes, error codes and
 * bodies, `baseVersion` conflicts, scopes, read-only templates, the refusal of unknown
 * PATCH fields and of unknown query values, and the download route.
 *
 * Keys: any key starting with `mlsk_rw_` has Studio: Read & write, `mlsk_ro_` has
 * Studio: Read, anything else is `401 key_invalid`.
 */
export interface FakeStylesApi {
  baseUrl: string;
  close(): Promise<void>;
  /** The stored styles, for assertions. */
  styles: Map<string, StyleSummary & { data: StyleDocument }>;
  /** Simulate a Studio save of a style: bumps its version. */
  touch(id: string): void;
  /** Make the next N requests fail with the given status and HTML body. */
  failNext(count: number, status?: number): void;
  requests: { method: string; path: string; requestId?: string }[];
}

let versionCounter = 0;
function nextVersion(): string {
  versionCounter++;
  return `2026-11-03 10:00:00.${String(versionCounter).padStart(6, '0')}`;
}

export async function startFakeStylesApi(): Promise<FakeStylesApi> {
  const app = express();
  app.use(express.json({ limit: '45mb' }));

  const styles = new Map<string, StyleSummary & { data: StyleDocument }>();
  const templateDocs = new Map<string, StyleDocument>([
    [TEMPLATE_BASIC_1, { ...MINIMAL_DOCUMENT, metadata: { template: 'Basic 1' } }],
    [
      TEMPLATE_BASIC_1_MODERN,
      {
        ...MINIMAL_DOCUMENT,
        // Like the shared templates: a layer whose filter has an empty expression list.
        map_schemes_section: {
          map_schemes: [
            {
              definition: {
                layers: [
                  { id: 212, COMMENT: 'Service', type: 'linkarrows', filter: { condition: 'all', expression: [] } },
                  { id: 1, type: 'background' },
                ],
              },
            },
          ],
        },
        metadata: { template: 'Basic 1 Modern' },
      } as StyleDocument,
    ],
  ]);
  const requests: FakeStylesApi['requests'] = [];
  let failures = { count: 0, status: 502 };

  const err = (res: Response, status: number, code: string, message: string, details?: unknown): void => {
    res.status(status).json(details === undefined ? { code, message } : { code, message, details });
  };

  // The website's reference pages, which need no key: served before the key check.
  app.get('/docs/guides/map-studio/reference/:file', (req, res) => {
    const slug = /^([a-z-]+)\.md$/.exec(req.params.file)?.[1];
    if (!slug) {
      res.status(404).type('html').send('<html><body>Not found</body></html>');
      return;
    }
    const title = slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
    res.type('text/markdown').send(sampleDocMarkdown(title));
  });

  app.use((req: Request, res: Response, next) => {
    requests.push({ method: req.method, path: req.path, requestId: req.header('x-request-id') });
    if (req.header('x-request-id')) res.setHeader('X-Request-Id', req.header('x-request-id')!);
    if (failures.count > 0) {
      failures.count--;
      res.status(failures.status).type('html').send('<html><body>Bad gateway</body></html>');
      return;
    }
    const auth = req.header('authorization') ?? '';
    const key = auth.replace(/^Bearer\s+/i, '');
    if (!key.startsWith('mlsk_rw_') && !key.startsWith('mlsk_ro_')) {
      err(res, 401, 'key_invalid', 'Send a valid secret key as "Authorization: Bearer <key>".');
      return;
    }
    (req as Request & { scope: string }).scope = key.startsWith('mlsk_rw_') ? 'styles:write' : 'styles:read';
    next();
  });

  const requireWrite = (req: Request, res: Response): boolean => {
    if ((req as Request & { scope: string }).scope !== 'styles:write') {
      err(res, 403, 'insufficient_scope', 'This secret key does not allow this operation.', {
        required: 'styles:write',
      });
      return false;
    }
    return true;
  };

  const summary = (s: StyleSummary & { data: StyleDocument }): StyleSummary => {
    const { data: _data, ...rest } = s;
    return rest;
  };

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  app.get('/apib/external/v1/styles/templates', (_req, res) => {
    const body: TemplateList = TEMPLATES;
    res.json(body);
  });

  app.get('/apib/external/v1/styles', (req, res) => {
    const { resolution } = req.query;
    if (resolution !== undefined && resolution !== 'high_res' && resolution !== 'low_res') {
      err(res, 400, 'invalid_parameter', 'resolution must be high_res or low_res.');
      return;
    }
    let list = [...styles.values()].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
    if (resolution !== undefined) list = list.filter((s) => s.resolution === resolution);
    res.json({ styles: list.map(summary) });
  });

  app.post('/apib/external/v1/styles', (req, res) => {
    if (!requireWrite(req, res)) return;
    const body = req.body ?? {};
    if ((body.templateId === undefined) === (body.data === undefined)) {
      err(res, 400, 'invalid_request', 'Send exactly one of templateId and data.');
      return;
    }
    let data: StyleDocument;
    if (body.templateId !== undefined) {
      const t = templateDocs.get(body.templateId);
      if (!t) {
        err(res, 404, 'template_not_found', 'No template with this id exists.');
        return;
      }
      data = structuredClone(t);
    } else {
      if (typeof body.data !== 'object' || body.data === null) {
        err(res, 400, 'invalid_json', 'data must be the complete style as a JSON object.');
        return;
      }
      for (const s of ['sources_list', 'map_schemes_section', 'icons_section']) {
        if (!(s in body.data)) {
          err(res, 400, 'invalid_style', 'The style does not match the style schema.', {
            keyword: 'required',
            args: { missing: s },
          });
          return;
        }
      }
      data = body.data;
    }
    const id = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const style = {
      id,
      name: String(body.name),
      description: '',
      resolution: 'low_res' as const,
      tags: [],
      purposes: [],
      updated: now,
      version: nextVersion(),
      published: null,
      isTemplate: false,
      data,
    };
    styles.set(id, style);
    res.status(201).setHeader('Location', `/apib/external/v1/styles/${id}`).json(summary(style));
  });

  app.get('/apib/external/v1/styles/:id/download', (req, res) => {
    const { id } = req.params;
    if (!UUID.test(id)) {
      err(res, 404, 'not_found', 'No such endpoint.');
      return;
    }
    const s = styles.get(id);
    const data = s?.data ?? templateDocs.get(id);
    const name = s?.name ?? 'Template';
    if (!data) {
      err(res, 404, 'style_not_found', 'No style with this id exists in your account.');
      return;
    }
    const { format } = req.query;
    if (format !== undefined && format !== 'json' && format !== 'proto') {
      err(res, 400, 'invalid_parameter', 'format must be json or proto.');
      return;
    }
    if (format === 'proto') {
      if (name === 'broken') {
        err(
          res,
          502,
          'build_failed',
          'The style could not be compiled.',
          'error: layer 12: unknown paint property "line-widht"'
        );
        return;
      }
      res
        .status(200)
        .setHeader('Content-Type', 'application/octet-stream')
        .setHeader('Content-Disposition', `attachment; filename="(Desktop) ${name} (${id}).style"`)
        .send(Buffer.from(`PROTO:${id}`));
      return;
    }
    res
      .status(200)
      .setHeader('Content-Type', 'application/json')
      .setHeader('Content-Disposition', `attachment; filename="${name} (${id}).json"`)
      .send(JSON.stringify(data));
  });

  app.get('/apib/external/v1/styles/:id', (req, res) => {
    const { id } = req.params;
    if (!UUID.test(id)) {
      err(res, 404, 'not_found', 'No such endpoint.');
      return;
    }
    const s = styles.get(id);
    if (s) {
      res.setHeader('ETag', `"${s.version}"`).json(s);
      return;
    }
    const t = templateDocs.get(id);
    if (t) {
      const v = TEMPLATES.groups.flatMap((g) => g.variations).find((x) => x.id === id)!;
      res.json({
        id,
        name: `${v.name}`,
        description: v.description,
        resolution: 'low_res',
        tags: [],
        purposes: [],
        updated: 1729086011,
        version: '2024-10-16 13:00:11.000000',
        published: 1729086011,
        isTemplate: true,
        data: t,
      });
      return;
    }
    err(res, 404, 'style_not_found', 'No style with this id exists in your account.');
  });

  const checkVersion = (s: StyleSummary, body: { baseVersion?: string }, res: Response): boolean => {
    if (body.baseVersion !== undefined && body.baseVersion !== s.version) {
      err(res, 409, 'conflict', 'The style was changed since you read it.', { version: s.version });
      return false;
    }
    return true;
  };

  /** A write to a template is refused as such, not as an unknown style. */
  const refuseTemplate = (id: string, res: Response): boolean => {
    if (!templateDocs.has(id)) return false;
    err(res, 403, 'template_read_only', 'Templates are read-only.');
    return true;
  };

  app.put('/apib/external/v1/styles/:id', (req, res) => {
    if (!requireWrite(req, res)) return;
    if (refuseTemplate(req.params.id, res)) return;
    const s = styles.get(req.params.id);
    if (!s) {
      err(res, 404, 'style_not_found', 'No style with this id exists in your account.');
      return;
    }
    const body = req.body ?? {};
    if (typeof body.data !== 'object' || body.data === null) {
      err(res, 400, 'invalid_json', 'data must be the complete style as a JSON object.');
      return;
    }
    if (!checkVersion(s, body, res)) return;
    for (const sec of ['sources_list', 'map_schemes_section', 'icons_section']) {
      if (!(sec in body.data)) {
        err(res, 400, 'invalid_style', 'The style does not match the style schema.', {
          keyword: 'required',
          args: { missing: sec },
        });
        return;
      }
    }
    s.data = body.data;
    s.version = nextVersion();
    s.updated = Math.floor(Date.now() / 1000);
    res.json({ id: s.id, version: s.version, updated: s.updated });
  });

  app.patch('/apib/external/v1/styles/:id', (req, res) => {
    if (!requireWrite(req, res)) return;
    if (refuseTemplate(req.params.id, res)) return;
    const s = styles.get(req.params.id);
    if (!s) {
      err(res, 404, 'style_not_found', 'No style with this id exists in your account.');
      return;
    }
    const body = req.body ?? {};
    // Unlike POST and PUT, PATCH refuses a field it does not know, so a typo never passes silently.
    const unknown = Object.keys(body).find(
      (k) => !['baseVersion', 'name', 'description', 'tags', 'purposes'].includes(k)
    );
    if (unknown) {
      err(res, 400, 'invalid_request', `Unknown field: ${unknown}`, { field: unknown });
      return;
    }
    const fields = ['name', 'description', 'tags', 'purposes'].filter((f) => body[f] !== undefined);
    if (fields.length === 0) {
      err(res, 400, 'invalid_request', 'Send at least one of name, description, tags and purposes.');
      return;
    }
    if (!checkVersion(s, body, res)) return;
    if (body.name !== undefined) s.name = body.name;
    if (body.description !== undefined) s.description = body.description;
    if (body.tags !== undefined) s.tags = body.tags;
    if (body.purposes !== undefined) s.purposes = Array.from(new Set(body.purposes as string[]));
    s.version = nextVersion();
    s.updated = Math.floor(Date.now() / 1000);
    res.json(summary(s));
  });

  app.use((_req, res) => err(res, 404, 'not_found', 'No such endpoint.'));

  const server: Server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}/apib/external/v1`,
    styles,
    requests,
    touch: (id) => {
      const s = styles.get(id);
      if (s) s.version = nextVersion();
    },
    failNext: (count, status = 502) => {
      failures = { count, status };
    },
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
