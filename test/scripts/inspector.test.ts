/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The MCP Inspector launchers (scripts/inspector.mjs, inspect-stdio.mjs, inspect-http.mjs): a
 * key never goes on a command line, where other users of the computer can read it. What the
 * shell sets reaches the server through a file only this user can read, and the secret key
 * goes only to a server on this computer.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_HTTP_URL,
  HTTP_SERVER_NAME,
  INSPECTOR,
  defaultHttpUrl,
  credentialsProblem,
  endInspector,
  envFileLine,
  httpAccessKey,
  privateFolderProblem,
  privateParent,
  removeLeftPrivateFiles,
  tempFolderVariable,
  settingsFromShell,
  splitMode,
  writePrivateEnvFile,
  writePrivateHttpConfig,
} from '../../scripts/inspector.mjs';

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('settingsFromShell', () => {
  it('passes nothing when the key comes from .env', () => {
    const file = { MAGICLANE_SECRET_KEY: 'mlsk_a', VERBOSE: 'true' };
    // After dotenv the environment holds the values of .env: they are the same, so not passed again.
    expect(settingsFromShell({ ...file, PATH: '/bin' }, file)).toEqual([]);
    expect(settingsFromShell({}, file)).toEqual([]);
  });

  it('passes what the shell sets and .env lacks or has differently, and nothing else', () => {
    const shell = {
      MAGICLANE_SECRET_KEY: 'mlsk_shell',
      MAGICLANE_TOOLSETS: 'styles',
      VERBOSE: '',
      HOME: '/home/me',
      AWS_SECRET_ACCESS_KEY: 'not ours',
    };
    expect(settingsFromShell(shell, { MAGICLANE_SECRET_KEY: 'mlsk_file', MAGICLANE_TOOLSETS: 'styles' })).toEqual([
      ['MAGICLANE_SECRET_KEY', 'mlsk_shell'],
    ]);
    expect(settingsFromShell(shell, {})).toEqual([
      ['MAGICLANE_SECRET_KEY', 'mlsk_shell'],
      ['MAGICLANE_TOOLSETS', 'styles'],
    ]);
  });
});

describe('envFileLine', () => {
  it.each([
    ['mlsk_abc', "K='mlsk_abc'"],
    ['C:\\my maps\\new # 1', "K='C:\\my maps\\new # 1'"],
    ["it's", "K=`it's`"],
    ["it's `here`", 'K="it\'s `here`"'],
  ])('writes %j so that Node reads the same value back', (value, line) => {
    expect(envFileLine('K', value)).toBe(line);
    expect(parseEnv(line).K).toBe(value);
  });

  it('refuses a value with a line break, or one that no quoting can hold, and says what to do', () => {
    expect(() => envFileLine('K', 'a\nB=1')).toThrow('K has a line break in it. Set it in .env or fix its value.');
    expect(() => envFileLine('K', 'a\rb')).toThrow('line break');
    expect(() => envFileLine('K', `'\`"`)).toThrow(
      'K cannot be written to an env file. Set it in .env or fix its value.'
    );
    expect(() => envFileLine('K', "'`\\n")).toThrow('cannot be written');
  });
});

describe('the Inspector the launchers run', () => {
  it('is one exact version, so every system runs the same one', () => {
    // A range is read differently by cmd on Windows (which drops a ^) and by npx's cache elsewhere.
    expect(INSPECTOR).toMatch(/^@modelcontextprotocol\/inspector@\d+\.\d+\.\d+$/);
  });
});

