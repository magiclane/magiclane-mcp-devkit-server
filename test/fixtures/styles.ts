/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { StyleDocument, StyleSummary, TemplateList } from '../../src/types/index.js';

/** Example values, in the shapes the portal returns (src/types/styles.ts). */
export const TEMPLATE_BASIC_1 = '95f2c776-f898-4baf-a8bc-52d55b7d451c';
export const TEMPLATE_BASIC_1_MODERN = 'ae3f2f6a-b7f2-40bc-93d2-9db4afaf5f69';
export const STYLE_ID = '3f1c9a2e-5b7d-4c8e-9a1f-2d6b8e4c7a10';
export const STYLE_ID_2 = '8d2e4b6f-1a3c-4e5d-b7f9-0c2e4a6b8d1f';
export const VERSION_1 = '2026-01-15 11:30:00.000000';
export const VERSION_2 = '2026-01-20 12:00:12.000000';

/** A minimal document with the three required sections (not a complete engine style). */
export const MINIMAL_DOCUMENT: StyleDocument = {
  sources_list: {},
  map_schemes_section: {},
  icons_section: {},
};

/**
 * The smallest document the engine style schema accepts: one scheme (id 1) with a single
 * background layer that paints the sea #aadaff (ABGR 4294957738), no groups, sources or icons.
 */
export const VALID_DOCUMENT: StyleDocument = {
  sources_list: { sources: [] },
  map_schemes_section: {
    map_schemes: [
      {
        id: 1,
        name: 'Valid',
        groups_section: { groups: [] },
        definition: {
          layers: [
            {
              id: 1,
              type: 'background',
              paint: { 'fill-color': { color_stops: { color_stop: [{ level_id: 0, color: 4294957738 }] } } },
            },
          ],
        },
      },
    ],
  },
  icons_section: { icons: [] },
};

/** A style as the portal usually sends it: with the save time and the version that may be null. */
type SavedSummary = StyleSummary & { updated: number; version: string };

export const SUMMARY_1: SavedSummary = {
  id: STYLE_ID,
  name: 'Basic 1',
  description: '',
  resolution: 'low_res',
  tags: [],
  purposes: [],
  updated: 1768469400,
  version: VERSION_1,
  published: null,
  isTemplate: false,
};

export const SUMMARY_2: SavedSummary = {
  id: STYLE_ID_2,
  name: 'City night',
  description: 'Dark map for driving at night',
  resolution: 'high_res',
  tags: ['night', 'driving'],
  purposes: ['browse', 'navigation-car'],
  updated: 1768903212,
  version: VERSION_2,
  published: 1729086011,
  isTemplate: false,
};

export const TEMPLATES: TemplateList = {
  groups: [
    {
      id: TEMPLATE_BASIC_1,
      name: 'Basic 1',
      variations: [
        { id: TEMPLATE_BASIC_1, name: 'Base', description: 'The best way to get started.' },
        { id: TEMPLATE_BASIC_1_MODERN, name: 'Modern', description: 'The best way to get started.' },
      ],
    },
  ],
};
