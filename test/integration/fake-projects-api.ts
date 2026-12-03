/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import type { Request, Response } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import type { ApiKey, Project } from '../../src/types/index.js';

/**
 * An in-memory External API v1 for the projects and API keys endpoints, following
 * the real one: routes, scopes, write limits, unique names, the
 * project and key limits, 404 for hidden/disabled projects, and unknown-field refusal.
 *
 * Keys: `mlsk_rw_…` has Projects and API keys "Read & write", `mlsk_ro_…` has "Read", anything
 * else is `401 key_invalid`. `failNext` makes the next requests answer an HTML 502.
 */
export interface FakeProjectsApi {
  baseUrl: string;
  close(): Promise<void>;
  projects: Map<string, Project & { visible: boolean; offlineMapsKey?: string }>;
  keys: Map<string, (ApiKey & { token: string; projectId: string })[]>;
  /** Projects the plan allows (409 project_limit_reached beyond). */
  projectLimit: number;
  /** Active keys a project may hold; disabled ones do not count (409 api_key_limit_reached beyond). */
  keyLimit: number;
  /** Whether the account has offline maps (403 offline_maps_not_allowed otherwise). */
  offlineMaps: boolean;
  /** Make POST /projects/{id}/keys answer 502 api_key_not_created (the key service refused or failed). */
  keyServiceDown: boolean;
  /** Make the next N requests fail with an HTML 502 *after* the write was applied. */
  failAfterWrite(count: number): void;
  requests: { method: string; path: string; body?: unknown }[];
}

