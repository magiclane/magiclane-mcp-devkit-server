/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { logger } from '../../src/utils/logger.js';
import { startFakeStylesApi } from './fake-styles-api.js';
import type { FakeStylesApi } from './fake-styles-api.js';
import { MINIMAL_DOCUMENT, TEMPLATE_BASIC_1, VALID_DOCUMENT } from '../fixtures/styles.js';

const KEY = 'mlsk_rw_' + 'y'.repeat(40);

/**
 * Whether this Node can write a value out as JSON. One nested 200,000 deep overflows the stack
 * on Node 22 and 24, and is written out by Node 26.
 */
function writesOut(value: unknown): boolean {
  try {
    JSON.stringify(value);
    return true;
  } catch {
    return false;
  }
}
/** A client token (MCP_AUTH_TOKEN), as the README says to make one: 43 characters. */
const TOKEN = 'Q7vW2xK9pL4mN8rT1sY6uZ3aB5cD0eF7gH2jK4lM9nP';

// The base URL is a constant; point it at the fake Styles API started in beforeAll.
const fake = vi.hoisted(() => ({ baseUrl: 'http://127.0.0.1:1/apib/external/v1' }));
vi.mock('../../src/config/constants.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/config/constants.js')>();
  return {
    ...real,
    STYLES_API: {
      ...real.STYLES_API,
      get BASE_URL(): string {
        return fake.baseUrl;
      },
    },
  };
});

vi.mock('../../src/config/env.js', () => ({
  configProblem: undefined,
  config: {
    MAGICLANE_SECRET_KEY: 'mlsk_rw_' + 'y'.repeat(40),
    HTTP_TIMEOUT_SECONDS: 10,
    VERBOSE: false,
    MAGICLANE_TOOLSETS: ['styles', 'projects'],
  },
}));

// Loading the server module starts nothing: only the start files in src/bin/ do.
const http = await import('../../src/devkit-server-http.js');
const {
  DevKitHTTPServer,
  percentile,
  recordToolExecution,
  metrics,
  describeRpc,
  resolveListenAddress,
  resolveHttpSettings,
  resolveClientToken,
  remoteRequestProblem,
  bytesBesideStyles,
  usableHost,
  countJsonValues,
  asksToClose,
  closeAfterAnswer,
  clientAddress,
} = http;
const { config } = await import('../../src/config/env.js');

const text = (r: any): any => JSON.parse(r.content[0].text);

/**
 * Drives DevKitHTTPServer in-process on an ephemeral port: authentication, the MCP
 * endpoint through the SDK's Streamable HTTP client, origin checks, health, metrics
 * and the fallbacks.
 */
