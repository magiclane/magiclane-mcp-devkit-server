/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CONFIG_STATUS_TOOL,
  configProblemServer,
  configProblemText,
  startConfigProblemServer,
} from '../src/config-problem-server.js';
import { logger } from '../src/utils/logger.js';

const PROBLEM = 'MAGICLANE_SECRET_KEY is required: create a secret key under CLI & Access.';

type Handler = (...args: unknown[]) => unknown;

/** Connects a client to the server over a linked in-memory pair. */
async function connect(start: (transport: InMemoryTransport) => Promise<unknown>): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await start(serverSide);
  const client = new Client({ name: 'config-problem-test', version: '0.0.0' });
  await client.connect(clientSide);
  return client;
}

describe('the server that reports a configuration problem', () => {
  it('says the tools are not offered, the problem, and where to fix it, asking for the key again', () => {
    const text = configProblemText(PROBLEM);
    expect(text).toContain('running without its tools');
    expect(text).toContain(`\n${PROBLEM}\n`);
    expect(text).toContain('settings of the Magic Lane MCP DevKit extension');
    expect(text).toContain('paste it again');
  });

  it('connects, and gives the problem in its instructions and through its one tool', async () => {
    const client = await connect((transport) => configProblemServer(PROBLEM).connect(transport));
    expect(client.getInstructions()).toContain(PROBLEM);
    expect(client.getInstructions()).toContain('Never ask for a key in the conversation');

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([CONFIG_STATUS_TOOL]);
    expect(tools[0].annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });

    const result = await client.callTool({ name: CONFIG_STATUS_TOOL, arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: configProblemText(PROBLEM) }]);
    await client.close();
  });

  describe('started as the stdio server', () => {
    let handlers: Map<string, Handler>;
    let on: ReturnType<typeof vi.spyOn>;
    let exit: ReturnType<typeof vi.spyOn>;
    let error: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      handlers = new Map();
      on = vi.spyOn(process, 'on').mockImplementation(((event: string, h: Handler) => {
        handlers.set(event, h);
        return process;
      }) as never);
      exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      on.mockRestore();
      exit.mockRestore();
      error.mockRestore();
    });

    it('writes the problem to stderr, answers, and exits with 0 on a signal', async () => {
      const client = await connect((transport) => startConfigProblemServer(PROBLEM, transport));
      expect(error).toHaveBeenCalledWith(
        `The server offers no tools, because its configuration has a problem:\n${PROBLEM}`
      );
      expect((await client.listTools()).tools).toHaveLength(1);

      expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
      handlers.get('SIGTERM')!();
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    });
  });
});