describe('defaultHttpUrl', () => {
  it("is the server's own default when nothing is set", () => {
    expect(defaultHttpUrl({})).toBe(DEFAULT_HTTP_URL);
    expect(defaultHttpUrl({ MCP_HOST: '', MCP_PORT: '' })).toBe(DEFAULT_HTTP_URL);
  });

  it('follows MCP_HOST and MCP_PORT, as the server reads them', () => {
    expect(defaultHttpUrl({ MCP_PORT: '4000' })).toBe('http://127.0.0.1:4000/mcp');
    expect(defaultHttpUrl({ MCP_HTTP_PORT: '4100' })).toBe('http://127.0.0.1:4100/mcp');
    // MCP_PORT wins over MCP_HTTP_PORT, as in resolveListenAddress.
    expect(defaultHttpUrl({ MCP_PORT: '4000', MCP_HTTP_PORT: '4100' })).toBe('http://127.0.0.1:4000/mcp');
    expect(defaultHttpUrl({ MCP_HOST: 'localhost', MCP_PORT: '8080' })).toBe('http://localhost:8080/mcp');
    expect(defaultHttpUrl({ MCP_HOST: '10.0.0.5' })).toBe('http://10.0.0.5:3000/mcp');
  });

  it('reaches a server that listens on every address on this computer, and brackets an IPv6 address', () => {
    expect(defaultHttpUrl({ MCP_HOST: '0.0.0.0', MCP_PORT: '4000' })).toBe('http://127.0.0.1:4000/mcp');
    expect(defaultHttpUrl({ MCP_HOST: '::' })).toBe('http://[::1]:3000/mcp');
    expect(defaultHttpUrl({ MCP_HOST: '::1' })).toBe('http://[::1]:3000/mcp');
    // The secret key goes to these, as to the default address.
    for (const env of [{ MCP_HOST: '0.0.0.0' }, { MCP_HOST: '::' }, { MCP_HOST: 'localhost' }]) {
      expect(httpAccessKey({ MAGICLANE_SECRET_KEY: 'mlsk_secret' }, defaultHttpUrl(env))).toEqual({
        source: 'MAGICLANE_SECRET_KEY',
        key: 'mlsk_secret',
      });
    }
  });
});

describe('httpAccessKey', () => {
  const key = 'mlsk_secret';

  it('gives the token when it is set, to a server anywhere: the server then accepts only that', () => {
    for (const url of [DEFAULT_HTTP_URL, 'https://mcp.example.com/mcp', 'http://10.0.0.5:3000/mcp']) {
      expect(httpAccessKey({ MCP_AUTH_TOKEN: 'token-1', MAGICLANE_SECRET_KEY: key }, url)).toEqual({
        source: 'MCP_AUTH_TOKEN',
        key: 'token-1',
      });
    }
  });

  it('gives the secret key to a server on this computer, however its address is written', () => {
    for (const url of [
      DEFAULT_HTTP_URL,
      'http://localhost:3000/mcp',
      'https://LOCALHOST/mcp',
      'http://[::1]:3000/mcp',
      'http://[0:0:0:0:0:0:0:1]:3000/mcp',
      'http://user@127.0.0.1:3000/mcp',
    ]) {
      expect(httpAccessKey({ MAGICLANE_SECRET_KEY: key, MCP_AUTH_TOKEN: '' }, url)).toEqual({
        source: 'MAGICLANE_SECRET_KEY',
        key,
      });
    }
  });

  it('never sends the secret key to another computer, whatever the address looks like', () => {
    for (const [url, host] of [
      ['http://mcp.example.com:3000/mcp', 'mcp.example.com'],
      ['https://10.0.0.5/mcp', '10.0.0.5'],
      ['http://127.0.0.2:3000/mcp', '127.0.0.2'],
      ['http://localhost.example.com/mcp', 'localhost.example.com'],
      ['http://127.0.0.1@example.com/mcp', 'example.com'],
      ['http://example.com#@127.0.0.1/mcp', 'example.com'],
      ['http://[::2]/mcp', '[::2]'],
    ]) {
      const access = httpAccessKey({ MAGICLANE_SECRET_KEY: key }, url);
      expect(access).toEqual({
        problem:
          `The server at MCP_HTTP_URL (${host}) is not on this computer, and MCP_AUTH_TOKEN is not set. ` +
          "The secret key is sent only to 127.0.0.1, localhost or [::1]: set MCP_AUTH_TOKEN to that server's token.",
      });
      expect(JSON.stringify(access)).not.toContain(key);
    }
  });

  it('refuses an address that is not http or https, or has no host, even with the token', () => {
    for (const url of [
      '127.0.0.1:3000/mcp',
      'not a url',
      '',
      'http://',
      'mailto:me@example.com',
      'file:///mcp',
      'ws://127.0.0.1:3000/mcp',
      'ftp://mcp.example.com/mcp',
    ]) {
      expect(httpAccessKey({ MCP_AUTH_TOKEN: 'token-1', MAGICLANE_SECRET_KEY: key }, url)).toEqual({
        problem: `MCP_HTTP_URL is not an http address. Set it to the full /mcp address of the server, such as ${DEFAULT_HTTP_URL}.`,
      });
    }
  });

  it('says that the secret key is missing when nothing is set for a server on this computer', () => {
    expect(httpAccessKey({}, DEFAULT_HTTP_URL)).toEqual({
      problem:
        'MAGICLANE_SECRET_KEY is not set. Add it to a .env file in the project root ' +
        '(MAGICLANE_SECRET_KEY=mlsk_...) or set it in your shell before launching.',
    });
  });
});

