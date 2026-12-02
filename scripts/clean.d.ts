/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Types of scripts/clean.js, for the test that imports it.
 */

export const BUILD_OUTPUT: string[];
export const GENERATED: string[];
export const GENERATED_FILES: RegExp;
export function cleanTargets(deep: boolean, topEntries: string[]): string[];
