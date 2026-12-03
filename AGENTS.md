# Magic Lane MCP DevKit Server - Agent Development Guide

## Project Overview

The **Magic Lane MCP DevKit Server** is a TypeScript-based Model Context Protocol (MCP) server that lets AI agents work on the resources a developer manages in the Magic Lane developer portal, through the developer's own secret key. It is the developer-side counterpart of the geospatial [magiclane-mcp-server](https://github.com/magiclane/magiclane-mcp-server) and shares its layout, build and test tooling.

### Core Capabilities

Twenty tools in three toolsets, chosen with `MAGICLANE_TOOLSETS`:

- **Magic Lane Studio styles** (`styles`, 9 tools)
  - **List / read / download** the account's styles and the shared templates
  - **Create** a style from a template, a full document or a file
  - **Save** new content with optimistic concurrency (`baseVersion`)
  - **Edit** name, description, tags and purposes with the portal's write limits enforced locally
  - **Validate** a style document offline against the published engine style schema, with every problem and its path
  - **Read the style reference**: the built-in essentials and the format pages, also offered as MCP resources
- **Projects and API keys** (`projects`, 8 tools)
  - **List / read / create / update** developer portal projects
  - **List / read / create / rename** the API keys of a project, masked unless the user asks to see one
- **Offline maps** (`offline_maps`, 3 tools)
  - **List map versions** an SDK of a given map capability can read
  - **Browse the catalog** of a version: the basemap and the per-country and per-state maps
  - **Download a map** to disk, resumable and checksum-verified (stdio only)

Not possible through the APIs, and therefore not offered: publishing, reverting or deleting styles, previews, thumbnails, privacy settings and template changes (done in Studio); disabling or deleting projects and API keys, showing hidden projects or the offline maps key, and creating secret keys (done in the developer portal).

### Tech Stack & Dependencies

- **Runtime**: Node.js 22.12+ with TypeScript 5 (strict, NodeNext ESM)
- **Protocol**: `@modelcontextprotocol/sdk` (tools, resources, logging; stdio and Streamable HTTP)
- **Validation**: Zod 4 for tool inputs and output schemas; Ajv (draft 2020-12) for the engine style schema
- **HTTP Client**: Native `fetch` API with `AbortSignal` timeouts, bearer auth, `X-Request-Id`, lenient JSON parsing, per-method retry rules and local rate pacing
- **API Integration**: the Magic Lane developer portal (Styles Access API, External API v1) and the Offline Maps API
- **Testing**: Vitest 4 with coverage-v8 (100% enforced) and in-process express fakes of the portal APIs
- **Build System**: Rollup for ESM bundling (JSON schema inlined; an import of a package that is not in `dependencies` fails the build) + TypeScript compiler as a type check (no declarations are emitted)

### Project Architecture

```
|-- src/
|   |-- devkit-server.ts              # MCP server, stdio transport
|   |-- devkit-server-http.ts         # MCP server, Streamable HTTP transport (stateless, per-request server)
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
|   |   |-- offline-maps.ts           # map versions, catalog (cached up to 10 min, at most 20; filtered), resumable verified map download
|   |   |-- style-download.ts         # json / proto download, to disk or inline
|   |   |-- style-files.ts            # reads a style JSON file (BOM-tolerant, a regular file of at most 40 MiB holding a JSON object) for validate_style and the path saves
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
|   |   |-- rate-limiter.ts           # Sliding windows: 100 reads / 25 writes per minute per process, on a monotonic clock
|   |   |-- refusals.ts               # HTTP server: FailedKeyLimit (refused requests per address), ConnectionLimit (open connections), LogThrottle (warnings per minute)
|   |   |-- local-paths.ts            # A path from a tool call: no network or device paths (Windows), no `~` shorthand, no silent replacement of a file,
|   |   |                             #   no write that can be seen to fail
|   |   |-- summarize-args.ts         # Tool arguments as one short log line, in printable ASCII; SECRET_ARGS are masked
|   |   |-- call-signal.ts            # The cancellation signal of the tool call that is running, for the requests it makes
|   |   |-- untrusted-text.ts         # Text other people wrote: withoutHiddenCharacters, cleanResult (every tool result), quotedName (a name cut short and quoted for a sentence)
|   |   |-- errors.ts                 # errorMessage (for the log) and errorKind (an error's name and code, for answers)
|   |   |-- dates.ts                  # epoch seconds -> ISO, "never published"
|   |   +-- logger.ts                 # stderr logger: info and debug gated by VERBOSE, warnings and errors always printed;
|   |                                 #   loggedName: text from outside the server, cut short, quoted and in printable ASCII
|   +-- resources/
|       |-- engine-style.schema.json  # Bundled copy of the published engine style schema (inlined into dist/)
|       |-- style-essentials.ts       # The built-in style editing essentials (Markdown, one string per line)
|       +-- index.ts                  # MCP resources: the schema, the template list and the magiclane://docs/<slug> pages
|-- test/                             # Mirrors src/. fixtures/ has scripted fetch + sample data;
|                                     #   integration/fake-styles-api.ts and fake-projects-api.ts are express fakes
+-- docs/                             # Client setup guides
```

