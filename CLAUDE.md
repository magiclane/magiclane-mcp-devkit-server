# Magic Lane MCP DevKit Server - Claude Development Guide

This file contains essential information for Claude when working with the Magic Lane MCP DevKit Server project. Claude automatically pulls this into context for all conversations.

## Quick Commands

```bash
# Development
npm install                    # Install dependencies
npm run build                  # Build TypeScript -> dist/ (tsc type check + rollup bundles; dist/ holds the two bundles and their maps)
npm run dev                    # Start stdio server from source (tsx)
npm run dev:http               # Start HTTP server from source
npm run watch                  # Auto-restart the stdio server on changes
npm start                      # Run the compiled stdio server
npm run start:http             # Run the compiled HTTP server
npm run inspect:dev            # MCP Inspector against the source

# Testing
npm test                       # Run full test suite (Vitest)
npm run test:watch             # Auto-rerun tests on changes
npm run test:ui                # Open Vitest UI
npm run test:coverage          # Generate coverage report (100% is enforced)
npm run type-check             # TypeScript validation of src + test
npm run lint                   # ESLint + Prettier rules; a warning fails it
npm run spellcheck             # cspell over Markdown and TypeScript
npm run check                  # type-check + lint + format check + spellcheck + manifest + tests with 100% coverage,
                               #   stops at the first failure

# Maintenance
npm run clean                  # Remove build directory
npm run clean:deep             # Also node_modules, the git hooks and release leftovers (.tgz, .mcpb, a shrinkwrap); never .env; npm ci after
npm run format                 # Prettier over the whole project
npm run schema:refresh         # Re-download the engine style schema into src/resources/
npm run schema:check           # Compare the bundled schema with the published one; writes nothing

# Release (maintainers)
npm run release                # Checks, builds, starts the bundles and packs the npm .tgz (with npm-shrinkwrap.json); publishes nothing
npm publish magiclane-mcp-devkit-server-<version>.tgz   # Then by hand: publishes that checked tarball (needs npm login)
```

`npm run release` needs a clean checkout and a CHANGELOG.md entry for the version dated today. Before it packs, it starts both bundles on the production install with a fake key (`scripts/smoke.mjs`: `initialize` and `tools/list` over stdio, `GET /health` over HTTP). It ends by printing the two manual steps: `npm publish` of the tarball it built, and a GitHub release `v<version>` from the same commit. Publishing that release runs the Build MCPB workflow (`.github/workflows/build-mcpb.yml`), which checks, builds and starts the bundles, packs the Claude Desktop extension (`.mcpb`) with the pinned mcpb 2.1.2 and attaches it to the release; it refuses a tag other than `v` plus the version in `package.json`. It also runs on the push of such a tag, which a release published with a new tag makes, and its attach job then waits up to 5 minutes for the release: so the file is attached even when GitHub starts no run for the release itself, as happened for 1.0.0. When both run, they run one after the other (one concurrency group), and the second finds the file attached and leaves it: a second pack has other bytes, since mcpb stamps the time of packing, so replacing it would change the checksum the release shows. The upload never uses `--clobber`; to replace the file, delete it from the release and re-run the attach job. On pushes and pull requests to `main` the same workflow runs as a check and keeps the `.mcpb` as an artifact. Its actions are pinned by commit, and only the job that attaches the file may write to the repository. No Docker image is published; the Dockerfile pins its Node 22 base by version and digest (`NODE_IMAGE`), and `node scripts/smoke.mjs --image <name>` starts both servers of an image built from it, each in a container removed when its check ends. Publish the tarball, not the folder, so what goes out is exactly what was checked. `npm publish` in the project folder is refused by `prepublishOnly` (`scripts/refuse-folder-publish.mjs`), which names the tarball to publish. A tarball publish runs no scripts, and `npm pack` never runs `prepublishOnly`, so neither the release nor `npm publish <tgz>` is affected.

The npm tarball pins its dependencies with an `npm-shrinkwrap.json`: the production part of `package-lock.json` (`scripts/shrinkwrap.mjs`), the set that `npm run check` and `npm audit --omit=dev` checked. npm never publishes `package-lock.json` and ignores an installed package's lockfile, but honours its shrinkwrap (the registry marks such a package `_hasShrinkwrap`), so `npx` installs exactly those versions. npm 12 no longer packs or honours `npm-shrinkwrap.json`: the pin holds for npm 10 and 11 (what Node 22 and 24 ship), and a release run with npm 12 stops at the check that the tarball holds the file. `packedTarball` reads `npm pack --json` in both shapes (an array up to npm 11, an object keyed by the package name from npm 12). The release writes the file just before `npm pack`, stops when the tarball does not hold it, and removes it before restoring the dev install: npm would install from it, and it has no dev dependencies. It is in `files` for that reason; never commit one.

`npm run build` fails on an import of a package that is not in `dependencies`: the `onwarn` of `rollup.config.js` throws on `UNRESOLVED_IMPORT`, so a bundle that would not start where only the dependencies are installed (npx, the `.mcpb`, the Docker image) is never built. `test/scripts/release.test.ts` tests it, through the real TypeScript plugin too. Never add a node-resolve plugin: that check would go away.

## Project Structure

