/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  ToolAnnotations,
  CallToolResult,
  ServerRequest,
  ServerNotification,
} from '@modelcontextprotocol/sdk/types.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { ZodType } from 'zod';
import { z } from 'zod';
import type { ErrorResponse } from '../types/index.js';
import type { Toolset } from '../config/toolsets.js';
import { logger } from '../utils/logger.js';
import { summarizeArgs } from '../utils/summarize-args.js';
import { errorMessage } from '../utils/errors.js';
import { cleanResult, withoutHiddenCharacters } from '../utils/untrusted-text.js';
import { withCallSignal } from '../utils/call-signal.js';

/**
 * The request context the SDK passes to a tool handler: cancellation signal, session and
 * request ids, and `sendNotification` / `sendRequest` typed to the server's messages.
 */
export type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/** The raw arguments of a tool call, before `parseInput` validates them. */
export type ToolArguments = Record<string, unknown>;

/** Options a tool takes from the server that registers it. */
export interface ToolOptions {
  /**
   * True (the default) when the server runs on the user's machine (stdio), so a tool may read or
   * write a file the user names. False over HTTP, where a path would name a file on the server.
   */
  localFiles?: boolean;
  /** The toolsets to build (MAGICLANE_TOOLSETS). Default: all of them. */
  toolsets?: readonly Toolset[];
}

/**
 * The annotations of a tool that only reads from the portal but can save what it read to a
 * file. On a local server it can write a file, and with `overwrite` replace one, so it is not
 * announced as read-only there: a client that skips confirmation for read-only tools would
 * otherwise let it write without asking. Over HTTP it has no file input and only reads.
 */
