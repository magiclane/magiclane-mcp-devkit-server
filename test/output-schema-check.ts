/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Test setup (vitest `setupFiles`): every successful tool result built in a test must match
 * its tool's output schema.
 *
 * In a real call a mismatch is returned as a `result_mismatch` error that still carries the
 * result (BaseTool.structuredResponse), so a tool keeps working when the portal changes. In
 * the tests it must fail instead: a mismatch there is a bug in this server, which a passing
 * test would hide. So `structuredResponse` is wrapped to throw, with the tool's name and the
 * schema's complaint. The tests of the mismatch path itself run inside
 * {@link withoutResultCheck}.
 */
import { BaseTool } from '../src/tools/base-tool.js';

type StructuredResponse = (this: BaseTool<any, any>, data: unknown, text?: string) => unknown;

const proto = BaseTool.prototype as unknown as { structuredResponse: StructuredResponse };
const UNCHECKED = Symbol.for('devkit.structuredResponse.unchecked');
const current = proto.structuredResponse as StructuredResponse & { [UNCHECKED]?: StructuredResponse };

// Patch once, even when a test file imports this module again for withoutResultCheck.
const unchecked: StructuredResponse = current[UNCHECKED] ?? current;
const checked: StructuredResponse = Object.assign(
  function (this: BaseTool<any, any>, data: unknown, text?: string) {
    const parsed = this.outputSchema.safeParse(data);
    if (!parsed.success) {
      throw new Error(`${this.name} returned a result that does not match its output schema: ${parsed.error.message}`);
    }
    return unchecked.call(this, data, text);
  },
  { [UNCHECKED]: unchecked }
);
proto.structuredResponse = checked;

/**
 * Runs `fn` with the production behaviour of `structuredResponse`, so a test can check what a
 * mismatched result becomes in a real call.
 */
export async function withoutResultCheck<T>(fn: () => Promise<T>): Promise<T> {
  proto.structuredResponse = unchecked;
  try {
    return await fn();
  } finally {
    proto.structuredResponse = checked;
  }
}
