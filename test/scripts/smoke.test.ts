/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The start check of the built bundles (scripts/smoke.mjs), which the release and the MCPB
 * workflow run after a production install, and of a Docker image built from the Dockerfile
 * (--image). Stand-in servers play the bundles here: one that answers, one that ends at
 * start-up as a bundle with a missing package does, one that is silent.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { imageArg, imageLaunches, smokeEnv, smokeHttp, smokeStdio } from '../../scripts/smoke.mjs';

const dir = mkdtempSync(join(tmpdir(), 'smoke-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Writes a stand-in server and returns its path. */
const server = (name: string, code: string): string => {
  const path = join(dir, name);
  writeFileSync(path, code);
  return path;
};

const STDIO_OK = server(
  'stdio-ok.mjs',
  `import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.id === 1) console.log(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { capabilities: {} } }));
  if (m.id === 2) console.log(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'a' }, { name: 'b' }] } }));
}`
);
const STDIO_EMPTY = server(
  'stdio-empty.mjs',
  `import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) {
  if (JSON.parse(line).id === 2) console.log(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [] } }));
}`
);
const CRASH = server('crash.mjs', `console.error("Cannot find package 'globals'"); process.exit(1);`);
const SILENT = server('silent.mjs', 'setInterval(() => {}, 1000);');
const HTTP_OK = server(
  'http-ok.mjs',
  `import { createServer } from 'node:http';
if (process.env.MAGICLANE_SECRET_KEY === undefined || process.env.LEAKED !== undefined) process.exit(2);
createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ status: 'healthy' }));
}).listen(Number(process.env.MCP_PORT), process.env.MCP_HOST);`
);
const HTTP_SICK = server(
  'http-sick.mjs',
  `import { createServer } from 'node:http';
createServer((req, res) => {
  res.writeHead(503, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ status: 'down' }));
}).listen(Number(process.env.MCP_PORT), process.env.MCP_HOST);`
);

describe('smokeStdio', () => {
  it('counts the tools a server that starts lists', async () => {
    expect(await smokeStdio(STDIO_OK)).toBe(2);
  });

  it('fails when the server lists no tools, ends at start-up, or does not answer', async () => {
    await expect(smokeStdio(STDIO_EMPTY)).rejects.toThrow('answered tools/list without tools');
    await expect(smokeStdio(CRASH)).rejects.toThrow(
      /ended \(exit 1\) before it listed its tools\. Cannot find package 'globals'/
    );
    await expect(smokeStdio(SILENT, 500)).rejects.toThrow('gave no tool list within 500 ms');
  });
});

describe('smokeHttp', () => {
  it('reads the health of a server that starts', async () => {
    expect(await smokeHttp(HTTP_OK)).toBe('healthy');
  });

  it('fails when the server answers otherwise, ends at start-up, or does not answer', async () => {
    await expect(smokeHttp(HTTP_SICK)).rejects.toThrow('answered /health with 503 {"status":"down"}');
    await expect(smokeHttp(CRASH, 5_000)).rejects.toThrow(/ended within 5000 ms\. Cannot find package 'globals'/);
    await expect(smokeHttp(SILENT, 500)).rejects.toThrow('did not answer /health within 500 ms');
  });
});

describe('smokeEnv', () => {
  it("passes the system variables and a fake key, and none of the caller's keys or settings", () => {
    const env = smokeEnv(
      { MCP_PORT: '1' },
      { PATH: '/bin', HOME: '/home/me', MAGICLANE_SECRET_KEY: 'mlsk_real', MAGICLANE_FILES_DIR: '/x', VERBOSE: 'true' }
    );
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/home/me',
      MAGICLANE_SECRET_KEY: `mlsk_${'a'.repeat(43)}`,
      MCP_PORT: '1',
    });
    expect(smokeEnv().MAGICLANE_SECRET_KEY).toMatch(/^mlsk_a{43}$/);
  });
});

describe('a server started another way (--image)', () => {
  it('starts it as told, with the variables it names, and stops it when the check ends', async () => {
    const stopped: string[] = [];
    const launch = { command: process.execPath, args: [STDIO_OK], stop: () => stopped.push('stdio') };
    expect(await smokeStdio('the image', 20_000, launch)).toBe(2);
    expect(stopped).toEqual(['stdio']);
    await expect(smokeStdio('the image', 20_000, { ...launch, args: [CRASH] })).rejects.toThrow(
      /^the image ended \(exit 1\)/
    );
    expect(stopped).toEqual(['stdio', 'stdio']);

    const http = (port: number) => ({
      command: process.execPath,
      args: [HTTP_OK],
      env: { MCP_HOST: '127.0.0.1', MCP_PORT: String(port) },
      stop: () => stopped.push('http'),
    });
    expect(await smokeHttp('the image', 20_000, http)).toBe('healthy');
    expect(stopped).toEqual(['stdio', 'stdio', 'http']);
  });

  it('runs the image as a client would, and removes each container by its name', () => {
    const removed: string[][] = [];
    const { stdio, http } = imageLaunches('img:1', 'run-7', (args) => removed.push(args));
    expect(stdio.command).toBe('docker');
    expect(stdio.args).toEqual([
      'run',
      '--interactive',
      '--rm',
      '--name',
      'run-7-stdio',
      '--env',
      'MAGICLANE_SECRET_KEY',
      'img:1',
    ]);
    const onPort = http(4321);
    expect(onPort.args.slice(0, 6)).toEqual([
      'run',
      '--rm',
      '--name',
      'run-7-http',
      '--publish',
      '127.0.0.1:4321:3000',
    ]);
    expect(onPort.args).toContain('MCP_HOST=0.0.0.0');
    expect(onPort.args.slice(-3)).toEqual(['img:1', 'node', 'dist/devkit-server-http.esm.js']);
    // A container that listens on every address needs a token, given by name like the key.
    expect(onPort.args).toContain('MCP_AUTH_TOKEN');
    expect(onPort.args.join(' ')).not.toContain(onPort.env?.MCP_AUTH_TOKEN ?? '?');
    expect(onPort.env?.MCP_AUTH_TOKEN?.length).toBeGreaterThanOrEqual(32);
    stdio.stop?.();
    onPort.stop?.();
    expect(removed).toEqual([
      ['rm', '--force', 'run-7-stdio'],
      ['rm', '--force', 'run-7-http'],
    ]);
  });

  it('reads the image from the command line', () => {
    expect(imageArg([])).toBeUndefined();
    expect(imageArg(['--image', 'magiclane-mcp-devkit'])).toBe('magiclane-mcp-devkit');
    expect(() => imageArg(['--image'])).toThrow('--image needs the name of an image');
    expect(() => imageArg(['--image', '--other'])).toThrow('--image needs the name of an image');
  });
});
