/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

// cspell:ignore FIRSTHALF SECONDHALF SECONDLINE TOPSECRET
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The test setup loads the developer's .env into the environment (for the live tests). Each
// test here sets what it checks, so that environment must not decide the results.

describe('the server and .env', () => {
  it('never loads a .env file itself: only the npm scripts and the test setup do', () => {
    // A server started by an MCP client runs in a folder the client chooses, often the user's
    // own project, whose .env was written for another program.
    const sources = (readdirSync('src', { recursive: true }) as string[]).filter((f) => /\.ts$/.test(f));
    expect(sources.length).toBeGreaterThan(20);
    // An import of dotenv in any form, or Node's own loader.
    const loads = /\b(?:import|from|require\()\s*['"]dotenv|loadEnvFile\s*\(/;
    const loading = sources.filter((f) => loads.test(readFileSync(join('src', f), 'utf-8')));
    expect(loading).toEqual([]);
  });
});

describe('config/env', () => {
  const saved = { ...process.env };
  let warnSpy: ReturnType<typeof vi.spyOn>;

  /**
   * Loads the module as the server does, and throws the problem it found at load, if any: the
   * module keeps a configuration problem (configProblem) rather than throwing it.
   */
  const loadEnv = async (): Promise<typeof import('../../src/config/env.js')> => {
    const mod = await import('../../src/config/env.js');
    if (mod.configProblem) throw mod.configProblem;
    return mod;
  };

  beforeEach(() => {
    vi.resetModules();
    // Start each test from the defaults; the test sets what it checks.
    for (const name of [
      'HTTP_TIMEOUT_SECONDS',
      'VERBOSE',
      'MAGICLANE_TOOLSETS',
      'MAGICLANE_OFFLINE_MAPS_API_KEY',
      'MAGICLANE_OFFLINE_MAPS_SECRET',
      'MAGICLANE_FILES_DIR',
    ])
      delete process.env[name];
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...saved };
    warnSpy.mockRestore();
  });

  it('fails at load when the key is missing or empty, naming where to create one', async () => {
    // Unset: the server does not go looking for it in a .env file, a developer's own included.
    delete process.env.MAGICLANE_SECRET_KEY;
    const unset = (await loadEnv().catch((err: unknown) => err)) as Error;
    // The same sentence as for an empty key, not Zod's "expected string, received undefined",
    // and no stack trace under it when it goes uncaught at startup.
    expect(unset.name).toBe('ConfigError');
    expect(unset.message).toMatch(/^MAGICLANE_SECRET_KEY is required: create a secret key under CLI & Access at /);
    expect(unset.stack).toBe(`ConfigError: ${unset.message}`);
    vi.resetModules();
    process.env.MAGICLANE_SECRET_KEY = '';
    await expect(loadEnv()).rejects.toThrow(/MAGICLANE_SECRET_KEY/);
    // The levels depend on the tools used: a key for the project tools needs no Studio level.
    await expect(loadEnv()).rejects.toThrow(
      /under CLI & Access at .*Studio for the style tools, Projects and API keys for the project tools/
    );
  });

  it('lists every problem on its own line, each naming its variable', async () => {
    delete process.env.MAGICLANE_SECRET_KEY;
    process.env.HTTP_TIMEOUT_SECONDS = 'soon';
    const err = (await loadEnv().catch((e: unknown) => e)) as Error;
    expect(err.message.split('\n')).toEqual([
      expect.stringMatching(/^MAGICLANE_SECRET_KEY is required: /),
      'HTTP_TIMEOUT_SECONDS must be a number of seconds',
    ]);
  });

  it('keeps a problem found at load instead of throwing it, and then offers no toolsets', async () => {
    delete process.env.MAGICLANE_SECRET_KEY;
    const mod = await import('../../src/config/env.js');
    expect(mod.configProblem).toBeInstanceOf(mod.ConfigError);
    expect(mod.configProblem?.message).toMatch(/^MAGICLANE_SECRET_KEY is required/);
    expect(mod.config).toEqual({
      MAGICLANE_SECRET_KEY: '',
      HTTP_TIMEOUT_SECONDS: 30,
      VERBOSE: false,
      MAGICLANE_TOOLSETS: [],
    });

    // A key of the wrong shape is a problem found at load too.
    expect(mod.startupConfig({ MAGICLANE_SECRET_KEY: 'abc' }).problem?.message).toMatch(/mlsk_/);
    const fine = mod.startupConfig({ MAGICLANE_SECRET_KEY: 'mlsk_' + 'c'.repeat(43) });
    expect(fine.problem).toBeUndefined();
    expect(fine.config.MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);
  });

  it('throws at load an error that is not a configuration problem', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'd'.repeat(43);
    process.env.MAGICLANE_FILES_DIR = '${HOME}';
    vi.doMock('node:os', async (original) => ({
      ...(await original<typeof import('node:os')>()),
      homedir: () => {
        throw new Error('no home folder');
      },
    }));
    try {
      await expect(import('../../src/config/env.js')).rejects.toThrow('no home folder');
    } finally {
      vi.doUnmock('node:os');
    }
  });

  it('fails at load when the key does not start with mlsk_', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'eyJhbGciOi.not.a.studio.key';
    await expect(loadEnv()).rejects.toThrow(/mlsk_/);
    await expect(loadEnv()).rejects.toThrow(
      /Create one under CLI & Access at .*Projects and API keys for the project tools/
    );
    // It names no length, of the value or of a secret key.
    await expect(loadEnv()).rejects.toThrow(
      /^MAGICLANE_SECRET_KEY does not look like a Magic Lane secret key, which starts with "mlsk_"\. Create one/
    );
    await expect(loadEnv()).rejects.not.toThrow(/\d+-character|characters|48/);
  });

  it('warns but loads when the key has the prefix and a wrong length', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_short';
    const mod = await loadEnv();
    expect(mod.config.MAGICLANE_SECRET_KEY).toBe('mlsk_short');
    expect(warnSpy).toHaveBeenCalledWith(
      '[WARN] MAGICLANE_SECRET_KEY does not look complete: it starts with "mlsk_", but is not as long as a secret key. ' +
        'The portal will answer 401 key_invalid if it was cut short when it was pasted.'
    );
  });

  it('fails at load when the key has a line break or a space in it, without printing the key', async () => {
    for (const key of ['mlsk_FIRSTHALF\nSECONDHALF', ' mlsk_' + 'b'.repeat(43), 'mlsk_' + 'b'.repeat(43) + '\r\n']) {
      vi.resetModules();
      process.env.MAGICLANE_SECRET_KEY = key;
      const failure = await loadEnv().then(
        () => undefined,
        (err: Error) => err.message
      );
      expect(failure, JSON.stringify(key)).toMatch(
        /^MAGICLANE_SECRET_KEY has a space or a line break in it \(character/
      );
      expect(failure, JSON.stringify(key)).not.toMatch(/FIRSTHALF|SECONDHALF|bbbb/);
    }
  });

  it('does not take the base URL from the environment', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_STYLES_API_URL = 'http://127.0.0.1:9999/apib/external/v1';
    const mod = await loadEnv();
    expect(mod.config).not.toHaveProperty('MAGICLANE_STYLES_API_URL');
    expect(Object.keys(mod.config).sort()).toEqual([
      'HTTP_TIMEOUT_SECONDS',
      'MAGICLANE_SECRET_KEY',
      'MAGICLANE_TOOLSETS',
      'VERBOSE',
    ]);
    expect(mod.config.HTTP_TIMEOUT_SECONDS).toBe(30);
  });

  it('the base URL is the developer portal constant', async () => {
    const { STYLES_API } = await import('../../src/config/constants.js');
    expect(STYLES_API.BASE_URL).toBe('https://developer.magiclane.com/apib/external/v1');
    expect(STYLES_API.BASE_URL.endsWith('/')).toBe(false);
  });

  it('rejects a non-positive timeout', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.HTTP_TIMEOUT_SECONDS = '0';
    await expect(loadEnv()).rejects.toThrow(/HTTP_TIMEOUT_SECONDS/);
  });

  it('enables every toolset when MAGICLANE_TOOLSETS is unset', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_TOOLSETS = '';
    const mod = await loadEnv();
    expect(mod.config.MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);
  });

  it('reads a MAGICLANE_TOOLSETS of only commas and spaces as unset, not as a list that names offline_maps', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_TOOLSETS = ',';
    // Before, this stopped the server: offline_maps read as named, without its keys.
    const mod = await loadEnv();
    expect(mod.config.MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);

    // Without the secret key, the portal toolsets are left out as by default, and the key is not asked for.
    expect(
      mod.parseEnvironment({
        MAGICLANE_TOOLSETS: ' , ',
        MAGICLANE_OFFLINE_MAPS_API_KEY: 'key',
        MAGICLANE_OFFLINE_MAPS_SECRET: 'secret',
      }).MAGICLANE_TOOLSETS
    ).toEqual(['offline_maps']);
  });

  it('does not write a secret key pasted into MAGICLANE_TOOLSETS into the startup error', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    const pasted = 'mlsk_' + 'Zq7Wx2Ev9Rt4Yu1Io6Pa3Sd8Fg5Hj0Kl2Zx7Cv4Bn9M';
    process.env.MAGICLANE_TOOLSETS = pasted;
    const err = (await loadEnv().catch((e: unknown) => e)) as Error;
    expect(err.name).toBe('ConfigError');
    expect(err.message).toMatch(/^MAGICLANE_TOOLSETS has an unknown name of 48 characters \(not shown\)\. /);
    expect(err.message).toContain('looks like a secret key, which belongs in MAGICLANE_SECRET_KEY.');
    // Not even lower-cased, as it was before.
    expect(err.message.toLowerCase()).not.toContain(pasted.toLowerCase().slice(5, 20));
  });

  it('reads MAGICLANE_TOOLSETS', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_TOOLSETS = 'Styles';
    const mod = await loadEnv();
    expect(mod.config.MAGICLANE_TOOLSETS).toEqual(['styles']);
  });

  it('fails at load on an unknown toolset, listing the valid names', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_TOOLSETS = 'styles,maps';
    await expect(loadEnv()).rejects.toThrow(/unknown toolset .*maps.*styles.*projects/s);
  });

  it('adds offline_maps when the API token and its secret are set', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_OFFLINE_MAPS_API_KEY = 'key';
    process.env.MAGICLANE_OFFLINE_MAPS_SECRET = 'secret';
    const mod = await loadEnv();
    expect(mod.config.MAGICLANE_TOOLSETS).toEqual(['styles', 'projects', 'offline_maps']);
  });

  it('reads the offline maps credentials from the environment it is given, not from the process', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    const { parseEnvironment } = await loadEnv();
    const key = { MAGICLANE_SECRET_KEY: 'mlsk_' + 'c'.repeat(43) };
    const credentials = { MAGICLANE_OFFLINE_MAPS_API_KEY: 'key', MAGICLANE_OFFLINE_MAPS_SECRET: 'secret' };

    // Given, while the process has none: the toolset is offered.
    delete process.env.MAGICLANE_OFFLINE_MAPS_API_KEY;
    delete process.env.MAGICLANE_OFFLINE_MAPS_SECRET;
    expect(parseEnvironment({ ...key, ...credentials }).MAGICLANE_TOOLSETS).toEqual([
      'styles',
      'projects',
      'offline_maps',
    ]);
    // Not given, while the process has them: it is not.
    Object.assign(process.env, credentials);
    expect(parseEnvironment({ ...key }).MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);
    // Half given: refused, whatever the process holds.
    expect(() => parseEnvironment({ ...key, MAGICLANE_OFFLINE_MAPS_API_KEY: 'key' })).toThrow(
      /MAGICLANE_OFFLINE_MAPS_API_KEY is set but MAGICLANE_OFFLINE_MAPS_SECRET is not/
    );
  });

  it('runs without the secret key when only the offline maps tools are offered', async () => {
    // The secret key is for the portal: a server for offline maps alone must not ask for one.
    delete process.env.MAGICLANE_SECRET_KEY;
    process.env.MAGICLANE_OFFLINE_MAPS_API_KEY = 'key';
    process.env.MAGICLANE_OFFLINE_MAPS_SECRET = 'secret';
    process.env.MAGICLANE_TOOLSETS = 'offline_maps';
    const named = await loadEnv();
    expect(named.config.MAGICLANE_TOOLSETS).toEqual(['offline_maps']);
    expect(named.config.MAGICLANE_SECRET_KEY).toBe('');

    // By default ("all", or unset) the portal toolsets are left out, as offline_maps is without its keys.
    for (const toolsets of [undefined, 'all']) {
      vi.resetModules();
      if (toolsets === undefined) delete process.env.MAGICLANE_TOOLSETS;
      else process.env.MAGICLANE_TOOLSETS = toolsets;
      const byDefault = await loadEnv();
      expect(byDefault.config.MAGICLANE_TOOLSETS, String(toolsets)).toEqual(['offline_maps']);
    }
  });

  it('fails at load when a portal toolset is named without the secret key', async () => {
    delete process.env.MAGICLANE_SECRET_KEY;
    process.env.MAGICLANE_OFFLINE_MAPS_API_KEY = 'key';
    process.env.MAGICLANE_OFFLINE_MAPS_SECRET = 'secret';
    process.env.MAGICLANE_TOOLSETS = 'styles,offline_maps';
    const err = (await loadEnv().catch((e: unknown) => e)) as Error;
    expect(err.name).toBe('ConfigError');
    expect(err.message).toMatch(/^MAGICLANE_SECRET_KEY is required: /);
    expect(err.message).toContain('Only the offline maps tools work without it');
  });

  it('reports toolsets it cannot read as such, not as a missing secret key', async () => {
    delete process.env.MAGICLANE_SECRET_KEY;
    process.env.MAGICLANE_TOOLSETS = 'maps';
    const err = (await loadEnv().catch((e: unknown) => e)) as Error;
    expect(err.message).toMatch(/^MAGICLANE_TOOLSETS has unknown toolset "maps"/);
    expect(err.message).not.toContain('MAGICLANE_SECRET_KEY is required');
  });

  it('treats an extension setting left unfilled as unset, with a warning naming it', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_FILES_DIR = '${user_config.files_dir}';
    process.env.MAGICLANE_TOOLSETS = '${user_config.toolsets}';
    const mod = await loadEnv();
    // Read as unset: every toolset (offline maps need their keys), and no files folder.
    expect(mod.config.MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);
    expect(process.env.MAGICLANE_FILES_DIR).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(
      '[WARN] MAGICLANE_FILES_DIR, MAGICLANE_TOOLSETS held an extension setting that was not filled in; treated as unset.'
    );
    // Only the whole placeholder is dropped; a value that merely contains one is kept, and checked as it is.
    const env = { MAGICLANE_FILES_DIR: 'x${user_config.files_dir}', OTHER: '${user_config.other}', UNSET: undefined };
    expect(mod.dropUnfilledSettings(env)).toEqual(['OTHER']);
    expect(env).toEqual({ MAGICLANE_FILES_DIR: 'x${user_config.files_dir}', UNSET: undefined });
  });

  it('starts with what the extension passes when only the secret key is filled in', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    const { loadConfig } = await loadEnv();
    const manifest = JSON.parse(readFileSync('manifest.json', 'utf-8')) as {
      server: { mcp_config: { env: Record<string, string> } };
      user_config: Record<string, { default?: unknown }>;
    };
    const mapping = manifest.server.mcp_config.env;
    // As the MCPB loader fills the environment: a setting the user filled in, else its default;
    // a setting with neither is passed on as the literal "${user_config.<name>}". The loader
    // fills in the system folders before the defaults, so a default's "${DOCUMENTS}" arrives
    // as that text.
    const fill = (given: Record<string, string>, useDefaults: boolean): NodeJS.ProcessEnv =>
      Object.fromEntries(
        Object.entries(mapping).map(([name, value]) => [
          name,
          value.replace(/\$\{user_config\.(\w+)\}/g, (whole, setting: string) => {
            const fallback = manifest.user_config[setting]?.default;
            return given[setting] ?? (useDefaults && fallback !== undefined ? String(fallback) : whole);
          }),
        ])
      );
    // A default names no variable but the system folders, which the server fills in itself.
    for (const [setting, { default: fallback }] of Object.entries(manifest.user_config)) {
      const others = String(fallback ?? '').replace(/\$\{(HOME|DESKTOP|DOCUMENTS|DOWNLOADS)\}/g, '');
      expect(others, setting).not.toContain('${');
    }
    // The file tools stay in the user's Documents folder unless the user chooses another.
    expect(manifest.user_config.files_dir.default).toBe('${DOCUMENTS}');
    // Every setting the environment uses has a default, so nothing is left unfilled.
    const used = Object.values(mapping).flatMap((v) => [...v.matchAll(/\$\{user_config\.(\w+)\}/g)].map((m) => m[1]));
    for (const setting of used) expect(manifest.user_config[setting], setting).toHaveProperty('default');

    const key = 'mlsk_' + 'c'.repeat(43);
    const home = mkdtempSync(join(tmpdir(), 'devkit-home-'));
    mkdirSync(join(home, 'Documents'));
    const filled = fill({ secret_key: key }, true);
    expect(filled.MAGICLANE_FILES_DIR).toBe('${DOCUMENTS}');
    expect(loadConfig(filled, home).MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);
    expect(filled.MAGICLANE_FILES_DIR).toBe(join(home, 'Documents'));
    expect(warnSpy).not.toHaveBeenCalled();
    // With nothing filled in at all, the offline maps toolset alone is not offered and the server stops for the key, not the folder.
    expect(() => loadConfig(fill({}, true), home)).toThrow(/MAGICLANE_SECRET_KEY is required/);
    // And without the defaults, the leftovers read as unset instead of stopping the server.
    expect(loadConfig(fill({ secret_key: key }, false)).MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);
  });

  it('asks for the home folder only when MAGICLANE_FILES_DIR names a system folder', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    // A user with no home folder: HOME unset and no passwd entry, as in some containers.
    vi.doMock('node:os', async (original) => ({
      ...(await original<typeof import('node:os')>()),
      homedir: () => {
        throw new Error('no home folder');
      },
    }));
    try {
      // Loading the module starts the configuration, as the server does.
      const { expandSystemFolders, loadConfig } = await loadEnv();
      expect(loadConfig({ ...process.env }).MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);
      expect(expandSystemFolders({ MAGICLANE_FILES_DIR: 'src' })).toBeUndefined();
      // Only a name to fill in needs it.
      expect(() => expandSystemFolders({ MAGICLANE_FILES_DIR: '${HOME}' })).toThrow('no home folder');
    } finally {
      vi.doUnmock('node:os');
    }
  });

  it('fills in a system folder left in MAGICLANE_FILES_DIR, and never drops the folder when it is not there', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    const { expandSystemFolders, loadConfig } = await loadEnv();
    const home = mkdtempSync(join(tmpdir(), 'devkit-home-'));
    mkdirSync(join(home, 'Downloads'));

    // Each name has its place under the home folder; other text is kept.
    const env: NodeJS.ProcessEnv = { MAGICLANE_FILES_DIR: '${HOME}' };
    expect(expandSystemFolders(env, home)).toBeUndefined();
    expect(env.MAGICLANE_FILES_DIR).toBe(join(home));
    env.MAGICLANE_FILES_DIR = '${DOWNLOADS}';
    expect(expandSystemFolders(env, home)).toBeUndefined();
    expect(env.MAGICLANE_FILES_DIR).toBe(join(home, 'Downloads'));

    // A path with no such name, or no value at all, is left as it is.
    const plain: NodeJS.ProcessEnv = { MAGICLANE_FILES_DIR: 'src' };
    expect(expandSystemFolders(plain, home)).toBeUndefined();
    expect(plain.MAGICLANE_FILES_DIR).toBe('src');
    expect(expandSystemFolders({})).toBeUndefined();

    // The extension's default, with no Documents folder under the home folder: the folder is
    // made and the file tools stay in it. Read as unset, they could use any path.
    const documents = join(home, 'Documents');
    const missing: NodeJS.ProcessEnv = { ...process.env, MAGICLANE_FILES_DIR: '${DOCUMENTS}' };
    expect(loadConfig(missing, home).MAGICLANE_TOOLSETS).toEqual(['styles', 'projects']);
    expect(missing.MAGICLANE_FILES_DIR).toBe(documents);
    expect(statSync(documents).isDirectory()).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      `[WARN] MAGICLANE_FILES_DIR is the extension's default, and ${documents} was not there: it was created, and the ` +
        'file tools read and write only in it. If your documents are kept elsewhere, choose that folder in the ' +
        'extension settings.'
    );
    // Once it is there, nothing is said.
    const again: NodeJS.ProcessEnv = { MAGICLANE_FILES_DIR: '${DOCUMENTS}' };
    expect(expandSystemFolders(again, home)).toBeUndefined();
    expect(again.MAGICLANE_FILES_DIR).toBe(documents);

    // Any other folder that is not there is not made: the server stops, as for a path that names none.
    const other: NodeJS.ProcessEnv = { ...process.env, MAGICLANE_FILES_DIR: '${HOME}/styles' };
    expect(() => loadConfig(other, home)).toThrow(
      /MAGICLANE_FILES_DIR must name a folder that exists; ".*styles" does not exist\./
    );
    expect(existsSync(join(home, 'styles'))).toBe(false);
    const desktop: NodeJS.ProcessEnv = { MAGICLANE_FILES_DIR: '${DESKTOP}' };
    expect(expandSystemFolders(desktop, home)).toBeUndefined();
    expect(desktop.MAGICLANE_FILES_DIR).toBe(join(home, 'Desktop'));
    expect(existsSync(join(home, 'Desktop'))).toBe(false);

    // A default folder that cannot be made, or whose name is taken by a file, stops the server too.
    const file = join(home, 'a-file');
    writeFileSync(file, '');
    const blocked: NodeJS.ProcessEnv = { ...process.env, MAGICLANE_FILES_DIR: '${DOCUMENTS}' };
    expect(() => loadConfig(blocked, file)).toThrow(/MAGICLANE_FILES_DIR must name a folder that exists/);
    const taken = mkdtempSync(join(tmpdir(), 'devkit-home-'));
    writeFileSync(join(taken, 'Documents'), '');
    const inTheWay: NodeJS.ProcessEnv = { ...process.env, MAGICLANE_FILES_DIR: '${DOCUMENTS}' };
    expect(() => loadConfig(inTheWay, taken)).toThrow(
      /MAGICLANE_FILES_DIR must name a folder that exists; ".*Documents" is not a folder\./
    );
  });

  it('fails at load when MAGICLANE_FILES_DIR names no folder', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_FILES_DIR = join('no', 'such', 'folder');
    await expect(loadEnv()).rejects.toThrow(
      /MAGICLANE_FILES_DIR must name a folder that exists; ".*folder" does not exist\./
    );
    vi.resetModules();
    process.env.MAGICLANE_FILES_DIR = 'src';
    await expect(loadEnv()).resolves.toBeDefined();
  });

  it('fails at load when offline_maps is chosen without its credentials', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_TOOLSETS = 'offline_maps';
    await expect(loadEnv()).rejects.toThrow(/MAGICLANE_OFFLINE_MAPS_API_KEY/);
  });

  it('fails at load when only one of the two offline maps credentials is set', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_OFFLINE_MAPS_API_KEY = 'key';
    await expect(loadEnv()).rejects.toThrow(
      /MAGICLANE_OFFLINE_MAPS_API_KEY is set but MAGICLANE_OFFLINE_MAPS_SECRET is not/
    );
  });

  it('fails at load when an offline maps credential has a line break in it, without printing it', async () => {
    process.env.MAGICLANE_SECRET_KEY = 'mlsk_' + 'b'.repeat(43);
    process.env.MAGICLANE_OFFLINE_MAPS_API_KEY = 'TOKEN\nSECONDLINE';
    process.env.MAGICLANE_OFFLINE_MAPS_SECRET = 'TOPSECRET';
    const failure = await loadEnv().then(
      () => undefined,
      (err: Error) => err.message
    );
    expect(failure).toContain('MAGICLANE_OFFLINE_MAPS_API_KEY has a space or a line break in it (character 6 of 16)');
    expect(failure).not.toMatch(/TOKEN|SECONDLINE|TOPSECRET/);
  });
});