export function fileSavingAnnotations(title: string, localFiles: boolean): ToolAnnotations {
  return localFiles
    ? { title, readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
    : { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
}

/**
 * Abstract base class for all MCP tools.
 *
 * Provides a consistent structure and error handling pattern for tool implementations.
 * All tools inherit from this class to ensure uniform behavior, validation, and error
 * responses across the MCP server.
 *
 * @template InputSchema - Zod schema type for input validation
 * @template OutputSchema - Zod object schema of a successful result's `structuredContent`
 */
export abstract class BaseTool<InputSchema extends ZodType, OutputSchema extends ZodType> {
  /** Unique tool identifier used for MCP protocol registration */
  abstract readonly name: string;

  /** Human-readable tool description for AI agents to understand tool purpose */
  abstract readonly description: string;

  /** Tool metadata annotations (title, visibility, etc.) */
  abstract readonly annotations: ToolAnnotations;

  /** Zod schema for runtime input validation and type inference */
  readonly inputSchema: InputSchema;

  /**
   * Zod object schema of what a successful call returns. Every tool has one: it is advertised
   * as the tool's `outputSchema`, and the SDK (and the client) reject a successful result
   * whose `structuredContent` does not match it.
   */
  readonly outputSchema: OutputSchema;

  /** Reference to the MCP server instance */
  protected server: McpServer | null = null;

  constructor(params: { inputSchema: InputSchema; outputSchema: OutputSchema }) {
    this.inputSchema = params.inputSchema;
    this.outputSchema = params.outputSchema;
  }

  /**
   * Installs the tool to the given MCP server.
   *
   * Registers the tool with the server and stores a reference for logging. The input
   * schema is registered by its object shape (the SDK validates only the shape; see
   * {@link parseInput}); the output schema is registered whole, so that its own
   * `additionalProperties: true` is advertised instead of the SDK's closed wrapper.
   *
   * @param {McpServer} server - MCP server instance to register with
   * @returns {RegisteredTool} The registered tool instance
   */
  installTo(server: McpServer): RegisteredTool {
    this.server = server;
    shapeOf(this.outputSchema); // MCP output schemas are objects: refuse anything else here

    const config: {
      title?: string;
      description?: string;
      inputSchema: z.ZodRawShape;
      outputSchema: ZodType;
      annotations?: ToolAnnotations;
    } = {
      title: this.annotations.title,
      description: this.description,
      inputSchema: shapeOf(this.inputSchema),
      outputSchema: this.outputSchema,
      annotations: this.annotations,
    };

    return server.registerTool(
      this.name,
      config,
      async (args: ToolArguments, extra: ToolExtra): Promise<CallToolResult> => {
        // With VERBOSE on, every call and its outcome is logged to stderr (never stdout,
        // which carries the stdio protocol). Arguments are summarized, not dumped.
        const started = Date.now();
        logger.info(`Tool call: ${this.name} ${summarizeArgs(args)}`);
        try {
          // The call's cancellation signal is kept for the requests the tool makes (utils/call-signal.ts).
          const result = await withCallSignal(extra.signal, () => this.run(args, extra));
          logger.info(`Tool done: ${this.name} ${result.isError ? 'error' : 'ok'} in ${Date.now() - started} ms`);
          return result;
        } catch (error) {
          logger.info(`Tool done: ${this.name} crashed in ${Date.now() - started} ms`);
          // The cause goes to stderr, for the operator, whatever VERBOSE says. The client
          // gets a generic message, so internal details (paths, stack fragments) never leak.
          const stack = error instanceof Error ? error.stack : undefined;
          logger.error(`${this.name} failed unexpectedly: ${errorMessage(error)}${stack ? `\n${stack}` : ''}`);
          return this.errorResponse({
            error: `${this.name} failed due to an unexpected internal error`,
            status_code: 500,
          });
        }
      }
    );
  }

  /**
   * Tool logic to be implemented by subclasses.
   *
   * Implement this method to define tool-specific behavior. Input is automatically
   * validated against the inputSchema before execution.
   *
   * @param {unknown} rawInput - Raw input parameters (will be validated by MCP)
   * @param {ToolExtra} extra - Optional request metadata and context
   * @returns {Promise<CallToolResult>} Promise resolving to tool execution result
   */
  abstract run(rawInput: unknown, extra?: ToolExtra): Promise<CallToolResult>;

  /**
   * Re-validates the raw input against the full input schema.
   *
   * The MCP SDK validates only the object shape, so cross-field rules added with
   * `.refine()` (exactly one of two fields, at least one field, ...) run here. Returns the parsed value or an ErrorResponse
   * the tool can hand to {@link errorResponse}.
   *
   * @param {unknown} rawInput - The input as the SDK delivered it
   * @returns {z.infer<InputSchema> | ErrorResponse} Parsed input or a validation error
   */
  protected parseInput(rawInput: unknown): z.infer<InputSchema> | ErrorResponse {
    const result = this.inputSchema.safeParse(rawInput);
    if (result.success) return result.data as z.infer<InputSchema>;
    const issues = result.error.issues
      .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('; ');
    return { error: `Invalid input for ${this.name}: ${issues}`, status_code: 400, code: 'validation' };
  }

  /**
   * Helper method to send logging messages.
   *
   * Sends structured log messages to the MCP client for debugging and monitoring.
   * Messages are logged at different severity levels (debug, info, warning, error).
   *
   * @param {string} level - Log severity level
   * @param {unknown} data - Log message or structured data
   */
  protected log(level: 'debug' | 'info' | 'warning' | 'error', data: unknown): void {
    if (this.server?.server) {
      // A message for a connection that has closed meanwhile is dropped. The send is not
      // awaited, so a rejection left alone would be an unhandled one and end the process.
      this.server.server.sendLoggingMessage({ level, data }).catch(() => undefined);
    }
  }

  /**
   * The result of a successful call: `data` as `structuredContent`, which the SDK and the
   * client check against {@link outputSchema}, and as text for clients that read only the
   * content blocks: the JSON itself, or `text` when the tool has a better rendering of the
   * same thing (Markdown).
   *
   * The result is checked against the output schema here first. One that does not match
   * goes out as {@link resultMismatchResponse} instead, never as structured content that
   * the SDK and the client would refuse.
   *
   * Names, descriptions and pages in a result were written by other people, so control and
   * bidirectional characters are removed from every string first, the style JSON (`data`)
   * and JSON Patch fixes (`fix`) aside ({@link cleanResult}).
   *
   * @param data - The result, typed by the output schema
   * @param text - The text block; default the JSON of `data`
   * @returns {CallToolResult} CallToolResult with structured content and one text block
   */
  protected structuredResponse(data: z.infer<OutputSchema>, text?: string): CallToolResult {
    const shown = cleanResult(data);
    const checked = this.outputSchema.safeParse(shown);
    if (!checked.success) return this.resultMismatchResponse(shown, checked.error.issues);
    return {
      content: [{ type: 'text', text: text === undefined ? JSON.stringify(shown) : withoutHiddenCharacters(text) }],
      structuredContent: shown as Record<string, unknown>,
    };
  }

  /**
   * A result that does not match the tool's output schema: a bug in this server, or a portal
   * answer that changed shape. Sent as structured content, the SDK would replace it with
   * "Output validation error" after the tool had done its work, so a model could repeat a
   * change that was made. Instead the mismatch is logged for the operator, and the call
   * returns an error that says it completed, carries the result in `details.result`, and,
   * for a tool that changes something, says not to repeat it. Error results carry no
   * structured content, so every client lets this one through.
   *
   * @param data - The result as the tool built it
   * @param issues - What the output schema found wrong
   * @returns {CallToolResult} CallToolResult flagged as an error, with the result in its details
   */
  private resultMismatchResponse(data: unknown, issues: readonly z.core.$ZodIssue[]): CallToolResult {
    // Paths and messages only: never the values, which can hold an API key.
    const problems = issues.map((i) => `${i.path.map(String).join('.') || '(result)'}: ${i.message}`);
    logger.error(`${this.name}: result does not match its output schema: ${problems.join('; ')}`);
    const changes = this.annotations.readOnlyHint !== true;
    return this.errorResponse({
      error: changes
        ? `${this.name} completed: the change was made. Its result does not match the tool's output schema ` +
          '(a bug in this server), so it is returned in details.result. Do not repeat the call; read the item ' +
          'again if you need to check it.'
        : `${this.name} worked, but its result does not match the tool's output schema (a bug in this server), ` +
          'so it is returned in details.result. Use it as it is.',
      status_code: 500,
      code: 'result_mismatch',
      details: { result: data, problems },
    });
  }

  /**
   * Helper to create an error response.
   *
   * Serializes the error payload as JSON text (same shape the services return) and
   * marks the result with `isError: true`, so MCP hosts and models can distinguish a
   * failed call from a successful one instead of parsing the body.
   *
   * @param {unknown} error - Error payload (typically an ErrorResponse-shaped object)
   * @returns {CallToolResult} CallToolResult flagged as an error
   */
  protected errorResponse(error: unknown): CallToolResult {
    return {
      // A portal error can quote a name or a description: cleaned like a result.
      content: [{ type: 'text', text: JSON.stringify(cleanResult(error)) }],
      isError: true,
    };
  }
}

/**
 * Returns the raw shape of a Zod object schema so it can be registered with the MCP
 * SDK (which takes a shape, not a schema). In Zod 4 `.refine()` keeps the ZodObject
 * (checks are attached to it) and `.transform()` / `.pipe()` produce a ZodPipe whose
 * input side is the object, so both are looked through here.
 */
function shapeOf(schema: ZodType): z.ZodRawShape {
  let s: ZodType = schema;
  while (s instanceof z.ZodPipe) s = s.in as ZodType;
  if (s instanceof z.ZodObject) return s.shape as z.ZodRawShape;
  throw new Error('Tool schemas must be Zod object schemas (optionally refined or piped)');
}
