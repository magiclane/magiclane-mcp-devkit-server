/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

// Lets a test make the stdio transport fail to start, so main() rejects.
const stdio = vi.hoisted(() => ({ failStart: false }));

// Lets a test give the servers a configuration problem, as config/env.ts keeps one it found.
const problem = vi.hoisted(() => ({ current: undefined as Error | undefined }));

vi.mock('../../src/config/env.js', () => ({
  get configProblem() {
    return problem.current;
  },
  config: {
    MAGICLANE_SECRET_KEY: 'mlsk_' + 'z'.repeat(43),
    HTTP_TIMEOUT_SECONDS: 10,
    VERBOSE: false,
    MAGICLANE_TOOLSETS: ['styles', 'projects'],
  },
}));

// A stdio transport stand-in: main() connects it instead of the real process streams.
vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({
  StdioServerTransport: class {
    onclose?: () => void;
    onerror?: (e: Error) => void;
    onmessage?: (m: unknown) => void;
    async start(): Promise<void> {
      if (stdio.failStart) throw new Error('stdin is closed');
    }
    async send(): Promise<void> {}
    async close(): Promise<void> {
      this.onclose?.();
    }
  },
}));

type Handler = (...args: unknown[]) => unknown;

/**
 * Runs both main() functions with process.on and process.exit captured, so the
 * bootstrap code (logging, signal and crash handlers, start) is covered without
 * touching the test runner's own process.
 */
describe('entry points', () => {
  let handlers: Map<string, Handler>;
  let exit: ReturnType<typeof vi.spyOn>;
  let on: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    handlers = new Map();
    on = vi.spyOn(process, 'on').mockImplementation(((event: string, h: Handler) => {
      handlers.set(event, h);
      return process;
    }) as never);
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    on.mockRestore();
    exit.mockRestore();
  });

  it('stdio main() starts and wires shutdown on signals and crashes', async () => {
    const { main } = await import('../../src/devkit-server.js');
    await main();
    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection']);

    await handlers.get('SIGINT')!();
    expect(exit).toHaveBeenLastCalledWith(0);
    await handlers.get('SIGTERM')!();
    expect(exit).toHaveBeenLastCalledWith(0);
    handlers.get('uncaughtException')!(new Error('boom'));
    await vi.waitFor(() => expect(exit).toHaveBeenLastCalledWith(1));

    // A rejection nobody handled is logged as the HTTP server logs it, with its stack when it
    // has one, and the server exits with 1.
    const { logger } = await import('../../src/utils/logger.js');
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      exit.mockClear();
      handlers.get('unhandledRejection')!('why', Promise.resolve());
      await vi.waitFor(() => expect(exit).toHaveBeenLastCalledWith(1));
      exit.mockClear();
      handlers.get('unhandledRejection')!(new Error('late failure'), Promise.resolve());
      await vi.waitFor(() => expect(exit).toHaveBeenLastCalledWith(1));
      const lines = error.mock.calls.map(([m]) => String(m)).filter((m) => m.startsWith('Unhandled rejection'));
      expect(lines[0]).toBe('Unhandled rejection: why');
      expect(lines[1]).toMatch(/^Unhandled rejection: late failure\nError: late failure/);
      expect(error.mock.calls.some(([m]) => String(m).includes('[object Promise]'))).toBe(false);
    } finally {
      error.mockRestore();
    }
  });

  it('stdio shutdown exits 1 when closing fails', async () => {
    const { DevKitServer } = await import('../../src/devkit-server.js');
    const s = new DevKitServer();
    vi.spyOn(s.getServer(), 'close').mockRejectedValueOnce(new Error('close failed'));
    await s.shutdown(0);
    expect(exit).toHaveBeenLastCalledWith(1);
  });

  it('HTTP main() listens and wires shutdown on signals and crashes', async () => {
    // The address and the token come from the environment: set here, whatever the .env says.
    const saved = { MCP_HOST: process.env.MCP_HOST, MCP_AUTH_TOKEN: process.env.MCP_AUTH_TOKEN };
    process.env.MCP_PORT = '0';
    process.env.MCP_HOST = '127.0.0.1';
    delete process.env.MCP_AUTH_TOKEN;
    const http = await import('../../src/devkit-server-http.js');
    try {
      await http.main();
    } finally {
      delete process.env.MCP_PORT;
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection']);

    await handlers.get('SIGTERM')!();
    expect(exit).toHaveBeenLastCalledWith(0);
    // The listener is closed now; further shutdowns fail to close and exit 1.
    await handlers.get('SIGINT')!();
    expect(exit).toHaveBeenLastCalledWith(1);
    handlers.get('uncaughtException')!(new Error('boom'));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(3));

    // A rejection nobody handled is logged, with its stack when it has one, and the server
    // keeps running: one request must not end the service for every client.
    const { logger } = await import('../../src/utils/logger.js');
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    handlers.get('unhandledRejection')!('why', Promise.resolve());
    handlers.get('unhandledRejection')!(new Error('late failure'), Promise.resolve());
    expect(error.mock.calls[0][0]).toBe('Unhandled rejection: why');
    expect(String(error.mock.calls[1][0])).toMatch(/^Unhandled rejection: late failure\nError: late failure/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(exit).toHaveBeenCalledTimes(3);
    error.mockRestore();
  });
});

/**
 * Loads each start file (src/bin/), which is what a command runs: a server that starts, and
 * one whose main() fails, which must log and exit with 1. process.on and process.exit are
 * captured. The server modules themselves start nothing when they are loaded.
 */