Request flow: MCP client → `tools/<toolset>/*-tool.ts` (`parseInput`) → `services/*.ts` → `utils/requests.ts` (`portalJson` / `portalBinary`) → Styles Access API or External API v1 (projects, API keys). The offline maps tools go through `utils/offline-requests.ts` to the Offline Maps API instead. Errors flow back as `ErrorResponse` objects (`types/index.ts`) and tools serialize them with `isError: true`.

Key files:

- `src/config/constants.ts` - routes, limits, retry and rate settings
- `src/utils/requests.ts` - the only place that talks HTTP to the portal; `src/utils/offline-requests.ts` - the only place that talks to the Offline Maps API
- `src/utils/portal-errors.ts` - the only place that words portal errors
- `src/schemas/<toolset>/*-parameters.ts` - the only places that encode write limits; `src/schemas/<toolset>/*-results.ts` - the output schema of every tool
- `src/tools/index.ts` - the tool registry both entry points use, filtered by toolset (`src/config/toolsets.ts`, `MAGICLANE_TOOLSETS`)
- `src/types/styles.ts`, `src/types/projects.ts` - the wire types of the portal's APIs

## Development Guidelines

### Development Philosophy

- **Type Safety First**: Leverage TypeScript's static analysis to catch errors at compile time
- **Functional Programming**: Prefer pure functions and immutable data structures
- **Defensive Programming**: Validate all inputs and handle edge cases gracefully
- **Test-Driven Development**: Write tests to guide implementation and ensure reliability; coverage stays at 100%

### Code Implementation Guidelines

#### Planning Phase

- Begin with detailed pseudocode and architecture planning
- Document API contracts and data flow before coding (the wire types in `src/types/` change first when the portal changes)
- Consider error scenarios and edge cases upfront
- Design schemas and validation rules early

#### Code Style Standards

- Use 2-space indentation for consistency
- Prefer single quotes for strings (except when avoiding escaping)
- Use trailing commas in multiline objects and arrays
- Eliminate unused variables and imports
- Limit line length to 120 characters (Prettier), with LF line endings
- SPDX header on every source file; JSDoc on exported functions and classes
- `import type` for types; `.js` extensions on relative imports (NodeNext)
- No `any` in `src/`, and no deprecated APIs (both are lint errors)

#### Naming Conventions

- **PascalCase**: Types, interfaces, classes (`ListStylesParameters`, `ErrorResponse`)
- **camelCase**: Variables, functions, methods, properties (`listStyles`, `baseVersion`)
- **UPPER_SNAKE_CASE**: Constants and environment variables (`STYLE_LIMITS`, `MAGICLANE_SECRET_KEY`)
- **kebab-case**: File names and directory names (`style-parameters.ts`, `offline-maps/`)
- **snake_case**: Tool names, verb then noun, without a prefix (`list_styles`, `download_offline_map`)

#### Project Rules

