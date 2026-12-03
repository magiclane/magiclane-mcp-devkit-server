/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { logger } from './utils/logger.js';
import { VERSION, NAME } from './version.js';

/** The one tool a server with a configuration problem offers: it says what the problem is. */
export const CONFIG_STATUS_TOOL = 'configuration_status';

/**
 * What the user is told about a configuration problem: that the tools are not offered, the
 * problem as `config/env.ts` words it (never a key's value), and where to fix it.
 *
 * Claude Desktop can show a sensitive setting as filled in while it passes the server nothing,
 * so the text asks for the key to be pasted again even when it shows.
 *
 * @param problem - The ConfigError's message, one line per problem
 * @returns The text, in plain sentences
 */
export function configProblemText(problem: string): string {
  return [
    'The Magic Lane MCP DevKit server is running without its tools, because its configuration has a problem:',
    '',
    problem,
    '',
    'In Claude Desktop, open the settings of the Magic Lane MCP DevKit extension, fix this, then turn the ' +
      'extension off and on. If the secret key already shows there, paste it again: a key that shows is not ' +
      'always one the extension receives. In another MCP client, set the variable in the server entry of its ' +
      'configuration and restart the server.',
  ].join('\n');
}

/**
 * The server that runs in place of the DevKit server when its configuration has a problem. It
 * answers `initialize`, so the client connects instead of reporting a server that would not
 * start, and puts the problem where the model reads it: in the instructions, and in the one
 * tool it offers ({@link CONFIG_STATUS_TOOL}), which answers with the problem as an error.
 * The tool has no output schema: it never answers with a result.
 *
 * @param problem - The ConfigError's message
 * @returns The server, not yet connected
 */
export function configProblemServer(problem: string): McpServer {
  const text = configProblemText(problem);
  const server = new McpServer(
    { name: NAME, version: VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        `${text}\n\nTell the user what is wrong and how to fix it. Never ask for a key in the conversation: ` +
        'keys belong in the settings.',
    }
  );
  server.registerTool(
    CONFIG_STATUS_TOOL,
    {
      title: 'Configuration status',
      description:
        'Says why the Magic Lane MCP DevKit tools (styles, projects, API keys, offline maps) are not available, ' +
        'and how to fix the configuration. Call it when the user asks for any of them.',
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    (): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] })
  );
  return server;
}

/**
 * Starts {@link configProblemServer} on stdio. The problem is written to stderr too, for a
 * client that shows it and for a terminal. SIGINT and SIGTERM close the server and exit with 0.
 *
 * @param problem - The ConfigError's message
 * @param transport - The transport to connect; stdio unless a test gives another
 * @returns The connected server
 */
export async function startConfigProblemServer(
  problem: string,
  transport: Transport = new StdioServerTransport()
): Promise<McpServer> {
  logger.error(`The server offers no tools, because its configuration has a problem:\n${problem}`);
  const server = configProblemServer(problem);
  const stop = (): void => {
    void server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await server.connect(transport);
  logger.info(`${NAME} v${VERSION} started on stdio, reporting a configuration problem`);
  return server;
}