describe('the commands start a server, and loading a server module does not', () => {
  let handlers: Map<string, Handler>;
  let exit: ReturnType<typeof vi.spyOn>;
  let on: ReturnType<typeof vi.spyOn>;
  // The listen address and the client token come from the environment; the tests set them,
  // whatever the .env says.
  const savedAddress = {
    MCP_PORT: process.env.MCP_PORT,
    MCP_HOST: process.env.MCP_HOST,
    MCP_AUTH_TOKEN: process.env.MCP_AUTH_TOKEN,
  };

  /**
   * Imports a fresh copy of a module. The reset gives it a fresh logger too, so the spies are
   * installed on that one, before the module loads.
   */
  const load = async (
    path: string
  ): Promise<{ info: ReturnType<typeof vi.spyOn>; error: ReturnType<typeof vi.spyOn> }> => {
    vi.resetModules();
    const { logger } = await import('../../src/utils/logger.js');
    const spies = {
      info: vi.spyOn(logger, 'info').mockImplementation(() => {}),
      error: vi.spyOn(logger, 'error').mockImplementation(() => {}),
    };
    await import(path);
    return spies;
  };

  const logged = (spy: ReturnType<typeof vi.spyOn>, pattern: RegExp): boolean =>
    spy.mock.calls.some(([m]: unknown[]) => pattern.test(String(m)));

  beforeEach(() => {
    handlers = new Map();
    on = vi.spyOn(process, 'on').mockImplementation(((event: string, h: Handler) => {
      handlers.set(event, h);
      return process;
    }) as never);
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    delete process.env.MCP_AUTH_TOKEN;
  });

  afterEach(() => {
    on.mockRestore();
    exit.mockRestore();
    stdio.failStart = false;
    problem.current = undefined;
    for (const [name, value] of Object.entries(savedAddress)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('the stdio command starts the server', async () => {
    const { info } = await load('../../src/bin/devkit-server.js');
    await vi.waitFor(() => expect(logged(info, /started on stdio$/)).toBe(true));
    expect(handlers.has('SIGTERM')).toBe(true);
    expect(exit).not.toHaveBeenCalled();
  });

  it('a stdio server that cannot start logs the error and exits with 1', async () => {
    stdio.failStart = true;
    const { error } = await load('../../src/bin/devkit-server.js');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(error).toHaveBeenCalledWith('Fatal error in main(): Error: stdin is closed');
  });

  it('a stdio server whose configuration has a problem starts without its tools and reports it', async () => {
    problem.current = new Error('MAGICLANE_SECRET_KEY is required');
    const { info, error } = await load('../../src/bin/devkit-server.js');
    await vi.waitFor(() => expect(logged(info, /started on stdio, reporting a configuration problem$/)).toBe(true));
    expect(logged(error, /configuration has a problem:\nMAGICLANE_SECRET_KEY is required$/)).toBe(true);
    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
    expect(exit).not.toHaveBeenCalled();
    handlers.get('SIGINT')!();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  });

  it('an HTTP server whose configuration has a problem logs it and exits with 1', async () => {
    problem.current = new Error('MAGICLANE_SECRET_KEY is required');
    const { error } = await load('../../src/bin/devkit-server-http.js');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(error).toHaveBeenCalledWith('Fatal error in main(): Error: MAGICLANE_SECRET_KEY is required');
    expect(handlers.size).toBe(0);
  });

  it('the HTTP command starts the server listening', async () => {
    process.env.MCP_PORT = '0';
    process.env.MCP_HOST = '127.0.0.1';
    const { info } = await load('../../src/bin/devkit-server-http.js');
    await vi.waitFor(() => expect(logged(info, / started on 127\.0\.0\.1:\d+/)).toBe(true));
    expect(exit).not.toHaveBeenCalled();
    // Close the listener through the registered signal handler.
    await handlers.get('SIGTERM')!();
    expect(exit).toHaveBeenLastCalledWith(0);
  });

  it('an HTTP server whose port is taken logs the error and exits with 1', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    process.env.MCP_PORT = String((blocker.address() as AddressInfo).port);
    process.env.MCP_HOST = '127.0.0.1';
    try {
      const { error } = await load('../../src/bin/devkit-server-http.js');
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
      expect(logged(error, /^Fatal error in main\(\): Error: listen EADDRINUSE/)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('a server module starts nothing when it is loaded, whatever NODE_ENV says', async () => {
    const saved = process.env.NODE_ENV;
    // As for any program that loads the module: the test runner's own value is not what keeps it quiet.
    process.env.NODE_ENV = 'production';
    try {
      for (const path of ['../../src/devkit-server.js', '../../src/devkit-server-http.js']) {
        const { info, error } = await load(path);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(logged(info, /started on/), path).toBe(false);
        expect(error, path).not.toHaveBeenCalled();
        expect(handlers.size, path).toBe(0);
      }
      expect(exit).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = saved;
    }
  });

  it('the package offers its two commands and nothing to import', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf-8')) as Record<string, unknown>;
    expect(pkg.bin).toEqual({
      'magiclane-devkit-mcp': 'dist/devkit-server.esm.js',
      'magiclane-devkit-mcp-http': 'dist/devkit-server-http.esm.js',
    });
    // No entry to import: anything exported would have to stay as it is in every later version.
    expect(pkg.exports).toEqual({ './package.json': './package.json' });
    expect(pkg).not.toHaveProperty('main');
    expect(pkg).not.toHaveProperty('types');
  });
});
