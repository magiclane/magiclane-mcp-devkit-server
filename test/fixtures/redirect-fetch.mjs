/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Test-only preload for the subprocess integration test (node --import).
 *
 * The server always talks to the constant STYLES_API.BASE_URL. To point a real
 * server process at the fake Styles API without adding a configuration switch to
 * the product, this preload rewrites outgoing fetch URLs that start with
 * REDIRECT_FETCH_FROM to REDIRECT_FETCH_TO. It does nothing when those variables
 * are not set.
 */
/* global process, URL */
const from = process.env.REDIRECT_FETCH_FROM;
const to = process.env.REDIRECT_FETCH_TO;

if (from && to) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
    return realFetch(url.startsWith(from) ? to + url.slice(from.length) : input, init);
  };
}
