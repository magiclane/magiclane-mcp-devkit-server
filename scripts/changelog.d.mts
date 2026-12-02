/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Types of scripts/changelog.mjs, for the test that imports it.
 */

/** A `## [...]` section of a changelog. */
export interface Section {
  /** "Unreleased", or the version. */
  version: string;
  /** The date after the dash, as written; undefined when the heading has none. */
  date: string | undefined;
  /** Whether any text follows the heading before the next one, comments and link definitions aside. */
  hasEntries: boolean;
}

export function changelogSections(changelog: string): Section[];
export function changelogProblem(changelog: string, version: string, today: string): string | undefined;
export function localDate(now?: Date): string;