describe('DevKitHTTPServer', () => {
  let api: FakeStylesApi;
  let server: InstanceType<typeof DevKitHTTPServer>;
  let base: string;
  const saved = { ...process.env };

  const post = (body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    api = await startFakeStylesApi();
    fake.baseUrl = api.baseUrl;
    process.env.MAGICLANE_SECRET_KEY = KEY;
    delete process.env.ALLOWED_ORIGINS;
    // Clients present the secret key, whatever the .env says; the token tests set their own.
    delete process.env.MCP_AUTH_TOKEN;
    // A small limit, so the tests of the limit send megabytes and not the default 40 MiB.
    process.env.MCP_MAX_BODY_BYTES = String(1024 * 1024);
    server = new DevKitHTTPServer(0, '127.0.0.1');
    await server.start();
    const { port } = server.getHTTPServer()!.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    // close() waits for every connection to end, and a kept-alive one from a test (fetch keeps
    // them open) can hold it for as long as the hook's timeout. End them: the tests are over.
    const listener = server.getHTTPServer()!;
    await new Promise<void>((resolve) => {
      listener.close(() => resolve());
      listener.closeAllConnections();
    });
    await api?.close();
    process.env = { ...saved };
  });

  it('serves the tools through the Streamable HTTP client with the key header', async () => {
    const client = new Client({ name: 'http-test', version: '0.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { 'magiclane-access-key': KEY } },
    });
    await client.connect(transport);
    expect(client.getInstructions()).toContain('Magic Lane Studio');
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(17);
    // Over HTTP a path would name a file on the server: no tool takes one.
    for (const name of ['create_style', 'update_style', 'download_style', 'validate_style']) {
      expect(Object.keys(tools.find((t) => t.name === name)!.inputSchema.properties ?? {}), name).not.toContain('path');
    }
    expect(tools.find((t) => t.name === 'update_style')!.inputSchema.required).toContain('data');
    const templates = text(await client.callTool({ name: 'list_templates', arguments: {} }));
    expect(templates.groups).toBe(1);
    const { resources } = await client.listResources();
    expect(resources).toHaveLength(6);
    await client.close();
  });

  it('neither writes nor reads files on the server when a client sends a path', async () => {
    const client = new Client({ name: 'http-test', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { 'magiclane-access-key': KEY } },
      })
    );
    const created = text(
      await client.callTool({ name: 'create_style', arguments: { name: 'HTTP paths', templateId: TEMPLATE_BASIC_1 } })
    );
    const dir = await mkdtemp(join(tmpdir(), 'devkit-http-'));

    const target = join(dir, 'download.json');
    const dl = text(
      await client.callTool({ name: 'download_style', arguments: { id: created.style.id, path: target } })
    );
    expect(dl.path).toBeUndefined();
    expect(dl.data).toBeDefined();
    expect(existsSync(target)).toBe(false);

    const onServer = join(dir, 'on-server.json');
    await writeFile(onServer, JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    const validated = await client.callTool({ name: 'validate_style', arguments: { path: onServer } });
    expect(validated.isError).toBe(true);
    expect(text(validated).error).toContain('exactly one of data and id');
    await client.close();
  });

  it('accepts the key as Authorization: Bearer', async () => {
    const res = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization: `Bearer ${KEY}` });
    expect(res.status).toBe(200);
  });

  describe('a request whose body is not read', () => {
    /**
     * Sends the head of a request that announces a body in chunks, then keeps sending the body
     * for as long as the server takes it. Resolves when the connection ends, with what the
     * server answered and whether this client had to give up on it. It goes to the server the
     * tests share, unless the port of another is given.
     */
    const stream = (head: string[], toPort?: number): Promise<{ answer: string; gaveUp: boolean; sent: number }> =>
      new Promise((resolve) => {
        const port = toPort ?? (server.getHTTPServer()!.address() as AddressInfo).port;
        const socket = connect(port, '127.0.0.1');
        const chunk = Buffer.alloc(256 * 1024, 0x61);
        let answer = '';
        let gaveUp = false;
        let sent = 0;
        let pump: NodeJS.Timeout | undefined;
        // Before this was bounded, the server read such a body for as long as it came.
        const giveUp = setTimeout(() => {
          gaveUp = true;
          socket.destroy();
        }, 4_000);
        socket.on('connect', () => {
          socket.write([...head, 'Transfer-Encoding: chunked', '', ''].join('\r\n'));
          pump = setInterval(() => {
            if (!socket.writable) return;
            socket.write(`${chunk.length.toString(16)}\r\n`);
            socket.write(chunk);
            socket.write('\r\n');
            sent += chunk.length;
          }, 2);
        });
        socket.on('data', (data) => (answer += data.toString('latin1')));
        // A reset is one way the server ends the connection; 'close' follows it.
        socket.on('error', () => undefined);
        socket.on('close', () => {
          clearInterval(pump);
          clearTimeout(giveUp);
          resolve({ answer, gaveUp, sent });
        });
      });

    it('answers a caller without the key, takes a little more of its body, then closes the connection', async () => {
      const { answer, gaveUp } = await stream([
        'POST /mcp HTTP/1.1',
        'Host: 127.0.0.1',
        'Content-Type: application/json',
      ]);
      expect(answer).toMatch(/^HTTP\/1\.1 401 /);
      // The server ended the connection itself: this client did not have to give up on it.
      expect(gaveUp).toBe(false);
    });

    it('does the same on the open health endpoint', async () => {
      const { answer, gaveUp } = await stream(['GET /health HTTP/1.1', 'Host: 127.0.0.1']);
      expect(answer).toMatch(/^HTTP\/1\.1 200 /);
      expect(gaveUp).toBe(false);
    });

    it('takes more from a caller with the key, so that a body over the limit is told so, and then closes too', async () => {
      const { answer, gaveUp, sent } = await stream([
        'PUT /mcp HTTP/1.1',
        'Host: 127.0.0.1',
        `magiclane-access-key: ${KEY}`,
      ]);
      expect(answer).toMatch(/^HTTP\/1\.1 405 /);
      expect(gaveUp).toBe(false);
      // More than a caller without the key is given, and not without end.
      expect(sent).toBeGreaterThan(1024 * 1024);
    });

    it('refuses a target that is not a path before any other step, and takes little of its body', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const warnings: Error[] = [];
      const onWarning = (warning: Error): void => {
        warnings.push(warning);
      };
      process.on('warning', onWarning);
      try {
        // The router cannot read these targets. They used to skip every check, the key's
        // included, and have the whole body read before the answer.
        // The last three start with a slash and carry a fragment, which no client sends: for
        // such a target the router falls back to Node's old URL parser, which reads a host in
        // the first two and writes a deprecation warning that quotes the target.
        for (const target of ['http://[::1/x', 'http://127.0.0.1/mcp', '//a@xn--/#x', '//a@b:x/#y', '/mcp#x']) {
          const { answer, gaveUp } = await stream([`POST ${target} HTTP/1.1`, 'Host: 127.0.0.1']);
          expect(answer, target).toMatch(/^HTTP\/1\.1 400 /);
          expect(JSON.parse(answer.slice(answer.indexOf('{')))).toEqual({
            jsonrpc: '2.0',
            error: {
              code: -32600,
              message: 'Bad request: the request target must be a path without a fragment (#), such as /mcp.',
            },
            id: null,
          });
          expect(gaveUp, target).toBe(false);
        }
        // The log line does not quote the target, which a caller without the key wrote. These five,
        // the no-body target test's and the URIError test's lines are 7 of the 10 a minute the
        // shared server writes for such refusals: a further test of one needs a server of its own.
        const lines = warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes('target'));
        expect(lines).toHaveLength(5);
        for (const line of lines) expect(line).toMatch(/\] Request refused: its target is not a path$/);
        // Node writes its warnings on the next turn of the event loop.
        await new Promise((resolve) => setImmediate(resolve));
        expect(warnings.filter((w) => (w as { code?: unknown }).code === 'DEP0170')).toEqual([]);
      } finally {
        process.off('warning', onWarning);
        warn.mockRestore();
      }
    });

    it('answers an Expect header other than 100-continue as JSON-RPC, and takes little of the body', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      // A server of its own: its refusals share a cap of 10 lines a minute with those of the
      // target tests and the URIError test, which count their lines on the shared server.
      const own = new DevKitHTTPServer(0, '127.0.0.1');
      await own.start();
      const listener = own.getHTTPServer()!;
      const { port } = listener.address() as AddressInfo;
      try {
        // Left to Node, such a request got an empty 417, and its whole body was read for as
        // long as it came, before any check of the server.
        const { answer, gaveUp } = await stream(['POST /mcp HTTP/1.1', 'Host: 127.0.0.1', 'Expect: foo'], port);
        expect(answer).toMatch(/^HTTP\/1\.1 417 /);
        expect(gaveUp).toBe(false);

        // A small body: the answer is read whole, and is JSON-RPC.
        const small = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = httpRequest(
            {
              port,
              host: '127.0.0.1',
              path: '/mcp',
              method: 'POST',
              headers: { 'content-type': 'application/json', expect: 'something-else', 'content-length': '2' },
            },
            (res) => {
              let body = '';
              res.setEncoding('utf-8');
              res.on('data', (chunk: string) => (body += chunk));
              res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
            }
          );
          req.on('error', reject);
          req.end('{}');
        });
        expect(small.status).toBe(417);
        expect(JSON.parse(small.body)).toEqual({
          jsonrpc: '2.0',
          error: { code: -32600, message: 'Expectation Failed: this server meets only Expect: 100-continue.' },
          id: null,
        });

        // One line each, which names the reason and not what the header said.
        const lines = warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes('Expect'));
        expect(lines).toHaveLength(2);
        for (const line of lines) expect(line).toMatch(/\] Request refused: its Expect header is not 100-continue$/);
        expect(warn.mock.calls.some(([m]) => /foo|something-else/.test(String(m)))).toBe(false);

        // 100-continue is still met, and the request is served as before.
        const call = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
        const continued = await new Promise<number>((resolve, reject) => {
          const req = httpRequest(
            {
              port,
              host: '127.0.0.1',
              path: '/mcp',
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                'magiclane-access-key': KEY,
                expect: '100-continue',
                'content-length': String(Buffer.byteLength(call)),
              },
            },
            (res) => {
              res.resume();
              res.on('end', () => resolve(res.statusCode ?? 0));
            }
          );
          req.on('continue', () => req.end(call));
          req.on('error', reject);
        });
        expect(continued).toBe(200);
      } finally {
        await new Promise<void>((resolve) => {
          listener.close(() => resolve());
          listener.closeAllConnections();
        });
        info.mockRestore();
        warn.mockRestore();
      }
    });

    it('refuses a target that is not a path when the request has no body too', async () => {
      const { port } = server.getHTTPServer()!.address() as AddressInfo;
      const answer = await new Promise<string>((resolve) => {
        const socket = connect(port, '127.0.0.1', () =>
          socket.write('GET * HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
        );
        let text = '';
        socket.on('data', (data) => (text += data.toString('utf-8')));
        socket.on('close', () => resolve(text));
      });
      expect(answer).toMatch(/^HTTP\/1\.1 400 /);
    });

    it('answers a body in chunks with the key 413 once it is over the limit, then closes', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        const { answer, gaveUp } = await stream([
          'POST /mcp HTTP/1.1',
          'Host: 127.0.0.1',
          'Content-Type: application/json',
          'Accept: application/json, text/event-stream',
          `magiclane-access-key: ${KEY}`,
        ]);
        expect(answer).toMatch(/^HTTP\/1\.1 413 /);
        expect(answer).toContain(`"Request too large. Maximum size: ${1024 * 1024} bytes"`);
        // Before, the parser read such a body to its end before it refused it.
        expect(gaveUp).toBe(false);
        expect(
          warn.mock.calls.some(([m]) => String(m).endsWith(`refused while it came: over ${1024 * 1024} bytes`))
        ).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it('closes the connection when the rest of the body does not come in time', async () => {
      const { port } = server.getHTTPServer()!.address() as AddressInfo;
      const closed = await new Promise<boolean>((resolve) => {
        const socket = connect(port, '127.0.0.1');
        const giveUp = setTimeout(() => {
          socket.destroy();
          resolve(false);
        }, 4_000);
        // A body is announced and never sent.
        socket.on('connect', () => socket.write('POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 10\r\n\r\n'));
        socket.on('error', () => undefined);
        socket.on('data', () => undefined);
        socket.on('close', () => {
          clearTimeout(giveUp);
          resolve(true);
        });
      });
      expect(closed).toBe(true);
    });

    it('leaves the connection open after a body that arrives whole, and bounds time and connections', async () => {
      // A refused request with a small body: the answer is read, and the connection can be used again.
      const refused = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(refused.status).toBe(401);
      expect(refused.headers.get('connection')).not.toBe('close');
      await refused.text();
      const listener = server.getHTTPServer()!;
      expect(listener.headersTimeout).toBe(15_000);
      // Node's own 300 s let one request hold a connection for five minutes.
      expect(listener.requestTimeout).toBe(120_000);
      // Node's own limit closes every new connection once it is reached: the server keeps its own.
      expect(listener.maxConnections).toBeUndefined();
    });

    it('does not answer a request a second time when no middleware took it after an answer', () => {
      const lone = new DevKitHTTPServer(0, '127.0.0.1');
      // A framework that answers and then says nobody did.
      (lone as any).app = (_req: unknown, res: { headersSent: boolean }, unanswered: () => void) => {
        res.headersSent = true;
        unanswered();
      };
      const res = { headersSent: false, setHeader: vi.fn(), end: vi.fn() };
      (lone as any).serveRequest({ url: '/mcp' }, res);
      expect(res.end).not.toHaveBeenCalled();
    });
  });

  describe('the connection limit', () => {
    /** A connection as the server sees one: an address, and whether it was closed. */
    const fakeSocket = (remoteAddress?: string): { remoteAddress?: string; once: any; destroy: any } => ({
      remoteAddress,
      once: vi.fn(),
      destroy: vi.fn(),
    });

    it('lets a client in while a caller without the key holds idle connections open', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const { port } = server.getHTTPServer()!.address() as AddressInfo;
      let closedByServer = 0;
      const idle = await Promise.all(
        Array.from(
          { length: 40 },
          () =>
            new Promise<ReturnType<typeof connect>>((resolve) => {
              const socket = connect(port, '127.0.0.1', () => resolve(socket));
              socket.on('error', () => undefined);
              socket.on('close', () => closedByServer++);
            })
        )
      );
      // The 40 connections also took the place of connections that earlier tests left open in
      // fetch's pool, which had shown no key either. fetch may pick such a connection before it
      // has seen it closed (on Windows the reset arrives with the first read) and then fails
      // with ECONNRESET; a client connects again, and so does this test, once.
      const again = async <T>(send: () => Promise<T>): Promise<T> => {
        try {
          return await send();
        } catch {
          return send();
        }
      };
      try {
        // Before, 256 such connections had every new one closed unanswered.
        const health = await again(() => fetch(`${base}/health`, { headers: { connection: 'close' } }));
        expect(health.status).toBe(200);
        const keyed = await again(() =>
          post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'magiclane-access-key': KEY })
        );
        expect(keyed.status).toBe(200);
        await keyed.text();
        // 32 from one address: the oldest idle ones made room for the others.
        await vi.waitFor(() => expect(closedByServer).toBeGreaterThanOrEqual(8));
        expect(
          warn.mock.calls.some(([m]) =>
            String(m).startsWith('A connection that had shown no key was closed to make room for a new one from ')
          )
        ).toBe(true);
      } finally {
        closedByServer = Number.NEGATIVE_INFINITY;
        for (const socket of idle) socket.destroy();
        warn.mockRestore();
      }
    });

    it('lets in any number of clients with the key from one address, and refuses one only at the total', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      vi.useFakeTimers();
      try {
        const lone = new DevKitHTTPServer(0, '127.0.0.1');
        // 32 connections over which the key came, all from 127.0.0.1 as every local client is.
        const keyed = Array.from({ length: 32 }, () => fakeSocket('203.0.113.7'));
        for (const socket of keyed) {
          (lone as any).admitConnection(socket);
          (lone as any).connections.prove(socket);
        }
        // Before, the next one was closed with no answer.
        const next = fakeSocket('203.0.113.7');
        (lone as any).admitConnection(next);
        expect(next.destroy).not.toHaveBeenCalled();
        (lone as any).connections.prove(next);
        // One that closed before it was handed over has no address, and is counted all the same.
        const gone = fakeSocket();
        (lone as any).admitConnection(gone);
        expect(gone.destroy).not.toHaveBeenCalled();
        (lone as any).connections.prove(gone);
        // Up to the total, every connection having shown the key.
        for (let i = (lone as any).connections.size; i < 1024; i++) {
          const socket = fakeSocket(`198.51.100.${i % 200}`);
          (lone as any).admitConnection(socket);
          (lone as any).connections.prove(socket);
        }
        expect((lone as any).connections.size).toBe(1024);
        // The next one is refused: not counted, its first request is answered 503 (see below),
        // and it is closed if none comes.
        const late = fakeSocket('203.0.113.8');
        (lone as any).admitConnection(late);
        expect((lone as any).connections.size).toBe(1024);
        expect((lone as any).refusedConnections.has(late)).toBe(true);
        expect(warn).toHaveBeenCalledWith(
          'Connection from 203.0.113.8 refused: the connection limit is reached, by clients with the key'
        );
        expect(late.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2_000);
        expect(late.destroy).toHaveBeenCalledOnce();
        // A refused connection that closes first stops its timer.
        const early = fakeSocket('203.0.113.9');
        (lone as any).admitConnection(early);
        early.once.mock.calls[0][1]();
        vi.advanceTimersByTime(2_000);
        expect(early.destroy).not.toHaveBeenCalled();
        // A connection that ends gives its place back.
        keyed[0].once.mock.calls[0][1]();
        const after = fakeSocket('203.0.113.8');
        (lone as any).admitConnection(after);
        expect((lone as any).refusedConnections.has(after)).toBe(false);
        expect((lone as any).connections.size).toBe(1024);
        for (const socket of keyed) expect(socket.destroy).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
        warn.mockRestore();
      }
    });

    it('answers the first request of a connection refused at the limit with a JSON-RPC 503 and Retry-After', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const { port } = server.getHTTPServer()!.address() as AddressInfo;
      const real = (server as any).connections;
      // A limit of one connection in all, which a client with the key holds.
      (server as any).connections = new real.constructor(Infinity, 1);
      /** Sends a raw request on a new connection, and reads until `until` matches or the server closes it. */
      const exchange = (socket: ReturnType<typeof connect>, text: string, until: RegExp): Promise<string> =>
        new Promise((resolve) => {
          let got = '';
          socket.on('data', (chunk) => {
            got += chunk;
            if (until.test(got)) resolve(got);
          });
          socket.on('close', () => resolve(got));
          socket.write(text);
        });
      const open = (): Promise<ReturnType<typeof connect>> =>
        new Promise((resolve) => {
          const socket = connect(port, '127.0.0.1', () => resolve(socket));
          socket.on('error', () => undefined);
        });
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const keyed = await open();
      try {
        const first = await exchange(
          keyed,
          'POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n' +
            `Accept: application/json, text/event-stream\r\nmagiclane-access-key: ${KEY}\r\n` +
            `Content-Length: ${body.length}\r\n\r\n${body}`,
          /^HTTP\/1\.1 200 /
        );
        expect(first).toMatch(/^HTTP\/1\.1 200 /);
        const refused = await open();
        const answer = await exchange(refused, 'GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n', /\}$/);
        expect(answer).toMatch(/^HTTP\/1\.1 503 /);
        expect(answer).toMatch(/\r\nRetry-After: 5\r\n/i);
        expect(
          JSON.parse(answer.slice(answer.indexOf('\r\n\r\n') + 4).replace(/^[0-9a-f]+\r\n|\r\n0\r\n\r\n$/g, ''))
        ).toEqual({
          jsonrpc: '2.0',
          error: {
            code: -32600,
            message:
              'Service unavailable: the server holds as many connections as it can, all of them clients with the ' +
              'key. Try again in 5 seconds.',
          },
          id: null,
        });
        refused.destroy();
      } finally {
        keyed.destroy();
        (server as any).connections = real;
        warn.mockRestore();
      }
    });

    it('counts only the total behind a reverse proxy, where every connection comes from the proxy', () => {
      const before = { ...process.env };
      process.env.MCP_AUTH_TOKEN = TOKEN;
      process.env.MCP_TRUST_PROXY = '1';
      try {
        const proxied = new DevKitHTTPServer(0, '127.0.0.1');
        const sockets = Array.from({ length: 100 }, () => fakeSocket('10.0.0.1'));
        for (const socket of sockets) (proxied as any).admitConnection(socket);
        for (const socket of sockets) expect(socket.destroy).not.toHaveBeenCalled();
      } finally {
        process.env = before;
      }
    });
  });

  it('closes the connection after the answer when the client asks to, and offers to keep it otherwise', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const { port } = server.getHTTPServer()!.address() as AddressInfo;
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    /** Sends one request on a socket of its own; resolves with the answer's head and whether the server closed it. */
    const ask = (connection: string): Promise<{ head: string; closed: boolean }> =>
      new Promise((resolve) => {
        let text = '';
        const done = (closed: boolean): void => {
          clearTimeout(giveUp);
          socket.destroy();
          resolve({ head: text.slice(0, text.indexOf('\r\n\r\n')).toLowerCase(), closed });
        };
        // Well under the 5 s a kept-alive connection is held for.
        const giveUp = setTimeout(() => done(false), 2_000);
        const socket = connect(port, '127.0.0.1', () =>
          socket.write(
            [
              'POST /mcp HTTP/1.1',
              'Host: 127.0.0.1',
              'Content-Type: application/json',
              'Accept: application/json, text/event-stream',
              `magiclane-access-key: ${KEY}`,
              `Content-Length: ${Buffer.byteLength(body)}`,
              `Connection: ${connection}`,
              '',
              body,
            ].join('\r\n')
          )
        );
        socket.on('data', (data) => (text += data.toString('utf-8')));
        socket.on('error', () => undefined);
        socket.once('close', () => done(true));
      });
    try {
      for (const header of ['close', 'TE, Close']) {
        const asked = await ask(header);
        expect(asked.head, header).toMatch(/^http\/1\.1 200 /);
        expect(asked.head, header).toContain('\r\nconnection: close');
        expect(asked.head, header).not.toContain('keep-alive');
        expect(asked.closed, header).toBe(true);
      }
      const kept = await ask('keep-alive');
      expect(kept.head).toContain('\r\nconnection: keep-alive');
      expect(kept.head).toContain('\r\nkeep-alive: timeout=5, max=100');
      expect(kept.closed).toBe(false);
    } finally {
      info.mockRestore();
    }
  });

  it('reads the Connection header as a list, and takes keep-alive out of a head it is to close after', () => {
    expect(asksToClose('close')).toBe(true);
    expect(asksToClose('TE, Close')).toBe(true);
    expect(asksToClose('keep-alive')).toBe(false);
    expect(asksToClose('closed')).toBe(false);
    expect(asksToClose(undefined)).toBe(false);

    const written: unknown[][] = [];
    const set: Record<string, unknown> = {};
    const res = {
      writeHead: (...args: unknown[]) => (written.push(args), res),
      setHeader: (name: string, value: unknown) => ((set[name] = value), res),
    };
    closeAfterAnswer(res as never);
    // With no headers, with a status message, and with the transport's own head.
    res.writeHead(204);
    res.writeHead(200, 'OK', { connection: 'keep-alive', 'content-type': 'text/event-stream' });
    res.writeHead(200, { Connection: 'keep-alive', 'Cache-Control': 'no-cache' });
    expect(written).toEqual([
      [204],
      [200, 'OK', { 'content-type': 'text/event-stream' }],
      [200, { 'Cache-Control': 'no-cache' }],
    ]);
    expect(set).toEqual({ Connection: 'close' });
  });

  it('writes what a caller sends into a log line cut short, quoted, and in plain ASCII', async () => {
    // How a name is written is tested with loggedName itself (test/utils/logger.test.ts).
    // The first line about a request, written with VERBOSE on, holds the path and the
    // User-Agent of a caller who has shown no key: neither is written whole.
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const res = await fetch(`${base}/${'p'.repeat(300)}?x=1`, { headers: { 'user-agent': 'u'.repeat(300) } });
      await res.text();
      const line = debug.mock.calls.map(([m]) => String(m)).find((m) => m.includes(' - UA: '));
      expect(line).toMatch(
        new RegExp(
          `^\\[[0-9a-f-]{36}\\] GET "/${'p'.repeat(59)}\\.\\.\\." - UA: "${'u'.repeat(60)}\\.\\.\\." IP: \\S+$`
        )
      );
      // A User-Agent with C1 control characters, which a header can carry as bytes.
      debug.mockClear();
      await (await fetch(`${base}/health`, { headers: { 'user-agent': 'a\u0085b\u009bc' } })).text();
      const escaped = debug.mock.calls.map(([m]) => String(m)).find((m) => m.includes(' - UA: '));
      expect(escaped).toContain(' - UA: "a\\u0085b\\u009bc" IP: ');
    } finally {
      debug.mockRestore();
      warn.mockRestore();
    }
  });

  it("takes as a client's address only what is an address, and otherwise the connection's", () => {
    const socket = { remoteAddress: '10.0.0.5' };
    expect(clientAddress({ ip: '203.0.113.7', socket })).toBe('203.0.113.7');
    expect(clientAddress({ ip: '2001:db8::1', socket })).toBe('2001:db8::1');
    // A proxy that writes the port too.
    expect(clientAddress({ ip: '203.0.113.7:51234', socket })).toBe('203.0.113.7');
    expect(clientAddress({ ip: '[2001:db8::1]:443', socket })).toBe('2001:db8::1');
    // Text that is no address, whatever it looks like: the connection's own address.
    for (const ip of ['unknown', 'a caller\u0085s text', '999.1.1.1:80', '[nope]:1', '203.0.113.7:', '']) {
      expect(clientAddress({ ip, socket }), ip).toBe('10.0.0.5');
    }
    expect(clientAddress({ socket })).toBe('10.0.0.5');
    expect(clientAddress({ ip: 'nope', socket: {} })).toBe('unknown');
    expect(clientAddress({})).toBe('unknown');
  });

  it('stays up when the rest of a body it refused unread goes past the limit', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const { port } = server.getHTTPServer()!.address() as AddressInfo;
    /** POST /mcp with the key and a body sent in chunks, with no length announced. */
    const chunked = (headers: Record<string, string>, chunks: Buffer[]): Promise<number> =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            port,
            host: '127.0.0.1',
            path: '/mcp',
            method: 'POST',
            headers: { 'magiclane-access-key': KEY, ...headers },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          }
        );
        // The server may close while the rest is still being sent: the answer has then come, or
        // comes at once. Should it never come, the test fails on the status and does not hang.
        req.on('error', (err: NodeJS.ErrnoException) => {
          if (err.code !== 'ECONNRESET' && err.code !== 'EPIPE') return reject(err);
          setTimeout(() => resolve(-1), 1_000);
        });
        for (const chunk of chunks) req.write(chunk);
        req.end();
      });
    try {
      // Not JSON by its type: refused without being read, and 3 MiB of it still arrive, three
      // times this server's limit. The answer is the refusal, once, and the server goes on.
      const megabyte = Buffer.alloc(1024 * 1024, 0x61);
      expect(
        await chunked({ 'content-type': 'text/plain', accept: 'application/json' }, [megabyte, megabyte, megabyte])
      ).toBe(400);
      expect((await fetch(`${base}/health`)).status).toBe(200);

      // Packed without compression: over the limit as it arrives, under it unpacked. It is told
      // 413 as it comes, and is then not carried out although the parser could read it.
      const limit = 1024 * 1024;
      const head = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":"';
      const body = Buffer.from(`${head}${'x'.repeat(limit - 20 - head.length - 3)}"}}`);
      const packed = gzipSync(body, { level: 0 });
      expect(body.length).toBeLessThan(limit);
      expect(packed.length).toBeGreaterThan(limit);
      for (const connection of ['keep-alive', 'close']) {
        const answered = await chunked(
          {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'content-encoding': 'gzip',
            connection,
          },
          [packed]
        );
        expect(answered, connection).toBe(413);
      }
      expect(warn.mock.calls.some(([m]) => /Unhandled error/.test(String(m)))).toBe(false);
      expect((await fetch(`${base}/health`)).status).toBe(200);
    } finally {
      warn.mockRestore();
    }
  });

  it('ends the portal read of a tool call whose client disconnects', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    // A portal that never answers, and says when the request to it is given up.
    let asked!: () => void;
    let givenUp!: () => void;
    const arrived = new Promise<void>((resolve) => (asked = resolve));
    const dropped = new Promise<boolean>((resolve) => (givenUp = () => resolve(true)));
    const silent = createServer((portalRequest) => {
      asked();
      portalRequest.socket.once('close', givenUp);
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const real = fake.baseUrl;
    fake.baseUrl = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/apib/external/v1`;
    const { port } = server.getHTTPServer()!.address() as AddressInfo;
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'list_styles', arguments: {} },
    });
    const socket = connect(port, '127.0.0.1', () =>
      socket.write(
        [
          'POST /mcp HTTP/1.1',
          'Host: 127.0.0.1',
          'Content-Type: application/json',
          'Accept: application/json, text/event-stream',
          `magiclane-access-key: ${KEY}`,
          `Content-Length: ${Buffer.byteLength(body)}`,
          '',
          body,
        ].join('\r\n')
      )
    );
    socket.on('error', () => undefined);
    try {
      await arrived;
      // The client goes away while the server waits for the portal.
      socket.destroy();
      // Well before the 10 s the request to the portal may take, and with no second attempt.
      const ended = await Promise.race([
        dropped,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_000)),
      ]);
      expect(ended).toBe(true);
      // The call ends once the portal read is given up: it is logged as cut off, not as served.
      const lines = (): string[] => info.mock.calls.map(([m]) => String(m));
      await vi.waitFor(() =>
        expect(lines().some((m) => m.endsWith('] Client disconnected before the answer was sent'))).toBe(true)
      );
      expect(lines().some((m) => m.includes('Request handled successfully'))).toBe(false);
    } finally {
      fake.baseUrl = real;
      silent.closeAllConnections();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
      info.mockRestore();
      warn.mockRestore();
    }
  });

  it('rejects a missing or wrong key with 401', async () => {
    const missing = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as any).error.message).toContain('magiclane-access-key');
    const wrong = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'magiclane-access-key': 'mlsk_nope' });
    expect(wrong.status).toBe(401);
    // The key is checked before the body is read, so the refusal cannot name the request's id.
    expect(((await wrong.json()) as any).id).toBeNull();
  });

  it('opens /health only for reading, and reads a body only on POST /mcp', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const malformed = { method: 'POST', body: '{oops' };
    const json = { 'content-type': 'application/json' };

    // Probes read the health endpoint without a key.
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/health`, { method: 'HEAD' })).status).toBe(200);

    // Any other method on it needs the key. The body is not read: one the parser would refuse
    // gets the 401, and so does one that would unpack to more than the server's limit.
    const anonymous = await fetch(`${base}/health`, { ...malformed, headers: json });
    expect(anonymous.status).toBe(401);
    const packed = gzipSync(JSON.stringify({ pad: 'x'.repeat(2_000_000) }));
    const bomb = await fetch(`${base}/health`, {
      method: 'POST',
      headers: { ...json, 'content-encoding': 'gzip' },
      body: packed,
    });
    expect(bomb.status).toBe(401);

    // With the key, a body sent to a route that takes none is left unread too: the answer is
    // the route's own, not a parse error.
    for (const route of ['/health', '/metrics', '/nowhere']) {
      const res = await fetch(`${base}${route}`, { ...malformed, headers: { ...json, 'magiclane-access-key': KEY } });
      expect(res.status, route).toBe(404);
    }
    expect(warn.mock.calls.some(([m]) => String(m).includes('Request body refused'))).toBe(false);
    warn.mockRestore();
  });

  it('checks the key before it reads the body', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const malformed = '{"jsonrpc": oops';
    const send = (headers: Record<string, string>): Promise<Response> =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: malformed,
      });

    // Without the key the body is not parsed at all: the answer is the 401, not a parse error.
    const anonymous = await send({});
    expect(anonymous.status).toBe(401);
    expect(warn.mock.calls.some(([m]) => String(m).includes('Request body refused'))).toBe(false);

    // With the key the parser runs, and what it refuses is answered as JSON-RPC.
    const known = await send({ 'magiclane-access-key': KEY });
    expect(known.status).toBe(400);
    expect(known.headers.get('content-type')).toContain('application/json');
    const text = await known.text();
    expect(JSON.parse(text)).toEqual({
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error: the request body could not be read as JSON' },
      id: null,
    });
    // No stack trace, no install path, nothing of the body.
    expect(text).not.toMatch(/\bat \S+ \(|node_modules|SyntaxError|oops/);
    expect(warn.mock.calls.some(([m]) => String(m).endsWith('Request body refused: 400 entity.parse.failed'))).toBe(
      true
    );
    expect(warn.mock.calls.some(([m]) => String(m).includes('oops'))).toBe(false);
    warn.mockRestore();
  });

  it('answers a body that grows past 1 MiB when unpacked with 413 as JSON', async () => {
    // A compressed body passes the Content-Length check; the parser stops at its own limit.
    const packed = gzipSync(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', pad: 'x'.repeat(2_000_000) })
    );
    expect(packed.byteLength).toBeLessThan(1024 * 1024);
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', 'magiclane-access-key': KEY },
      body: packed,
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      jsonrpc: '2.0',
      error: { code: -32600, message: 'Request too large. Maximum size: 1048576 bytes' },
      id: null,
    });
  });

  it('survives an argument nested thousands of levels deep', async () => {
    // Building the log line for such a request used to overflow the stack, in an async
    // handler nobody caught: one request ended the process.
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const deep = '['.repeat(6000) + '1' + ']'.repeat(6000);
    for (const tool of ['no_such_tool', 'validate_style']) {
      const body = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"${tool}","arguments":{"data":{"x":${deep}}}}}`;
      const res = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'magiclane-access-key': KEY,
        },
        body,
      });
      expect(res.status, tool).toBe(200);
      await res.text();
    }
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('answers a failure in the /mcp handler with a generic 500, and keeps serving', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const create = vi.spyOn(server as unknown as { createMcpServer: () => unknown }, 'createMcpServer');
    create.mockImplementationOnce(() => {
      throw new Error('cannot build the server in /srv/app');
    });
    const res = await post({ jsonrpc: '2.0', id: 9, method: 'tools/list' }, { 'magiclane-access-key': KEY });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      jsonrpc: '2.0',
      error: { code: -32603, message: 'An internal server error occurred.' },
      id: null,
    });
    expect(text).not.toContain('/srv/app');
    expect(error.mock.calls.some(([m]) => String(m).includes('Unhandled error: cannot build the server'))).toBe(true);
    create.mockRestore();
    error.mockRestore();
    expect((await post({ jsonrpc: '2.0', id: 10, method: 'tools/list' }, { 'magiclane-access-key': KEY })).status).toBe(
      200
    );
  });

  it('answers a route that throws with a generic 500 as JSON, and logs the detail', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const samples = metrics.toolExecutionTime;
    const failing = (thrown: unknown): typeof samples =>
      ({
        [Symbol.iterator]: () => {
          throw thrown;
        },
      }) as unknown as typeof samples;
    try {
      metrics.toolExecutionTime = failing(new Error('boom in /srv/app/secret.js'));
      const res = await fetch(`${base}/metrics`, { headers: { 'magiclane-access-key': KEY } });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'An internal server error occurred.' },
        id: null,
      });
      expect(text).not.toMatch(/boom|secret\.js|\bat \S+ \(/);
      expect(
        error.mock.calls.some(([m]) => /Unhandled error: boom in \/srv\/app\/secret\.js\nError: boom/.test(String(m)))
      ).toBe(true);

      // A thrown non-Error is logged as text, without a stack.
      metrics.toolExecutionTime = failing('plain failure');
      const res2 = await fetch(`${base}/metrics`, { headers: { 'magiclane-access-key': KEY } });
      expect(res2.status).toBe(500);
      expect(error.mock.calls.some(([m]) => String(m).endsWith('Unhandled error: plain failure'))).toBe(true);

      // An error with a 4xx status that is not the body parser's, as the web framework raises for
      // a request it cannot take: a plain 400, and a warning with the error's kind, not its message.
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      metrics.toolExecutionTime = failing(
        Object.assign(new URIError("Failed to decode param '/%zz-secret'"), { status: 400 })
      );
      const res3 = await fetch(`${base}/metrics`, { headers: { 'magiclane-access-key': KEY } });
      expect(res3.status).toBe(400);
      expect(await res3.json()).toEqual({
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Bad request.' },
        id: null,
      });
      const lines = warn.mock.calls.map(([m]) => String(m));
      warn.mockRestore();
      expect(lines.filter((l) => l.endsWith('Request refused as malformed: URIError'))).toHaveLength(1);
      expect(lines.join('\n')).not.toMatch(/zz-secret|body refused/);
    } finally {
      metrics.toolExecutionTime = samples;
      error.mockRestore();
    }
  });

  it('does not name the web framework in its answers', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.headers.get('x-powered-by')).toBeNull();
  });

  it('accepts the key in Authorization without the Bearer scheme', async () => {
    const res = await post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { authorization: KEY });
    expect(res.status).toBe(200);
  });

  it('refuses every key when the server has no key configured', async () => {
    const saved = config.MAGICLANE_SECRET_KEY;
    (config as { MAGICLANE_SECRET_KEY: string }).MAGICLANE_SECRET_KEY = '';
    try {
      const res = await post({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { 'magiclane-access-key': KEY });
      expect(res.status).toBe(401);
    } finally {
      (config as { MAGICLANE_SECRET_KEY: string }).MAGICLANE_SECRET_KEY = saved;
    }
  });

  it('rejects a non-JSON content type with 400', async () => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'magiclane-access-key': KEY },
      body: 'hello',
    });
    expect(res.status).toBe(400);
  });

  it('answers 405 for other methods on /mcp and 404 elsewhere', async () => {
    const get = await fetch(`${base}/mcp`, { headers: { 'magiclane-access-key': KEY } });
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    const nowhere = await fetch(`${base}/nowhere`, { headers: { 'magiclane-access-key': KEY } });
    expect(nowhere.status).toBe(404);
  });

  it('refuses browser origins while CORS is a wildcard', async () => {
    const res = await post(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { origin: 'https://evil.example', 'magiclane-access-key': KEY }
    );
    expect(res.status).toBe(403);
  });

  it('logs a refused origin cut short: the line is always printed, for a caller without the key too', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const long = `https://${'a'.repeat(8000)}.example`;
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { origin: long } });
    expect(res.status).toBe(403);
    const lines = warn.mock.calls.map(([m]) => String(m));
    warn.mockRestore();
    // With the request's id, like every other refusal, so the line can be matched to a report.
    expect(lines).toHaveLength(1);
    const [, id, rest] = /^\[([0-9a-f-]{36})\] (.*)$/.exec(lines[0]!) ?? [];
    expect(id).toBeDefined();
    expect(rest).toBe(`Rejected request from origin "${long.slice(0, 60)}...": no browser origin is allowed`);

    // Each request has an id of its own.
    const again = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await fetch(`${base}/mcp`, { method: 'POST', headers: { origin: 'https://other.example' } });
    const second = /^\[([0-9a-f-]{36})\] /.exec(String(again.mock.calls[0]?.[0]))?.[1];
    again.mockRestore();
    expect(second).toBeDefined();
    expect(second).not.toBe(id);
  });

  it('warns at start when it listens beyond this computer, and only then', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      for (const host of ['127.0.0.1', 'localhost', '::1']) new DevKitHTTPServer(0, host);
      // No origin named is the closed setting, not one to warn about.
      expect(warn).not.toHaveBeenCalled();
      process.env.MCP_AUTH_TOKEN = TOKEN;
      new DevKitHTTPServer(0, '0.0.0.0');
      expect(warn.mock.calls.map(([m]) => String(m))).toEqual([
        'Listening on "0.0.0.0", which other machines can reach. Every request carries MCP_AUTH_TOKEN, so put the ' +
          'server behind TLS.',
      ]);
    } finally {
      delete process.env.MCP_AUTH_TOKEN;
      warn.mockRestore();
    }
  });

  it('does not start beyond this computer without MCP_AUTH_TOKEN', () => {
    delete process.env.MCP_AUTH_TOKEN;
    for (const host of ['0.0.0.0', '::', '192.168.1.20']) {
      expect(() => new DevKitHTTPServer(0, host), host).toThrow(
        `The server would listen on "${host}", which other machines can reach, so MCP_AUTH_TOKEN must be set`
      );
    }
  });

  it('with MCP_AUTH_TOKEN, admits the token and no longer the secret key', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    process.env.MCP_AUTH_TOKEN = TOKEN;
    let tokened: InstanceType<typeof DevKitHTTPServer>;
    try {
      tokened = new DevKitHTTPServer(0, '127.0.0.1');
    } finally {
      delete process.env.MCP_AUTH_TOKEN;
    }
    expect(info.mock.calls.map(([m]) => String(m))).toContain(
      'Clients sign in with MCP_AUTH_TOKEN; the secret key stays on this server'
    );
    info.mockRestore();
    const srv = tokened.getApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => srv.once('listening', () => resolve()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const list = (headers: Record<string, string>) =>
      fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    try {
      expect((await list({ 'magiclane-access-key': TOKEN })).status).toBe(200);
      expect((await list({ authorization: `Bearer ${TOKEN}` })).status).toBe(200);
      expect((await fetch(`${url}/metrics`, { headers: { 'magiclane-access-key': TOKEN } })).status).toBe(200);
      // The secret key is no longer a client's key: clients need not, and cannot, hold it.
      expect((await list({ 'magiclane-access-key': KEY })).status).toBe(401);
      expect((await fetch(`${url}/metrics`, { headers: { 'magiclane-access-key': KEY } })).status).toBe(401);
      // A token cut short, or one character longer, is refused like any other.
      expect((await list({ 'magiclane-access-key': TOKEN.slice(0, -1) })).status).toBe(401);
      expect((await list({ 'magiclane-access-key': `${TOKEN}x` })).status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('logs that clients sign in with the secret key when no token is set', () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    new DevKitHTTPServer(0, '127.0.0.1');
    const lines = info.mock.calls.map(([m]) => String(m));
    info.mockRestore();
    expect(lines).toContain(
      'Clients sign in with the secret key (MCP_AUTH_TOKEN is not set), so only requests made on this computer are ' +
        'answered: one sent through a proxy, or to another host name, is refused'
    );
  });

  /** A request with headers fetch would not send as given (`Host`), through node:http. */
  const rawRequest = (
    url: string,
    method: string,
    headers: Record<string, string>,
    body?: string
  ): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const req = httpRequest(url, { method, headers }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      req.end(body);
    });

  it('without MCP_AUTH_TOKEN, refuses a request through a proxy or to another host name, before the key', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'magiclane-access-key': KEY,
    };
    try {
      // What a proxy on this machine passes on: a public host name, the client's address.
      for (const extra of <Record<string, string>[]>[
        { host: 'mcp.example.com' },
        { 'x-forwarded-for': '203.0.113.7' },
        { forwarded: 'for=203.0.113.7' },
        { 'x-forwarded-host': 'mcp.example.com' },
        { 'x-real-ip': '203.0.113.7' },
      ]) {
        const res = await rawRequest(`${base}/mcp`, 'POST', { ...headers, ...extra }, body);
        expect(res.status, JSON.stringify(extra)).toBe(403);
        expect(JSON.parse(res.text)).toEqual({
          jsonrpc: '2.0',
          error: {
            code: -32600,
            message:
              'Forbidden: this server has no MCP_AUTH_TOKEN, so it answers only requests made on this computer, to ' +
              '127.0.0.1, localhost or ::1 and not through a proxy. To serve other clients, set MCP_AUTH_TOKEN on ' +
              'the server and have them present it.',
          },
          id: null,
        });
      }
      // /health too: a page that rebinds its own name to 127.0.0.1 cannot read it.
      expect((await rawRequest(`${base}/health`, 'GET', { host: 'rebind.example:3000' })).status).toBe(403);
      // The same request, made on this computer, is served.
      const ok = await rawRequest(`${base}/mcp`, 'POST', { ...headers, host: 'localhost' }, body);
      expect(ok.status).toBe(200);
      const lines = warn.mock.calls.map(([m]) => String(m).replace(/^\[[^\]]+\] /, ''));
      expect(lines).toContain('Refused: it was sent to "mcp.example.com", not to this computer');
      expect(lines).toContain('Refused: it came through a proxy (x-forwarded-for header)');
    } finally {
      warn.mockRestore();
    }
  });

  it('with MCP_AUTH_TOKEN, serves requests through a proxy', async () => {
    process.env.MCP_AUTH_TOKEN = TOKEN;
    let tokened: InstanceType<typeof DevKitHTTPServer>;
    try {
      tokened = new DevKitHTTPServer(0, '127.0.0.1');
    } finally {
      delete process.env.MCP_AUTH_TOKEN;
    }
    const srv = tokened.getApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => srv.once('listening', () => resolve()));
    try {
      const res = await rawRequest(
        `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`,
        'POST',
        {
          host: 'mcp.example.com',
          'x-forwarded-for': '203.0.113.7',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'magiclane-access-key': TOKEN,
        },
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      );
      expect(res.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('takes a request as made on this computer only for a loopback host name and no forwarding header', () => {
    const problem = (headers: Record<string, string | undefined>) => remoteRequestProblem({ headers });
    for (const host of ['127.0.0.1:3000', '127.0.0.1', 'localhost', 'LocalHost:8080', '[::1]:3000', '[::1]', '::1']) {
      expect(problem({ host }), host).toBeUndefined();
    }
    for (const host of ['mcp.example.com', '127.0.0.1.nip.io:3000', 'localhost.example', '[::2]:3000', 'a:b:c', '']) {
      expect(problem({ host }), host).toMatch(/^it was sent to ".*", not to this computer$/);
    }
    expect(problem({})).toBe('it names no host');
    expect(problem({ host: 'localhost', 'x-real-ip': '10.0.0.1' })).toBe('it came through a proxy (x-real-ip header)');
    // A long host name is cut short in the log line.
    expect(problem({ host: 'h'.repeat(500) })).toBe(`it was sent to "${'h'.repeat(60)}...", not to this computer`);
  });

  it('counts the JSON values of a body without parsing it', () => {
    const count = (text: string, max = 100) => countJsonValues(Buffer.from(text), max);
    expect(count('7')).toBe(1);
    expect(count('{"a":1}')).toBe(2);
    expect(count('[1,2,3]')).toBe(4);
    // Commas, brackets and escaped quotes inside a string are not values.
    expect(count('["a,b\\",[{c","d"]')).toBe(3);
    // An escaped backslash ends no string; empty objects count a little over (4 values here).
    expect(count('{"k\\\\":[{},{}]}')).toBe(6);
    // Counting stops just past the limit.
    expect(count('[' + '0,'.repeat(1000) + '0]', 10)).toBe(11);
  });

  it('refuses a body of more than 1,000,000 JSON values before parsing it', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    process.env.MCP_MAX_BODY_BYTES = String(8 * 1024 * 1024);
    const roomy = new DevKitHTTPServer(0, '127.0.0.1');
    process.env.MCP_MAX_BODY_BYTES = String(1024 * 1024);
    const srv = roomy.getApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => srv.once('listening', () => resolve()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`;
    // A call that may be large, as it carries a style: only its number of values is at issue.
    const call = (zeros: number): string =>
      `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"validate_style","arguments":{"data":{"pad":[${'0,'.repeat(zeros)}0]}}}}`;
    const fixed = countJsonValues(Buffer.from(call(0)), Infinity);
    /** The call with exactly this many JSON values, as the server counts them. */
    const withValues = (values: number): string => call(values - fixed);
    expect(countJsonValues(Buffer.from(withValues(1_000_000)), Infinity)).toBe(1_000_000);
    const send = (values: number): Promise<Response> =>
      fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-encoding': 'gzip',
          'magiclane-access-key': KEY,
        },
        // Packed, as an attacker would send it: a few kilobytes on the wire.
        body: gzipSync(withValues(values)),
      });
    try {
      const refused = await send(1_000_001);
      expect(refused.status).toBe(413);
      expect(await refused.json()).toEqual({
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Request too large: it holds more than 1000000 JSON values.' },
        id: null,
      });
      expect(
        warn.mock.calls.some(([m]) => String(m).endsWith('Request body refused: 413 entity.too.many.values'))
      ).toBe(true);
      // At the limit the body is parsed and the request served.
      const served = await send(1_000_000);
      expect(served.status).toBe(200);
      await served.text();
    } finally {
      warn.mockRestore();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('refuses a body in any charset but UTF-8, which would be parsed without its values being counted', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const send = (charset: string | undefined, body: Uint8Array | string): Promise<Response> =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': `application/json${charset === undefined ? '' : `; charset=${charset}`}`,
          accept: 'application/json, text/event-stream',
          'content-encoding': 'gzip',
          'magiclane-access-key': KEY,
        },
        body: gzipSync(body),
      });
    // Two million values in a few kilobytes on the wire: in UTF-16 every character is two
    // bytes, and a count that reads bytes as UTF-8 sees none of its brackets and commas.
    const many = `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":[${'{},'.repeat(1000)}{}]}}`;
    try {
      for (const charset of ['utf-16le', 'UTF-16LE', 'utf-16', 'utf-7', 'utf-32']) {
        const res = await send(charset, Buffer.from(many, 'utf16le'));
        expect(res.status, charset).toBe(415);
        expect(await res.json(), charset).toEqual({
          jsonrpc: '2.0',
          error: { code: -32600, message: 'Unsupported charset: send the JSON body as UTF-8.' },
          id: null,
        });
      }
      const lines = warn.mock.calls.map(([m]) => String(m));
      // Most are stopped by this server's own check; one the parser does not know at all is stopped by the parser.
      expect(
        lines.filter((l) => l.endsWith('Request body refused: 415 charset.not.utf8')).length
      ).toBeGreaterThanOrEqual(3);
      expect(lines.every((l) => /Request body refused: 415 charset\.(not\.utf8|unsupported)$/.test(l))).toBe(true);

      // UTF-8, named or not, in any case, is served.
      const small = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';
      for (const charset of [undefined, 'utf-8', 'UTF-8']) {
        const ok = await send(charset, small);
        expect(ok.status, String(charset)).toBe(200);
        await ok.text();
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the full body limit for a style document, and holds every other body to 1 MiB', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    process.env.MCP_MAX_BODY_BYTES = String(8 * 1024 * 1024);
    const roomy = new DevKitHTTPServer(0, '127.0.0.1');
    process.env.MCP_MAX_BODY_BYTES = String(1024 * 1024);
    const srv = roomy.getApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => srv.once('listening', () => resolve()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`;
    const send = (message: unknown): Promise<Response> =>
      fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'magiclane-access-key': KEY,
        },
        body: JSON.stringify(message),
      });
    const big = 'A'.repeat(2 * 1024 * 1024);
    const refusal = {
      jsonrpc: '2.0',
      error: {
        code: -32600,
        message:
          'Request too large: a body may be over 1048576 bytes only by a style document it carries, as the data of ' +
          'create_style, update_style or validate_style (up to 8388608 bytes in all).',
      },
      id: null,
    };
    try {
      // 2 MiB that name no style tool: refused before the body is parsed.
      const plain = await send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: big } });
      expect(plain.status).toBe(413);
      expect(await plain.json()).toEqual(refusal);
      expect(
        warn.mock.calls.some(([m]) => String(m).endsWith('Request body refused: 413 entity.too.large.without.style'))
      ).toBe(true);

      // 2 MiB that name a style tool but carry no style: parsed, then refused all the same.
      for (const message of [
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_style', arguments: { id: 'validate_style', pad: big } },
        },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'validate_style', arguments: { id: big } } },
      ]) {
        const named = await send(message);
        expect(named.status).toBe(413);
        expect(await named.json()).toEqual(refusal);
      }

      // An empty style does not open the allowance to what else the body holds: in the same
      // message, or in another message of a batch.
      warn.mockClear();
      const emptyStyle = {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'validate_style', arguments: { data: {} } },
      };
      for (const message of [
        { ...emptyStyle, params: { name: 'validate_style', arguments: { data: {}, pad: big } } },
        [emptyStyle, { jsonrpc: '2.0', id: 8, method: 'tools/list', params: { pad: big } }],
      ]) {
        const padded = await send(message);
        expect(padded.status).toBe(413);
        expect(await padded.json()).toEqual(refusal);
      }
      // A refusal after parsing writes its line too.
      expect(
        warn.mock.calls.filter(([m]) => String(m).endsWith('Request body refused: 413 entity.too.large.without.style'))
      ).toHaveLength(2);

      // 2 MiB with a style in them are served: a style that holds its own font is that large.
      const data = { ...VALID_DOCUMENT, fonts_section: { regular: `data:font/ttf;base64,${big}` } };
      const style = {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'validate_style', arguments: { data } },
      };
      const served = await send(style);
      expect(served.status).toBe(200);
      await served.text();
      // Also as one message of a batch.
      const batch = await send([
        { jsonrpc: '2.0', id: 5, method: 'tools/list' },
        { ...style, id: 6 },
      ]);
      expect(batch.status).toBe(200);
      await batch.text();
    } finally {
      warn.mockRestore();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('measures a request body without the style documents it carries', () => {
    const call = (name: string, args: unknown): unknown => ({
      method: 'tools/call',
      params: { name, arguments: args },
    });
    const size = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));
    const style = { layers_section: ['x'.repeat(5000)] };
    for (const name of ['create_style', 'update_style', 'validate_style']) {
      // The style is left out; the name beside it is counted.
      expect(bytesBesideStyles(call(name, { name: 'Night', data: style })), name).toBe(
        size([call(name, { name: 'Night', data: null })])
      );
    }
    // Each message of a batch, and only the styles in it.
    const list = { method: 'tools/list', params: { pad: 'p'.repeat(300) } };
    expect(bytesBesideStyles([list, call('update_style', { data: style })])).toBe(
      size([list, call('update_style', { data: null })])
    );
    // Another tool, another method, or data that is no document: counted whole.
    for (const whole of [
      call('get_style', { data: style }),
      { method: 'resources/read', params: { name: 'update_style', arguments: { data: style } } },
      call('update_style', { data: 'x'.repeat(5000) }),
      call('update_style', { data: null }),
      call('update_style', null),
      call('update_style', undefined),
      { method: 'tools/call' },
      { method: 'tools/call', params: { name: 7 } },
      'text',
      5,
      [],
    ]) {
      expect(bytesBesideStyles(whole), JSON.stringify(whole)).toBe(size(Array.isArray(whole) ? whole : [whole]));
    }
    // What is no JSON value counts as the null it is sent as.
    for (const body of [null, undefined, [null]]) expect(bytesBesideStyles(body), String(body)).toBe(size([null]));
    // What is nested too deep to be written out again counts as too large: it used to overflow
    // the stack. The parser takes such a body. Node 22 and 24 cannot write out 200,000 levels;
    // a Node that can (26) measures them like anything else, at 2 bytes a level.
    let deep: unknown = 1;
    for (let i = 0; i < 200_000; i++) deep = [deep];
    for (const whole of [call('update_style', { data: style, x: deep }), [call('get_style', { x: deep })]]) {
      const measured = bytesBesideStyles(whole);
      if (writesOut(deep)) {
        expect(measured).toBeGreaterThan(400_000);
        expect(measured).toBeLessThan(401_000);
      } else {
        expect(measured).toBe(Number.POSITIVE_INFINITY);
      }
    }
  });

  it('holds every body to 1 MiB on a server that offers no tool that takes a style', async () => {
    const toolsets = config.MAGICLANE_TOOLSETS;
    process.env.MCP_MAX_BODY_BYTES = String(8 * 1024 * 1024);
    (config as { MAGICLANE_TOOLSETS: string[] }).MAGICLANE_TOOLSETS = ['projects'];
    const plainOnly = new DevKitHTTPServer(0, '127.0.0.1');
    (config as { MAGICLANE_TOOLSETS: string[] }).MAGICLANE_TOOLSETS = [...toolsets];
    process.env.MCP_MAX_BODY_BYTES = String(1024 * 1024);
    const srv = plainOnly.getApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => srv.once('listening', () => resolve()));
    try {
      // A style of 2 MiB, which a server with the style tools takes: here no tool could use it.
      const data = { ...VALID_DOCUMENT, fonts_section: { regular: 'A'.repeat(2 * 1024 * 1024) } };
      const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'magiclane-access-key': KEY,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'validate_style', arguments: { data } },
        }),
      });
      expect(res.status).toBe(413);
      expect(((await res.json()) as any).error.message).toBe('Request too large. Maximum size: 1048576 bytes');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('names a body packed in a way it cannot unpack as that, not as a charset', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const res = await post(
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { 'magiclane-access-key': KEY, 'content-encoding': 'compress' }
      );
      expect(res.status).toBe(415);
      expect(await res.json()).toEqual({
        jsonrpc: '2.0',
        error: {
          code: -32600,
          message: 'Unsupported Content-Encoding: send the JSON body as it is, or packed with gzip, deflate or br.',
        },
        id: null,
      });
      expect(warn.mock.calls.some(([m]) => String(m).endsWith('Request body refused: 415 encoding.unsupported'))).toBe(
        true
      );

      // zstd is refused on every Node, though a newer one could unpack it: one server must not
      // serve what another of the same version of this package refuses.
      const zstd = await post(
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { 'magiclane-access-key': KEY, 'content-encoding': 'ZSTD' }
      );
      expect(zstd.status).toBe(415);
      expect(((await zstd.json()) as any).error.message).toBe(
        'Unsupported Content-Encoding: send the JSON body as it is, or packed with gzip, deflate or br.'
      );
      // A body that says it is not packed is served.
      const plain = await post(
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { 'magiclane-access-key': KEY, 'content-encoding': 'identity' }
      );
      expect(plain.status).toBe(200);
      await plain.text();

      // A body packed with brotli is unpacked and served, and held to the limit by its unpacked size:
      // a few kilobytes on the wire that unpack to 3 MB are refused by this server's 1 MiB.
      const packed = (text: string): Promise<Response> =>
        fetch(`${base}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'content-encoding': 'br',
            'magiclane-access-key': KEY,
          },
          body: brotliCompressSync(text),
        });
      const served = await packed('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
      expect(served.status).toBe(200);
      await served.text();
      const many = await packed(
        `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":[${'{},'.repeat(1_000_000)}{}]}}`
      );
      expect(many.status).toBe(413);
      expect(((await many.json()) as any).error.message).toBe('Request too large. Maximum size: 1048576 bytes');
    } finally {
      warn.mockRestore();
    }
  });

  it('answers a Host header that names no host as JSON-RPC, where the transport would send an empty 400', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const { port } = server.getHTTPServer()!.address() as AddressInfo;
    try {
      const ask = (body: string): Promise<string> =>
        new Promise<string>((resolve) => {
          const socket = connect(port, '127.0.0.1', () =>
            socket.write(
              [
                'POST /mcp HTTP/1.1',
                // Passes as a loopback name, and is no host the transport can make an address of.
                'Host: localhost:',
                'Content-Type: application/json',
                'Accept: application/json, text/event-stream',
                `magiclane-access-key: ${KEY}`,
                `Content-Length: ${Buffer.byteLength(body)}`,
                'Connection: close',
                '',
                body,
              ].join('\r\n')
            )
          );
          let text = '';
          socket.on('data', (data) => (text += data.toString('utf-8')));
          socket.on('close', () => resolve(text));
        });
      const answer = await ask(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }));
      expect(answer).toMatch(/^HTTP\/1\.1 400 /);
      const json = JSON.parse(answer.slice(answer.indexOf('{')));
      expect(json).toEqual({
        jsonrpc: '2.0',
        error: {
          code: -32600,
          message:
            'Invalid Request: the Host header names no host. Send the host name or address, with or without a port.',
        },
        id: 9,
      });
      expect(
        warn.mock.calls.some(([m]) => String(m).endsWith('Request refused: the Host header "localhost:" names no host'))
      ).toBe(true);
      // A message without an id, a notification, is answered with none.
      const unnamed = await ask(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
      expect(JSON.parse(unnamed.slice(unnamed.indexOf('{'))).id).toBeNull();
      // The log does not call such a request handled.
      expect(info.mock.calls.some(([m]) => String(m).includes('Request handled successfully'))).toBe(false);
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }

    for (const host of ['127.0.0.1:3000', 'localhost', '[::1]:3000', '[::1]', 'LOCALHOST:8080', 'mcp.example.com']) {
      expect(usableHost(host), host).toBe(true);
    }
    for (const host of [undefined, '', 'localhost:', 'a b', 'host:port', 'http://x', 'a%2Eb']) {
      expect(usableHost(host), String(host)).toBe(false);
    }
  });

  it('answers a CORS preflight that allows the headers MCP clients send', async () => {
    const res = await fetch(`${base}/mcp`, {
      method: 'OPTIONS',
      headers: { 'access-control-request-headers': 'mcp-protocol-version, magiclane-access-key' },
    });
    expect(res.status).toBe(204);
    const allowed = res.headers.get('access-control-allow-headers')!.split(', ');
    // The SDK's client sends mcp-protocol-version on every request after initialize.
    for (const header of ['magiclane-access-key', 'mcp-protocol-version', 'mcp-session-id', 'last-event-id']) {
      expect(allowed, header).toContain(header);
    }
  });

  it('serves health to anyone and metrics only with the key', async () => {
    const health = (await (await fetch(`${base}/health`)).json()) as any;
    expect(health.status).toBe('healthy');
    recordToolExecution('list_templates', 12);
    expect((await fetch(`${base}/metrics`)).status).toBe(401);
    const m = await (await fetch(`${base}/metrics`, { headers: { 'magiclane-access-key': KEY } })).text();
    expect(m).toContain('mcp_request_duration_milliseconds');
    expect(m).toContain('tool="list_templates"');
  });

  it('labels the metrics with its own tool names only', async () => {
    metrics.toolExecutionTime.delete('unknown');
    const call = (name: unknown): unknown => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } });
    // A name that would add a line of its own to the metrics page, and two plain unknown ones.
    const forged = 'x",quantile="0.5"} 1\nforged_metric{a="b';
    const names = [forged, 'no_such_tool', 'another_missing_tool'];
    for (const name of names) {
      await (await post(call(name), { 'magiclane-access-key': KEY })).text();
    }
    await vi.waitFor(() => expect(metrics.toolExecutionTime.get('unknown')?.count).toBe(3));
    // Three different names, one entry: the map cannot grow with what callers send.
    for (const name of names) expect(metrics.toolExecutionTime.has(name)).toBe(false);
    const page = await (await fetch(`${base}/metrics`, { headers: { 'magiclane-access-key': KEY } })).text();
    expect(page).toContain('mcp_tool_duration_milliseconds_count{tool="unknown"} 3');
    expect(page).not.toMatch(/forged_metric|no_such_tool/);
  });

  it('serves /metrics as Prometheus text that a scrape accepts, with several tools', async () => {
    recordToolExecution('list_styles', 20);
    recordToolExecution('get_style', 30);
    recordToolExecution('get_style', 50);
    const res = await fetch(`${base}/metrics`, { headers: { 'magiclane-access-key': KEY } });
    const type = res.headers.get('content-type') ?? '';
    expect(type).toMatch(/^text\/plain;/);
    expect(type).toContain('version=0.0.4');
    const page = await res.text();
    expect(page.endsWith('\n')).toBe(true);

    // The rules a Prometheus scrape enforces: one HELP and one TYPE per family, the TYPE before
    // its samples, a known type, and every sample named after a declared family (a summary
    // also has _sum and _count).
    const types = new Map<string, string>();
    const helps = new Set<string>();
    for (const line of page.trimEnd().split('\n')) {
      const comment = /^# (HELP|TYPE) (\S+) (.+)$/.exec(line);
      if (comment) {
        const [, kind, name, rest] = comment;
        if (kind === 'HELP') {
          expect(helps.has(name), `second HELP for ${name}`).toBe(false);
          helps.add(name);
        } else {
          expect(types.has(name), `second TYPE for ${name}`).toBe(false);
          expect(['counter', 'gauge', 'summary', 'histogram', 'untyped']).toContain(rest);
          types.set(name, rest);
        }
        continue;
      }
      const sample = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{[^}]*\})? (-?[0-9.e+]+)$/.exec(line);
      expect(sample, `not a sample line: ${line}`).not.toBeNull();
      const name = sample![1];
      const family = types.has(name) ? name : name.replace(/_(sum|count)$/, '');
      expect(types.get(family), `sample before its TYPE: ${line}`).toBeDefined();
      if (family !== name) expect(types.get(family)).toBe('summary');
    }
    expect(types.get('mcp_tool_duration_milliseconds')).toBe('summary');
    expect(types.get('mcp_request_duration_milliseconds')).toBe('summary');
    expect(types.get('nodejs_uptime_seconds')).toBe('gauge');
    expect(page).toContain('mcp_tool_duration_milliseconds{tool="get_style",quantile="0.5"} ');
    expect(page).toContain('mcp_tool_duration_milliseconds_sum{tool="get_style"} ');
    expect(page).toMatch(/^mcp_request_duration_milliseconds_count \d+$/m);
  });

  it('describes a request for the log without its body', () => {
    expect(describeRpc(undefined)).toBe('(no JSON-RPC message)');
    expect(describeRpc('text')).toBe('(no JSON-RPC message)');
    expect(describeRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toBe('"tools/list"');
    expect(describeRpc({ jsonrpc: '2.0', result: {} })).toBe('(undefined)');
    expect(describeRpc({ method: 7 })).toBe('(number)');
    expect(describeRpc({ method: 'tools/call' })).toBe('"tools/call"');
    expect(describeRpc({ method: 'tools/call', params: null })).toBe('"tools/call"');
    expect(describeRpc({ method: 'tools/call', params: { name: 'get_style' } })).toBe(
      'tools/call "get_style" (no arguments)'
    );
    // A whole style is summarized, a secret argument is masked, a long name is cut.
    const data = { sources_list: {}, map_schemes_section: {}, icons_section: { icons: 'x'.repeat(100_000) } };
    expect(
      describeRpc([
        { method: 'tools/call', params: { name: 'update_style', arguments: { id: 'abc', data } } },
        { method: 'tools/call', params: { name: 'update_project', arguments: { offlineMapsKey: 'OFFLINE-SECRET' } } },
        { method: 'm'.repeat(100) },
        { method: 'tools/call', params: { name: { not: 'a name' }, arguments: {} } },
      ])
    ).toBe(
      'tools/call "update_style" id="abc" data={3 keys}; ' +
        'tools/call "update_project" offlineMapsKey="***"; ' +
        `"${'m'.repeat(60)}..."; ` +
        'tools/call (object) (no arguments)'
    );
  });

  it('never writes a request body or a secret argument to the log', async () => {
    const lines: string[] = [];
    const spies = (['info', 'debug', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation((m: string) => void lines.push(m))
    );
    const res = await post(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'update_project',
          arguments: { projectId: 'not-a-uuid', offlineMapsKey: 'OFFLINE-SECRET-1234' },
        },
      },
      { 'magiclane-access-key': KEY }
    );
    await res.text();
    spies.forEach((spy) => spy.mockRestore());
    expect(lines.some((l) => l.includes('/mcp POST tools/call "update_project"'))).toBe(true);
    expect(lines.some((l) => l.includes('offlineMapsKey="***"'))).toBe(true);
    expect(lines.join('\n')).not.toContain('OFFLINE-SECRET-1234');
    expect(lines.join('\n')).not.toContain('jsonrpc');
  });

  it('reads origins and rate limits from the given environment, not the developer .env', () => {
    expect(resolveHttpSettings({})).toEqual({
      allowedOrigins: [],
      rateLimitMax: 1000,
      rateLimitWindow: 900000,
      maxBodyBytes: 40 * 1024 * 1024,
      trustedProxies: 0,
    });
    // The proxies in front of the server are a small number, never "all".
    expect(resolveHttpSettings({ MCP_TRUST_PROXY: '2' }).trustedProxies).toBe(2);
    expect(resolveHttpSettings({ MCP_TRUST_PROXY: ' ' }).trustedProxies).toBe(0);
    // 0 is how one writes "none".
    expect(resolveHttpSettings({ MCP_TRUST_PROXY: '0' }).trustedProxies).toBe(0);
    for (const value of ['true', '1.5', '-1', '00']) {
      expect(() => resolveHttpSettings({ MCP_TRUST_PROXY: value }), value).toThrow(
        `MCP_TRUST_PROXY must be a positive whole number of proxies, not "${value}"`
      );
    }
    expect(() => resolveHttpSettings({ MCP_TRUST_PROXY: '9' })).toThrow('MCP_TRUST_PROXY can be at most 8 proxies');
    expect(
      resolveHttpSettings({
        ALLOWED_ORIGINS: ' https://studio.example , https://other.example',
        RATE_LIMIT_MAX: '50',
        RATE_LIMIT_WINDOW: '60000',
        MCP_MAX_BODY_BYTES: '2097152',
      })
    ).toEqual({
      allowedOrigins: ['https://studio.example', 'https://other.example'],
      rateLimitMax: 50,
      rateLimitWindow: 60000,
      maxBodyBytes: 2097152,
      trustedProxies: 0,
    });
    expect(resolveHttpSettings({ ALLOWED_ORIGINS: ' , ' }).allowedOrigins).toEqual([]);
    // Each origin once, in the form browsers send.
    expect(
      resolveHttpSettings({ ALLOWED_ORIGINS: 'https://a.example/,https://A.example,https://b.example//' })
        .allowedOrigins
    ).toEqual(['https://a.example', 'https://b.example']);
  });

  it('takes the body limit from MCP_MAX_BODY_BYTES and refuses to start on a value it cannot read', () => {
    // Unset or empty: what the portal accepts for a style.
    expect(resolveHttpSettings({ MCP_MAX_BODY_BYTES: ' ' }).maxBodyBytes).toBe(41_943_040);
    for (const bad of ['40mb', '0', '-1', '1.5', 'Infinity']) {
      expect(() => resolveHttpSettings({ MCP_MAX_BODY_BYTES: bad }), bad).toThrow(
        `MCP_MAX_BODY_BYTES must be a positive whole number of bytes, not "${bad}"`
      );
    }
    process.env.MCP_MAX_BODY_BYTES = 'lots';
    try {
      expect(() => new DevKitHTTPServer(0, '127.0.0.1')).toThrow(/MCP_MAX_BODY_BYTES/);
    } finally {
      process.env.MCP_MAX_BODY_BYTES = String(1024 * 1024);
    }
  });

  it('refuses to start on a rate limit it cannot read, which would otherwise be no limit', () => {
    // Unset or blank: the defaults.
    expect(resolveHttpSettings({ RATE_LIMIT_MAX: ' ', RATE_LIMIT_WINDOW: '' })).toMatchObject({
      rateLimitMax: 1000,
      rateLimitWindow: 900000,
    });
    for (const bad of ['abc', '0', '-5', '2.5', '50 per minute', 'NaN']) {
      expect(() => resolveHttpSettings({ RATE_LIMIT_MAX: bad }), bad).toThrow(
        `RATE_LIMIT_MAX must be a positive whole number of requests, not "${bad}"`
      );
      expect(() => resolveHttpSettings({ RATE_LIMIT_WINDOW: bad }), bad).toThrow(
        `RATE_LIMIT_WINDOW must be a positive whole number of milliseconds, not "${bad}"`
      );
    }
    // A window longer than a timer takes would end as soon as it starts.
    expect(resolveHttpSettings({ RATE_LIMIT_WINDOW: '2147483647' }).rateLimitWindow).toBe(2147483647);
    expect(() => resolveHttpSettings({ RATE_LIMIT_WINDOW: '2147483648' })).toThrow(
      'RATE_LIMIT_WINDOW can be at most 2147483647 milliseconds, not "2147483648"'
    );
    const before = process.env.RATE_LIMIT_MAX;
    process.env.RATE_LIMIT_MAX = 'abc';
    try {
      expect(() => new DevKitHTTPServer(0, '127.0.0.1')).toThrow(/RATE_LIMIT_MAX/);
    } finally {
      if (before === undefined) delete process.env.RATE_LIMIT_MAX;
      else process.env.RATE_LIMIT_MAX = before;
    }
  });

  it('with the default limit, takes a style larger than 1 MiB', async () => {
    delete process.env.MCP_MAX_BODY_BYTES;
    const roomy = new DevKitHTTPServer(0, '127.0.0.1');
    process.env.MCP_MAX_BODY_BYTES = String(1024 * 1024);
    const srv = roomy.getApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => srv.once('listening', () => resolve()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`;

    // A style that carries its own font: valid, and nearly 3 MiB of JSON.
    const data = { ...VALID_DOCUMENT, fonts_section: { regular: 'data:font/ttf;base64,' + 'A'.repeat(3_000_000) } };
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'validate_style', arguments: { data } },
    });
    expect(body.length).toBeGreaterThan(2 * 1024 * 1024);
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'magiclane-access-key': KEY,
    };
    const res = await fetch(url, { method: 'POST', headers, body });
    expect(res.status).toBe(200);
    const answer = JSON.parse(
      (await res.text())
        .split('\n')
        .find((line) => line.startsWith('data: '))!
        .slice(6)
    );
    expect(answer.result.structuredContent.valid).toBe(true);

    // The server of the other tests, limited to 1 MiB, refuses the same request.
    expect((await fetch(`${base}/mcp`, { method: 'POST', headers, body })).status).toBe(413);

    // The same style with an argument beside it nested 200,000 deep: too deep to be measured, so
    // refused as a body too large beside its style. It used to overflow the stack: a 500, and a
    // stack trace in the log.
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const nested = '['.repeat(200_000) + ']'.repeat(200_000);
      // In the arguments, after the style: the body ends with the arguments, params and message closed.
      const deep = `${body.slice(0, -3)},"x":${nested}}}}`;
      expect(() => JSON.parse(deep)).not.toThrow();
      const refused = await fetch(url, { method: 'POST', headers, body: deep });
      if (writesOut(JSON.parse(nested))) {
        // A Node that can write the nesting out (26) measures it: 400 KB beside the style, which
        // is within the limit, so the body is taken. What matters is that nothing overflows.
        expect(refused.status).not.toBe(500);
      } else {
        expect(refused.status).toBe(413);
        expect(((await refused.json()) as any).error.message).toMatch(
          /^Request too large: a body may be over 1048576 /
        );
        expect(error).not.toHaveBeenCalled();
      }
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  });

  it('reads the listen address from the environment', () => {
    expect(resolveListenAddress({})).toEqual({ port: 3000, host: '127.0.0.1' });
    expect(resolveListenAddress({ MCP_HTTP_PORT: '4000' })).toEqual({ port: 4000, host: '127.0.0.1' });
    expect(resolveListenAddress({ MCP_PORT: '5000', MCP_HTTP_PORT: '4000', MCP_HOST: '0.0.0.0' })).toEqual({
      port: 5000,
      host: '0.0.0.0',
    });
  });

  it('reads MCP_AUTH_TOKEN and refuses one that is unfit, without quoting it', () => {
    const local = '127.0.0.1';
    expect(resolveClientToken(local, {}, KEY)).toBeUndefined();
    // A server with no secret key (offline maps only) has nothing else for clients to present.
    expect(() => resolveClientToken(local, {}, '')).toThrow(
      /MCP_AUTH_TOKEN must be set: this server has no secret key/
    );
    expect(resolveClientToken(local, { MCP_AUTH_TOKEN: TOKEN }, '')).toBe(TOKEN);
    expect(resolveClientToken(local, { MCP_AUTH_TOKEN: '  ' }, KEY)).toBeUndefined();
    expect(resolveClientToken(local, { MCP_AUTH_TOKEN: TOKEN }, KEY)).toBe(TOKEN);
    expect(resolveClientToken('0.0.0.0', { MCP_AUTH_TOKEN: TOKEN }, KEY)).toBe(TOKEN);
    expect(() => resolveClientToken('0.0.0.0', { MCP_AUTH_TOKEN: ' ' }, KEY)).toThrow(/MCP_AUTH_TOKEN must be set/);
    // Long enough, and still easy to guess: one letter, or a few, repeated.
    expect(() => resolveClientToken(local, { MCP_AUTH_TOKEN: 'a'.repeat(32) }, KEY)).toThrow(
      'MCP_AUTH_TOKEN is made of only 1 different characters; it needs at least 8, so that it cannot be guessed.'
    );
    expect(() => resolveClientToken(local, { MCP_AUTH_TOKEN: 'abcdefg'.repeat(6) }, KEY)).toThrow(
      /made of only 7 different characters/
    );
    // A random token passes whatever it is written in: hexadecimal has the fewest characters.
    const hex = '9f3c1a7e5b2d8046c9e1f7a3b5d20486';
    expect(resolveClientToken(local, { MCP_AUTH_TOKEN: hex }, KEY)).toBe(hex);
    expect(resolveClientToken(local, { MCP_AUTH_TOKEN: 'abcdefgh'.repeat(4) }, KEY)).toBe('abcdefgh'.repeat(4));

    const refused = (token: string): string => {
      try {
        resolveClientToken(local, { MCP_AUTH_TOKEN: token }, KEY);
      } catch (err) {
        const message = (err as Error).message;
        expect(message).not.toContain(token);
        return message;
      }
      throw new Error('expected a refusal');
    };
    // A token pasted over two lines.
    expect(refused(`${TOKEN.slice(0, 20)}\n${TOKEN.slice(20)}`)).toMatch(
      /^MCP_AUTH_TOKEN has a space or a line break in it \(character 21 of 44\)/
    );
    expect(refused('correct-horse-battery')).toMatch(/^MCP_AUTH_TOKEN has 21 characters; it needs at least 32/);
    expect(refused(KEY)).toMatch(/^MCP_AUTH_TOKEN is the secret key\. Set a token of its own/);
    expect(refused('short')).toContain("randomBytes(32).toString('base64url')");
  });

  it('records per-tool latency for a batched body too', async () => {
    metrics.toolExecutionTime.delete('list_templates');
    const call = (id: number): unknown => ({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'list_templates', arguments: {} },
    });
    const res = await post([call(1), call(2)], { 'magiclane-access-key': KEY });
    await res.text();
    await vi.waitFor(() => expect(metrics.toolExecutionTime.get('list_templates')?.samples.length).toBe(2));
  });

  it('refuses a batch of more than 10 messages before running or logging any of them', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    try {
      const list = (id: number): unknown => ({ jsonrpc: '2.0', id, method: 'tools/list' });
      const ten = await post(
        Array.from({ length: 10 }, (_, i) => list(i)),
        { 'magiclane-access-key': KEY }
      );
      expect(ten.status).toBe(200);
      await ten.text();

      info.mockClear();
      const eleven = await post(
        Array.from({ length: 11 }, (_, i) => list(i)),
        { 'magiclane-access-key': KEY }
      );
      expect(eleven.status).toBe(400);
      expect(await eleven.json()).toEqual({
        jsonrpc: '2.0',
        error: {
          code: -32600,
          message:
            'Invalid Request: a batch may hold at most 10 messages, and this one holds 11. Send them in separate requests.',
        },
        id: null,
      });
      expect(info.mock.calls.some(([m]) => String(m).includes('/mcp POST'))).toBe(false);
    } finally {
      info.mockRestore();
    }
  });

  it('answers an empty batch with one Invalid Request error, as JSON-RPC 2.0 says', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      // It used to get 202 and no body at all.
      const empty = await post([], { 'magiclane-access-key': KEY });
      expect(empty.status).toBe(400);
      expect(await empty.json()).toEqual({
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Invalid Request: the batch is empty. Send at least one message.' },
        id: null,
      });
      expect(info.mock.calls.some(([m]) => String(m).includes('/mcp POST'))).toBe(false);
      expect(warn.mock.calls.some(([m]) => String(m).endsWith('] Request body refused: 400 batch.empty'))).toBe(true);
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });

  describe('rate limits and refused requests', () => {
    /** A server of its own, so the counts of the other tests do not matter. */
    async function fresh(env: Record<string, string> = {}): Promise<{ url: string; close: () => Promise<void> }> {
      const before = { ...process.env };
      Object.assign(process.env, env);
      const own = new DevKitHTTPServer(0, '127.0.0.1');
      process.env = before;
      const srv = own.getApp().listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => srv.once('listening', () => resolve()));
      return {
        url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
        close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
      };
    }
    const send = (url: string, key?: string): Promise<Response> =>
      fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(key ? { 'magiclane-access-key': key } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });

    it('counts each client behind a proxy by itself when MCP_TRUST_PROXY names the proxy, and all as one without', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const through = (url: string, client: string): Promise<Response> =>
        fetch(`${url}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'magiclane-access-key': TOKEN,
            'x-forwarded-for': client,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
      const status = async (url: string, client: string): Promise<number> => {
        const res = await through(url, client);
        await res.text();
        return res.status;
      };
      const named = await fresh({ MCP_AUTH_TOKEN: TOKEN, MCP_TRUST_PROXY: '1', RATE_LIMIT_MAX: '2' });
      const unnamed = await fresh({ MCP_AUTH_TOKEN: TOKEN, RATE_LIMIT_MAX: '2' });
      try {
        // One client uses up its own budget; another still has its own.
        expect(await status(named.url, '203.0.113.1')).toBe(200);
        expect(await status(named.url, '203.0.113.1')).toBe(200);
        expect(await status(named.url, '203.0.113.1')).toBe(429);
        expect(await status(named.url, '203.0.113.2')).toBe(200);
        // An address the client writes itself, in front of the one the proxy adds, is not taken.
        expect(await status(named.url, '198.51.100.9, 203.0.113.1')).toBe(429);

        // What is written there must be an address. Anything else, a new text with every request
        // included, is counted as the connection it came on: one caller, soon over its budget.
        const texts = ['not-an-address-1', 'not-an-address-2', 'not-an-address-3', 'x'.repeat(2000)];
        const answers: number[] = [];
        for (const text of texts) answers.push(await status(named.url, text));
        expect(answers.slice(0, 2)).toEqual([200, 200]);
        expect(answers.slice(2)).toEqual([429, 429]);

        // Without the setting every client is the proxy's address: one budget for all.
        expect(await status(unnamed.url, '203.0.113.1')).toBe(200);
        expect(await status(unnamed.url, '203.0.113.2')).toBe(200);
        expect(await status(unnamed.url, '203.0.113.3')).toBe(429);
      } finally {
        await named.close();
        await unnamed.close();
        warn.mockRestore();
      }
    });

    it("answers /health only under this computer's name on a server that listens here alone, with a token too", async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      /** GET /health with a Host header of the test's choosing, which fetch does not let a caller set. */
      const health = (url: string, host: string): Promise<{ status: number; body: any }> =>
        new Promise((resolve, reject) => {
          const req = httpRequest(`${url}/health`, { headers: { host } }, (res) => {
            let text = '';
            res.on('data', (chunk) => (text += String(chunk)));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
          });
          req.on('error', reject);
          req.end();
        });
      const tokened = await fresh({ MCP_AUTH_TOKEN: TOKEN });
      const proxied = await fresh({ MCP_AUTH_TOKEN: TOKEN, MCP_TRUST_PROXY: '1' });
      try {
        for (const host of ['127.0.0.1:3000', 'localhost', '[::1]:3000']) {
          expect((await health(tokened.url, host)).status, host).toBe(200);
        }
        // A name a web page could point at this computer: the answer needs no key, so it is refused.
        const other = await health(tokened.url, 'rebind.example');
        expect(other.status).toBe(403);
        expect(other.body).toEqual({
          jsonrpc: '2.0',
          error: {
            code: -32600,
            message:
              'Forbidden: this server listens on this computer only, so /health answers requests addressed to ' +
              '127.0.0.1, localhost or ::1. Behind a reverse proxy, set MCP_TRUST_PROXY.',
          },
          id: null,
        });
        expect(
          warn.mock.calls.some(([m]) =>
            String(m).endsWith('/health was asked as "rebind.example", not as this computer')
          )
        ).toBe(true);
        // Behind a proxy that is named, the name is the one the proxy serves.
        expect((await health(proxied.url, 'maps.example')).status).toBe(200);
      } finally {
        await tokened.close();
        await proxied.close();
        warn.mockRestore();
      }
    });

    it('does not take MCP_TRUST_PROXY without MCP_AUTH_TOKEN, which a server behind a proxy needs', () => {
      const before = { ...process.env };
      process.env.MCP_TRUST_PROXY = '1';
      try {
        expect(() => new DevKitHTTPServer(0, '127.0.0.1')).toThrow(
          'MCP_TRUST_PROXY is set but MCP_AUTH_TOKEN is not: behind a reverse proxy clients sign in with the token.'
        );
      } finally {
        process.env = before;
      }
    });

    it('counts only requests with the key against the rate limit', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const server = await fresh({ RATE_LIMIT_MAX: '3' });
      try {
        // Refused requests from the same address do not use up the clients' budget.
        for (let i = 0; i < 5; i++) expect((await send(server.url)).status).toBe(401);
        for (let i = 0; i < 3; i++) {
          const ok = await send(server.url, KEY);
          expect(ok.status).toBe(200);
          await ok.text();
        }
        expect((await send(server.url, KEY)).status).toBe(429);
      } finally {
        await server.close();
        warn.mockRestore();
      }
    });

    it('answers 429 to an address after 20 refused requests a minute, but never to the right key', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const server = await fresh();
      try {
        for (let i = 0; i < 20; i++) {
          expect((await send(server.url, i % 2 ? 'mlsk_wrong' : undefined)).status, `request ${i + 1}`).toBe(401);
        }
        const limited = await send(server.url, 'mlsk_wrong');
        expect(limited.status).toBe(429);
        expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
        expect(((await limited.json()) as any).error.message).toMatch(
          /^Too many requests with a missing or wrong key\. Try again in \d+ s\.$/
        );
        // The metrics and any other route need the key too, and are limited the same way.
        expect((await fetch(`${server.url}/metrics`)).status).toBe(429);
        // The same address with the right key is served.
        const ok = await send(server.url, KEY);
        expect(ok.status).toBe(200);
        await ok.text();
      } finally {
        await server.close();
        warn.mockRestore();
      }
    });

    it('writes at most 10 warnings a minute about refused requests, of each kind', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const server = await fresh();
      try {
        for (let i = 0; i < 25; i++) await send(server.url);
        for (let i = 0; i < 15; i++) {
          await fetch(`${server.url}/mcp`, { method: 'POST', headers: { origin: `https://site-${i}.example` } });
        }
        const lines = warn.mock.calls.map(([m]) => String(m));
        expect(lines.filter((l) => /Unauthorized|Refused: too many/.test(l))).toHaveLength(10);
        expect(lines.filter((l) => l.includes('] Rejected request from origin'))).toHaveLength(10);
      } finally {
        await server.close();
        warn.mockRestore();
      }
    });

    it('checks a path with a broken %-escape like any other: origin, host and key first', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const server = await fresh();
      try {
        // No key: refused as any path is, and the refusals are counted and capped.
        for (let i = 0; i < 20; i++) expect((await fetch(`${server.url}/%zz`)).status, `request ${i + 1}`).toBe(401);
        expect((await fetch(`${server.url}/%zz`)).status).toBe(429);
        const lines = warn.mock.calls.map(([m]) => String(m));
        expect(lines).toHaveLength(10);
        expect(lines.filter((l) => l.includes('Request body refused'))).toHaveLength(0);

        // A browser origin and a forwarded request are refused before the key is looked at.
        const origin = await fetch(`${server.url}/%zz`, { headers: { origin: 'https://evil.example' } });
        expect(origin.status).toBe(403);
        expect(((await origin.json()) as any).error.message).toBe('Forbidden: Origin not allowed');
        const forwarded = await fetch(`${server.url}/%zz`, { headers: { 'x-forwarded-for': '203.0.113.7' } });
        expect(forwarded.status).toBe(403);

        // With the key it is a path that does not exist, and a preflight for it is answered.
        const known = await fetch(`${server.url}/%zz`, { headers: { 'magiclane-access-key': KEY } });
        expect(known.status).toBe(404);
        expect(((await known.json()) as any).error.message).toBe('Endpoint not found');
        expect((await fetch(`${server.url}/%zz`, { method: 'OPTIONS' })).status).toBe(204);
      } finally {
        await server.close();
        warn.mockRestore();
      }
    });
  });

  it('computes percentiles and caps samples', () => {
    expect(percentile([], 0.5)).toBe(0);
    expect(percentile([5, 1, 3], 0.5)).toBe(3);
    for (let i = 0; i < 1100; i++) recordToolExecution('cap', i);
    const cap = metrics.toolExecutionTime.get('cap')!;
    // The quantiles use the last 1000; the count and the sum go on growing.
    expect(cap.samples).toHaveLength(1000);
    expect(cap.samples[0]).toBe(100);
    expect(cap.count).toBe(1100);
    expect(cap.sum).toBe((1099 * 1100) / 2);
  });

  it('admits every origin in ALLOWED_ORIGINS, and only those', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    // Written loosely: spaces, a trailing slash, capitals. Browsers send `https://app.example`.
    process.env.ALLOWED_ORIGINS = 'https://studio.example, HTTPS://App.example/ ,http://localhost:5173';
    const scoped = new DevKitHTTPServer(0, '127.0.0.1');
    delete process.env.ALLOWED_ORIGINS;
    expect(info.mock.calls.map(([m]) => String(m))).toContain(
      'Browser origins allowed: https://studio.example, https://app.example, http://localhost:5173'
    );
    info.mockRestore();
    const srv = scoped.getApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => srv.once('listening', () => resolve()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`;
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'magiclane-access-key': KEY,
    };
    const from = (origin: string) => fetch(url, { method: 'POST', headers: { ...headers, origin }, body });
    try {
      // Every origin of the list, not only the first.
      for (const origin of ['https://studio.example', 'https://app.example', 'http://localhost:5173']) {
        const ok = await from(origin);
        expect(ok.status, origin).toBe(200);
        expect(ok.headers.get('access-control-allow-origin'), origin).toBe(origin);
        // A browser client may read how long to wait after a 429.
        expect(ok.headers.get('access-control-expose-headers'), origin).toContain('Retry-After');
        await ok.text();
      }
      const bad = await from('https://other.example');
      expect(bad.status).toBe(403);
      expect(((await bad.json()) as any).id).toBeNull();
      expect(warn.mock.calls.map(([m]) => String(m).replace(/^\[[0-9a-f-]{36}\] /, ''))).toEqual([
        'Rejected request from origin "https://other.example": it is not in ALLOWED_ORIGINS',
      ]);

      // A preflight names back an allowed origin, and no other.
      const preflight = (origin: string) =>
        fetch(url, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
      const allowed = await preflight('https://app.example');
      expect(allowed.status).toBe(204);
      expect(allowed.headers.get('access-control-allow-origin')).toBe('https://app.example');
      expect(allowed.headers.get('vary')).toContain('Origin');
      const refused = await preflight('https://other.example');
      expect(refused.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      warn.mockRestore();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  const authed = { 'magiclane-access-key': KEY };
  const listTools = { jsonrpc: '2.0', id: 7, method: 'tools/list' };

  it('refuses a body over 1 MiB with 413 before reading it', async () => {
    const big = JSON.stringify({ ...listTools, params: { pad: 'x'.repeat(1024 * 1024) } });
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...authed },
      body: big,
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as any).error.message).toBe('Request too large. Maximum size: 1048576 bytes');
  });

  it('answers 500 with a generic message when the MCP transport fails, never the internal error', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const handle = vi.spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest');

    handle.mockRejectedValueOnce(new Error('secret /etc/z'));
    const res = await post(listTools, authed);
    expect(res.status).toBe(500);
    const body = (await res.json()) as any;
    expect(body).toEqual({
      jsonrpc: '2.0',
      error: { code: -32603, message: 'An internal server error occurred.' },
      id: 7,
    });
    expect(JSON.stringify(body)).not.toContain('/etc/z');
    expect(
      error.mock.calls.some(([m]) => /Unhandled error in MCP request handler: secret \/etc\/z\n/.test(String(m)))
    ).toBe(true);

    // A thrown non-Error is logged as text, without a stack.
    handle.mockRejectedValueOnce('plain failure');
    const res2 = await post({ jsonrpc: '2.0', method: 'tools/list' }, authed);
    expect(res2.status).toBe(500);
    expect(((await res2.json()) as any).id).toBeNull();
    expect(error.mock.calls.some(([m]) => String(m).endsWith('MCP request handler: plain failure'))).toBe(true);

    // When the answer has already started, the error is only logged.
    handle.mockImplementationOnce(async (_req, res) => {
      res.statusCode = 202;
      res.end();
      throw new Error('after headers');
    });
    const res3 = await post(listTools, authed);
    expect(res3.status).toBe(202);

    handle.mockRestore();
    error.mockRestore();
  });

  it('logs a failure to clean up the per-request server and keeps serving', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const close = vi
      .spyOn(StreamableHTTPServerTransport.prototype, 'close')
      .mockRejectedValueOnce(new Error('close failed'));
    const res = await post(listTools, authed);
    expect(res.status).toBe(200);
    await res.text();
    await vi.waitFor(() =>
      expect(error.mock.calls.some(([m]) => String(m).endsWith('Cleanup error: Error: close failed'))).toBe(true)
    );
    close.mockRestore();
    error.mockRestore();
    expect((await post(listTools, authed)).status).toBe(200);
  });

  it('keeps only the last 1000 request durations, and counts every request', async () => {
    const { samples } = metrics.requestDuration;
    samples.length = 0;
    samples.push(...Array.from({ length: 1000 }, () => -1));
    const before = metrics.requestDuration.count;
    const res = await post(listTools, authed);
    await res.text();
    await vi.waitFor(() => expect(samples.at(-1)).toBeGreaterThanOrEqual(0));
    expect(samples).toHaveLength(1000);
    expect(samples[0]).toBe(-1);
    expect(metrics.requestDuration.count).toBe(before + 1);
  });

  it('start() rejects when the port is taken', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const port = (server.getHTTPServer()!.address() as AddressInfo).port;
    await expect(new DevKitHTTPServer(port, '127.0.0.1').start()).rejects.toThrow(/EADDRINUSE/);
    expect(error.mock.calls.some(([m]) => String(m).startsWith('HTTP server error: Error: listen EADDRINUSE'))).toBe(
      true
    );
    error.mockRestore();
  });

  it('shutdown forces exit 1 when connections do not close within the timeout', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const stuck = new DevKitHTTPServer(0, '127.0.0.1');
    await stuck.start();
    const listener = stuck.getHTTPServer()!;
    const close = vi.spyOn(listener, 'close').mockImplementation((() => listener) as never);
    vi.useFakeTimers();
    try {
      void stuck.shutdown(0);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(exit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(exit).toHaveBeenCalledWith(1);
      expect(warn).toHaveBeenCalledWith('Forcing shutdown after timeout');
    } finally {
      vi.useRealTimers();
      close.mockRestore();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      exit.mockRestore();
      warn.mockRestore();
    }
  });

  it('shutdown before start just exits', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await new DevKitHTTPServer(0, '127.0.0.1').shutdown(0);
    expect(exit).toHaveBeenCalledWith(0);
    exit.mockRestore();
  });

  it('shutdown closes the listener and exits', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const extra = new DevKitHTTPServer(0, '127.0.0.1');
    await extra.start();
    await extra.shutdown(0);
    expect(exit).toHaveBeenCalledWith(0);
    exit.mockRestore();
  });
});