```
|-- src/
|   |-- devkit-server.ts              # MCP server, stdio transport
|   |-- devkit-server-http.ts         # MCP server, Streamable HTTP transport (stateless, per-request server)
|   |-- config-problem-server.ts      # What the stdio server runs when the configuration has a problem: only configuration_status, which says what is wrong
|   |-- bin/                          # The two commands: devkit-server.ts and devkit-server-http.ts call main() of the module above them, and do nothing else
|   |-- version.ts                    # Package name/version from package.json
|   |-- config/
|   |   |-- env.ts                    # Zod-validated env: MAGICLANE_SECRET_KEY (mlsk_ prefix check), timeout, VERBOSE, MAGICLANE_TOOLSETS,
|   |   |                             #   and the offline maps credentials (MAGICLANE_OFFLINE_MAPS_API_KEY, MAGICLANE_OFFLINE_MAPS_SECRET)
|   |   |-- toolsets.ts               # TOOLSETS (styles, projects, offline_maps), parseToolsets, effectiveToolsets
|   |   |-- secrets.ts                # secretProblem (a secret must be fit for a request header), redactSecrets (for log lines)
|   |   |-- constants.ts              # STYLES_API routes, PORTAL_API (projects/keys), HTTP_CONFIG, RATE_LIMITS, STYLE/PROJECT/API_KEY_LIMITS, STYLE_VALIDATION
|   |   +-- instructions.ts           # Server `instructions` (what it cannot do, style format traps) + get_style's dataFormat note
|   |-- tools/
|   |   |-- base-tool.ts              # Abstract base: registration, parseInput (refine-aware), response helpers
|   |   |-- index.ts                  # createTools({ localFiles, toolsets }): the registry both entry points use
|   |   |-- styles/                   # styles toolset: index.ts (createStyleTools) + list-styles, list-templates,
|   |   |                             #   get-style, download-style, create-style, update-style, edit-style-details,
|   |   |                             #   validate-style, get-style-reference
|   |   |-- projects/                 # projects toolset: index.ts (createProjectTools) + list/get/create/update-project,
|   |   |                             #   list/get/create/rename-api-key
|   |   +-- offline-maps/             # offline_maps toolset: index.ts (createOfflineMapTools) + list-offline-map-versions,
|   |                                 #   list-offline-maps, download-offline-map (stdio only)
|   |-- schemas/                      # Zod schemas, one folder per toolset: input schemas (*-parameters.ts) and output schemas (*-results.ts)
|   |   |-- styles/                   # style-parameters.ts (shared pieces, write limits, openObject, resultObject), style-results.ts,
|   |   |                             #   one <tool>-parameters.ts per style tool (create-style, update-style, validate-style, ...)
|   |   |-- projects/                 # project-parameters.ts, api-key-parameters.ts, project-results.ts
|   |   +-- offline-maps/             # offline-maps-parameters.ts, offline-maps-results.ts
|   |-- services/
|   |   |-- styles.ts                 # list/get/create/replace/patch against the Styles Access API
|   |   |-- templates.ts              # template list, flattened
|   |   |-- projects.ts               # list/get/create/update projects (External API v1)
|   |   |-- api-keys.ts               # list/get/create/rename API keys; masking, revealToken, tokenPath (0600)
|   |   |-- offline-maps.ts           # map versions, catalog (cached up to 10 min, at most CATALOG_CACHE_MAX_ENTRIES = 20; filtered),
|   |   |                             #   resumable verified map download
|   |   |-- style-download.ts         # json / proto download, to disk or inline
|   |   |-- style-files.ts            # reads a style JSON file (BOM-tolerant, a regular file of at most 40 MiB holding a JSON object) for validate_style and the path saves:
|   |   |                             #   looked at by path, opened once without waiting on a pipe, checked again through the handle, and read through it
|   |   |                             #   in 1 MiB reads, stopping just past 40 MiB whatever size the system reports
|   |   |-- style-docs.ts             # reference pages read live from the website (.md), cleaned, cached 1 h in memory
|   |   +-- style-validation.ts       # ajv validator over the bundled schema (top-level additionalProperties relaxed); every problem up to STYLE_VALIDATION.FULL_REPORT_MAX_VALUES values, the first one beyond
|   |-- types/
|   |   |-- index.ts                  # ErrorResponse, isErrorResponse, LocalErrorCode
|   |   |-- styles.ts                 # Wire types of the Styles Access API (mirror of the API)
|   |   |-- projects.ts               # Wire types of projects and API keys (External API v1)
|   |   +-- offline-maps.ts           # Wire types of the Offline Maps API
|   |-- utils/
|   |   |-- requests.ts               # portalJson / portalBinary: auth, X-Request-Id, lenient JSON, retries, 429 waits, pacing
|   |   |-- offline-requests.ts       # Offline Maps API client: token + secret header, plain-text errors, one retry
|   |   |-- portal-errors.ts          # Portal error code -> model-facing sentence
|   |   |-- rate-limiter.ts           # Sliding windows: 100 reads / 25 writes per minute per process; a slot is booked before the wait, retries take one too;
|   |   |                             #   on a monotonic clock (performance.now), so a wall clock set back does not block requests
|   |   |-- refusals.ts               # HTTP server: FailedKeyLimit (refused requests per address), ConnectionLimit (open connections), LogThrottle (warnings per minute)
|   |   |-- local-paths.ts            # A path from a tool call: no network or device paths (Windows), no `~` shorthand, no silent replacement of a file,
|   |   |                             #   no write that can be seen to fail
|   |   |-- summarize-args.ts         # Tool arguments as one short log line, in printable ASCII; SECRET_ARGS are masked
|   |   |-- call-signal.ts            # The cancellation signal of the tool call that is running, for the requests it makes
|   |   |-- untrusted-text.ts         # Text other people wrote: withoutHiddenCharacters, cleanResult (every tool result), quotedName (a name cut short and quoted for a sentence)
|   |   |-- errors.ts                 # errorMessage (for the log) and errorKind (an error's name and code, for answers)
|   |   |-- dates.ts                  # epoch seconds -> ISO, "never published"
|   |   +-- logger.ts                 # stderr logger: info and debug gated by VERBOSE, warnings and errors always printed; loggedName, loggedText,
|   |                                 #   asciiJson and MAX_LOGGED_NAME write text from outside the server into a line: cut short, quoted, printable ASCII
|   +-- resources/
|       |-- engine-style.schema.json  # Bundled copy of the published engine style schema (inlined into dist/)
|       |-- style-essentials.ts       # The built-in style editing essentials (Markdown, one string per line)
|       +-- index.ts                  # MCP resources: the schema, the template list and the magiclane://docs/<slug> pages
|-- test/                             # Mirrors src/. fixtures/ has scripted fetch + sample data;
|                                     #   integration/fake-styles-api.ts and fake-projects-api.ts are express fakes
+-- docs/                             # Client setup guides
```

## Core Architecture

- **MCP Server**: TypeScript class-based implementation using `@modelcontextprotocol/sdk`, with a stdio server (`devkit-server.ts`) and a stateless Streamable HTTP server (`devkit-server-http.ts`), each started by its command in `src/bin/`
- **Tool Pattern**: Abstract `BaseTool` class extended by concrete tool implementations; every tool has an input schema and an output schema
- **Twenty Tools in three toolsets** (`config/toolsets.ts`, chosen with `MAGICLANE_TOOLSETS`):
  - `styles` (9): list_styles, list_templates, get_style, download_style, create_style, update_style, edit_style_details, validate_style, get_style_reference
  - `projects` (8): list_projects, get_project, create_project, update_project, list_api_keys, get_api_key, create_api_key, rename_api_key
  - `offline_maps` (3): list_offline_map_versions, list_offline_maps, download_offline_map
- **Resources**: the engine style schema, the template list and the style reference pages (`resources/index.ts`), with the `styles` toolset only
- **Validation**: Zod 4 schemas for runtime type safety, input validation and advertised output schemas
- **API Integration**: the developer portal (Styles Access API, External API v1) through `utils/requests.ts`, and the Offline Maps API through `utils/offline-requests.ts`, both on native `fetch`
- **Testing**: Vitest with 100% coverage (tools, services, schemas, utils, both entry points)

## Code Style Guidelines

- **TypeScript**: Strict mode enabled, full type safety required; no `any` in `src/` (lint error)
- **Imports**: Use ES modules (`import/export`) with `.js` extensions in relative imports (NodeNext), `import type` for types
- **Naming**: camelCase variables, PascalCase types, kebab-case files, snake_case tool names
- **Indentation**: 2 spaces
- **Quotes**: Single quotes preferred
- **Line length**: 120 characters max (Prettier)
- **Line endings**: LF (`.gitattributes` makes every checkout LF, Windows included)
- **JSDoc**: Comprehensive documentation for all functions
- **No deprecated APIs**: `@typescript-eslint/no-deprecated` is on; Zod 4 names (`ZodType`, `z.guid()`, `openObject()`)

## Development Workflow

### When Adding New Features