export async function startFakeProjectsApi(): Promise<FakeProjectsApi> {
  const app = express();
  app.use(express.json({ limit: '45mb' }));
  const BASE = '/apib/external/v1';

  const api: Omit<FakeProjectsApi, 'baseUrl' | 'close' | 'failAfterWrite'> = {
    projects: new Map(),
    keys: new Map(),
    projectLimit: 10,
    keyLimit: 5,
    offlineMaps: false,
    keyServiceDown: false,
    requests: [],
  };
  let failAfterWrite = 0;

  const err = (res: Response, status: number, code: string, message: string, details?: unknown): void => {
    res.status(status).json(details === undefined ? { code, message } : { code, message, details });
  };

  app.use((req: Request, res: Response, next) => {
    api.requests.push({ method: req.method, path: req.path, body: req.body });
    const key = (req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!key.startsWith('mlsk_rw_') && !key.startsWith('mlsk_ro_')) {
      err(res, 401, 'key_invalid', 'Send a valid secret key.');
      return;
    }
    (req as Request & { write: boolean }).write = key.startsWith('mlsk_rw_');
    next();
  });

  /** After a successful write, optionally pretend the answer was lost (HTML 502). */
  const respond = (res: Response, status: number, body: unknown): void => {
    if (failAfterWrite > 0) {
      failAfterWrite--;
      res.status(502).type('html').send('<html><body>Bad gateway</body></html>');
      return;
    }
    res.status(status).json(body);
  };

  const needWrite = (req: Request, res: Response, scope: string): boolean => {
    if (!(req as Request & { write: boolean }).write) {
      err(res, 403, 'insufficient_scope', 'This secret key does not allow this operation.', { required: scope });
      return false;
    }
    return true;
  };

  const unknownField = (body: Record<string, unknown>, allowed: string[], res: Response): boolean => {
    const extra = Object.keys(body).find((k) => !allowed.includes(k));
    if (extra) {
      err(res, 400, 'invalid_request', `Unknown field: ${extra}`, { field: extra });
      return true;
    }
    return false;
  };

  const publicProject = (p: Project & { visible: boolean; offlineMapsKey?: string }): Project => ({
    id: p.id,
    name: p.name,
    description: p.description,
    origins: p.origins,
    allowEmptyOrigin: p.allowEmptyOrigin,
    hasOfflineMapsKey: Boolean(p.offlineMapsKey),
  });

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const findProject = (id: string, res: Response) => {
    // An id that is not a UUID matches no route.
    if (!UUID.test(id)) {
      err(res, 404, 'not_found', 'No such endpoint.');
      return undefined;
    }
    const p = api.projects.get(id);
    if (!p || !p.visible) {
      err(res, 404, 'project_not_found', 'No project with this id exists in your account.');
      return undefined;
    }
    return p;
  };

  const checkProjectFields = (b: Record<string, unknown>, res: Response, selfId?: string): boolean => {
    if (b.name !== undefined) {
      const n = String(b.name);
      if (n.length < 6 || n.length > 64) {
        err(res, 400, 'invalid_request', 'name must be 6-64 characters.', { field: 'name', min: 6, max: 64 });
        return false;
      }
      if ([...api.projects.values()].some((p) => p.name === n && p.id !== selfId)) {
        err(res, 409, 'name_taken', 'A project with this name already exists.', { field: 'name' });
        return false;
      }
    }
    if (b.offlineMapsKey !== undefined && !api.offlineMaps) {
      err(res, 403, 'offline_maps_not_allowed', 'Offline maps are not enabled.', { field: 'offlineMapsKey' });
      return false;
    }
    if (
      b.origins !== undefined &&
      (!Array.isArray(b.origins) || b.origins.some((o) => !/^(https?:\/\/[^/\s]+\/?|\*\.[^*\s/]+)$/.test(String(o))))
    ) {
      err(res, 400, 'invalid_request', 'origins contains an invalid origin.', { field: 'origins' });
      return false;
    }
    return true;
  };

  app.get(`${BASE}/projects`, (_req, res) => {
    res.json({ projects: [...api.projects.values()].filter((p) => p.visible).map(publicProject) });
  });

  app.post(`${BASE}/projects`, (req, res) => {
    if (!needWrite(req, res, 'projects:write')) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (unknownField(b, ['name', 'description', 'origins', 'allowEmptyOrigin', 'offlineMapsKey'], res)) return;
    if (b.name === undefined) {
      err(res, 400, 'invalid_request', 'name is required.', { field: 'name' });
      return;
    }
    if (!checkProjectFields(b, res)) return;
    if ([...api.projects.values()].length >= api.projectLimit) {
      err(res, 409, 'project_limit_reached', 'Your plan allows no more projects.', { max: api.projectLimit });
      return;
    }
    const p = {
      id: randomUUID(),
      name: String(b.name),
      description: typeof b.description === 'string' ? b.description : '',
      origins: Array.isArray(b.origins) ? (b.origins as string[]) : [],
      allowEmptyOrigin: typeof b.allowEmptyOrigin === 'boolean' ? b.allowEmptyOrigin : true,
      hasOfflineMapsKey: false,
      visible: true,
      offlineMapsKey: typeof b.offlineMapsKey === 'string' ? b.offlineMapsKey : undefined,
    };
    api.projects.set(p.id, p);
    res.setHeader('Location', `${BASE}/projects/${p.id}`);
    respond(res, 201, publicProject(p));
  });

  app.get(`${BASE}/projects/:id`, (req, res) => {
    const p = findProject(req.params.id, res);
    if (p) res.json(publicProject(p));
  });

  app.patch(`${BASE}/projects/:id`, (req, res) => {
    if (!needWrite(req, res, 'projects:write')) return;
    const p = findProject(req.params.id, res);
    if (!p) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (unknownField(b, ['name', 'description', 'origins', 'allowEmptyOrigin', 'offlineMapsKey'], res)) return;
    if (Object.keys(b).length === 0) {
      err(res, 400, 'invalid_request', 'Send at least one field.');
      return;
    }
    if (!checkProjectFields(b, res, p.id)) return;
    if (b.name !== undefined) p.name = String(b.name);
    if (b.description !== undefined) p.description = String(b.description);
    if (b.origins !== undefined) p.origins = b.origins as string[];
    if (b.allowEmptyOrigin !== undefined) p.allowEmptyOrigin = Boolean(b.allowEmptyOrigin);
    if (b.offlineMapsKey !== undefined) p.offlineMapsKey = String(b.offlineMapsKey);
    respond(res, 200, publicProject(p));
  });

  const masked = (k: ApiKey & { token: string }): ApiKey => ({
    id: k.id,
    name: k.name,
    expiresAt: k.expiresAt,
    last4: k.token.slice(-4),
  });

  app.get(`${BASE}/projects/:id/keys`, (req, res) => {
    if (!findProject(req.params.id, res)) return;
    const all = api.keys.get(req.params.id) ?? [];
    res.json({ keys: all.filter((k) => k.active).map(masked), disabledKeys: all.filter((k) => !k.active).map(masked) });
  });

  app.post(`${BASE}/projects/:id/keys`, (req, res) => {
    if (!needWrite(req, res, 'api_keys:write')) return;
    if (!findProject(req.params.id, res)) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (unknownField(b, ['name', 'expiresAt'], res)) return;
    const name = String(b.name ?? '');
    if (name.length < 6 || name.length > 64) {
      err(res, 400, 'invalid_request', 'name must be 6-64 characters.', { field: 'name', min: 6, max: 64 });
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const max = now + 10 * 365 * 86400;
    if (b.expiresAt !== undefined && (typeof b.expiresAt !== 'number' || b.expiresAt <= now || b.expiresAt > max)) {
      err(res, 400, 'invalid_request', 'expiresAt is out of range.', { field: 'expiresAt', max });
      return;
    }
    const list = api.keys.get(req.params.id) ?? [];
    if (list.some((k) => k.name === name)) {
      err(res, 409, 'name_taken', 'A key with this name already exists in the project.', { field: 'name' });
      return;
    }
    if (list.filter((k) => k.active).length >= api.keyLimit) {
      err(res, 409, 'api_key_limit_reached', 'Too many keys in this project.');
      return;
    }
    if (api.keyServiceDown) {
      err(res, 502, 'api_key_not_created', 'The key service did not create the key.');
      return;
    }
    const token = 'ml_' + randomBytes(24).toString('base64url');
    const key = {
      id: randomUUID(),
      name,
      expiresAt: typeof b.expiresAt === 'number' ? b.expiresAt : now + 182 * 86400,
      last4: token.slice(-4),
      active: true,
      token,
      projectId: req.params.id,
    };
    list.push(key);
    api.keys.set(req.params.id, list);
    res.setHeader('Location', `${BASE}/projects/${req.params.id}/keys/${key.id}`);
    respond(res, 201, { id: key.id, name, expiresAt: key.expiresAt, last4: key.last4, active: true, token });
  });

  app.get(`${BASE}/projects/:id/keys/:keyId`, (req, res) => {
    if (!findProject(req.params.id, res)) return;
    const k = (api.keys.get(req.params.id) ?? []).find((x) => x.id === req.params.keyId);
    if (!k) {
      err(res, 404, 'api_key_not_found', 'No key with this id in the project.');
      return;
    }
    res.json({ id: k.id, name: k.name, expiresAt: k.expiresAt, last4: k.last4, active: k.active, token: k.token });
  });

  app.patch(`${BASE}/projects/:id/keys/:keyId`, (req, res) => {
    if (!needWrite(req, res, 'api_keys:write')) return;
    if (!findProject(req.params.id, res)) return;
    const list = api.keys.get(req.params.id) ?? [];
    const k = list.find((x) => x.id === req.params.keyId);
    if (!k) {
      err(res, 404, 'api_key_not_found', 'No key with this id in the project.');
      return;
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (unknownField(b, ['name'], res)) return;
    const name = String(b.name ?? '');
    if (name.length < 6 || name.length > 64) {
      err(res, 400, 'invalid_request', 'name must be 6-64 characters.', { field: 'name', min: 6, max: 64 });
      return;
    }
    if (list.some((x) => x.name === name && x.id !== k.id)) {
      err(res, 409, 'name_taken', 'A key with this name already exists in the project.', { field: 'name' });
      return;
    }
    k.name = name;
    respond(res, 200, { id: k.id, name: k.name, expiresAt: k.expiresAt, last4: k.last4, active: k.active });
  });

  app.use((_req, res) => err(res, 404, 'not_found', 'No such endpoint.'));

  const server: Server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const { port } = server.address() as AddressInfo;
  const handle = api as FakeProjectsApi;
  handle.baseUrl = `http://127.0.0.1:${port}${BASE}`;
  handle.failAfterWrite = (count: number) => {
    failAfterWrite = count;
  };
  handle.close = () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  return handle;
}
