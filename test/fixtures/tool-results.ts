/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Complete service results for the tool unit tests, which replace the services with mocks.
 * Every successful tool result built in a test is checked against its output schema
 * (test/output-schema-check.ts), so a mocked result must look like a real one: spread one of
 * these and override the fields the test is about.
 */
import type { StyleSummaryView } from '../../src/services/styles.js';
import type { DownloadResult } from '../../src/services/style-download.js';
import type { ApiKeyView } from '../../src/services/api-keys.js';
import type { Project } from '../../src/types/index.js';
import { STYLE_ID, VERSION_1 } from './styles.js';

export const STYLE_SUMMARY: StyleSummaryView = {
  id: STYLE_ID,
  name: 'Night mode',
  description: '',
  resolution: 'high_res',
  tags: [],
  purposes: [],
  updated: '2026-01-20T10:00:00.000Z',
  published: 'never published',
  version: VERSION_1,
  isTemplate: false,
};

export const JSON_DOWNLOAD: DownloadResult = {
  id: STYLE_ID,
  format: 'json',
  bytes: 2,
  contentType: 'application/json',
  data: {},
  note: 'The style JSON is in "data".',
};

export const PROJECT: Project = {
  id: '7f3a9c1e-0000-4000-8000-000000000000',
  name: 'Fleet tracker',
  description: '',
  origins: ['https://fleet.example.com'],
  allowEmptyOrigin: false,
  hasOfflineMapsKey: false,
};

export const API_KEY: ApiKeyView = {
  id: 'k1',
  name: 'Production',
  expiresAt: '2027-05-16T00:00:00.000Z',
  expired: false,
  masked: '…x9Qa',
};