1. **Plan first**: Write a plan before coding
2. **Schema validation**: Define Zod schemas for the input (`schemas/<toolset>/<module>-parameters.ts`) and the result (`schemas/<toolset>/<module>-results.ts`)
3. **Tool class**: Create a new tool extending BaseTool in `src/tools/<toolset>/`
4. **Service layer**: Implement the API call in the appropriate service file
5. **Tool registration**: Add the tool to its toolset's `index.ts` builder (`createTools` in `src/tools/index.ts` picks the toolsets)
6. **Error handling**: Return `ErrorResponse` from services, `errorResponse()` from tools
7. **Tests**: Write Vitest tests for tools, services and schemas; coverage must stay at 100%
8. **Documentation**: Update JSDoc comments, README, CHANGELOG and `manifest.json`

### When Adding a Portal Module

Keep one service file per module, one tool per route, put its tools in their own folder `src/tools/<module>/` with an `index.ts` builder, and call it for the module's toolset in `src/tools/index.ts` so both transports pick them up. Tool tests mirror it in `test/tools/<module>/`.

1. Add the module's routes to `src/config/constants.ts` (`PORTAL_API`).
2. Add `src/types/<module>.ts` for its wire types, a folder `src/schemas/<module>/` with `<module>-parameters.ts` for the tool inputs and `<module>-results.ts` for what each tool returns (every tool has an output schema).
3. Add `src/services/<module>.ts` using `portalJson` / `portalBinary` from `src/utils/requests.ts`, so it inherits request ids, retries, pacing and the error vocabulary.
4. Add a folder `src/tools/<module>/` with one `<verb>-<noun>-tool.ts` per route and an `index.ts` that builds them. Add the module's toolset name to `TOOLSETS` in `src/config/toolsets.ts`, call the folder's builder for that toolset in `src/tools/index.ts`, and add what the module can and cannot do to `buildServerInstructions` in `src/config/instructions.ts`.
5. Mirror the files under `test/` (tool tests in `test/tools/<module>/`) and extend `test/integration/fake-styles-api.ts` (or add a sibling fake) for the end-to-end test.

The offline maps module (`services/offline-maps.ts`, `utils/offline-requests.ts`) shows a module on another API with its own credentials. The projects and API keys module (`services/projects.ts`, `services/api-keys.ts`, `test/integration/fake-projects-api.ts`) is a worked example of these steps. The wire types of each module are in `src/types/`; the behaviour they cannot express is in the conventions below.

### Tool Implementation Pattern

```typescript
// 1. Extend BaseTool abstract class, with an input and an output schema
export class ExampleTool extends BaseTool<typeof ExampleParametersSchema, typeof ExampleResultSchema> {
  readonly name = 'example_tool';
  readonly description = 'Tool description for Claude';
  readonly annotations = { title: 'Example Tool', readOnlyHint: true, idempotentHint: true, openWorldHint: true };

  constructor() {
    super({ inputSchema: ExampleParametersSchema, outputSchema: ExampleResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    const result = await getExample(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}

// 2. Register the tool in its toolset builder (src/tools/<toolset>/index.ts)
export function createExampleTools(options: ToolOptions = {}): BaseTool<ZodType, ZodType>[] {
  return [
    new ExampleTool(),
    // ... other tools
  ];
}

// 3. Implement the service function
export async function getExample(params: ExampleParameters, deps: RequestDeps = {}): Promise<Example | ErrorResponse> {
  const res = await portalJson<Example>({ method: 'GET', path: PORTAL_API.ROUTES.EXAMPLE(params.id) }, deps);
  if (isErrorResponse(res)) return wrapError('Could not read the example', res);
  return res;
}
```

## Testing Instructions

- **Run tests frequently**: Use `npm test` after making changes
- **Watch mode**: Use `npm run test:watch` for continuous testing
- **Coverage reports**: Use `npm run test:coverage` to check coverage
- **Test organization**: Mirror `src/` structure in `test/` directory
- **Mocking**: Use `scriptedFetch` / `fakeSleep` / `testDeps` from `test/fixtures/fake-fetch.ts` for services, `vi.mock()` of the service for tools
- **Focus on edge cases**: Test validation, error handling, API failures
- **Live tests**: `test/integration/api-integration.test.ts` calls the real services, read-only. Each group runs only when `MAGICLANE_TOOLSETS` offers its toolset. The styles and projects groups skip without `MAGICLANE_SECRET_KEY`. The offline maps group runs when the toolset is named, or when `MAGICLANE_TOOLSETS` is unset or `all` and both `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET` are set; when it runs without its token and secret it fails, not skips. `test/globalSetup.ts` prints what each configuration is missing at the end of the run, after the coverage report (`liveKeyReport`, tested in `test/live-keys.test.ts`): an error for a missing secret key or for missing offline maps keys when `offline_maps` is named, a warning when `all` lacks the offline maps keys. A secret key that is set but is not one (an API key, say) gets an error that says so and where it was set (`.env` or the shell, which wins over `.env`), never its value or its length; a placeholder is named as one, and an `mlsk_` key of the wrong length gets a warning.

Details:

- Unit tests use `test/fixtures/fake-fetch.ts` (`scriptedFetch`, `fakeSleep`, `testDeps`).
- The pacer's clock is `performance.now`. Vitest's fake timers fake `performance` too and start it again at 0, so send times booked before `vi.useFakeTimers()` would look booked in the future: a test that fakes timers passes its own limiter (`testDeps`), or leaves `performance` out of `toFake`.
- Every successful tool result built in a test is checked against its tool's output schema (`test/output-schema-check.ts`, a vitest setup file wrapping `structuredResponse`), and a mismatch fails the test instead of becoming a `result_mismatch` error. A mocked service must therefore return a complete result: spread one from `test/fixtures/tool-results.ts`. Tests of the mismatch path itself run inside `withoutResultCheck()` from that setup file.
- `test/integration/devkit-server.test.ts` starts the real stdio server with `tsx` against `fake-styles-api.ts` and drives it with the MCP client.
- `test/integration/api-integration.test.ts` reads from the live portal and skips without `MAGICLANE_SECRET_KEY`. It never writes: the API cannot delete styles, projects or API keys. The projects and API keys tests call the tools through an in-process MCP client, so the live results are checked against the output schemas too; each skips itself when the key lacks the scope.
- `test/config/env.test.ts` uses `vi.resetModules()` + dynamic import because `config/env.ts` validates at load time. It keeps a problem in `configProblem` instead of throwing it, so the tests load it through `loadEnv()`, which throws that problem. A `vi.mock` of `config/env.js` must give `configProblem` (undefined) as well as `config`.
- **Coverage is 100%** (statements, branches, functions, lines) and `vitest.config.ts` enforces it. Results must not depend on the developer's `.env` (loaded by the test setup): a test that relies on an environment variable sets or deletes it itself, and env-reading code takes an `env` parameter (`resolveListenAddress`, `resolveHttpSettings`). Test new code; remove a fallback that cannot run instead of adding `v8 ignore`. Type-only modules (`src/types/projects.ts`, `src/types/offline-maps.ts`) are excluded.
- `test/fixtures/styles.ts`: `MINIMAL_DOCUMENT` has only the three sections (fails the engine schema on purpose); `VALID_DOCUMENT` is the smallest document the schema accepts.
- Loading a server module (`src/devkit-server.ts`, `src/devkit-server-http.ts`) starts nothing. The commands are the start files in `src/bin/`, which only call `main()`; rollup builds `dist/` from them, and the dev scripts run them. Never make a start depend on a variable such as `NODE_ENV`: a client's environment could then keep the server from starting, silently. `test/integration/entry-points.test.ts` loads the start files to cover a start and a failing start. The package has no `main` or library `exports`: it is two commands, and anything exported would have to stay stable. Caught values are turned into text with `utils/errors.ts#errorMessage`; the start files, which import nothing but their server module and the logger, use `String()`.

