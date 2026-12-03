#!/usr/bin/env node
/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Cross-platform launcher for the MCP Inspector (v2) against the HTTP transport.
 *
 * Reads the server's access key from the environment or .env and gives it to the Inspector
 * as the required `magiclane-access-key` header: MCP_AUTH_TOKEN when it is set, as the server
 * then accepts only that, otherwise MAGICLANE_SECRET_KEY, and that one only to a server on
 * this computer (127.0.0.1, localhost or [::1]); for any other server it stops and asks for
 * MCP_AUTH_TOKEN. The key is not put on the command line as a --header, where other users of
 * the computer could read it (`ps`): the address and the header go into a session config file
 * only this user can read, passed with --config and deleted when the Inspector ends.
 *
 * Usage:
 *   node scripts/inspect-http.mjs                     # browser UI
 *   node scripts/inspect-http.mjs --cli --method tools/list
 *
 * Optional env overrides:
 *   MCP_HTTP_URL   full MCP endpoint URL (default: where a server with the same MCP_HOST and
 *                  MCP_PORT listens, http://127.0.0.1:3000/mcp when neither is set)
 */
import 'dotenv/config';
import {
  defaultHttpUrl,
  HTTP_SERVER_NAME,
  httpAccessKey,
  requireNode,
  runInspector,
  splitMode,
  writePrivateHttpConfig,
} from './inspector.mjs';

const TAG = 'inspect:http';
requireNode(TAG);

// An empty MCP_HTTP_URL reads as unset: the address is then the one the server's own settings give.
const url = process.env.MCP_HTTP_URL || defaultHttpUrl(process.env);
const access = httpAccessKey(process.env, url);
if (access.problem) {
  console.error(`[${TAG}] ${access.problem}`);
  process.exit(1);
}
const { source, key } = access;
const { mode, rest } = splitMode(process.argv.slice(2));

let config;
try {
  config = writePrivateHttpConfig(url, key);
} catch (err) {
  // One line, no stack trace: the message says what went wrong (and, for the private folder, what to do).
  console.error(`[${TAG}] ${err.message}`);
  process.exit(1);
}
// Quoted: the temporary folder's path may have spaces.
// The web UI lists every server of the file and says that --server has no effect there.
const pick = mode === '--web' ? [] : [`--server ${HTTP_SERVER_NAME}`];
const args = [`--config "${config.path}"`, ...pick, ...rest];

if (mode !== '--cli') {
  console.log(`[${TAG}] If the UI does not connect, check Authentication in the sidebar:`);
  console.log(`[${TAG}]   Header Name : magiclane-access-key`);
  console.log(`[${TAG}]   Value       : <your ${source}>`);
}
runInspector(TAG, mode, args, config.remove);
