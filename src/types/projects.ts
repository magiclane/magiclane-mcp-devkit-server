/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Wire types of the External API v1 projects and API keys endpoints. The model-facing shapes the tools return are
 * derived from them in services/projects.ts and services/api-keys.ts.
 */

/** A project. Only active, visible projects exist here. */
export interface Project {
  id: string;
  name: string;
  description: string;
  /** Web origins allowed to use the project's API keys. */
  origins: string[];
  /** Allows requests without an Origin header (native apps, servers). */
  allowEmptyOrigin: boolean;
  /** Whether an offline maps key is set; the key itself is never returned. */
  hasOfflineMapsKey: boolean;
}

/** `GET /projects`. */
export interface ProjectList {
  projects: Project[];
}

/** `POST /projects` body. */
export interface CreateProjectRequest {
  name: string;
  description?: string;
  origins?: string[];
  allowEmptyOrigin?: boolean;
  offlineMapsKey?: string;
}

/** `PATCH /projects/{id}` body: at least one field. */
export type UpdateProjectRequest = Partial<CreateProjectRequest>;

/** An API key (token) of a project. */
export interface ApiKey {
  id: string;
  name: string;
  /** Epoch seconds. */
  expiresAt: number;
  /** Last four characters of the key. */
  last4: string;
  /** Single key only: false for a disabled key. */
  active?: boolean;
  /** Single key and create only: the full API key. */
  token?: string;
}

/** `GET /projects/{id}/keys`: masked keys, no token. */
export interface ApiKeyList {
  keys: ApiKey[];
  disabledKeys: ApiKey[];
}

/** `POST /projects/{id}/keys` body. */
export interface CreateApiKeyRequest {
  name: string;
  /** Epoch seconds; default 6 months from now. */
  expiresAt?: number;
}
