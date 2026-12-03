# Contributing

Thank you for helping to improve the Magic Lane MCP DevKit Server. This page says how to build, test and change it. By taking part you agree to the [Code of Conduct](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/CODE_OF_CONDUCT.md).

## Reporting a problem

- **A bug or a missing feature:** open a [GitHub issue](https://github.com/magiclane/magiclane-mcp-devkit-server/issues). Say which client and transport you use (stdio or HTTP), the tool you called, and the error with its `code` and `request_id`. Set `VERBOSE=true` to get a log line for every tool call.
- **A security problem:** do not open an issue. Follow [SECURITY.md](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/SECURITY.md).
- Never put a secret key, an API key or an offline maps token in an issue, a log or a pull request. Remove them from anything you paste.

## Setting up

You need Node.js 22.13 or newer to develop (the server itself runs on 22.12) and npm.

```bash
git clone https://github.com/magiclane/magiclane-mcp-devkit-server.git
cd magiclane-mcp-devkit-server
npm install
npm run build
npm test
```

The unit tests need no key and no network. To run the server or the live tests, copy `.env.example` to `.env` and fill in your own keys; the file is ignored by git. Only the npm scripts, the Inspector launchers and the tests read it: the server itself never reads a `.env` file.

## Commands

| Command                                   | What it does                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| `npm run build`                           | Type-checks, then builds `dist/`: the two commands, stdio and HTTP.      |
| `npm run dev` / `npm run dev:http`        | Runs the stdio or the HTTP server from source.                           |
| `npm start` / `npm run start:http`        | Runs the built stdio or HTTP server.                                     |
| `npm test` / `npm run test:watch`         | Runs the tests once, or again on every change.                           |
| `npm run test:coverage`                   | Runs the tests with the coverage report; 100% is enforced.               |
| `npm run type-check`                      | Checks the types of `src` and `test`.                                    |
| `npm run lint` / `npm run lint:fix`       | ESLint with the Prettier rules; a warning fails it.                      |
| `npm run format`                          | Prettier over the whole project.                                         |
| `npm run spellcheck`                      | cspell over Markdown and TypeScript.                                     |
| `npm run check`                           | Everything a change must pass: types, lint, format, spelling and tests.  |
| `npm run inspect:dev`                     | The MCP Inspector web UI against the stdio server from source.           |
| `npm run inspect:dev:cli`                 | The Inspector CLI: lists the tools of the stdio server, no browser.      |
| `npm run inspect:dev:http`                | The HTTP server from source with the Inspector web UI.                   |
| `npm run inspect:http:cli`                | Lists the tools of an HTTP server that is already running.               |
| `npm run schema:check` / `schema:refresh` | Compares the bundled style schema with the published one, or updates it. |

The build fails on an import of a package that is not in `dependencies`: the built server would not start where only those are installed (npx, the `.mcpb`, the Docker image).

The Inspector launchers need Node.js 22.19 or newer. They keep every key off the command line: do the same in anything you add.

The maintainers release with `npm run release`, which runs the checks, builds, starts both bundles on a production install and packs the npm tarball, and publishes nothing. Publishing a GitHub release, with a tag `v` plus the version, runs the Build MCPB workflow, which builds the Claude Desktop extension (`.mcpb`) and attaches it to the release; the workflow also runs on the push of that tag, which a release published with a new tag makes, and attaches the file then if the release does not have it yet (when both run, the file attached first stays), and it runs as a check on every push and pull request to `main`. No Docker image is published: to check one you built (`docker build -t magiclane-mcp-devkit .`), run `node scripts/smoke.mjs --image magiclane-mcp-devkit`, which starts both servers in containers it removes afterwards. The tarball carries an `npm-shrinkwrap.json` made from the production part of `package-lock.json`, so `npx` installs the dependency versions the release checked. npm 12 no longer packs or honours that file, so run the release with npm 10 or 11, the npm that Node 22 and 24 ship: with npm 12 it stops before anything is published. `npm publish` in the project folder is refused: what is published is the tarball `npm run release` checked.

## Tests

- The tests mirror `src/` under `test/`. Services are tested with the scripted `fetch` in `test/fixtures/fake-fetch.ts`, tools with a mocked service, and both servers end to end against the fakes in `test/integration/`.
- Coverage is 100% of statements, branches, functions and lines, and the test run fails below it. Test new code; remove a fallback that cannot run rather than exclude it.
- A test must not depend on your `.env`: one that relies on an environment variable sets or deletes it itself.
- `test/integration/api-integration.test.ts` reads from the live services with the keys in your `.env`, and is skipped without them. It never writes: the API cannot delete what a test would create.

## Making a change

1. Open an issue first for anything larger than a fix, so the approach can be agreed before the work.
2. Follow the code that is there: one tool per file in `src/tools/<toolset>/`, its input and output schemas in `src/schemas/<toolset>/`, the API call in `src/services/`. `AGENTS.md` describes the layout and the patterns, and `CLAUDE.md` lists the project's conventions; both are written for coding agents and read as well by people.
3. Keep to the style the linter checks: strict TypeScript with no `any`, ES modules with `.js` in relative imports, single quotes, 2 spaces, lines of at most 120 characters, and JSDoc on every function.
4. Add tests with the change, and update the documentation it touches: the README, the guides in `docs/`, `CHANGELOG.md` and `manifest.json` (`npm run sync:manifest`).
5. Run `npm run check` before you commit. A pre-commit hook formats and lints the files you staged.
6. Write the commit subject as one sentence that says what changed, in the imperative ("Refuse a path that leaves the files folder"), with the details as a list under it.

A change that touches keys, file paths, logging or the HTTP server's checks needs particular care: read "Project Conventions" in `CLAUDE.md` first, and say in the pull request what you checked.

## License

The project is licensed under the [Apache License, Version 2.0](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/LICENSE), and contributions are accepted under the same license. [`REUSE.toml`](https://github.com/magiclane/magiclane-mcp-devkit-server/blob/HEAD/REUSE.toml) gives the license of every file; a new source file starts with the same two SPDX lines as the files beside it. The Magic Lane name, logo and icon are trademarks and are not covered by that license.