- Services never throw for portal outcomes; they return `ErrorResponse`. Tools never let exceptions reach the SDK.
- Tool descriptions are written for the model: say what the tool returns, what it needs first (`get_style` for a version), and what cannot be done here.
- Every tool declares an output schema and returns `structuredResponse(...)` on success; result objects stay open (`resultObject()`). A result that does not match its schema comes back as a `result_mismatch` error carrying the result, never as structured content the SDK would refuse.
- Keep binary data out of tool results unless it is small and the caller gave no path. An offline map is never returned in a result.
- Keep API keys out of tool results and logs unless `revealToken` is true; prefer `tokenPath`.
- The secret key and the offline maps token and secret come from the environment only. They are never tool inputs and never logged, and the secret key is never sent to the Offline Maps API. One with a space or a line break in it is a configuration problem (`secretProblem`): the stdio server then starts with only `configuration_status`, and the HTTP server stops at startup; and the message of an error thrown while a request is sent never goes into an answer (`errorKind`, `redactSecrets`).
- A file path from a tool call goes through `src/utils/local-paths.ts` (`resolveLocalPath` to read, `resolveWritePath` to write) before the file system sees it, and before the portal is called when the file is where the result goes. A path that starts with `~/` or `~user/` is refused, since `~` is not a home folder there; with `MAGICLANE_FILES_DIR` set, so is a path through a link to something that is not there, and a write is checked once more against the folder just before it is accepted. Never put the content of a file that was read into an answer, an error message included. A tool that can save to a file takes its annotations from `fileSavingAnnotations`, so it is not announced as read-only where it can write.
- `download_offline_map` continues only its own partial file: `<target>.part` has `<target>.part.json` beside it, naming the map file it holds. A `.part` or `.part.json` the tool did not write is refused and never changed or removed, whatever `overwrite` says.
- A tool input that is a secret goes into `SECRET_ARGS` (`src/utils/summarize-args.ts`), so log lines mask it. Never log a request body, and never label a metric with text from a request.
- The server never reads a `.env` file: a client starts it in a folder of its own choosing, whose `.env` could reconfigure it. Only the npm scripts, the Inspector launchers and the test setup read this project's `.env`. A setting the server cannot start with is a `ConfigError` whose message names the variable and says what to change. `config/env.ts` keeps it (`configProblem`) instead of throwing at load: the stdio server then starts without its tools and reports it (`src/config-problem-server.ts`), the HTTP server stops with it.
- Clients of the HTTP server present `MCP_AUTH_TOKEN`, not the secret key, off this computer. With a token set, only the token is accepted; without one, the secret key is accepted on `127.0.0.1`, `localhost` and `::1` only, and any other `MCP_HOST` stops the server at startup (`resolveClientToken`).
- A create (POST) is never retried. After an answer that was lost, the service looks the new item up in the list; a save whose outcome is unclear is read back (`settleSave`) and reported saved only when the style holds what was sent. Never tell the model it is safe to call again.
- The bundled style schema (`src/resources/engine-style.schema.json`) is a copy of the published one: it accepts the paint Studio offers (`x-studio-paint`) and refuses SVG images (PNG and JPEG only). `npm run schema:refresh` downloads it again; review the diff before committing.
- `npm run check` is the gate the release runs: type-check, lint (a warning fails it), format check, spell check, manifest check and the tests with 100% coverage.
- `npm run build` fails on an import of a package that is not in `dependencies` (the `onwarn` of `rollup.config.js`): the bundles keep such an import as it is, and the server would not start where only the dependencies are installed. `npm publish` in the project folder is refused (`prepublishOnly`); publish the tarball that `npm run release` checked and packed. The release starts both bundles on the production install first (`scripts/smoke.mjs`). The `.mcpb` is built by the Build MCPB workflow (`.github/workflows/build-mcpb.yml`) when a GitHub release is published, and attached to it; the release script builds none. That tarball pins the dependencies with an `npm-shrinkwrap.json` written from the production part of `package-lock.json` (`scripts/shrinkwrap.mjs`) and removed again after packing; never commit one, as npm would install from it.

## Environment Setup

### Development Requirements

- **Node.js**: Version 22.13.0 or higher to develop (the linter, ESLint 10, needs it); the server itself runs on 22.12.0 or higher
- **npm**: comes with Node.js
- **TypeScript**: Version 5.0.0 or higher
- **Magic Lane secret key**: `MAGICLANE_SECRET_KEY` (`mlsk_`, 48 characters), with the Studio, Projects and API keys levels you need
- **Offline maps credentials** (optional): `MAGICLANE_OFFLINE_MAPS_API_KEY` and `MAGICLANE_OFFLINE_MAPS_SECRET`, an application's API token and its secret; without them the offline maps tools are left out

### Installation Steps

```bash
# 1. Clone the repository
git clone https://github.com/magiclane/magiclane-mcp-devkit-server.git
cd magiclane-mcp-devkit-server

# 2. Install dependencies
npm install

# 3. Set up environment variables
cp .env.example .env
# Edit .env with your Magic Lane secret key

# 4. Build the project
npm run build

# 5. Run tests to verify setup
npm test

# 6. Start development server
npm run dev
```

## Build and Test Commands

### Development Commands

```bash
# Install dependencies
npm install

# Build the project (TypeScript -> JavaScript)
npm run build

# Start the server (requires build first)
npm start

# Start the HTTP server (requires build first)
npm run start:http

# Start in development mode with tsx
npm run dev

# Start the HTTP server in development mode
npm run dev:http

# Watch mode for development (auto-restart on changes)
npm run watch

# Clean build directory
npm run clean

# Deep clean: also node_modules, the git hooks and release leftovers, never .env; run npm ci after
npm run clean:deep

# Type checking without building
npm run type-check

# ESLint + Prettier, and the spell check
npm run lint
npm run spellcheck

# Open the MCP Inspector against the source
npm run inspect:dev
```

