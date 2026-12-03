/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Types of scripts/inspector.mjs, for its tests.
 */
export const INSPECTOR: string;
export const SERVER_SETTINGS: string[];
export function requireNode(tag: string): void;
export function splitMode(args: string[]): { mode: string; rest: string[] };
export function settingsFromShell(
  shell: Record<string, string | undefined>,
  file: Record<string, string | undefined>
): [string, string][];
export function envFileLine(name: string, value: string): string;
export function writePrivateEnvFile(entries: [string, string][], dir?: string): { path: string; remove: () => void };
export const HTTP_SERVER_NAME: string;
export const DEFAULT_HTTP_URL: string;
export function defaultHttpUrl(env: Record<string, string | undefined>): string;
export function httpAccessKey(
  env: Record<string, string | undefined>,
  url: string
): { source: 'MCP_AUTH_TOKEN' | 'MAGICLANE_SECRET_KEY'; key: string; problem?: undefined } | { problem: string };
export function writePrivateHttpConfig(
  url: string,
  accessKey: string,
  dir?: string
): { path: string; remove: () => void };
export function runInspector(tag: string, mode: string, args: string[], cleanup?: () => void): void;
export function credentialsProblem(env: Record<string, string | undefined>): string | undefined;
export function removeLeftPrivateFiles(dir?: string): number;
export function privateParent(dir?: string, uid?: number): string;
export function privateFolderProblem(
  stats: { isSymbolicLink(): boolean; isDirectory(): boolean; uid: number; mode: number },
  uid: number | undefined
): string | undefined;
export function tempFolderVariable(platform?: NodeJS.Platform): 'TEMP' | 'TMPDIR';
export function endInspector(
  child: { pid?: number; kill: (signal: NodeJS.Signals) => unknown },
  signal: NodeJS.Signals,
  grouped: boolean,
  platform?: string
): void;