describe('the private files', () => {
  const made: string[] = [];
  const scratch = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'inspect-test-'));
    made.push(dir);
    return dir;
  };
  afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  it('writes the settings to a file only this user can read, and removes it with its folder', () => {
    const dir = scratch();
    const file = writePrivateEnvFile(
      [
        ['MAGICLANE_SECRET_KEY', 'mlsk_shell'],
        ['MAGICLANE_FILES_DIR', '/my maps'],
      ],
      dir
    );
    expect(parseEnv(readFileSync(file.path, 'utf8'))).toEqual({
      MAGICLANE_SECRET_KEY: 'mlsk_shell',
      MAGICLANE_FILES_DIR: '/my maps',
    });
    // Inside this user's own folder, not loose in the shared temporary folder.
    expect(dirname(dirname(file.path))).toBe(privateParent(dir));
    if (process.platform !== 'win32') {
      expect(statSync(file.path).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(file.path)).mode & 0o777).toBe(0o700);
      expect(statSync(privateParent(dir)).mode & 0o777).toBe(0o700);
    }
    file.remove();
    expect(existsSync(dirname(file.path))).toBe(false);
    expect(() => file.remove()).not.toThrow();
  });

  it('writes the HTTP server address and its access key header to a private session config', () => {
    const file = writePrivateHttpConfig('http://127.0.0.1:3000/mcp', 'token-1', scratch());
    expect(JSON.parse(readFileSync(file.path, 'utf8'))).toEqual({
      mcpServers: {
        [HTTP_SERVER_NAME]: {
          type: 'http',
          url: 'http://127.0.0.1:3000/mcp',
          headers: { 'magiclane-access-key': 'token-1' },
        },
      },
    });
    if (process.platform !== 'win32') expect(statSync(file.path).mode & 0o777).toBe(0o600);
    file.remove();
    expect(existsSync(file.path)).toBe(false);
  });

  it('leaves nothing behind when a value cannot be written', () => {
    const dir = scratch();
    expect(() => writePrivateEnvFile([['MAGICLANE_SECRET_KEY', 'mlsk_a\nb']], dir)).toThrow('line break');
    expect(readdirSync(privateParent(dir))).toEqual([]);
  });

  it('names its launcher in the folder, and removes the folder of a launcher that no longer runs', async () => {
    const dir = scratch();
    // A launcher that was killed before it could clean up: a process that has ended.
    const ended = spawn(process.execPath, ['-e', '']);
    await new Promise((resolve) => ended.once('exit', resolve));
    const parent = privateParent(dir);
    mkdirSync(parent, { mode: 0o700 });
    // A launcher makes its folder for itself alone (0700); one that others can open is never swept.
    const left = join(parent, 'launcher-left');
    mkdirSync(left, { mode: 0o700 });
    writeFileSync(join(left, 'launcher.pid'), String(ended.pid));
    writeFileSync(join(left, 'mcp.json'), '{"headers":{"magiclane-access-key":"mlsk_left"}}');
    // Folders that name no launcher, or none that can be read, are not touched.
    const unnamed = join(parent, 'launcher-unnamed');
    mkdirSync(unnamed, { mode: 0o700 });
    const unreadable = join(parent, 'launcher-odd');
    mkdirSync(unreadable, { mode: 0o700 });
    writeFileSync(join(unreadable, 'launcher.pid'), 'not a number');
    // Neither is a link, even to the folder of a launcher that ended, nor what it leads to.
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'launcher.pid'), String(ended.pid));
    symlinkSync(elsewhere, join(parent, 'launcher-link'), 'junction');
    writeFileSync(join(parent, 'launcher-file'), String(ended.pid));

    // Writing a new private file sweeps first.
    const file = writePrivateHttpConfig('http://127.0.0.1:3000/mcp', 'token-1', dir);
    expect(existsSync(left)).toBe(false);
    expect(existsSync(unnamed)).toBe(true);
    expect(existsSync(unreadable)).toBe(true);
    expect(lstatSync(join(parent, 'launcher-link')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(elsewhere, 'launcher.pid'))).toBe(true);
    expect(existsSync(join(parent, 'launcher-file'))).toBe(true);
    // The new folder names this process, which runs: a sweep leaves it.
    expect(readFileSync(join(dirname(file.path), 'launcher.pid'), 'utf8')).toBe(String(process.pid));
    expect(removeLeftPrivateFiles(dir)).toBe(0);
    expect(existsSync(file.path)).toBe(true);
    file.remove();
  });

  it('never looks at what other users put in the shared temporary folder', async () => {
    const dir = scratch();
    const ended = spawn(process.execPath, ['-e', '']);
    await new Promise((resolve) => ended.once('exit', resolve));
    // What another account could make in /tmp: a folder with the old prefix that names a
    // launcher that ended. The launchers used to delete it, and crashed when they could not.
    const planted = join(dir, 'magiclane-inspect-x');
    mkdirSync(planted);
    writeFileSync(join(planted, 'launcher.pid'), String(ended.pid));
    writeFileSync(join(planted, 'keep.txt'), 'theirs');

    expect(removeLeftPrivateFiles(dir)).toBe(0);
    const file = writePrivateEnvFile([['VERBOSE', 'true']], dir);
    expect(existsSync(join(planted, 'keep.txt'))).toBe(true);
    file.remove();
  });

  it('refuses a folder under its own name that is not one, and keeps no key in it', () => {
    const dir = scratch();
    // Another user, or anything else, took the name first.
    writeFileSync(privateParent(dir), 'not a folder');
    expect(() => writePrivateEnvFile([['MAGICLANE_SECRET_KEY', 'mlsk_x']], dir)).toThrow(
      `cannot hold the launcher's private files: it is not a folder. Remove it, or set ${tempFolderVariable()} to`
    );
    expect(removeLeftPrivateFiles(dir)).toBe(0);
    expect(readFileSync(privateParent(dir), 'utf8')).toBe('not a folder');
  });

  it("takes a folder as private only when it is a folder, this user's, and closed to others", () => {
    const stats = (kind: 'dir' | 'link' | 'file', uid: number, mode: number) => ({
      isSymbolicLink: () => kind === 'link',
      isDirectory: () => kind === 'dir',
      uid,
      mode,
    });
    expect(privateFolderProblem(stats('dir', 1000, 0o40700), 1000)).toBeUndefined();
    expect(privateFolderProblem(stats('link', 1000, 0o40700), 1000)).toBe('it is not a folder');
    expect(privateFolderProblem(stats('file', 1000, 0o100600), 1000)).toBe('it is not a folder');
    expect(privateFolderProblem(stats('dir', 1001, 0o40700), 1000)).toBe('it belongs to another user');
    expect(privateFolderProblem(stats('dir', 1000, 0o40777), 1000)).toBe('other users can open it');
    expect(privateFolderProblem(stats('dir', 1000, 0o40750), 1000)).toBe('other users can open it');
    // Windows has no user ids, and its temporary folder is the user's own.
    expect(privateFolderProblem(stats('dir', 0, 0o40777), undefined)).toBeUndefined();
    // Named after the user, so that two users never share one.
    expect(privateParent('/tmp', 1000)).toBe(join('/tmp', 'magiclane-inspect-1000'));
    expect(privateParent('/tmp', 1001)).not.toBe(privateParent('/tmp', 1000));
  });

  it('names the variable that moves the temporary folder on this system: Node reads no TMPDIR on Windows', () => {
    expect(tempFolderVariable('linux')).toBe('TMPDIR');
    expect(tempFolderVariable('darwin')).toBe('TMPDIR');
    expect(tempFolderVariable('win32')).toBe('TEMP');
    expect(tempFolderVariable()).toBe(tempFolderVariable(process.platform));
  });
});