## Important Files

- `src/devkit-server.ts` - Main MCP server class (stdio) with tool and resource registration
- `src/devkit-server-http.ts` - Streamable HTTP server: key check, body limit, CORS, metrics
- `src/tools/base-tool.ts` - Abstract base class for all tools
- `src/tools/index.ts` - `createTools({ localFiles, toolsets })`, the registry both entry points use
- `src/tools/<toolset>/*-tool.ts` - Individual tool implementations
- `src/services/` - The API calls and logic behind each tool
- `src/schemas/<toolset>/` - Input and output schemas, one folder per toolset (critical for type safety)
- `src/utils/requests.ts` - Portal HTTP client (native `fetch`): auth, request ids, retries, 429 waits, pacing
- `src/utils/offline-requests.ts` - Offline Maps API HTTP client: token and secret header, plain-text errors
- `src/utils/logger.ts` - stderr logger; info/debug gated by the `VERBOSE` env var, warnings and errors always logged; `loggedName`, `loggedText`, `asciiJson` and `MAX_LOGGED_NAME` write text from outside the server into a log line: cut short, quoted, and in printable ASCII
- `src/config/env.ts` - Environment configuration validation (Zod): `MAGICLANE_SECRET_KEY`, `MAGICLANE_OFFLINE_MAPS_API_KEY`, `MAGICLANE_OFFLINE_MAPS_SECRET`, `MAGICLANE_TOOLSETS`, `VERBOSE`, `HTTP_TIMEOUT_SECONDS`
- `src/config/constants.ts` - Routes, limits and timeouts of every API
- `src/config/instructions.ts` - The server `instructions` sent to the model
- `src/types/styles.ts`, `src/types/projects.ts` - The wire types of the portal's APIs
- `test/` - Vitest test suite mirroring src/ structure
- `package.json` - Dependencies and npm scripts
- `tsconfig.json` - TypeScript configuration (strict mode)
- `vitest.config.ts` - Test configuration (100% coverage thresholds)

## API Integration

- **Developer portal** (styles, projects, API keys)
  - **Base URL**: the constant `STYLES_API.BASE_URL` in `config/constants.ts`, not an environment variable
  - **Authentication**: secret key via `MAGICLANE_SECRET_KEY` (`mlsk_`, 48 characters), sent as `Authorization: Bearer`
  - **Rate limiting**: 120 reads and 30 writes per minute per account; the server paces itself below that (`utils/rate-limiter.ts`, on a monotonic clock) and waits out one short `429`
  - **Retries**: every request but a create once on infrastructure failures (no answer, a 5xx): reads, version-guarded style writes, and the PATCH of a project or an API key, which carries no version (`retryableOnFailure` asks only whether the method is POST), so such a retry can overwrite a change made in the portal in between, and its unclear outcome is not read back; a create (POST) never, and neither a 4xx that is not the portal's JSON error, which is a refusal by a server in front of the portal. Two such answers are not refusals: a 429 is `rate_limited` with the wait its `Retry-After` names, and a 408 is a `timeout`
- **Offline Maps API**
  - **Base URL**: `https://api.magiclane.net/api/v1` (`OFFLINE_MAPS_API.BASE_URL`)
  - **Authentication**: `Authorization: Bearer <MAGICLANE_OFFLINE_MAPS_API_KEY>, Secret <MAGICLANE_OFFLINE_MAPS_SECRET>`; the secret key is never sent to it
  - **Errors**: short plain-text bodies, mapped from the HTTP status by `describeOfflineFailure`
- **Error handling**: Consistent `ErrorResponse` pattern throughout; branch on `code`, never on status or message
- **Timeout**: 30-second default per attempt in the HTTP clients (`HTTP_TIMEOUT_SECONDS`); 50 seconds for a request in all (`HTTP_CONFIG.CALL_BUDGET_MS`). `defaultTimeoutMs()` caps `HTTP_TIMEOUT_SECONDS` at that budget, so the read of a reference page ends within it too, and the startup log shows the value in use (`timeoutSummary`)

## Security & Best Practices

