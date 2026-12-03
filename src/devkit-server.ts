/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { logger } from './utils/logger.js';
import { errorMessage } from './utils/errors.js';
import { config, configProblem } from './config/env.js';
import { startConfigProblemServer } from './config-problem-server.js';
import { STYLES_API } from './config/constants.js';
import { timeoutSummary } from './utils/requests.js';
import { buildServerInstructions } from './config/instructions.js';
import { VERSION, NAME } from './version.js';
import { createTools } from './tools/index.js';
import { registerResources } from './resources/index.js';

/**
 * Main MCP server implementation (stdio transport).
 *
 * Coordinates tool and resource registration, request handling and lifecycle for
 * the Magic Lane MCP DevKit Server.
 */
export class DevKitServer {
  private server: McpServer;

  private tools = createTools({ toolsets: config.MAGICLANE_TOOLSETS });

  constructor() {
    this.server = new McpServer(
      {
        name: NAME,
        version: VERSION,
      },
      {
        // Declare the logging capability so tool `this.log(...)` calls are delivered
        // to the client instead of being silently dropped by the SDK. The resources
        // capability is added by the SDK when registerResources registers one, so a
        // server without the styles toolset does not advertise an empty resources list.
        capabilities: {
          tools: {},
          logging: {},
        },
        instructions: buildServerInstructions(config.MAGICLANE_TOOLSETS),
      }
    );

    this.setupToolHandlers();
    registerResources(this.server, config.MAGICLANE_TOOLSETS);
  }

  /**
   * Registers all tools with the MCP server.
   */
  private setupToolHandlers(): void {
    for (const tool of this.tools) {
      tool.installTo(this.server);
      logger.info(`Registered tool: ${tool.name}`);
    }
  }

  /**
   * Starts the MCP server with stdio transport.
   */
  async start(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    logger.info(`${NAME} v${VERSION} started on stdio`);
  }

  /**
   * Gracefully shuts down the MCP server.
   *
   * @param {number} exitCode - Process exit code on successful shutdown.
   */
  async shutdown(exitCode = 0): Promise<void> {
    logger.info('Shutting down Magic Lane MCP DevKit Server...');
    try {
      await this.server.close();
      logger.info('Server closed successfully');
      process.exit(exitCode);
    } catch (error) {
      logger.error(`Error during shutdown: ${error}`);
      process.exit(1);
    }
  }

  /**
   * Returns the underlying MCP server instance (testing / advanced configuration).
   */
  getServer(): McpServer {
    return this.server;
  }
}

/**
 * Logs basic configuration details at startup. The keys were validated when config/env.ts
 * loaded; the toolsets say what is offered (without a secret key, the offline maps tools only).
 */
function logConfiguration(): void {
  logger.info(`Styles Access API: ${STYLES_API.BASE_URL}`);
  logger.info(`HTTP timeout: ${timeoutSummary(config.HTTP_TIMEOUT_SECONDS)}`);
  logger.info(`Toolsets: ${config.MAGICLANE_TOOLSETS.join(', ')}`);
}

/**
 * Main server startup function. When the configuration has a problem, a server without the
 * tools starts in its place and reports it (`config-problem-server.ts`): an MCP client does not
 * always show what a server that exits writes to stderr.
 */
export async function main(): Promise<void> {
  if (configProblem) {
    await startConfigProblemServer(configProblem.message);
    return;
  }
  logConfiguration();
  const devkitServer = new DevKitServer();

  // Setup graceful shutdown handlers to prevent zombie processes
  process.on('SIGINT', async () => {
    logger.info('Received SIGINT signal');
    await devkitServer.shutdown();
  });

  process.on('SIGTERM', async () => {
    logger.info('Received SIGTERM signal');
    await devkitServer.shutdown();
  });

  // Handle uncaught errors: exit non-zero so supervisors treat this as a crash.
  process.on('uncaughtException', (error) => {
    logger.error(`Uncaught exception: ${error}`);
    void devkitServer.shutdown(1);
  });

  // A promise nobody awaited failed: logged with its stack when it has one, as the HTTP server
  // does, and the server exits non-zero so the client sees a crash.
  process.on('unhandledRejection', (reason) => {
    const stack = reason instanceof Error ? reason.stack : undefined;
    logger.error(`Unhandled rejection: ${errorMessage(reason)}${stack ? `\n${stack}` : ''}`);
    void devkitServer.shutdown(1);
  });

  await devkitServer.start();
}

// Nothing starts when this module is loaded: the commands are the start files in src/bin/,
// which call main(). So a test, or any other code, can load the server without starting one,
// and whether a command starts never depends on a variable in its environment.
