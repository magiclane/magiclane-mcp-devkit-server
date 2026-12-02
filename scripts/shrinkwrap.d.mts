/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Types of scripts/shrinkwrap.mjs, for the test that imports it.
 */

/** The file npm reads a package's pinned dependency tree from. */
export const SHRINKWRAP: 'npm-shrinkwrap.json';

export function productionShrinkwrap(lock: Record<string, unknown>): Record<string, unknown>;
export function packedTarball(output: string): { filename: string; files: string[] };