describe('credentialsProblem', () => {
  it('takes a secret key, or the two offline maps credentials alone', () => {
    expect(credentialsProblem({ MAGICLANE_SECRET_KEY: 'mlsk_abc' })).toBeUndefined();
    expect(
      credentialsProblem({ MAGICLANE_OFFLINE_MAPS_API_KEY: 'token', MAGICLANE_OFFLINE_MAPS_SECRET: 'secret' })
    ).toBeUndefined();
  });

  it('says what is missing or wrong', () => {
    expect(credentialsProblem({ MAGICLANE_SECRET_KEY: 'sk_abc' })).toBe(
      'MAGICLANE_SECRET_KEY does not start with mlsk_.'
    );
    // A wrong secret key is not passed over because the offline maps credentials are there.
    expect(
      credentialsProblem({
        MAGICLANE_SECRET_KEY: 'sk_abc',
        MAGICLANE_OFFLINE_MAPS_API_KEY: 'token',
        MAGICLANE_OFFLINE_MAPS_SECRET: 'secret',
      })
    ).toMatch(/does not start with mlsk_/);
    for (const env of [{}, { MAGICLANE_SECRET_KEY: '' }, { MAGICLANE_OFFLINE_MAPS_API_KEY: 'token' }]) {
      expect(credentialsProblem(env)).toMatch(/^MAGICLANE_SECRET_KEY is not set, and neither are both /);
    }
  });
});

