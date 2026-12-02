/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Starts the built bundles as a client would and checks that they answer: the stdio server
 * `initialize` and `tools/list`, the HTTP server `GET /health`. Run after a production install
 * (`npm ci --omit=dev`), so a bundle that needs a package only a dev install has, or that fails
 * at start-up for any other reason, is caught before it is packed. With `--image`, the same two
 * checks run in containers of that Docker image, each removed when its check ends. The servers
 * get a fake secret key and none of the caller's keys or settings, and make no request to the portal.
 * Usage: node scripts/smoke.mjs [--image <name>]
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';

/** A key of the right form; the servers check it, and no call here reaches the portal. */
const FAKE_KEY = `mlsk_${'a'.repeat(43)}`;

/** A token long and varied enough for the HTTP server, which needs one to listen on every address of a container. */
const FAKE_TOKEN = 'smoke-0123456789abcdef-smoke-0123';

/** The only variables a server is started with: what Node and the system need, and the fake key. */
const PASSED = [
  'PATH',
  'Path',
  'HOME',
  'USERPROFILE',
  'SystemRoot',
  'TEMP',
  'TMP',
  'TMPDIR',
  'APPDATA',
  'LOCALAPPDATA',
  // For the docker command of --image; docker run passes a container only the variables it names.
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
];

/**
 * The environment a server is started with.
 *
 * @param {Record<string, string>} extra - Variables to add
 * @param {NodeJS.ProcessEnv} from - The environment to take the system's variables from
 * @returns {NodeJS.ProcessEnv}
 */
export function smokeEnv(extra = {}, from = process.env) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  for (const name of PASSED) if (from[name] !== undefined) env[name] = from[name];
  return { ...env, MAGICLANE_SECRET_KEY: FAKE_KEY, ...extra };
}

/**
 * How a server is started: a command, its arguments, the variables it gets beside
 * {@link smokeEnv}'s, and what ends it for good once the check is over.
 *
 * @typedef {{ command: string, args: string[], env?: Record<string, string>, stop?: () => void }} Launch
 */

/**
 * The containers of an image, for `--image`: the stdio server as the image starts it, the HTTP
 * server on every address of the container (which needs a token), its port 3000 published on a
 * loopback port. Each is named, so that it is removed when its check ends, however it ended.
 *
 * @param {string} image - The image
 * @param {string} name - A name for the containers, unique to this run
 * @param {(args: string[]) => void} docker - Runs a docker command and waits for it
 */
export function imageLaunches(image, name, docker = (args) => spawnSync('docker', args, { stdio: 'ignore' })) {
  const remove = (container) => () => docker(['rm', '--force', container]);
  return {
    /** @type {Launch} */
    stdio: {
      command: 'docker',
      args: ['run', '--interactive', '--rm', '--name', `${name}-stdio`, '--env', 'MAGICLANE_SECRET_KEY', image],
      stop: remove(`${name}-stdio`),
    },
    /** @type {(port: number) => Launch} */
    http: (port) => ({
      command: 'docker',
      args: [
        'run',
        '--rm',
        '--name',
        `${name}-http`,
        '--publish',
        `127.0.0.1:${port}:3000`,
        '--env',
        'MAGICLANE_SECRET_KEY',
        '--env',
        'MCP_AUTH_TOKEN',
        '--env',
        'MCP_HOST=0.0.0.0',
        image,
        'node',
        'dist/devkit-server-http.esm.js',
      ],
      env: { MCP_AUTH_TOKEN: FAKE_TOKEN },
      stop: remove(`${name}-http`),
    }),
  };
}

/**
 * Starts the stdio server and asks it for its tools.
 *
 * @param {string} entry - The bundle to start, or what the messages call the server
 * @param {number} timeoutMs - How long it may take to answer
 * @param {Launch} launch - How it is started; by default the bundle, with this Node.js
 * @returns {Promise<number>} How many tools it offers
 */
export function smokeStdio(entry, timeoutMs = 20_000, launch = { command: process.execPath, args: [entry] }) {
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      env: smokeEnv(launch.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let done = false;
    const finish = (fn) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      launch.stop?.();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`${entry} gave no tool list within ${timeoutMs} ms. ${err.trim()}`))),
      timeoutMs
    );
    child.stderr.on('data', (chunk) => (err += chunk));
    child.stdout.on('data', (chunk) => {
      out += chunk;
      for (const line of out.split('\n')) {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id !== 2) continue;
        const tools = message.result?.tools;
        if (Array.isArray(tools) && tools.length > 0) finish(() => resolve(tools.length));
        else finish(() => reject(new Error(`${entry} answered tools/list without tools: ${line}`)));
      }
    });
    child.on('error', (error) => finish(() => reject(error)));
    child.on('exit', (code) =>
      finish(() => reject(new Error(`${entry} ended (exit ${code}) before it listed its tools. ${err.trim()}`)))
    );
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } },
    });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  });
}

/** A free port on 127.0.0.1. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
      server.close(() => resolve(port));
    });
  });
}

/**
 * Starts the HTTP server on a free loopback port and asks it for `GET /health`.
 *
 * @param {string} entry - The bundle to start, or what the messages call the server
 * @param {number} timeoutMs - How long it may take to answer
 * @param {(port: number) => Launch} launch - How it is started on that port; by default the
 *   bundle, with this Node.js
 * @returns {Promise<string>} The status it reports
 */
export async function smokeHttp(
  entry,
  timeoutMs = 20_000,
  launch = (port) => ({
    command: process.execPath,
    args: [entry],
    env: { MCP_HOST: '127.0.0.1', MCP_PORT: String(port) },
  })
) {
  const port = await freePort();
  const how = launch(port);
  const child = spawn(how.command, how.args, { env: smokeEnv(how.env), stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  let exited = false;
  child.stderr.on('data', (chunk) => (err += chunk));
  child.on('exit', () => (exited = true));
  try {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end && !exited) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) });
        const body = await res.json();
        if (res.status === 200 && body.status === 'healthy') return body.status;
        throw new Error(`${entry} answered /health with ${res.status} ${JSON.stringify(body)}`);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith(entry)) throw error;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw new Error(`${entry} ${exited ? 'ended' : 'did not answer /health'} within ${timeoutMs} ms. ${err.trim()}`);
  } finally {
    child.kill();
    how.stop?.();
  }
}

/**
 * What `--image <name>` names, or undefined without it.
 *
 * @param {string[]} args - The command line after the script
 * @returns {string | undefined}
 */
export function imageArg(args) {
  const at = args.indexOf('--image');
  if (at === -1) return undefined;
  const image = args[at + 1];
  if (image === undefined || image.startsWith('-')) throw new Error('--image needs the name of an image');
  return image;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const image = imageArg(process.argv.slice(2));
    if (image === undefined) {
      const tools = await smokeStdio('dist/devkit-server.esm.js');
      console.log(`[smoke] the stdio server started and lists ${tools} tools`);
      const health = await smokeHttp('dist/devkit-server-http.esm.js');
      console.log(`[smoke] the HTTP server started and reports ${health}`);
    } else {
      const launches = imageLaunches(image, `devkit-smoke-${process.pid}`);
      const tools = await smokeStdio(image, 60_000, launches.stdio);
      console.log(`[smoke] the stdio server of ${image} started and lists ${tools} tools`);
      const health = await smokeHttp(image, 60_000, launches.http);
      console.log(`[smoke] the HTTP server of ${image} started and reports ${health}`);
    }
  } catch (error) {
    console.error(`[smoke] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
