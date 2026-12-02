/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Wire types of the Magic Lane Styles Access API.
 * These mirror the API one-to-one; the model-facing shapes the tools
 * return are derived from them in the services.
 */

/** Resolution of a style. */
export type Resolution = 'high_res' | 'low_res';

/** The fixed set of style purposes. */
export type Purpose =
  | 'browse'
  | 'navigation-car'
  | 'navigation-truck'
  | 'navigation-bike'
  | 'navigation-pedestrian'
  | 'satellite'
  | 'elevation';

/**
 * One entry of `GET /styles`; also the body of POST and PATCH responses. The External API v1
 * reference allows `resolution`, `updated` and `version` to be null.
 */
export interface StyleSummary {
  id: string;
  name: string;
  description: string;
  resolution: Resolution | null;
  tags: string[];
  purposes: string[];
  /** Last save, Unix epoch seconds. */
  updated: number | null;
  /** Opaque; compare for equality only, send back unchanged as `baseVersion`. */
  version: string | null;
  /** Last Studio publication, Unix epoch seconds, or null when never published. */
  published: number | null;
  isTemplate: boolean;
}

/**
 * The full style JSON as Studio saves it. Required top-level sections are
 * `sources_list`, `map_schemes_section` and `icons_section`; the server also
 * accepts `metadata` and undeclared keys.
 */
export interface StyleDocument {
  sources_list: Record<string, unknown>;
  map_schemes_section: Record<string, unknown>;
  icons_section: Record<string, unknown>;
  fonts_section?: Record<string, unknown>;
  map_schemes_list_section?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** `GET /styles/{id}`. */
export interface Style extends StyleSummary {
  data: StyleDocument;
}

/** `GET /styles`. */
export interface StyleList {
  styles: StyleSummary[];
}

/** The body of a successful PUT. */
export interface WriteReceipt {
  id: string;
  version: string;
  updated: number;
}

export interface TemplateVariation {
  id: string;
  name: string;
  description: string;
}

export interface TemplateGroup {
  id: string;
  name: string;
  variations: TemplateVariation[];
}

/** `GET /styles/templates`. */
export interface TemplateList {
  groups: TemplateGroup[];
}

/** `POST /styles` body. Exactly one of `templateId` / `data`. */
export interface CreateStyleRequest {
  name: string;
  templateId?: string;
  data?: StyleDocument;
}

/** `PUT /styles/{id}` body. */
export interface ReplaceStyleRequest {
  baseVersion: string;
  data: StyleDocument;
}

/**
 * `PATCH /styles/{id}` body: at least one of the four details. The portal refuses any other
 * field. `baseVersion` is optional for the portal; the tools send it whenever the style has a
 * version.
 */
export interface PatchStyleRequest {
  baseVersion?: string;
  name?: string;
  description?: string;
  tags?: string[];
  purposes?: string[];
}

/** Stable machine-readable codes the API returns. Clients branch on these, never on the HTTP status. */
export type PortalErrorCode =
  | 'key_invalid'
  | 'insufficient_scope'
  | 'invalid_request'
  | 'invalid_json'
  | 'invalid_style'
  | 'style_not_found'
  | 'template_not_found'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'payload_too_large'
  | 'rate_limited'
  | 'too_many_failed_attempts'
  | 'internal_error'
  | 'build_failed'
  | 'build_timeout'
  // Added with the External API v1 reference (styles, projects and API keys).
  | 'invalid_parameter'
  | 'key_expired'
  | 'account_inactive'
  | 'studio_not_allowed'
  | 'template_read_only'
  | 'offline_maps_not_allowed'
  | 'project_not_found'
  | 'api_key_not_found'
  | 'project_limit_reached'
  | 'name_taken'
  | 'api_key_limit_reached'
  | 'api_key_not_created';

/** The one error shape every API-produced error has. `details` is a string only on `build_failed`. */
export interface PortalError {
  code: PortalErrorCode;
  message: string;
  details?: Record<string, unknown> | string;
}

/** Type guard for the portal's error body. */
export function isPortalError(body: unknown): body is PortalError {
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as PortalError).code === 'string' &&
    typeof (body as PortalError).message === 'string'
  );
}
