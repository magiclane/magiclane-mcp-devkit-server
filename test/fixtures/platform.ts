/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { existsSync } from 'node:fs';

/**
 * Runs `fn` while `process.platform` reads `win32`, so a rule that applies only on Windows
 * (a network path is refused) is tested on every system. The real value is put back after.
 */
export async function asWindows<T>(fn: () => T | Promise<T>): Promise<T> {
  const real = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
  Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, 'platform', real);
  }
}

/**
 * A folder of this computer written as the network path it would be on Windows, so that a test
 * of the rules for network paths opens no other machine: through the drive's own share
 * (`\\localhost\C$\…`) on Windows, and with two leading slashes elsewhere, where that is an
 * ordinary local path. The drive's share is there for an administrator and can be turned off:
 * undefined when it cannot be reached, and the test that needs it is then skipped.
 *
 * @param dir - An absolute path of a folder that exists
 */
export function asLocalShare(dir: string): string | undefined {
  if (process.platform !== 'win32') return `/${dir}`;
  const share = `\\\\localhost\\${dir.charAt(0)}$${dir.slice(2)}`;
  return existsSync(share) ? share : undefined;
}
