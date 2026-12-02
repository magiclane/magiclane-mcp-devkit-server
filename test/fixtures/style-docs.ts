/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * A reference page as the website serves it at `<page>.md`: the "Last updated" lines,
 * a heading permalink with a zero-width space, and a site-relative link.
 */
export function sampleDocMarkdown(title: string): string {
  return [
    `# ${title}`,
    '',
    'Last updated:',
    '',
    '<!-- -->',
    '',
    'October 13, 2026',
    '',
    '<!-- -->',
    '',
    '\\| 16 minutes read',
    '',
    '<br />',
    '',
    '<br />',
    '',
    'Colours are ABGR integers. See [Map data sources](/docs/guides/map-studio/reference/map-data-sources.md).',
    '',
    '## Colours[\u200b](#colours "Direct link to Colours")',
    '',
    'White is 4294967295.',
    '',
  ].join('\n');
}
