/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What goes out: `npm run build` (package.json, rollup.config.js) makes the two bundles and
 * nothing else, and fails on an import the published package could not load; and npm publishes
 * only the tarball that `npm run release` checked, never the project folder.
 */
// cspell:ignore onwarn
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rollup } from 'rollup';
import type { Plugin, RollupOptions } from 'rollup';
import { afterEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const pkg = JSON.parse(read('package.json')) as { name: string; version: string; scripts: Record<string, string> };

/** The two bundle configurations of rollup.config.js, as `rollup -c` reads them. */
const rollupConfigs = async (): Promise<RollupOptions[]> => {
  // Imported by a URL held in a variable: the config is plain JavaScript, with no types of its own.
  const config = pathToFileURL(join(root, 'rollup.config.js')).href;
  return ((await import(config)) as { default: RollupOptions[] }).default;
};

describe('npm run build', () => {
  const made: string[] = [];
  afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  /** Writes one entry module to a new folder and returns its path. */
  const entry = (lines: string[]): string => {
    const dir = mkdtempSync(join(tmpdir(), 'rollup-test-'));
    made.push(dir);
    const file = join(dir, 'entry.js');
    writeFileSync(file, `${lines.join('\n')}\n`);
    return file;
  };

  it('checks the types and writes no declarations, which nothing could import', () => {
    expect(pkg.scripts['build:ts']).toBe('tsc --noEmit');
    expect(pkg.scripts.build).toBe('npm run build:ts && npm run build:rollup');
  });

  it('fails on an import of a package that is not in "dependencies", in both bundles', async () => {
    const configs = await rollupConfigs();
    expect(configs).toHaveLength(2);
    // A dev dependency: installed here, so every check of src/ passes, but not where the server runs.
    const input = entry(["import globals from 'globals';", 'export const names = Object.keys(globals);']);
    for (const { external, onwarn } of configs) {
      await expect(rollup({ input, external, onwarn })).rejects.toThrow(
        /^"globals" is imported by .*entry\.js, but it is not in the dependencies of package\.json, so the built server could not load it\. Add it to "dependencies", or do not import it\.$/
      );
    }
  });

  it('fails the same way through the TypeScript plugin, which resolves no package', async () => {
    const [{ external, onwarn, plugins }] = await rollupConfigs();
    const version = join(root, 'src', 'version.ts');
    // The import is added after the plugin has compiled the file, as if the source had it. The
    // plugin's resolver is asked for it, as for every import of src/, and finds no file of src/.
    const addImport = {
      name: 'add-import',
      transform: (code: string, id: string) =>
        id === version ? `import globals from 'globals';\nexport const names = Object.keys(globals);\n${code}` : null,
    };
    await expect(
      rollup({ input: version, external, onwarn, plugins: [...(plugins as Plugin[]), addImport] })
    ).rejects.toThrow(`"globals" is imported by ${join('src', 'version.ts')}, but it is not in the dependencies`);
  });

  it('builds what the package can load: its dependencies, their deep imports and Node built-ins', async () => {
    const [{ external, onwarn }] = await rollupConfigs();
    const input = entry([
      "import { z } from 'zod';",
      "import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';",
      "import { readFileSync } from 'node:fs';",
      "import { join } from 'path';",
      'export const used = [z, McpServer, readFileSync, join];',
    ]);
    const bundle = await rollup({ input, external, onwarn });
    const { output } = await bundle.generate({ format: 'esm' });
    await bundle.close();
    expect(output[0].imports).toEqual(['zod', '@modelcontextprotocol/sdk/server/mcp.js', 'node:fs', 'path']);
  });

  it('passes every other warning on to rollup', async () => {
    const [{ external, onwarn }] = await rollupConfigs();
    expect(onwarn).toBeTypeOf('function');
    const passed: unknown[] = [];
    // rollup warns of eval.
    const input = entry(["export const two = eval('1 + 1');"]);
    const bundle = await rollup({ input, external, onwarn: (warning) => onwarn?.(warning, (log) => passed.push(log)) });
    const { output } = await bundle.generate({ format: 'esm' });
    await bundle.close();
    expect(passed).toEqual([expect.objectContaining({ code: 'EVAL' })]);
    expect(output[0].code).toContain("eval('1 + 1')");
  });
});

describe('npm run release', () => {
  it('starts both bundles on the production install before it packs, and builds no .mcpb', () => {
    const release = read('scripts/release.js');
    const at = (text: string): number => {
      const index = release.indexOf(text);
      expect(index, text).toBeGreaterThan(-1);
      return index;
    };
    expect(at("run('node scripts/smoke.mjs');")).toBeGreaterThan(at("run('npm ci --omit=dev --ignore-scripts');"));
    expect(at("run('node scripts/smoke.mjs');")).toBeLessThan(at("execSync('npm pack --ignore-scripts --json'"));
    // The Claude Desktop extension is built and attached to the release by the Build MCPB workflow.
    expect(release).not.toMatch(/mcpb@|\bpack \. /);
    const workflow = read('.github/workflows/build-mcpb.yml');
    expect(workflow).toContain('node scripts/smoke.mjs');
    expect(workflow).toContain('gh release upload');
  });

  it('attaches the .mcpb for a published release and for the push of its tag, which waits for the release', () => {
    const workflow = read('.github/workflows/build-mcpb.yml');
    expect(workflow).toMatch(/push:\n\s+branches: \[main\]\n(?:\s+#.*\n)*\s+tags: \['v\*'\]/);
    expect(workflow).toMatch(/release:\n\s+types: \[published\]/);
    // The tag comes from either event, and only a tag makes the attach job run.
    expect(workflow).toContain('tag="${GITHUB_REF#refs/tags/}"');
    expect(workflow).toContain("if: needs.build.outputs.tag != ''");
    expect(workflow).toContain('gh release view "$TAG_NAME"');
    // The file is attached once: an upload never replaces one, which a second pack (other bytes) would.
    expect(workflow).toContain('grep -qxF "$FILE"');
    expect(workflow).toContain('gh release upload "$TAG_NAME" "$FILE" ||');
    expect(workflow).not.toMatch(/gh release upload [^\n]*--clobber/);
    // A tag's run is never cancelled by a later one, so both triggers reach the attach job.
    expect(workflow).toContain("!startsWith(github.ref, 'refs/tags/')");
  });

  it('builds the Docker image on Node 22, like the package, pinned by digest', () => {
    expect(read('Dockerfile')).toMatch(/^ARG NODE_IMAGE=node:22\.\d+\.\d+-slim@sha256:[0-9a-f]{64}$/m);
  });
});

describe('npm publish', () => {
  /** The name npm pack gives the tarball: the scope's @ dropped and its / made a -. */
  const tarball = `magiclane-mcp-devkit-server-${pkg.version}.tgz`;

  it('refuses to publish the project folder, and names the checked tarball to publish instead', () => {
    // npm runs prepublishOnly only when it publishes a folder: `npm publish <tarball>` runs no scripts.
    expect(pkg.scripts.prepublishOnly).toBe('node scripts/refuse-folder-publish.mjs');
    const result = spawnSync(process.execPath, [join(root, 'scripts', 'refuse-folder-publish.mjs')], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr.trim().split(/\r?\n/)).toEqual([
      '[publish] Publishing the project folder is refused: it would skip the checks of the release.',
      `[publish] Run npm run release, then publish the tarball it checked: npm publish ${tarball}`,
    ]);
  });

  it('leaves the publish to the tarball npm run release packs, under the name the refusal gives', () => {
    const release = read('scripts/release.js');
    // npm pack never runs prepublishOnly, so the refusal cannot stop the release. --ignore-scripts
    // keeps prepare and prepack from running there: dist/ is already built and checked.
    expect(release).toContain("execSync('npm pack --ignore-scripts --json'");
    expect(release).toContain("const tarball = `${pkg.name.replace(/^@/, '').replace('/', '-')}-${pkg.version}.tgz`;");
    expect(release).toContain('npm publish ${tarball}');
    expect(pkg.name).toBe('@magiclane/mcp-devkit-server');
  });
});
