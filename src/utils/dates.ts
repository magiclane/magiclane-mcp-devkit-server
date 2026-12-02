/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Formats Unix epoch seconds as an ISO 8601 string for the model.
 *
 * @param epochSeconds - Seconds since 1970-01-01T00:00:00Z
 * @returns ISO string, or null when the input is not a finite number
 */
export function epochToIso(epochSeconds: number | null | undefined): string | null {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return null;
  return new Date(epochSeconds * 1000).toISOString();
}

/**
 * Presents the `published` field: an ISO date, or the words "never published".
 */
export function describePublished(published: number | null | undefined): string {
  return epochToIso(published) ?? 'never published';
}
