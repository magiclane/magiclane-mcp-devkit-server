#!/usr/bin/env node
/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Cross-platform launcher for the MCP Inspector (v2) against the stdio server.
 *
 * The server's settings (MAGICLANE_SECRET_KEY, the offline maps credentials, MAGICLANE_TOOLSETS,
 * ...) come from a .env file in the project root or from the shell, and none of them is put on
 * a command line, where other users of the computer could read a key (`ps`):
 *   - The server does not read .env itself, so its command loads the project's .env with Node's
 *     --env-file-if-exists.
 *   - The Inspector does not hand the launcher's environment to the server. A setting from the
 *     shell is therefore written to a file only this user can read, which the server command
 *     loads after .env with --env-file (the shell wins). The file lasts for the session, as the
 *     web UI starts the server again on every Connect, and is deleted when the Inspector ends.
 *
 * Usage:
 *   node scripts/inspect-stdio.mjs dev            # browser UI, server from src/ via tsx
 *   node scripts/inspect-stdio.mjs build          # browser UI, server from dist/
 *   ... dev --cli --method tools/list             # Inspector CLI instead of the UI
 *   ... dev --tui                                 # Inspector terminal UI
 */
import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import {
  credentialsProblem,
  requireNode,
  runInspector,
  settingsFromShell,
  splitMode,
  writePrivateEnvFile,
} from './inspector.mjs';

const TAG = 'inspect';
requireNode(TAG);

const [target = 'dev', ...args] = process.argv.slice(2);
const { mode, rest } = splitMode(args);

// The shell's settings as they were, then .env; a variable set in the shell is not replaced.
const shell = { ...process.env };
const fromFile = dotenv.config({ quiet: true }).parsed ?? {};

// The secret key, or the offline maps credentials alone: the server offers the tools it has the keys for.
const problem = credentialsProblem(process.env);
if (problem) {
  console.error(
    `[${TAG}] ${problem} Put the keys in a .env file in the project root (copy .env.example) or set them in ` +
      'your shell before launching.'
  );
  process.exit(1);
}

let server;
if (target === 'build') {
  if (!existsSync('dist/devkit-server.esm.js')) {
    console.error(`[${TAG}] dist/devkit-server.esm.js not found; run "npm run build" first.`);
    process.exit(1);
  }
  server = 'node --env-file-if-exists=.env dist/devkit-server.esm.js';
} else if (target === 'dev') {
  server = 'node --env-file-if-exists=.env --import tsx src/bin/devkit-server.ts';
} else {
  console.error(`[${TAG}] Unknown target "${target}". Use "dev" or "build".`);
  process.exit(1);
}

// Never the Inspector's -e option for a key: what the shell sets and .env does not goes through a private file.
const extra = settingsFromShell(shell, fromFile);
let cleanup;
if (extra.length > 0) {
  let file;
  try {
    file = writePrivateEnvFile(extra);
  } catch (err) {
    // No advice added here: envFileLine's messages carry their own, and the private folder's its own.
    console.error(`[${TAG}] ${err.message}`);
    process.exit(1);
  }
  cleanup = file.remove;
  // After .env, so that the shell's value wins. Quoted: the temporary folder's path may have spaces.
  server = server.replace(' --env-file-if-exists=.env ', ` --env-file-if-exists=.env "--env-file=${file.path}" `);
  console.log(`[${TAG}] From the shell, through a private file: ${extra.map(([name]) => name).join(', ')}`);
}

console.log(`[${TAG}] MCP Inspector ${mode.slice(2)} mode against: ${server}`);
// Inspector options first, then `--` and the server command (the positional target). The `--`
// matters for the TUI, whose -e takes several values: without it, `node` is read as one more
// KEY=VALUE pair ("Invalid parameter format: node").
runInspector(TAG, mode, [...rest, '--', server], cleanup);
