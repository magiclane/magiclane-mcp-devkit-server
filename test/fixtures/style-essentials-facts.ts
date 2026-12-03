/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The facts the built-in style editing essentials take from the public reference pages.
 * `essentials` is text the essentials must contain; `live` must match the website page.
 * Whitespace is collapsed on both sides before comparing.
 */
export interface EssentialsFact {
  page: 'style-file-format' | 'map-data-sources';
  live: RegExp;
  essentials: string;
}

export const ESSENTIALS_FACTS: EssentialsFact[] = [
  // Colours
  {
    page: 'style-file-format',
    live: /`\(a << 24\) \| \(b << 16\) \| \(g << 8\) \| r`/,
    essentials: '`(a << 24) | (b << 16) | (g << 8) | r`',
  },
  { page: 'style-file-format', live: /white `#ffffff`.*?4294967295/, essentials: 'white `#ffffff` | 4294967295' },
  { page: 'style-file-format', live: /black `#000000`.*?4278190080/, essentials: 'black `#000000` | 4278190080' },
  { page: 'style-file-format', live: /`#aadaff`.*?4294957738/, essentials: 'light blue `#aadaff` | 4294957738' },
  { page: 'style-file-format', live: /`#ff69b4`.*?4290013695/, essentials: 'pink `#ff69b4` | 4290013695' },
  { page: 'style-file-format', live: /half opacity `#ff0000`.*?2147483903/, essentials: '(a = 128) | 2147483903' },
  // Drawing order
  {
    page: 'style-file-format',
    live: /The first layer is drawn \*\*on top\*\*; `background` is the last layer/,
    essentials: '`background` is always the last layer',
  },
  {
    page: 'style-file-format',
    live: /`background`, always last\. The templates give it the water colour/,
    essentials: 'the official templates give it the water colour',
  },
  { page: 'style-file-format', live: /ends at 1/, essentials: 'ends at 1; gaps are allowed' },
  // Paint values
  {
    page: 'style-file-format',
    live: /`level_id` is the zoom of the stop, 0 to 17/,
    essentials: '`level_id` is the zoom of the stop, 0 to 17',
  },
  {
    page: 'style-file-format',
    live: /Text sizes and icon sizes are millimetres on screen/,
    essentials: 'Text and icon sizes are millimetres on screen',
  },
  {
    page: 'style-file-format',
    live: /\(`line-outline-width`\) is added on each side of the line/,
    essentials: '`line-outline-width` is added on each side of the line',
  },
  {
    page: 'style-file-format',
    live: /`background-symbol-color` \| `color_stops` \| `color_stop` \| `color`/,
    essentials: '`background-symbol-color` | `color_stops` | `color_stop` | `color`',
  },
  {
    page: 'style-file-format',
    live: /`fill-opacity`, `fill-outline-opacity` \| `opacity_stops` \| `opacity_stop` \| `opacity`/,
    essentials: '`fill-opacity`, `fill-outline-opacity` | `opacity_stops` | `opacity_stop` | `opacity`',
  },
  {
    page: 'style-file-format',
    live: /`line-width`, `line-outline-width` \| `line_width_stops` \| `line_width_stop` \| `width`/,
    essentials: '`line-width`, `line-outline-width` | `line_width_stops` | `line_width_stop` | `width`',
  },
  {
    page: 'style-file-format',
    live: /`text-size`, `text-outline-size` \| `text_size_stops` \| `text_size_stop` \| `size`/,
    essentials: '`text-size`, `text-outline-size` | `text_size_stops` | `text_size_stop` | `size`',
  },
  {
    page: 'style-file-format',
    live: /`icon-size` \| `icon_size_stops` \| `icon_size_stop` \| `size`/,
    essentials: '`icon-size` | `icon_size_stops` | `icon_size_stop` | `size`',
  },
  // Text
  {
    page: 'style-file-format',
    live: /left-top 6, left-center 4, left-bottom 7, center-top 2, center-center 9, center-bottom 1, right-top 8, right-center 3, right-bottom 5/,
    essentials:
      'left-top 6, left-center 4, left-bottom 7, center-top 2, center-center 9, center-bottom 1, right-top 8, right-center 3, right-bottom 5',
  },
  {
    page: 'style-file-format',
    live: /none 0, lowercase 1, uppercase 2/,
    essentials: 'none 0, lowercase 1, uppercase 2',
  },
  { page: 'style-file-format', live: /normal 0, bold 1, italic 2/, essentials: 'normal 0, bold 1, italic 2' },
  { page: 'style-file-format', live: /leave `label_text` out/, essentials: 'leave `label_text` out' },
  // Images and fonts
  {
    page: 'style-file-format',
    live: /POI layers draw their category's icon from `metaCategoryID`/,
    essentials: "A POI layer draws its category's icon from `metaCategoryID`",
  },
  { page: 'style-file-format', live: /400 KB each and 4 MB in total/, essentials: '400 KB each and 4 MB in total' },
  { page: 'style-file-format', live: /There is no font per layer/, essentials: 'One font serves every label' },
  {
    page: 'style-file-format',
    live: /cannot be written by hand or generated/,
    essentials: 'Font data cannot be generated',
  },
  // Checks the schema cannot express
  {
    page: 'style-file-format',
    live: /`minzoom` is not above `maxzoom`/,
    essentials: '`minzoom` is not above `maxzoom`',
  },
  // Data numbers
  { page: 'map-data-sources', live: /\| 0 \| Land \|/, essentials: '| Land | `polygon` | 0 |' },
  { page: 'map-data-sources', live: /\| 1 \| Island \|/, essentials: '| Island | `polygon` | 1 |' },
  { page: 'map-data-sources', live: /\| 2 \| Wood \|/, essentials: '| Wood | `polygon` | 2 |' },
  { page: 'map-data-sources', live: /\| 9 \| Water \|/, essentials: '| Water (lakes, rivers) | `polygon` | 9 |' },
  { page: 'map-data-sources', live: /\| 23 \| Green Park \|/, essentials: '| Green Park | `polygon` | 23 |' },
  { page: 'map-data-sources', live: /\| 94 \| Water Sea \|/, essentials: '| Water Sea | `polygon` | 94 |' },
  { page: 'map-data-sources', live: /\| `buildings` \| 3 \|/, essentials: '| Buildings | `buildings` | 3 |' },
  {
    page: 'map-data-sources',
    live: /\| 0 \| Motorway \|.*\| 1 \| Trunk \|.*\| 2 \| Primary \|.*\| 3 \| Secondary \|.*\| 4 \| Tertiary \|/,
    essentials: '| Motorway, Trunk, Primary, Secondary, Tertiary | `line` | 0, 1, 2, 3, 4 |',
  },
  { page: 'map-data-sources', live: /\| 6 \| Residential \|/, essentials: '| Residential streets | `line` | 6 |' },
  {
    page: 'map-data-sources',
    live: /share one numbering: 0 is Motorway in all four/,
    essentials: "the road's `line` number",
  },
  {
    page: 'map-data-sources',
    live: /\| 0 \| Metropolis.*\| 7 \| Village/,
    essentials: '| City labels, largest to smallest | `symbol` | 0 to 7 |',
  },
  {
    page: 'map-data-sources',
    live: /\| 12 \| POIs, one layer per category/,
    essentials: '| POIs, one layer per category | `symbol` | 12, with `metaCategoryID` |',
  },
  { page: 'map-data-sources', live: /\| `country` \| 0 \|/, essentials: '| Country labels | `country` | 0 |' },
  {
    page: 'map-data-sources',
    live: /\| `background` \| 0 \| leave out \|/,
    essentials: '| Background | `background` | 0, no `source` |',
  },
  // POI layers and their categories
  {
    page: 'map-data-sources',
    live: /A POI layer with a `metaCategoryID` draws its whole category.*?include none for POIs/,
    essentials:
      'A POI layer draws its whole category; the filter fields on page "map-data-sources" include none for POIs.',
  },
  {
    page: 'map-data-sources',
    live: /Roadside \(1016\) holds traffic lights, stop signs and pedestrian crossings, but also rest areas, highway exits and shelters/,
    essentials:
      'Roadside (1016) holds traffic lights, stop signs and pedestrian crossings, but also rest areas, highway exits and shelters.',
  },
  {
    page: 'map-data-sources',
    live: /### What each category contains/,
    essentials: 'section "What each category contains"',
  },
];

/** Collapses runs of whitespace (and table padding) to single spaces. */
export function squash(text: string): string {
  return text.replace(/\s+/g, ' ');
}
