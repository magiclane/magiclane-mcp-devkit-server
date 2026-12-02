/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { main } from '../devkit-server-http.js';
import { logger } from '../utils/logger.js';

/**
 * The `magiclane-devkit-mcp-http` command: starts the Streamable HTTP server. Starting is all
 * this file does, so that the server module can be loaded without starting anything, and a
 * command always starts whatever its environment holds. A failing main() exits with 1 so that
 * supervisors (Docker, systemd) see the failure.
 */
main().catch((error: unknown) => {
  logger.error(`Fatal error in main(): ${String(error)}`);
  process.exit(1);
});