### Testing Commands

```bash
# Run all tests
npm test

# Run tests in watch mode (auto-rerun on changes)
npm run test:watch

# Run tests with UI
npm run test:ui

# Generate coverage report
npm run test:coverage

# Everything the release checks, stopping at the first failure: type-check, lint (a warning
# fails it), format check, spell check, manifest check, and the tests with 100% coverage
npm run check
```

### Build Verification

```bash
# Verify build output exists
dir dist

# Test the compiled server (npm start reads .env; the server itself does not)
npm start

# Check for TypeScript compilation errors
npm run type-check
```

## Development Patterns & Testing instructions

### Architecture Overview

The Magic Lane MCP DevKit Server follows a modular architecture with clear separation between:

- **MCP Server Class**: Handles tool and resource registration and request routing (`DevKitServer` for stdio, `DevKitHTTPServer` for Streamable HTTP)
- **Tool Layer**: Abstract BaseTool class extended by concrete tool implementations, grouped by toolset
- **Service Layer**: The API calls and logic behind each tool (styles, projects, API keys, offline maps)
- **Schema Layer**: Zod schemas for input validation and for the advertised output of every tool
- **Utility Layer**: `fetch`-based HTTP clients (auth, timeout, retries, pacing), VERBOSE-gated logger, and shared functionality

### Core Patterns

#### 1. MCP Server Implementation

The server uses a class-based architecture with a central tool registry, filtered by toolset:

```typescript
/**
 * Main MCP server implementation
 * Handles tool and resource registration and request routing
 */
export class DevKitServer {
  private server: McpServer;

  private tools = createTools({ toolsets: config.MAGICLANE_TOOLSETS });

  constructor() {
    this.server = new McpServer(
      { name: NAME, version: VERSION },
      {
        capabilities: { tools: {}, logging: {} },
        instructions: buildServerInstructions(config.MAGICLANE_TOOLSETS),
      }
    );
    this.setupToolHandlers();
    registerResources(this.server, config.MAGICLANE_TOOLSETS);
  }

  /**
   * Register all tools with the MCP server
   */
  private setupToolHandlers(): void {
    for (const tool of this.tools) {
      tool.installTo(this.server);
      logger.info(`Registered tool: ${tool.name}`);
    }
  }

  async start(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    logger.info(`${NAME} v${VERSION} started on stdio`);
  }
}
```

`createTools` (`src/tools/index.ts`) builds the tools of the enabled toolsets. The HTTP server calls it with `localFiles: false`, which removes the file inputs and leaves out `download_offline_map`:

```typescript
export function createTools(options: ToolOptions = {}): BaseTool<ZodType, ZodType>[] {
  const toolsets = options.toolsets ?? ALL_TOOLSETS;
  const tools: BaseTool<ZodType, ZodType>[] = [];
  if (toolsets.includes('styles')) tools.push(...createStyleTools(options));
  if (toolsets.includes('projects')) tools.push(...createProjectTools(options));
  if (toolsets.includes('offline_maps')) tools.push(...createOfflineMapTools(options));
  return tools;
}
```

#### 2. BaseTool Pattern (Template Method)

All tools inherit from an abstract `BaseTool` class that enforces consistent structure and error handling:

```typescript
/**
 * Abstract base class for all MCP tools
 * Enforces consistent structure and error handling across tools
 */
export abstract class BaseTool<InputSchema extends ZodType, OutputSchema extends ZodType> {
  /** Unique tool identifier */
  abstract readonly name: string;

  /** Tool description for AI agents */
  abstract readonly description: string;

  /** Tool metadata annotations (title, readOnlyHint, openWorldHint, ...) */
  abstract readonly annotations: ToolAnnotations;

  /** Zod schemas for input validation and for the result (passed via the constructor) */
  readonly inputSchema: InputSchema;
  readonly outputSchema: OutputSchema;

  constructor(params: { inputSchema: InputSchema; outputSchema: OutputSchema }) {
    this.inputSchema = params.inputSchema;
    this.outputSchema = params.outputSchema;
  }

  /** Tool logic (implemented by subclasses). */
  abstract run(rawInput: unknown, extra?: ToolExtra): Promise<CallToolResult>;

  /**
   * Register this tool with the MCP server.
   * Wraps execution in try/catch: unexpected exceptions are logged with their
   * real message but returned to the client as a GENERIC error flagged with
   * `isError: true` (internal details never leak).
   */
  installTo(server: McpServer): RegisteredTool;

  /** Re-validates the input with the full schema, cross-field rules included. */
  protected parseInput(rawInput: unknown): z.infer<InputSchema> | ErrorResponse;

  /** A successful result: structured content checked against outputSchema, plus its JSON as text. */
  protected structuredResponse(data: z.infer<OutputSchema>, text?: string): CallToolResult;

  /** An error result (marks the result with isError: true). */
  protected errorResponse(error: ErrorResponse): CallToolResult;
}
```

