/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The cancellation signal of the tool call that is running, kept for everything the call does.
 *
 * An MCP client cancels a call it no longer waits for, and over HTTP a client that disconnects
 * ends its calls: the SDK then aborts the signal it gave the tool. The requests a tool makes are
 * several layers below it (tool, service, HTTP client), so the signal is kept here for the
 * duration of the call instead of being handed down through every function.
 */
const running = new AsyncLocalStorage<AbortSignal>();

/**
 * Runs a tool call with its cancellation signal, which {@link callSignal} then returns to
 * everything the call does, also after an `await`.
 *
 * @param signal - The signal the SDK gave the tool; undefined when the call has none
 * @param work - The tool call
 * @returns What `work` returns
 */
export function withCallSignal<T>(signal: AbortSignal | undefined, work: () => T): T {
  return signal === undefined ? work() : running.run(signal, work);
}

/** The cancellation signal of the tool call this code runs in; undefined outside a call that has one. */
export function callSignal(): AbortSignal | undefined {
  return running.getStore();
}
