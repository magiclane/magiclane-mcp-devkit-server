/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Types of scripts/smoke.mjs, for the test that imports it.
 */

export interface Launch {
  command: string;
  args: string[];
  env?: Record<string, string>;
  stop?: () => void;
}

export function smokeEnv(extra?: Record<string, string>, from?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function imageLaunches(
  image: string,
  name: string,
  docker?: (args: string[]) => void
): { stdio: Launch; http: (port: number) => Launch };
export function smokeStdio(entry: string, timeoutMs?: number, launch?: Launch): Promise<number>;
export function smokeHttp(entry: string, timeoutMs?: number, launch?: (port: number) => Launch): Promise<string>;
export function imageArg(args: string[]): string | undefined;