#### 3. Tool Implementation Pattern

```typescript
/**
 * Reads one project.
 * Extends abstract BaseTool class for consistent structure
 */
export class GetProjectTool extends BaseTool<typeof GetProjectParametersSchema, typeof ProjectResultSchema> {
  readonly name = 'get_project';
  readonly description = 'Read one project of the account: name, description, allowed web origins ...';
  readonly annotations = { title: 'Get Project', readOnlyHint: true, idempotentHint: true, openWorldHint: true };

  constructor() {
    super({ inputSchema: GetProjectParametersSchema, outputSchema: ProjectResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    const result = await getProject(input.projectId);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
```

#### 4. Schema Validation with Zod

All inputs use Zod schemas for both compile-time types and runtime validation, and every tool has a result schema:

```typescript
/** A project id. Not a UUID -> the portal answers `404 project_not_found`. */
export const ProjectIdSchema = z
  .guid('projectId must be a UUID (an id from list_projects or create_project)')
  .describe('Project id (UUID), from list_projects or create_project.');

/** Input of `get_project`. */
export const GetProjectParametersSchema = z.object({ projectId: ProjectIdSchema });

/** Type definition inferred from schema */
export type GetProjectParameters = z.infer<typeof GetProjectParametersSchema>;

/** What `get_project` returns; open, so a field the portal adds later does not break a client. */
export const ProjectResultSchema = resultObject({
  id: z.string().describe('Project id (UUID).'),
  name: z.string(),
  description: z.string(),
  origins: z.array(z.string()),
  allowEmptyOrigin: z.boolean(),
  hasOfflineMapsKey: z.boolean(),
});
```

### Testing Framework

The project uses Vitest 4 with coverage reporting; `vitest.config.ts` requires 100%.

#### Test Structure

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GetProjectTool } from '../../../src/tools/projects/get-project-tool.js';
import * as projects from '../../../src/services/projects.js';
import { PROJECT } from '../../fixtures/tool-results.js';

vi.mock('../../../src/services/projects.js');

const text = (r: any): any => JSON.parse(r.content[0].text);

/**
 * Example test implementation with Vitest
 */
describe('GetProjectTool', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the project the service read', async () => {
    // Arrange: a mocked service must return a complete result (see test/fixtures/tool-results.ts)
    vi.mocked(projects.getProject).mockResolvedValue(PROJECT);

    // Act
    const result = await new GetProjectTool().run({ projectId: PROJECT.id });

    // Assert
    expect(text(result).id).toBe(PROJECT.id);
    expect(result.structuredContent).toEqual(PROJECT);
  });

  it('returns the service error as a tool error', async () => {
    // Arrange
    vi.mocked(projects.getProject).mockResolvedValue({ error: 'no', status_code: 404, code: 'project_not_found' });

    // Act
    const result = await new GetProjectTool().run({ projectId: PROJECT.id });

    // Assert
    expect(result.isError).toBe(true);
  });
});
```

- Service tests use `scriptedFetch`, `fakeSleep` and `testDeps` from `test/fixtures/fake-fetch.ts`, so they never touch the network.
- `test/integration/devkit-server.test.ts` starts the real stdio server against express fakes of the portal.
- `test/integration/api-integration.test.ts` holds the live, read-only tests. Each group runs only when `MAGICLANE_TOOLSETS` offers its toolset; the portal groups skip without `MAGICLANE_SECRET_KEY`.

### Key Implementation Principles

1. **Type Safety**: Full TypeScript support with runtime validation using Zod
2. **Tool Pattern**: Abstract BaseTool class with consistent structure and error handling
3. **Error Handling**: Consistent error propagation and sanitization across all layers; branch on `code`, never on status or message
4. **Modularity**: Clear separation between tool, service, schema, and utility layers, with one toolset per API module
5. **Testing**: Full test coverage with Vitest (tools, services, schemas, utils, both entry points)
6. **Security**: Input validation, key protection, masked API keys, guarded file paths and `fetch`-based HTTP clients with per-request timeouts

Consistency is key to maintainability. When adding new features or tools, study how similar functionality is implemented and maintain the same patterns and conventions throughout the codebase.