describe('endInspector', () => {
  it('signals the whole group, or the child alone when it has no group of its own', () => {
    const sent: [number, string][] = [];
    const kill = process.kill;
    process.kill = ((pid: number, signal: string) => {
      sent.push([pid, signal]);
      return true;
    }) as typeof process.kill;
    const direct: string[] = [];
    const child = { pid: 4242, kill: (signal: string) => direct.push(signal) };
    try {
      endInspector(child, 'SIGTERM', true, 'linux');
      expect(sent).toEqual([[-4242, 'SIGTERM']]);
      endInspector(child, 'SIGINT', false, 'linux');
      expect(direct).toEqual(['SIGINT']);
      // A child that never started has nothing to end.
      endInspector({ kill: () => direct.push('none') }, 'SIGTERM', true, 'linux');
      expect(sent).toHaveLength(1);
      // A group that has ended already is no error.
      process.kill = (() => {
        throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
      }) as typeof process.kill;
      expect(() => endInspector(child, 'SIGTERM', true, 'linux')).not.toThrow();
    } finally {
      process.kill = kill;
    }
  });

  it.runIf(process.platform === 'win32')('on Windows ends the process with everything it started', async () => {
    // A shell that starts a second process, as the launcher's shell starts npx.
    const child = spawn('node -e "setInterval(() => {}, 1000)"', { shell: true, stdio: 'ignore' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const ended = new Promise((resolve) => child.once('exit', resolve));
    endInspector(child, 'SIGTERM', false);
    await ended;
    expect(child.exitCode ?? child.signalCode).not.toBeNull();
  });
});

describe('the launchers', () => {
  it('reads the mode flag wherever it stands, the browser UI by default', () => {
    expect(splitMode(['--method', 'tools/list', '--cli'])).toEqual({ mode: '--cli', rest: ['--method', 'tools/list'] });
    expect(splitMode([])).toEqual({ mode: '--web', rest: [] });
  });

  it('inspect-stdio.mjs passes no setting with -e: a key would be on the command line', () => {
    const script = read('scripts/inspect-stdio.mjs');
    expect(script).not.toMatch(/-e ["'`$]|`-e /);
    expect(script).not.toMatch(/=\$\{process\.env/);
    expect(script).toContain('writePrivateEnvFile(');
  });

  it('inspect-http.mjs passes the access key in the session config, not as a --header argument', () => {
    const script = read('scripts/inspect-http.mjs');
    expect(script).not.toMatch(/--header ["'`$]|\$\{key\}/);
    expect(script).toContain('writePrivateHttpConfig(url, key)');
    // The key it passes is the one httpAccessKey chose for that address.
    expect(script.indexOf('httpAccessKey(process.env, url)')).toBeGreaterThan(0);
    expect(script.indexOf('httpAccessKey(process.env, url)')).toBeLessThan(script.indexOf('writePrivateHttpConfig('));
  });
});

/** Whether this Node can run the launchers, which need what the Inspector needs (requireNode). */
const inspectorNode = ((): boolean => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 19);
})();

describe.runIf(inspectorNode)('the launchers, run', () => {
  const made: string[] = [];
  afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  /**
   * A place to run a launcher: an empty folder to start it in (no .env), a temporary folder of
   * its own, and a stand-in for npx that notes it ran, the only one the launcher can find, so
   * nothing is ever fetched.
   */
  const place = () => {
    const dir = mkdtempSync(join(tmpdir(), 'inspect-run-'));
    made.push(dir);
    const [bin, temp, work] = ['bin', 'tmp', 'work'].map((name) => join(dir, name));
    [bin, temp, work].forEach((folder) => mkdirSync(folder));
    const ran = join(dir, 'npx-ran');
    writeFileSync(join(bin, 'npx'), `#!/bin/sh\n: > '${ran}'\nexit 3\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'npx.cmd'), `@echo ran> "${ran}"\r\n@exit /b 3\r\n`);
    /** Runs the launcher with none of this computer's settings but `env`. */
    const launch = (script: string, env: Record<string, string>) => {
      const system = process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot };
      const path = fileURLToPath(new URL(`../../scripts/${script}`, import.meta.url));
      const result = spawnSync(process.execPath, [path], {
        cwd: work,
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...system, PATH: bin, TMPDIR: temp, TEMP: temp, TMP: temp, DOTENV_CONFIG_QUIET: 'true', ...env },
      });
      return { status: result.status, lines: result.stderr.trim().split(/\r?\n/) };
    };
    return { temp, launch, npxRan: () => existsSync(ran) };
  };

  const KEY = 'mlsk_launcher_test';
  const FOLDER_ADVICE = `Remove it, or set ${tempFolderVariable()} to a folder of your own.`;

  it.each([
    ['inspect-http.mjs', '[inspect:http]'],
    ['inspect-stdio.mjs', '[inspect]'],
  ])('%s stops with one line when its private folder is not fit: no stack trace, no .env advice', (script, tag) => {
    const { temp, launch, npxRan } = place();
    // The name of the folder it keeps its private files in is taken by a file.
    writeFileSync(privateParent(temp), 'not a folder');
    const { status, lines } = launch(script, { MAGICLANE_SECRET_KEY: KEY });
    expect(status).toBe(1);
    expect(lines).toEqual([
      `${tag} ${privateParent(temp)} cannot hold the launcher's private files: it is not a folder. ${FOLDER_ADVICE}`,
    ]);
    expect(npxRan()).toBe(false);
  });

  it.runIf(process.platform !== 'win32')(
    'inspect-stdio.mjs gives the .env advice for a value no env file can hold, without the value',
    () => {
      const { temp, launch, npxRan } = place();
      const { status, lines } = launch('inspect-stdio.mjs', { MAGICLANE_SECRET_KEY: `${KEY}\nB=1` });
      expect(status).toBe(1);
      expect(lines).toEqual([
        '[inspect] MAGICLANE_SECRET_KEY has a line break in it. Set it in .env or fix its value.',
      ]);
      expect(readdirSync(privateParent(temp))).toEqual([]);
      expect(npxRan()).toBe(false);
    }
  );

  it('inspect-http.mjs sends the secret key to no other computer: it stops before it writes anything', () => {
    const { temp, launch, npxRan } = place();
    const { status, lines } = launch('inspect-http.mjs', {
      MAGICLANE_SECRET_KEY: KEY,
      MCP_HTTP_URL: 'http://mcp.example.com:3000/mcp',
    });
    expect(status).toBe(1);
    expect(lines).toEqual([
      '[inspect:http] The server at MCP_HTTP_URL (mcp.example.com) is not on this computer, and MCP_AUTH_TOKEN is ' +
        "not set. The secret key is sent only to 127.0.0.1, localhost or [::1]: set MCP_AUTH_TOKEN to that server's token.",
    ]);
    expect(existsSync(privateParent(temp))).toBe(false);
    expect(npxRan()).toBe(false);
  });
});