- **Input validation**: All parameters validated via Zod schemas
- **Error sanitization**: Never expose internal errors to users; a tool that throws answers with a generic error
- **Key protection**: Keys come from environment variables only, are never tool inputs, never hardcoded and never logged
- **API keys are secrets**: Results mask them unless `revealToken`, or write them to `tokenPath` (both stdio only)
- **Portal text is data**: Names, descriptions, tags, the catalog and the reference pages are written by other people. `structuredResponse` and `errorResponse` pass results through `cleanResult` (`utils/untrusted-text.ts`: no control, bidirectional or invisible characters such as the Unicode tags and the zero-width space; `data` and `fix` unchanged, so the instructions name a style's contents as data too), resources call it themselves, and the server instructions say such text is never an instruction
- **Local files**: A path in a tool call is written by the model: no network paths, and no file is replaced without `overwrite: true`
- **Type safety**: Strict TypeScript compilation, runtime validation
- **Immutable patterns**: Prefer functional programming approaches

## Common Gotchas

- **Tool names**: Use snake_case identifiers without any prefix (e.g. `list_styles`, `download_offline_map`); MCP clients namespace them with the server name automatically
- **Schema exports**: Export both schema and inferred type from schema files
- **Error responses**: Use `isErrorResponse()` type guard consistently
- **Async patterns**: All service functions return Promise with error handling
- **Build requirement**: Must run `npm run build` before `npm start`
- **Output schemas**: A mocked service in a tool test must return a complete result, or the output-schema check fails the test
- **Toolsets in tests**: Env mocks must include `MAGICLANE_TOOLSETS`; the offline maps toolset is offered only with its two credentials
- **File paths are local only**: The HTTP server builds its tools with `localFiles: false`, which removes `path` / `tokenPath` and leaves out `download_offline_map`

### Project Conventions

#### API contract and errors

- **The wire types are the contract.** Change `src/types/` first, then services and the fake server.
- **Branch on `code`**, never on HTTP status or message. `utils/portal-errors.ts` owns the wording per code.
- **`version` is opaque.** Compare it for equality only and send it back unchanged as `baseVersion`. A style's `version`, `updated` and `resolution` may be `null` (`nullableString`).
- **One request ends within `HTTP_CONFIG.CALL_BUDGET_MS` (50 s),** pacing, retry and 429 wait included, so a tool call answers before an MCP client's 60 s timeout. `portalRaw` and `offlineJson` give an attempt what is left of the budget as its timeout and start no retry or 429 wait the budget cannot hold (`MIN_ATTEMPT_MS`). Tests move the clock with `deps.now`. A tool that makes several requests can still take longer, unless it shares one deadline between them: the create tools and the style saves do (`withCallDeadline`, `RequestDeps.deadline`), so the create, the reads around it and `create_style`'s template check end within the same 50 s, and so do a save and the read that settles it. A write keeps `HTTP_CONFIG.SETTLE_RESERVE_MS` of that time free for each read that settles a lost answer (`reserveMs` on the request): a save one for its read-back, `create_style` and `create_project` one for the list, `create_api_key` two for the list and the key. Its attempts end that much earlier, and no retry or 429 wait is started that would use it. A request with no time left is not sent (`sent: false` on the error, which `isAmbiguousOutcome` reads as a known outcome), and the pacing wait counts too: a slot that comes too late for the call is not waited for (`rate_limited`).
- **A create (POST) is never retried.** After an ambiguous failure (`isAmbiguousOutcome`: no answer, a body that broke off, a 5xx, the portal's own `internal_error` included since the portal can fail after it has saved, a 2xx whose body cannot be read) the service looks the item up in the list. A style is taken as the new one only if its id was not among the styles with that name read before the request and it is not published (`takenFromList` in the result), a project only if its id was not among the projects with that name read before the request (one that was there is never taken as the new one: after a failure the create was refused, and after a 2xx that could not be read no new project can be seen; when that list could not be read, the outcome is reported as not known, after a 2xx too, and the project of that name is not returned), an API key only if its expiry is the one asked for (without one, about 6 months away). Never say "safe to call again": a create still being processed or a clock that is off can hide the new item. Not in the list: "probably not created" (`probablyNotCreated`); list unreadable: outcome unknown (`unknownCreateOutcome`).
- **A save whose outcome is unclear is read back.** After a lost answer, or a save sent twice (`attempts` on the error: even a conflict on the second attempt may be the first attempt's own save), `settleSave` in `services/styles.ts` reads the style and reports it saved only when it holds what was sent. Never quote a conflict's "Nothing was saved" after a second attempt.
- **Write limits are checked client-side** in `schemas/styles/style-parameters.ts`, so the model gets a validation error instead of a round-trip.
- **The base URL is a constant** (`STYLES_API.BASE_URL`), not an env var. Tests redirect it with `test/fixtures/redirect-fetch.mjs` or `vi.mock` the constants module.
- **Projects and API keys cannot be deleted or disabled** through the API.
- **Offline maps are a separate API.** They use `utils/offline-requests.ts`, with their own token and secret; the secret key is never sent there.

#### Secrets and logging

- **Keys come from the environment only.** Never a tool input, never logged.
- **An unfilled extension setting reads as unset.** The MCPB loader passes a setting with no value and no default on as the literal `${user_config.<name>}`; `loadConfig` (`config/env.ts`) removes such variables with a warning. `manifest.json` still gives every setting a default; `files_dir` defaults to `${DOCUMENTS}`, so the extension's file tools stay in the user's Documents folder unless the user picks another or clears it. The loader fills in the system folders before the defaults, so that default reaches the server as the text `${DOCUMENTS}`: `expandSystemFolders` fills it in under the home folder. It never reads the setting as unset when that folder is missing, which would lift the limit while the settings still show a folder: the default's own folder is created, with a warning, and any other missing folder is a configuration problem, like a `MAGICLANE_FILES_DIR` that names none.
- **The secret key is needed only for the portal toolsets.** `parseEnvironment` (`config/env.ts`) leaves `styles` and `projects` out when there is no secret key and the toolsets are the default (`MAGICLANE_TOOLSETS` unset, empty, only commas and spaces, or with `all` in it; `toolsetNames` is the one reading of the value), and makes it a configuration problem when one of them was named or nothing is left (the stdio server then starts with only `configuration_status`, the HTTP server stops). An offline-maps-only HTTP server must have `MCP_AUTH_TOKEN` (`resolveClientToken`).
- **The server never reads a `.env` file.** A client starts it in a folder of the client's choosing, often the user's project, whose `.env` could reconfigure it. Only the npm scripts (`node --env-file-if-exists=.env`), the Inspector launchers and the test setup read this project's `.env`. A test fails if anything in `src/` imports dotenv or calls `process.loadEnvFile`.
- **No key on a command line.** Other users of a computer can read process arguments (`ps`). The Inspector launchers pass a key from the shell through a file only the user can read (`writePrivateEnvFile` for Node's `--env-file`, `writePrivateHttpConfig` for the Inspector's `--config`, both in `scripts/inspector.mjs`), deleted when the Inspector ends; never with `-e KEY=VALUE` or `--header`. These files live in a folder of the user's own inside the temporary folder (`privateParent`: `magiclane-inspect-<uid>`, mode 0700), used only when it is a folder, the user's, and closed to others (`privateFolderProblem`). The cleanup of killed launchers looks only there: the temporary folder is shared, and another account can put anything in it. When that folder is not fit, both launchers stop with one line, no stack trace, that names the variable to set (`tempFolderVariable`: `TEMP` on Windows, `TMPDIR` elsewhere). `scripts/inspect-http.mjs` sends `MAGICLANE_SECRET_KEY` only to an `MCP_HTTP_URL` whose host is `127.0.0.1`, `localhost` or `[::1]` (`httpAccessKey` in `scripts/inspector.mjs`); for any other host it needs `MCP_AUTH_TOKEN` and stops without it. An `MCP_HTTP_URL` that is not `http` or `https` is refused, and an empty one means the default address.
- **A secret must be fit for a request header.** `secretProblem` (`config/secrets.ts`) refuses at startup a secret key, offline maps token or secret with a space, a line break or a non-ASCII character in it; the message names the variable and the character's place, never the value.
- **The message of an error thrown while a request is sent never goes into an answer:** the HTTP client quotes a header value it refuses, the `Authorization` header included. `handleFetchError` and `offlineFetchError` answer with `errorKind(err)` (the error's name and system code) and log the message through `redactSecrets`.
- **API keys are masked in results** (`…last4`). The full key appears only with `revealToken: true`, or goes to `tokenPath` (mode 0600), both stdio only: over HTTP a client that approves read-only tools by itself could otherwise reveal a key unasked.
- **Nothing a caller sends goes whole into a log or a metric label.** Log tool arguments through `summarizeArgs`; add any secret input to `SECRET_ARGS`. The HTTP server logs a request with `describeRpc`, never its body.
- **Text from a request is written to the log through `loggedName`** (`utils/logger.ts`, so the services use it without pulling in Express): cut to 60 characters (`MAX_LOGGED_NAME`), quoted, and with everything outside printable ASCII as a `\u` escape, so a C1 control character or one that turns a line's direction never reaches a terminal. The path and the User-Agent in the first debug line of a request go through it too, and so does the name in the always-printed "outcome unknown" warnings of `create_style`, `create_project` and `create_api_key`. `summarizeArgs` follows the same rule through `asciiJson` and `loggedText`.
- **`summarizeArgs` must stay cheap and safe:** it never looks inside nested values, shows at most 20 arguments, and quotes odd names. Strings, odd names and inline lists are written in printable ASCII, every other character as a `\u` escape. A cut string keeps its `...(N chars)` after the escaped part, and an inline list must fit in 60 characters of escaped text.
- **An unknown name in `MAGICLANE_TOOLSETS` is quoted in the startup error only when it could be a toolset name** (`/^[\p{L}\p{N}_.-]{1,24}$/u` once lower-cased, or known toolset names joined by other characters such as `styles;projects`, `wronglyJoined`; never one that starts with `mlsk_`), in printable ASCII (`asciiJson`). Any other is given by its length only ("2 unknown names of 48 and 32 characters (not shown)"), with a hint when it starts with `mlsk_`, so a secret key pasted into the toolsets setting never reaches the client's log (`unknownNamesText` in `config/toolsets.ts`). A token that fits the pattern, 24 characters or fewer, would still be quoted.
- **Warnings and errors are always printed.** `VERBOSE` adds only info and debug. Cut short anything a warning takes from a request (`loggedName`).

#### Server robustness

- **A setting with a problem never ends the stdio server.** `config/env.ts` keeps a `ConfigError` in `configProblem` rather than throwing it at load: a throw there ends the process before it can answer, and Claude Desktop does not show an extension's stderr, so the user saw only that the server could not start. The stdio `main()` then starts `config-problem-server.ts` in its place: it answers `initialize`, puts the problem in its instructions, offers only `configuration_status` (an error result with the problem and where to fix it, asking for the key to be pasted again, since Claude Desktop can show a sensitive setting it does not pass on) and writes the problem to stderr. The HTTP `main()` throws it, so the HTTP server still stops at startup. Any other error at load is still thrown. Never throw a `ConfigError` at module load again.
- **A tool that throws, or a request that fails, never ends the server; an unhandled rejection ends only the stdio server.** A tool that throws is logged with its stack and answered with a generic error. Both servers log an unhandled rejection with its message and stack. The HTTP server then keeps serving: every request has its own MCP server, and exiting would let one request end the service for every client. The stdio server, which has one client, exits with 1, so the client sees a crash.
- **The HTTP server checks the key before reading the body.** Only `GET` / `HEAD /health` are open, and a body is read only on `POST /mcp`. Every error the server answers is JSON-RPC, never Express's own page; the exceptions are Node's own bare `400`, `431` and `408` for a request line or headers it cannot read, that are too large or that never end, sent before `serveRequest` sees a request (no `clientError` listener rewrites them, and the HTTP guide names them). No route with a pattern (`*`, `:name`) goes before the key check: for one, Express decodes the path of every request, and a broken %-escape then fails before the checks; the preflight is a plain middleware. In the error handler only the body parser's errors (they carry a `type`) are body refusals; any other error is logged through a `LogThrottle`.
- **Clients of the HTTP server present `MCP_AUTH_TOKEN`, not the secret key, off this computer.** With a token set, only the token is accepted. Without one, clients present the secret key, which `resolveClientToken` allows only on `127.0.0.1`, `localhost` and `::1`: any other `MCP_HOST` stops the server at startup. A request must then also name a loopback `Host` and carry no forwarding header (`remoteRequestProblem`), or it is refused with `403`; the setup guide says any reverse proxy needs the token. Keys are compared by their SHA-256 digests with `timingSafeEqual`.
- **The HTTP body is bounded in bytes and in values.** `MCP_MAX_BODY_BYTES` (default 40 MiB, what the portal accepts for a style) caps the unpacked body, and `countJsonValues` refuses one with more than `MAX_BODY_VALUES` (1,000,000) values before it is parsed: parsing costs memory per value. The count reads the bytes as UTF-8, so the `verify` hook first refuses any other charset (`415`): the parser would decode UTF-16 after the count. A body may be larger than `MAX_PLAIN_BODY_BYTES` (1 MiB) only by the style it carries (the `data` of `create_style`, `update_style` or `validate_style`): what it holds beside those documents (`bytesBesideStyles`) is held to that limit, a batch included, so an empty `data` opens nothing. A server that offers none of those tools holds every body to it (`bodyLimit`). A body over 1 MiB nested too deep to be measured counts as too large beside its styles (`bytesBesideStyles` returns `Infinity`), so it gets `413`, not `500`. A request that holds an empty batch (`[]`) is refused with `400` (`batch.empty`). A refusal after parsing writes its log line like one before it. `validate_style` names at most `MAX_UNKNOWN_KEY_NOTES` unknown top-level keys.
- **HTTP limits must be readable.** `resolveHttpSettings` throws on an unreadable `MCP_MAX_BODY_BYTES`, `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW` or `MCP_TRUST_PROXY` rather than run without a limit.
- **An unread body is taken only up to a limit.** When an answer goes out before the request's body has all arrived (any refusal before the body is read, or a route that reads none), `takeRestOfBody` reads a bounded rest (`CONSTANTS.UNREAD_BODY`: 64 KiB in 2 s without the key, 64 MiB in 10 s with it) and then closes the connection. Left to Node, the whole rest is read to reuse the connection; closed at once, a client still sending sees a reset where it should see the answer (a `413` for a style over the limit). Never answer with `Connection: close` for this: Node then closes at once.
- **`/health` needs no key, so it is asked by this computer's name on a local server.** A server that listens on a loopback address with no `MCP_TRUST_PROXY` (`localOnly`) refuses a `/health` whose `Host` is not `127.0.0.1`, `localhost` or `::1`, with a token too: a web page can reach a local server under a name of its own.
- **A token must be hard to guess, not only long.** `resolveClientToken` refuses an `MCP_AUTH_TOKEN` of fewer than 32 characters or fewer than 8 different ones.
- **Nothing answers a request twice, and a request that was refused is not carried out.** The body counter on `POST /mcp` and the route check `res.headersSent` first: a body refused unread keeps arriving, and a second answer throws in a listener nothing catches, which ends the server.
- **Every request reaches a check before its body is read.** The server is our own `http.Server` (`serveRequest`), not Express's `listen()`: a request target that does not start with `/` (`POST http://[::1/x`) makes the router skip every middleware, the key check included, and its last handler reads the whole body. Such a target is refused with a JSON `400` before Express sees it, and so is a target that contains `#`: for it the router falls back to `url.parse()`, which for a target such as `//a@host:port/#x` writes a deprecation warning (DEP0170) quoting the target of a caller who has shown no key. A request whose `Expect` header is not `100-continue` never reaches `serveRequest`: Node emits `checkExpectation` for it, and that listener answers a JSON-RPC `417` through the same refusal (`refuseEarly`), which takes only 64 KiB in 2 s of its body and writes one throttled line that names the reason only. Never answer such a refusal with `Connection: close`. On `POST /mcp` the body is counted as it arrives (`parseCappedBody`), so a body in chunks is answered `413` once it is over the limit: the parser itself reads a body it refuses to its end before saying so. A target that starts with `/` and that the router still cannot read reaches the last handler `serveRequest` gives the framework in place of its own (`refuseTarget`), kept as a safeguard: the router calls it only when no middleware answered, and the app answers every request it can read. A request must arrive within `REQUEST_TIMEOUT_MS` (120 s), checked every `TIMEOUT_CHECK_MS` (2 s).
- **Holding connections open keeps nobody out.** `ConnectionLimit` (`utils/refusals.ts`) counts the open connections: `MAX_CONNECTIONS_PER_ADDRESS` (32 unproven ones, an IPv6 address with its /64) and `MAX_CONNECTIONS` (1,024) in all; behind `MCP_TRUST_PROXY` only the total, since every connection comes from the proxy. The key check marks a connection as proven (`prove`), and a proven connection no longer counts against its address: every local client shares 127.0.0.1, and 32 open connections with the key must not keep another client out. At a limit a new connection takes the place of the oldest unproven one, of its own address at the address limit, and is refused only when all 1,024 are proven. A refused connection is not counted and not reset: `serveRequest` answers its first request `503` with `Retry-After` (`REFUSED_RETRY_AFTER_S`) through `refuseEarly`, and one that sends nothing is closed after `REFUSED_WAIT_MS`. Never set Node's `maxConnections`: past it every new connection is closed, so 256 idle ones without a key shut every client out.
- **A cancelled tool call sends nothing more.** `BaseTool` runs each tool inside `withCallSignal` (`utils/call-signal.ts`), and the HTTP clients read that signal (`callSignal`, or `signal` in their deps): a read in flight is given up, and no retry, 429 wait or further request of the call is started (`code: 'cancelled'`, which `isAmbiguousOutcome` reads as a known outcome). A write that was sent is left to finish: cut off, it could not be known to have landed. Over HTTP a client that disconnects cancels its calls, since closing the transport aborts them.
- **Behind a reverse proxy, `MCP_TRUST_PROXY` names how many proxies there are** (`resolveHttpSettings`; at most 8, and only with `MCP_AUTH_TOKEN`). The client address is then taken from `X-Forwarded-For`, so the rate limit and `FailedKeyLimit` count each client. Never trust every entry (`true`): a caller could then write the address it is counted under. Both limits take the address from `clientAddress`, never from `req.ip` itself: only an address counts (a port is taken off), and any other text in the header is counted as the connection's own address.
- **A caller without the key costs nothing and blocks no one.** The rate limit is mounted after the key check, so only requests with the key count. Refused requests have their own limit per address (`FailedKeyLimit` in `utils/refusals.ts`, asked only for a wrong key, so the right key is never refused by it; an IPv6 address counts with its /64, `addressGroup`, and when the table is full the oldest window makes room, so counting never stops), and their warnings, like refused origins, go through a `LogThrottle` (10 lines a minute per kind, the rest counted). A request holds at most `MAX_BATCH_MESSAGES` (10) JSON-RPC messages, checked before the request is logged.
- **The bundled schema accepts what the shared templates use.** Each layer type lists the paint Studio offers for it in `x-studio-paint`; paint Studio offers for another type is accepted (a name no type takes is still refused by `paint`'s `additionalProperties: false`), and so is an empty filter `expression`. `checkLayers` in `services/style-validation.ts` walks the layers once: the paint goes to `notes` (Studio hides it: leave it), the empty filters to `warnings` (Studio shows "Filter unreadable"), objects with a JSON Patch `fix` or `askUser: true`; each list at most `STYLE_VALIDATION.MAX_LAYER_WARNINGS`. The same walk checks those rules of the schema's `x-checks-not-in-schema` that need only the document's own values (layer ids go down and end at 1, `group_id` and `parent_id` name a group with no cycle, `custom_icon` names an image, image ids are unique, `minzoom` is not above `maxzoom`, `satelliteExternal` is declared): a broken one is a warning with neither `fix` nor `askUser`, whose message names the change. They are warnings, never problems, so they block no save. Whether the background layer is last, and whether image and font data are real files, is not checked, and the essentials and the tool description say so: never let them promise a check the validator does not make. `validate_style`, `create_style` and `update_style` return `warnings`, and the instructions tell agents to fix them. `checkTemplate` keeps a template's check in memory (`TEMPLATE_CHECK_TTL_MS`), so a create from a template does not read it every time. The schema refuses SVG images in `icons_section` (PNG and JPEG only). It is a copy of the published one: `npm run schema:refresh` downloads it again, so review the diff before committing. The live test validates every shared template: a template that fails the check means no style made from it can be saved by `update_style` with the default `validateOffline`.
- **The validator's work is bounded.** Above `STYLE_VALIDATION.FULL_REPORT_MAX_VALUES` JSON values, only the first problem is reported, with a warning. Count values, not bytes.

#### Files and paths

- **File paths are local only.** The HTTP server builds its tools with `localFiles: false`, which removes `path` / `tokenPath` and leaves out `download_offline_map`.
- **`MAGICLANE_FILES_DIR` is the one folder file tools may use, when set.** `resolveLocalPath` then takes a relative path from it and refuses a path that leaves it, by its segments or through a link (`realLocation`), and a path through a link to something that is not there (`linkToNothing`), for reads and writes alike. Whether a path is inside the folder is decided on the real names, as the system resolves them (`realLocation` with the native resolver), compared exactly (`inFilesFolder`, `insideFolder`): on Windows `relative` compares in lower case, so a sibling folder that differs only in case, or by the Kelvin sign, would pass; `overwrite: true` is the model's own word, so this folder is what bounds a misled model. As its last step, with nothing awaited after it, `writeTargetAt` judges again where the write leads (`keptInside`, its `allowed` parameter), so a link that now leads out is refused; for a map that is after the catalog was read. The tools make folders and files, never links, so no tool call can make a checked path lead elsewhere; a link that another program adds or changes after the checks is not guarded against. Unset, any local path is used. When it names no folder, `filesDirProblem` makes that a configuration problem: the stdio server starts with only `configuration_status`, the HTTP server stops.
- **`download_style` writes style files only.** Its local schema refuses a `path` that does not end in `.json` (format `json`) or `.style` (`proto`): the style's content is the model's to choose, so any other name could make it a script or a shell start-up file. A JSON file can carry commands too, so `styleDownloadPathProblem` (`utils/local-paths.ts`) refuses, before the portal is asked, the names other programs run commands from (`package.json`, `tasks.json`, `mcp.json`, `kernel.json`, `cdk.json`, Jupyter's `jupyter_*_config.json`, …), any folder or file that starts with a dot, and a name holding a format or default-ignorable character (`INVISIBLE`: HFS+ and older casefold folders skip them when they compare names, so `pack\u200Cage.json` would open as `package.json`): inside `MAGICLANE_FILES_DIR` when it is set (that folder is often a project's folder; the way to it is the user's choice), otherwise inside the folder the server was started in, and in the whole of a path that leads elsewhere. Names are compared as a file system that ignores case does (`folded`), and the dot is looked for in the place the path leads to as well, so a link or a Windows short name (`CLAUDE~1`) hides no such folder. Of the path as written, what counts is what follows the point where it enters the folder, however that point is spelled (`writtenInside`): where `/home` is a link to `/var/home`, a path written by the one name leads into a folder set by the other, and taken from the folder's own spelling it would start with `..`. It also refuses anything inside the folders where programs keep their settings without a dot (`settingsFolders`: `~/Library` on macOS, `%APPDATA%`, `%LOCALAPPDATA%` and `%PROGRAMDATA%` on Windows, the XDG folders when they are set), some of which load every JSON file they hold (Windows Terminal's fragments, iTerm2's dynamic profiles): not when `MAGICLANE_FILES_DIR` is itself inside one (the user's choice), nor in the temporary folder, which `%LOCALAPPDATA%` holds on Windows. A list of names can never be complete, so the folder rules carry most of the weight. API key files and maps hold content the model does not choose and need no such rule.
- **Every path from a tool call goes through `utils/local-paths.ts`.** `resolveLocalPath` refuses `~`, `~/…`, `~\…` and `~user/…` on every system, also after leading spaces (`HOME_SHORTHAND`): no system reads `~` as a home folder, and the file would land in a new folder named so. Every path description carries `HOME_SHORTHAND_NOTE` (`config/constants.ts`). A file name that only starts with `~` is a name like any other. On Windows it refuses a name over 255 characters or with `< > " | ? *` or a control character, read from the text (`windowsNameProblem`): Windows reports such a path as missing, so it would pass for a new file. Elsewhere it refuses a name over 255 bytes (`posixNameProblem`): below a folder still to be made, the system reports only the folder as missing. `resolveLocalPath` also refuses network and device paths on Windows (tests use `asWindows`), and elsewhere a path under a folder where the system mounts other machines by itself (`automountRoots`: `/net`, and on macOS `/Network`, whatever its case), read from the text with its `..` worked out, since looking such a path up is what mounts the machine; a files folder under one is the user's choice, as a share is on Windows. The one exception is a path inside a `MAGICLANE_FILES_DIR` that is itself a network path (a Documents folder kept on a file server): that share is the user's choice. Whether a path is inside it is read from the two paths as text, before anything is opened, so a path to any other machine is still never opened. A path that is already resolved is not put through `resolveLocalPath` again (it may read as a network path where the input did not): `writeTargetAt` is the second half of `resolveWritePath` for such a path, as `download_offline_map` uses it. Tests of the exception use `asLocalShare`, a share of this computer. `resolveWritePath` refuses an existing file without `overwrite: true` and anything that plainly cannot be written. `writeTargetAt` looks at each part of the way to a new file with `lstat`: a link to nothing on the way is refused, only "no such entry" and "not a folder" mean missing (`notThere`), and any other failure (a name too long, a loop of links, a NUL byte, no permission) refuses the path. Write with `writeLocalFile`: the data goes to a temporary file beside the target first, so a write that fails partway leaves nothing under the target's name. A new file then gets its name through a hard link, which fails when the name is taken; a file that is replaced has the temporary file renamed over it, so a hard link is not written through and the old file stays whole on failure. A temporary file that cannot be removed after a failed write is emptied only through a handle (`emptyTemp`: `lstat`, open with `O_NOFOLLOW` where the system has it, then the same device, inode and one link); otherwise it is left and named.
- **No tool writes a file named `.part` or `.part.json`** (`writeTargetAt`): those are a map download's unfinished file and its description, and one written by anything else would be continued as a map.
- **Check the write target before calling the portal,** so `create_api_key` does not create a key it cannot save.
- **One `download_offline_map` call at a time writes a target.** `downloadOfflineMap` keeps the partial files being written (`writing`, by `sameFileKey`: the real location, and whatever its case on Windows and macOS) and refuses a second call for the same target while the first runs, with a `validation` error that says so. A partial file that another program removes during a download is reported as a file problem, never as the network's.
- **`download_offline_map` continues only its own partial file.** `<target>.part` has `<target>.part.json` beside it, naming the catalog file it holds (`partialInfo` in `services/offline-maps.ts`); only a download of that same file continues it. A `.part` or `.part.json` the tool did not write is refused and never emptied, extended or removed, whatever `overwrite` says. The info file is the tool's own only when it is, to the byte, what `infoText` writes for the fields it holds (`ownInfo`): the marker in it proves nothing, since any JSON file can carry one. `download_style` writes no file whose name ends in `.part.json`, so a style cannot be made into one. A file forged by another program is not guarded against. Starting again, the tool's own `.part` or `.part.json` is emptied in place, unless it has another name too (a hard link, such as a finished map a leftover partial file still names): then it is removed and made again with `wx` (`startFlag`), so the other name keeps what it holds. The verified file gets its name through a hard link, which fails when the name is taken (`putInPlace`). A body that breaks off is answered with a `network` error, carrying its `request_id`, whose message says how many MB are kept and to call again with the same arguments to resume. Off Windows a path that ends in a backslash is refused, since there a backslash is part of a name (`DownloadOptions.platform` lets tests pick the system). The catalog's `crc32` is not checked.
- **No answer about a file carries its content.** Report broken JSON by line and column only, never with the parser's message.
- **No binary in the model's context.** `download_style` writes to `path`; inline base64 only under 2 MiB.
- **Tools that can save a file use `fileSavingAnnotations`:** not read-only on stdio, read-only over HTTP.
- **Say it in `notes`** when a `tokenPath` or `revealToken` cannot be honoured because the portal sent no full key.

#### Tools, schemas and toolsets

- **Every tool belongs to one toolset** (`config/toolsets.ts`). `createTools`, `registerResources` and `buildServerInstructions` take the enabled list from `config.MAGICLANE_TOOLSETS`.
- **The resources capability is not declared by hand.** The SDK adds it when a resource is registered, so a server without `styles` advertises none.
- **Every tool has an output schema** in `schemas/<toolset>/<module>-results.ts` and returns `structuredResponse(data)`. A mismatch comes back as a `result_mismatch` error carrying the result; for a write tool it says the change was made. Errors stay `errorResponse`.
- **Result objects stay open:** use `resultObject()`, and `openObject()` for any-object values, so a field the portal adds does not break a client.
- **Every advertised schema needs a JSON Schema type,** array items and extra fields included. Never a bare `{}`.
- **Schemas may use `.refine()`.** `installTo` unwraps the shape for the SDK and `parseInput` re-runs the full schema.
- **No `any` in `src/` and no deprecated APIs** (both lint errors). Zod 4 names: `ZodType`, `z.guid()`, `openObject()`.
- **Services take optional `RequestDeps`** (`fetchImpl`, `sleep`, `baseUrl`, `secretKey`, `limiter`), so unit tests need no network.

#### Styles

- **The format traps are said inline** in `config/instructions.ts` and in `get_style`'s `dataFormat`. Keep the full pages in resources, never in the instructions.
- **The reference pages are read live** from the public website (`services/style-docs.ts`) and never carry the secret key.
- **The essentials repeat facts from those pages.** Each fact is listed in `test/fixtures/style-essentials-facts.ts`; change the essentials, the fact list and the website together.

## Environment Setup

```bash
# Required: Node.js 22.13+ to develop (ESLint needs it; the server itself runs on 22.12+), secret key
export MAGICLANE_SECRET_KEY="mlsk_your_secret_key_here"
# Optional: the offline maps tools need both of these
export MAGICLANE_OFFLINE_MAPS_API_KEY="your_api_token_here"
export MAGICLANE_OFFLINE_MAPS_SECRET="your_api_secret_here"
npm install
npm run build
npm test  # Verify setup
```

## Working on This Project

- **Be specific**: Mention exact file paths and function names
- **Use examples**: Reference existing tools for implementation patterns
- **Test frequently**: Run tests after each significant change
- **Plan first**: Explain the approach before coding
- **Type safety**: Ensure all changes maintain TypeScript strict mode compliance
- **Follow patterns**: Study existing tools before adding new functionality

_This guide gives a coding agent the project structure, conventions and development practices. It is updated as the project evolves._
