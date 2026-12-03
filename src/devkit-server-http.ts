/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Request, Response, NextFunction } from 'express';
import express from 'express';
import cors from 'cors';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { StatusCodes } from 'http-status-codes';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';

import { logger, loggedName } from './utils/logger.js';
import { errorKind, errorMessage } from './utils/errors.js';
import { ConnectionLimit, FailedKeyLimit, LogThrottle } from './utils/refusals.js';
import { summarizeArgs } from './utils/summarize-args.js';
import { config, configProblem } from './config/env.js';
import { secretProblem } from './config/secrets.js';
import { STYLES_API, STYLE_LIMITS } from './config/constants.js';
import { timeoutSummary } from './utils/requests.js';
import { VERSION, NAME } from './version.js';
import { buildServerInstructions } from './config/instructions.js';
import { createTools } from './tools/index.js';
import { registerResources } from './resources/index.js';

// Constants
const CONSTANTS = {
  HTTP: {
    KEEP_ALIVE_TIMEOUT: 5,
    KEEP_ALIVE_MAX: 100,
    PREFLIGHT_CACHE: 86400, // 24 hours
    /**
     * How long a client may take to send the headers of a request, in milliseconds. They are a
     * few hundred bytes, and a caller has shown no key before they are complete: Node's own
     * 60 s lets a connection be held open four times as long for nothing.
     */
    HEADERS_TIMEOUT_MS: 15_000,
    /**
     * How long a client may take to send a whole request, body included, in milliseconds. The
     * largest body is a style of up to 40 MiB, which takes about a minute on a link of 6 megabits a second; Node's own
     * 300 s lets a connection be held for five minutes.
     */
    REQUEST_TIMEOUT_MS: 120_000,
    /**
     * How often the two timeouts above are checked, in milliseconds. Node's own 30 s lets a
     * connection that sends nothing stay for up to 45 s where the headers timeout says 15.
     */
    TIMEOUT_CHECK_MS: 2_000,
    /**
     * Most connections open at once: per address, of those that have shown no key, and in all.
     * Each one can cost a server core while it sends, so the number is capped. MCP clients use a
     * few each. At a limit, a new connection takes the place of the oldest that has shown no key
     * (see ConnectionLimit), so holding connections open keeps nobody out, and a connection that
     * has shown the key no longer counts against its address. Behind a reverse proxy
     * (MCP_TRUST_PROXY) every connection comes from the proxy, and only the total counts.
     */
    MAX_CONNECTIONS_PER_ADDRESS: 32,
    MAX_CONNECTIONS: 1024,
    /**
     * A connection refused because every connection counted has shown the key is not counted. Its
     * first request is answered 503 with this Retry-After, in seconds, and the connection is
     * closed when no request has come within REFUSED_WAIT_MS.
     */
    REFUSED_RETRY_AFTER_S: 5,
    REFUSED_WAIT_MS: 2_000,
  },
  /**
   * How much of a request body is still taken after the answer went out before the body was
   * read (a refusal, or a route that reads none), and for how long. Left alone, the whole body
   * would be read off the wire to make the connection usable again: gigabytes, at this server's
   * cost. Closing at once would cost nothing, but a client still sending then sees a broken
   * connection where it should see the answer. So a little more is taken, then the connection
   * is closed:
   * - from a caller that has not shown the key, enough for an ordinary request, so that a wrong
   *   key is told so;
   * - from one that has, enough for any body the server could have taken, so that a style
   *   over the limit is told so.
   */
  UNREAD_BODY: {
    WITHOUT_KEY_BYTES: 64 * 1024,
    WITHOUT_KEY_MS: 2_000,
    WITH_KEY_BYTES: 64 * 1024 * 1024,
    WITH_KEY_MS: 10_000,
  },
  METRICS: {
    MAX_SAMPLES: 1000, // Keep last 1000 measurements
  },
  SHUTDOWN_TIMEOUT_MS: 10_000,
  /**
   * Requests with a missing or wrong key. An address may send this many a minute, which is
   * what the portal itself allows before it refuses a bad key for a while; past that it is
   * answered 429 until its minute is over. A request with the right key is never counted, nor
   * refused by this limit.
   */
  REFUSED: {
    MAX_PER_ADDRESS: 20,
    WINDOW_MS: 60_000,
    MAX_ADDRESSES: 10_000,
  },
  /** Warnings of one kind (refused key, refused origin) written per minute; the rest are counted. */
  WARNINGS_PER_MINUTE: 10,
  /**
   * Most JSON-RPC messages in one request. The rate limit counts a request once, whatever it
   * holds, so a batch would otherwise carry any number of tool calls for the price of one.
   * Current MCP clients send one message per request.
   */
  MAX_BATCH_MESSAGES: 10,
  /**
   * Most JSON values in one request body. Parsing costs memory per value, not per byte: a body
   * of a few megabytes made of tiny values (`[{},{},…]`) takes hundreds of megabytes to parse,
   * and a few such requests at once could end the server. A style made in Studio has about
   * 10,000 values. Counted on the unpacked body before it is parsed (see {@link countJsonValues}).
   */
  MAX_BODY_VALUES: 1_000_000,
  /**
   * Largest request body that carries no style document, in bytes. Only a style can be large
   * (one that holds its own fonts or many images runs to megabytes); every other request is a
   * few kilobytes. So the full limit (MCP_MAX_BODY_BYTES) is kept for a call of one of
   * {@link STYLE_BODY_TOOLS} with `data`, and any other body is held to this.
   */
  MAX_PLAIN_BODY_BYTES: 1024 * 1024,
};

/** The tools whose `data` argument is a whole style document. */
const STYLE_BODY_TOOLS: readonly string[] = ['create_style', 'update_style', 'validate_style'];

const REQUIRED_HEADER = 'magiclane-access-key';

/**
 * The request headers a browser client may send. Besides the key, the MCP client sends
 * `mcp-protocol-version` on every request after `initialize`, and `mcp-session-id` and
 * `last-event-id` when it has them: a preflight that does not allow them stops the client.
 */
const CORS_ALLOWED_HEADERS: readonly string[] = [
  'Content-Type',
  'Authorization',
  REQUIRED_HEADER,
  'mcp-protocol-version',
  'mcp-session-id',
  'last-event-id',
];

/** The answer headers a browser client may read: how long to wait after a 429, and the rate limit. */
const CORS_EXPOSED_HEADERS: readonly string[] = [
  'Retry-After',
  'RateLimit-Policy',
  'RateLimit-Limit',
  'RateLimit-Remaining',
  'RateLimit-Reset',
];

/** The metrics label of a `tools/call` that names no tool of this server. */
const UNKNOWN_TOOL = 'unknown';

/**
 * The bind addresses that only this computer can reach. Any other needs MCP_AUTH_TOKEN, and
 * is warned about at start.
 */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * The headers a reverse proxy adds to say whom it forwards a request for. Without
 * MCP_AUTH_TOKEN a request that carries one is refused: it came from another machine.
 */
const FORWARDING_HEADERS: readonly string[] = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip'];

/**
 * Augmented Express Request with MCP-specific fields attached by middleware.
 */
interface MlRequest extends Request {
  /** Set by the request-logging middleware, which runs before every route. */
  mcpRequestId: string;
  /** The size of the unpacked body in bytes, set when the body is read. */
  bodyBytes?: number;
  /** Set once the request has shown the server's key. */
  keyed?: boolean;
}

/**
 * The durations of one kind of call, in milliseconds: the last {@link CONSTANTS.METRICS.MAX_SAMPLES}
 * for the quantiles, and the count and sum since the server started, which only grow, as
 * Prometheus expects of a summary's `_count` and `_sum`.
 */
interface Durations {
  samples: number[];
  count: number;
  sum: number;
}

// Metrics Types
interface Metrics {
  requestDuration: Durations;
  toolExecutionTime: Map<string, Durations>;
}

// In-memory metrics collector (process-global, not per-request)
const metrics: Metrics = {
  requestDuration: { samples: [], count: 0, sum: 0 },
  toolExecutionTime: new Map(),
};

/** Adds one duration: to the samples, dropping the oldest past the limit, and to the totals. */
function recordDuration(durations: Durations, durationMs: number): void {
  durations.samples.push(durationMs);
  if (durations.samples.length > CONSTANTS.METRICS.MAX_SAMPLES) durations.samples.shift();
  durations.count += 1;
  durations.sum += durationMs;
}

// Calculate percentile from array of values
function percentile(arr: number[], p: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const index = Math.ceil((sorted.length - 1) * p);
  return sorted[index];
}

// Record tool execution time
function recordToolExecution(toolName: string, durationMs: number): void {
  let durations = metrics.toolExecutionTime.get(toolName);
  if (!durations) {
    durations = { samples: [], count: 0, sum: 0 };
    metrics.toolExecutionTime.set(toolName, durations);
  }
  recordDuration(durations, durationMs);
}

/**
 * The lines of one Prometheus summary: the 0.5, 0.95 and 0.99 quantiles of the samples, then
 * `_sum` and `_count`. `labels` (such as `tool="list_styles"`) go on every line.
 */
function summaryLines(name: string, labels: string, durations: Durations): string[] {
  const own = labels ? `{${labels}}` : '';
  const withQuantile = (q: number): string => `{${labels ? `${labels},` : ''}quantile="${q}"}`;
  return [
    ...[0.5, 0.95, 0.99].map((q) => `${name}${withQuantile(q)} ${percentile(durations.samples, q)}`),
    `${name}_sum${own} ${durations.sum}`,
    `${name}_count${own} ${durations.count}`,
  ];
}

// Server Configuration
interface ServerConfig {
  port: number;
  host: string;
  /**
   * The browser origins allowed to call the server (ALLOWED_ORIGINS), as browsers send them in
   * the `Origin` header. Empty: a request with an `Origin` header is refused.
   */
  allowedOrigins: readonly string[];
  rateLimitMax: number;
  rateLimitWindow: number;
  /** Largest request body read, in bytes (MCP_MAX_BODY_BYTES). */
  maxBodyBytes: number;
  /**
   * How many reverse proxies stand in front of the server (MCP_TRUST_PROXY); 0 when none is
   * named. A client's address is then read from the `X-Forwarded-For` header, that many
   * entries from its end, so the limits per address count each client and not the proxy.
   */
  trustedProxies: number;
  /**
   * The token clients present (MCP_AUTH_TOKEN). When it is not set, clients present the secret
   * key itself, which is allowed only while the server listens on this computer alone.
   */
  authToken: string | undefined;
}

// HTTP Stateless MCP server
export class DevKitHTTPServer {
  private app = express();
  private httpServer: Server | null = null;

  private config: ServerConfig;

  /**
   * The names of the tools this server offers. The per-tool metrics are labelled with these
   * and nothing else: a name taken from a request would let a caller add entries without end
   * and write its own lines into the metrics page.
   */
  private readonly toolNames: ReadonlySet<string> = new Set(
    createTools({ localFiles: false, toolsets: config.MAGICLANE_TOOLSETS }).map((tool) => tool.name)
  );

  /**
   * Whether this server offers a tool that takes a whole style document. Only then can a body
   * be large: a server without one (offline maps alone, say) holds every body to the plain limit.
   */
  private readonly takesStyles = STYLE_BODY_TOOLS.some((name) => this.toolNames.has(name));

  /** The connections open now, and which of them a request with the key came over. */
  private readonly connections: ConnectionLimit<Socket>;
  /** Connections refused at the limit: their first request is answered 503, and they close. */
  private readonly refusedConnections = new WeakSet<Socket>();

  /** Requests with a missing or wrong key, per address. */
  private readonly failedKeys = new FailedKeyLimit(
    CONSTANTS.REFUSED.MAX_PER_ADDRESS,
    CONSTANTS.REFUSED.WINDOW_MS,
    CONSTANTS.REFUSED.MAX_ADDRESSES
  );

  /**
   * The warnings about refused requests. They are always printed and come from callers who
   * have shown no key, so each kind is capped per minute and the rest counted.
   */
  private readonly keyWarnings = new LogThrottle(
    'requests refused for a missing or wrong key',
    CONSTANTS.WARNINGS_PER_MINUTE,
    60_000
  );
  private readonly originWarnings = new LogThrottle(
    'requests refused for their origin',
    CONSTANTS.WARNINGS_PER_MINUTE,
    60_000
  );
  private readonly remoteWarnings = new LogThrottle(
    'requests refused because they did not come from this computer',
    CONSTANTS.WARNINGS_PER_MINUTE,
    60_000
  );
  /**
   * Requests the web framework itself could not take, requests Node does not pass on (an Expect
   * header other than 100-continue), and errors no route answered: capped the same way.
   */
  private readonly malformedWarnings = new LogThrottle(
    'requests refused as malformed',
    CONSTANTS.WARNINGS_PER_MINUTE,
    60_000
  );
  private readonly connectionWarnings = new LogThrottle(
    'connections closed at the connection limit',
    CONSTANTS.WARNINGS_PER_MINUTE,
    60_000
  );
  private readonly unhandledErrors = new LogThrottle(
    'unhandled errors',
    CONSTANTS.WARNINGS_PER_MINUTE,
    60_000,
    Date.now,
    (line) => logger.error(line)
  );

  /**
   * @throws {Error} When a limit cannot be read (see {@link resolveHttpSettings}), or the client
   *   token is unfit or missing (see {@link resolveClientToken})
   */
  constructor(port: number = 3000, host: string = '127.0.0.1') {
    this.config = { port, host, ...resolveHttpSettings(), authToken: resolveClientToken(host) };
    if (this.config.trustedProxies > 0) {
      // Without a token a request that came through a proxy is refused, so there is nothing to
      // count: the setting would only look as if it did something.
      if (!this.config.authToken) {
        throw new Error(
          'MCP_TRUST_PROXY is set but MCP_AUTH_TOKEN is not: behind a reverse proxy clients sign in with the ' +
            'token. Set MCP_AUTH_TOKEN, or remove MCP_TRUST_PROXY.'
        );
      }
      this.app.set('trust proxy', this.config.trustedProxies);
    }
    this.connections = new ConnectionLimit<Socket>(
      // Behind a proxy every connection comes from the proxy's address.
      this.config.trustedProxies > 0 ? Infinity : CONSTANTS.HTTP.MAX_CONNECTIONS_PER_ADDRESS,
      CONSTANTS.HTTP.MAX_CONNECTIONS
    );

    this.setupApp();
  }

  /**
   * Creates a fresh MCP server instance with all tools registered.
   * Called once per request in stateless mode.
   */
  private createMcpServer(): McpServer {
    const server = new McpServer(
      {
        name: NAME,
        version: VERSION,
      },
      {
        capabilities: {
          tools: {},
          logging: {},
        },
        instructions: buildServerInstructions(config.MAGICLANE_TOOLSETS, false),
      }
    );

    // A path sent over HTTP would name a file on this server, not the client's: inline JSON only.
    for (const tool of createTools({ localFiles: false, toolsets: config.MAGICLANE_TOOLSETS })) {
      tool.installTo(server);
    }
    registerResources(server, config.MAGICLANE_TOOLSETS);

    return server;
  }

  /**
   * Logs the security-relevant configuration at startup, and warns when the server listens
   * on an address other machines can reach. The warning is printed whatever `VERBOSE` says.
   */
  private validateSecurityConfig(): void {
    logger.info(`HTTP timeout: ${timeoutSummary(config.HTTP_TIMEOUT_SECONDS)}`);

    if (this.config.allowedOrigins.length === 0) {
      // Not a risk to warn about: with no origin named, the origin check refuses every
      // request that carries one.
      logger.info('Browser origins: none (ALLOWED_ORIGINS is not set); a request with an Origin header is refused');
    } else {
      logger.info(`Browser origins allowed: ${this.config.allowedOrigins.join(', ')}`);
    }

    logger.info(
      this.config.authToken
        ? 'Clients sign in with MCP_AUTH_TOKEN; the secret key stays on this server'
        : 'Clients sign in with the secret key (MCP_AUTH_TOKEN is not set), so only requests made on this ' +
            'computer are answered: one sent through a proxy, or to another host name, is refused'
    );
    if (LOCAL_HOSTS.has(this.config.host)) {
      logger.info(`Listening on this computer only: ${this.config.host}`);
    } else {
      // Only with a token: without one, resolveClientToken has already refused to start.
      logger.warn(
        `Listening on "${this.config.host}", which other machines can reach. Every request carries ` +
          'MCP_AUTH_TOKEN, so put the server behind TLS.'
      );
    }

    logger.info(`Rate limit: ${this.config.rateLimitMax} requests per ${this.config.rateLimitWindow}ms`);
    logger.info(
      this.config.trustedProxies > 0
        ? `Client addresses are read from X-Forwarded-For, behind ${this.config.trustedProxies} proxy (MCP_TRUST_PROXY)`
        : 'Client addresses are those of the connections (MCP_TRUST_PROXY is not set): behind a reverse proxy, ' +
            'every client counts as one for the limits per address'
    );
    logger.info(`Largest request body: ${this.bodyLimit()} bytes`);
  }

  /**
   * Extracts the access key the client presents: MCP_AUTH_TOKEN, or the secret key when the
   * server has no token.
   *
   * Accepts the key in either of two headers, in priority order:
   *   1. `magiclane-access-key: <key>` - the canonical header.
   *   2. `Authorization: Bearer <key>` (or a raw `Authorization: <key>`) -
   *      the standard scheme many MCP clients (e.g. the MCP Inspector UI) send
   *      by default, so the key works there without custom-header configuration.
   *
   * Returns null when no usable key is present.
   */
  private presentedKey(req: Request): string | null {
    const primary = req.header(REQUIRED_HEADER);
    if (!Array.isArray(primary) && primary && primary.trim()) {
      return primary.trim();
    }

    const authHeader = req.header('authorization');
    if (!Array.isArray(authHeader) && authHeader && authHeader.trim()) {
      const value = authHeader.trim();
      // Strip an optional "Bearer " scheme prefix (case-insensitive).
      const bearerMatch = /^Bearer\s+(.+)$/i.exec(value);
      return bearerMatch ? bearerMatch[1].trim() : value;
    }

    return null;
  }

  /** Whether only this computer reaches the server: it listens on a loopback address, and no proxy is named in front of it. */
  private localOnly(): boolean {
    return LOCAL_HOSTS.has(this.config.host) && this.config.trustedProxies === 0;
  }

  /**
   * Whether the presented key is the server's: MCP_AUTH_TOKEN when it is set, otherwise the
   * secret key. With a token, the secret key is not accepted from clients.
   *
   * The SHA-256 digests of the two are compared with `timingSafeEqual`. Digests always have
   * the same length, so the time the comparison takes says nothing about the key, not even
   * its length.
   */
  private isServerKey(presented: string): boolean {
    const expected = this.config.authToken ?? config.MAGICLANE_SECRET_KEY;
    if (!expected) return false;
    return timingSafeEqual(sha256(presented), sha256(expected));
  }

  /**
   * Core MCP request handler.
   *
   * Creates a fresh {@link McpServer} and {@link StreamableHTTPServerTransport} per
   * request (stateless mode), connects them, delegates to the transport, and
   * guarantees cleanup via a `res.once('close')` listener.
   */
  private async handleMcpRequest(req: Request, res: Response): Promise<void> {
    const startTime = Date.now();
    const requestId = (req as MlRequest).mcpRequestId;

    // Connection optimization hints, unless the client asked to close: said over a
    // `Connection: close`, keep-alive holds the socket open until it times out.
    if (asksToClose(req.headers.connection)) {
      closeAfterAnswer(res);
    } else {
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Keep-Alive', `timeout=${CONSTANTS.HTTP.KEEP_ALIVE_TIMEOUT}, max=${CONSTANTS.HTTP.KEEP_ALIVE_MAX}`);
    }

    // Create fresh server and stateless transport
    const server = this.createMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // Stateless mode
    });

    // Whether the client went away before the whole answer was sent. Read when the connection
    // closes: once the transport is done, an answer cut off reads as ended as well.
    let cutOff = false;

    // Attach cleanup before handling to guarantee it runs
    const onClose = async (): Promise<void> => {
      cutOff = !res.writableFinished;
      const duration = Date.now() - startTime;
      recordDuration(metrics.requestDuration, duration);

      // Record per-tool execution time for tools/call requests so /metrics can
      // report per-tool latency (supports single and batched JSON-RPC bodies). A call that
      // names no tool of this server is counted under one fixed label.
      try {
        const bodies = Array.isArray(req.body) ? req.body : [req.body];
        for (const body of bodies) {
          if (body && body.method === 'tools/call' && typeof body.params?.name === 'string') {
            recordToolExecution(this.toolNames.has(body.params.name) ? body.params.name : UNKNOWN_TOOL, duration);
          }
        }
      } catch {
        /* metrics are best-effort; never fail a request over them */
      }

      try {
        await transport.close();
        await server.close();
        logger.debug(`[${requestId}] Cleaned up server/transport (${duration}ms)`);
      } catch (err) {
        logger.error(`[${requestId}] Cleanup error: ${err}`);
      }
    };

    res.once('close', onClose);

    try {
      logger.debug(`[${requestId}] Created fresh MCP server instance`);

      // Connect and handle request
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);

      logger.info(
        cutOff
          ? `[${requestId}] Client disconnected before the answer was sent`
          : `[${requestId}] Request handled successfully`
      );
    } catch (error) {
      const message = errorMessage(error);
      const stack = error instanceof Error ? error.stack : undefined;

      logger.error(`[${requestId}] Unhandled error in MCP request handler: ${message}${stack ? `\n${stack}` : ''}`);

      // Return generic error, never leak internal details
      if (!res.headersSent) {
        res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
          jsonrpc: '2.0',
          error: {
            code: ErrorCode.InternalError,
            message: 'An internal server error occurred.',
          },
          id: req.body?.id ?? null,
        });
      }
    }
  }

  /**
   * Configures the Express application with all middleware and route handlers.
   * Called once from the constructor.
   */
  private setupApp(): void {
    this.validateSecurityConfig();

    // Express otherwise names itself in every answer.
    this.app.disable('x-powered-by');

    // Request id and logging: before every step that can refuse a request (the origin check
    // included) or fail, so that each refusal and each error line carries the id.
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      const requestId = randomUUID();
      (req as MlRequest).mcpRequestId = requestId;

      // The path and the User-Agent are the caller's own text, from a caller who has shown no key
      // yet: each is cut short and quoted like any other name in a log line.
      logger.debug(
        `[${requestId}] ${req.method} ${loggedName(req.path)} - UA: ${loggedName(req.headers['user-agent'])} IP: ${clientAddress(req)}`
      );

      // When the answer is ready and the request's body has not all arrived, only a bounded part
      // of the rest is taken (CONSTANTS.UNREAD_BODY).
      // cspell:ignore prefinish
      res.once('prefinish', () => {
        if (req.complete) return;
        const limits = CONSTANTS.UNREAD_BODY;
        if ((req as MlRequest).keyed) takeRestOfBody(req, limits.WITH_KEY_BYTES, limits.WITH_KEY_MS);
        else takeRestOfBody(req, limits.WITHOUT_KEY_BYTES, limits.WITHOUT_KEY_MS);
      });

      next();
    });

    // CORS Preflight. Only an allowed origin is named back; for any other the answer has no
    // Access-Control-Allow-Origin, and the browser does not send the request. A plain
    // middleware, not a route with a pattern: for a pattern the framework decodes the path of
    // every request, of any method, and a path with a broken %-escape then fails here, before
    // the origin, host and key checks below.
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'OPTIONS') return next();
      const origin = req.headers.origin;
      if (origin !== undefined && this.config.allowedOrigins.includes(origin)) {
        res.header('Access-Control-Allow-Origin', origin);
      }
      res.header('Vary', 'Origin');
      res.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.header('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS.join(', '));
      res.header('Access-Control-Max-Age', String(CONSTANTS.HTTP.PREFLIGHT_CACHE));
      res.sendStatus(StatusCodes.NO_CONTENT);
    });

    // Origin Validation (DNS rebinding protection)
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      const origin = req.headers.origin;

      // Allow non-browser clients
      if (!origin) return next();

      if (this.config.allowedOrigins.includes(origin)) return next();

      // The origin comes from a caller who has not shown the key yet, and this line is always
      // printed, so it is cut short and capped per minute.
      this.originWarnings.warn(
        `[${(req as MlRequest).mcpRequestId}] Rejected request from origin ${loggedName(origin)}: ` +
          (this.config.allowedOrigins.length === 0 ? 'no browser origin is allowed' : 'it is not in ALLOWED_ORIGINS')
      );
      return res.status(StatusCodes.FORBIDDEN).json({
        jsonrpc: '2.0',
        error: {
          code: ErrorCode.InvalidRequest,
          message: 'Forbidden: Origin not allowed',
        },
        // The body is not read yet, so the request's id is not known.
        id: null,
      });
    });

    // CORS
    this.app.use(
      cors({
        // A list: the answer names the request's own origin when it is in it.
        origin: [...this.config.allowedOrigins],
        methods: ['POST', 'OPTIONS'],
        allowedHeaders: [...CORS_ALLOWED_HEADERS],
        exposedHeaders: [...CORS_EXPOSED_HEADERS],
        maxAge: CONSTANTS.HTTP.PREFLIGHT_CACHE,
      })
    );

    // Without MCP_AUTH_TOKEN clients present the secret key, which is allowed only to clients on
    // this computer. Listening on a loopback address is not enough: a reverse proxy on the same
    // machine would pass requests from anywhere. So a request must also be addressed to a
    // loopback name and carry no forwarding header. A proxy can still hide both (nginx sends
    // `Host: 127.0.0.1:3000` and no forwarding header by default), which is why the setup
    // guide says that any proxy needs MCP_AUTH_TOKEN.
    if (this.config.authToken === undefined) {
      this.app.use((req: Request, res: Response, next: NextFunction) => {
        const problem = remoteRequestProblem(req);
        if (problem === undefined) return next();
        this.remoteWarnings.warn(`[${(req as MlRequest).mcpRequestId}] Refused: ${problem}`);
        res.status(StatusCodes.FORBIDDEN).json({
          jsonrpc: '2.0',
          error: {
            code: ErrorCode.InvalidRequest,
            message:
              'Forbidden: this server has no MCP_AUTH_TOKEN, so it answers only requests made on this computer, ' +
              'to 127.0.0.1, localhost or ::1 and not through a proxy. To serve other clients, set MCP_AUTH_TOKEN ' +
              'on the server and have them present it.',
          },
          // The body is not read yet, so the request's id is not known.
          id: null,
        });
      });
    }

    // Authentication: from the headers alone, before any body is read. A caller without the
    // key gets nothing parsed, so it cannot make the server work on a large or malformed body.
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      // Only reading the health endpoint is open (probes carry no key). Any other method on
      // it, and every other path, the metrics included, needs the key.
      if (req.path === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        // A server that listens on this computer only is asked by its own name. A page in a
        // browser here can reach it under a name of its own (DNS rebinding), and the health
        // answer needs no key: so the name must be this computer's, with a token too. Behind a
        // proxy that MCP_TRUST_PROXY names, the name is whatever the proxy serves.
        // A request that names no host reads as "undefined", which is no name of this computer.
        if (this.localOnly() && !LOCAL_HOSTS.has(hostName(String(req.headers.host)))) {
          this.remoteWarnings.warn(
            `[${(req as MlRequest).mcpRequestId}] Refused: /health was asked as ${loggedName(req.headers.host)}, not as this computer`
          );
          res.status(StatusCodes.FORBIDDEN).json({
            jsonrpc: '2.0',
            error: {
              code: ErrorCode.InvalidRequest,
              message:
                'Forbidden: this server listens on this computer only, so /health answers requests addressed to ' +
                '127.0.0.1, localhost or ::1. Behind a reverse proxy, set MCP_TRUST_PROXY.',
            },
            id: null,
          });
          return;
        }
        return next();
      }

      const presented = this.presentedKey(req);

      // The presented key must match the server's: a presence check alone would let any
      // caller use the operator's secret key. See isServerKey for the comparison.
      if (!presented || !this.isServerKey(presented)) {
        const requestId = (req as MlRequest).mcpRequestId;
        // Refused requests have a limit of their own, per address. It is asked only here, for
        // a request whose key is wrong: a request with the right key never waits on it.
        const address = clientAddress(req);
        const wait = this.failedKeys.retryAfter(address);
        if (wait !== undefined) {
          this.keyWarnings.warn(`[${requestId}] Refused: too many requests with a missing or wrong key`);
          res
            .status(StatusCodes.TOO_MANY_REQUESTS)
            .set('Retry-After', String(wait))
            .json({
              jsonrpc: '2.0',
              error: {
                code: ErrorCode.InvalidRequest,
                message: `Too many requests with a missing or wrong key. Try again in ${wait} s.`,
              },
              id: null,
            });
          return;
        }
        this.failedKeys.record(address);
        this.keyWarnings.warn(`[${requestId}] Unauthorized: ${presented ? 'wrong' : 'missing'} access key`);
        res.status(StatusCodes.UNAUTHORIZED).json({
          jsonrpc: '2.0',
          error: {
            code: ErrorCode.InvalidRequest,
            message: `Unauthorized: send this server's access key in the '${REQUIRED_HEADER}' header or as 'Authorization: Bearer <key>'`,
          },
          // The body was not read, so the request's id is not known.
          id: null,
        });
        return;
      }

      (req as MlRequest).keyed = true;
      // The connection keeps its place when the connection limit is reached.
      this.connections.prove(req.socket);
      next();
    });

    // Rate Limiting: after the key check, so only requests with the key count. Counted before
    // it, refused requests used up the budget of the address, and behind a proxy, where every
    // client shares one address, a caller without the key could shut every client out.
    const limiter = rateLimit({
      windowMs: this.config.rateLimitWindow,
      limit: this.config.rateLimitMax,
      message: {
        jsonrpc: '2.0',
        error: {
          code: ErrorCode.InternalError,
          message: 'Too many requests. Please try again later.',
        },
        id: null,
      },
      standardHeaders: true,
      legacyHeaders: false,
      // The same address as the limit of refused requests counts, and the same /64 for IPv6.
      keyGenerator: (req) => ipKeyGenerator(clientAddress(req), 64),
    });
    this.app.use('/mcp', limiter);

    // Request Size Validation
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      const contentLength = parseInt(req.headers['content-length'] ?? '0', 10);

      if (contentLength > this.bodyLimit()) {
        res.status(StatusCodes.REQUEST_TOO_LONG).json({
          jsonrpc: '2.0',
          error: {
            code: ErrorCode.InvalidRequest,
            message: `Request too large. Maximum size: ${this.bodyLimit()} bytes`,
          },
          id: null,
        });
        return;
      }

      next();
    });

    // Body Parsing: only where a body is expected, on POST /mcp, which the key check above has
    // already passed. On every other route a body is left unread, so no caller can make the
    // server read, unpack and parse megabytes it has no use for. What the parser refuses (not
    // JSON, too large) is answered by the error handler registered after the routes.
    const parseBody = express.json({
      limit: this.bodyLimit(),
      // Runs on the unpacked body before it is parsed, so a body of too many values is
      // refused before it costs the memory of parsing it.
      verify: (req, _res, buf, encoding) => {
        // JSON between systems is UTF-8. The parser would also take UTF-16 and other UTF
        // encodings, which it decodes after this hook: the count below reads bytes as UTF-8,
        // so a body in another charset would be parsed uncounted.
        if (encoding.toLowerCase() !== 'utf-8') {
          throw Object.assign(new Error('charset is not UTF-8'), {
            status: StatusCodes.UNSUPPORTED_MEDIA_TYPE,
            type: NOT_UTF8,
          });
        }
        (req as MlRequest).bodyBytes = buf.length;
        // A large body that names none of the style tools cannot carry a style: refused before
        // it is parsed. The route checks what the parsed body really holds.
        if (buf.length > this.plainBodyLimit() && !STYLE_BODY_TOOLS.some((name) => buf.includes(`"${name}"`))) {
          throw Object.assign(new Error('large body without a style'), {
            status: StatusCodes.REQUEST_TOO_LONG,
            type: NO_STYLE_TOO_LARGE,
          });
        }
        if (countJsonValues(buf, CONSTANTS.MAX_BODY_VALUES) > CONSTANTS.MAX_BODY_VALUES) {
          throw Object.assign(new Error('too many JSON values'), {
            status: StatusCodes.REQUEST_TOO_LONG,
            type: TOO_MANY_VALUES,
          });
        }
      },
    });

    // A body over the limit is answered as soon as it is over. The parser refuses it too, but
    // only once the whole body has arrived, and a body sent in chunks announces no length: so
    // the bytes are counted as they come, and the rest is taken only up to CONSTANTS.UNREAD_BODY.
    const parseCappedBody = (req: Request, res: Response, next: NextFunction): void => {
      // The parser unpacks whatever this Node can, which for zstd depends on its version: the
      // same request would be served by one install and refused by another. So the packings
      // are named here, and anything else is refused like one the parser cannot unpack.
      const encoding = (req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (!BODY_ENCODINGS.includes(encoding)) {
        next(
          Object.assign(new Error('unsupported content encoding'), {
            status: StatusCodes.UNSUPPORTED_MEDIA_TYPE,
            type: UNSUPPORTED_ENCODING,
          })
        );
        return;
      }
      parseBody(req, res, next);
      // After the parser has started: its own listener is on the body by now, so it misses no byte.
      const limit = this.bodyLimit();
      let seen = 0;
      const count = (chunk: Buffer): void => {
        seen += chunk.length;
        if (seen <= limit) return;
        req.off('data', count);
        // Already answered: a body that is not JSON is refused without being read, and the rest
        // of it still arrives here. A second answer would throw, in a listener nothing catches.
        if (res.headersSent) return;
        logger.warn(`[${(req as MlRequest).mcpRequestId}] Request body refused while it came: over ${limit} bytes`);
        res.status(StatusCodes.REQUEST_TOO_LONG).json({
          jsonrpc: '2.0',
          error: { code: ErrorCode.InvalidRequest, message: `Request too large. Maximum size: ${limit} bytes` },
          id: null,
        });
      };
      req.on('data', count);
    };

    // MCP Endpoint - POST only
    this.app.post('/mcp', parseCappedBody, async (req: Request, res: Response, next: NextFunction) => {
      // Refused while it came (the counter above answered 413), though the parser could still
      // read it: a packed body can be over the limit packed and under it unpacked. A request
      // that was told no is not carried out.
      if (res.headersSent) return;
      // The web framework does not catch what an async handler throws. Anything that fails
      // here goes to the error handler below, which answers it; left alone it would be an
      // unhandled rejection.
      try {
        const requestId = (req as MlRequest).mcpRequestId;
        // Before the request is described for the log, which names every message.
        if (Array.isArray(req.body) && req.body.length > CONSTANTS.MAX_BATCH_MESSAGES) {
          logger.warn(`[${requestId}] Request body refused: ${StatusCodes.BAD_REQUEST} ${BATCH_TOO_LONG}`);
          res.status(StatusCodes.BAD_REQUEST).json({
            jsonrpc: '2.0',
            error: {
              code: ErrorCode.InvalidRequest,
              message:
                `Invalid Request: a batch may hold at most ${CONSTANTS.MAX_BATCH_MESSAGES} messages, and this one ` +
                `holds ${req.body.length}. Send them in separate requests.`,
            },
            id: null,
          });
          return;
        }
        // An empty batch is an Invalid Request of its own in JSON-RPC 2.0, answered with one error.
        if (Array.isArray(req.body) && req.body.length === 0) {
          logger.warn(`[${requestId}] Request body refused: ${StatusCodes.BAD_REQUEST} ${BATCH_EMPTY}`);
          res.status(StatusCodes.BAD_REQUEST).json({
            jsonrpc: '2.0',
            error: {
              code: ErrorCode.InvalidRequest,
              message: 'Invalid Request: the batch is empty. Send at least one message.',
            },
            id: null,
          });
          return;
        }
        // A large body is large by the style it carries: what it holds beside the style
        // documents is held to the limit of any other body, a batch included.
        if (
          ((req as MlRequest).bodyBytes ?? 0) > this.plainBodyLimit() &&
          bytesBesideStyles(req.body) > this.plainBodyLimit()
        ) {
          logger.warn(`[${requestId}] Request body refused: ${StatusCodes.REQUEST_TOO_LONG} ${NO_STYLE_TOO_LARGE}`);
          res.status(StatusCodes.REQUEST_TOO_LONG).json({
            jsonrpc: '2.0',
            error: { code: ErrorCode.InvalidRequest, message: this.noStyleTooLarge() },
            id: null,
          });
          return;
        }
        logger.info(`[${requestId}] /mcp POST ${describeRpc(req.body)}`);

        if (!req.is('application/json')) {
          logger.warn(`[${requestId}] Request body refused: ${StatusCodes.BAD_REQUEST} ${NOT_JSON_TYPE}`);
          res.status(StatusCodes.BAD_REQUEST).json({
            jsonrpc: '2.0',
            error: {
              code: ErrorCode.InvalidRequest,
              message: 'Invalid Request: Content-Type must be application/json',
            },
            id: req.body?.id ?? null,
          });
          return;
        }

        // The MCP transport answers a Host it cannot use with an empty 400, which no client
        // can read as JSON-RPC: such a request is answered here.
        if (!usableHost(req.headers.host)) {
          logger.warn(`[${requestId}] Request refused: the Host header ${loggedName(req.headers.host)} names no host`);
          res.status(StatusCodes.BAD_REQUEST).json({
            jsonrpc: '2.0',
            error: {
              code: ErrorCode.InvalidRequest,
              message:
                'Invalid Request: the Host header names no host. Send the host name or address, with or without a port.',
            },
            id: req.body?.id ?? null,
          });
          return;
        }

        await this.handleMcpRequest(req, res);
      } catch (error) {
        next(error);
      }
    });

    // Reject other methods on /mcp
    this.app.all('/mcp', (_req: Request, res: Response) => {
      res
        .status(StatusCodes.METHOD_NOT_ALLOWED)
        .set('Allow', 'POST')
        .json({
          jsonrpc: '2.0',
          error: {
            code: ErrorCode.MethodNotFound,
            message: 'Method not allowed. Use POST.',
          },
          id: null,
        });
    });

    // Health Endpoint
    this.app.get('/health', (_req: Request, res: Response) => {
      res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        pattern: 'stateless',
        uptime: process.uptime(),
        version: VERSION,
      });
    });

    // Metrics Endpoint, in the Prometheus text format (version 0.0.4): one HELP and one TYPE line
    // per metric family, before its samples. The durations are summaries: quantiles of the last
    // 1000 values, and a count and a sum since the start.
    this.app.get('/metrics', (_req: Request, res: Response) => {
      const memory = process.memoryUsage();
      const lines = [
        '# HELP nodejs_memory_usage_bytes Node.js memory usage by type',
        '# TYPE nodejs_memory_usage_bytes gauge',
        `nodejs_memory_usage_bytes{type="rss"} ${memory.rss}`,
        `nodejs_memory_usage_bytes{type="heapTotal"} ${memory.heapTotal}`,
        `nodejs_memory_usage_bytes{type="heapUsed"} ${memory.heapUsed}`,
        '# HELP nodejs_uptime_seconds Node.js process uptime in seconds',
        '# TYPE nodejs_uptime_seconds gauge',
        `nodejs_uptime_seconds ${process.uptime()}`,
        '# HELP mcp_pattern MCP server architecture pattern identifier',
        '# TYPE mcp_pattern gauge',
        'mcp_pattern{type="stateless"} 1',
        '# HELP mcp_request_duration_milliseconds MCP request duration; quantiles of the last 1000 requests',
        '# TYPE mcp_request_duration_milliseconds summary',
        ...summaryLines('mcp_request_duration_milliseconds', '', metrics.requestDuration),
        '# HELP mcp_tool_duration_milliseconds Tool call duration; quantiles of the last 1000 calls of each tool',
        '# TYPE mcp_tool_duration_milliseconds summary',
      ];
      // The tool names are this server's own (or "unknown"), so they need no escaping.
      for (const [toolName, durations] of metrics.toolExecutionTime) {
        lines.push(...summaryLines('mcp_tool_duration_milliseconds', `tool="${toolName}"`, durations));
      }

      res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.send(`${lines.join('\n')}\n`);
    });

    // 404 fallback
    this.app.use((_req: Request, res: Response) => {
      res.status(StatusCodes.NOT_FOUND).json({
        jsonrpc: '2.0',
        error: { code: ErrorCode.MethodNotFound, message: 'Endpoint not found' },
        id: null,
      });
    });

    // Errors raised before a route answered: a body the parser refused, or a route that threw.
    // Without this handler Express answers with an HTML page that carries the stack trace and
    // the install path. The detail goes to the log; the caller gets a JSON-RPC error.
    this.app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
      // A body refused while it came was answered then; the parser's own refusal comes after.
      if (res.headersSent) return;
      const requestId = (req as MlRequest).mcpRequestId;
      const refusal = bodyRefusal(err);

      if (!refusal && clientErrorStatus(err) !== undefined) {
        // A request the framework could not take, such as a path it could not decode. Its
        // message can quote the request, and the caller may have shown no key: only the
        // error's kind is logged, and the lines are capped.
        this.malformedWarnings.warn(`[${requestId}] Request refused as malformed: ${errorKind(err)}`);
        res.status(StatusCodes.BAD_REQUEST).json({
          jsonrpc: '2.0',
          error: { code: ErrorCode.InvalidRequest, message: 'Bad request.' },
          id: null,
        });
        return;
      }

      if (!refusal) {
        const stack = err instanceof Error ? err.stack : undefined;
        this.unhandledErrors.warn(`[${requestId}] Unhandled error: ${errorMessage(err)}${stack ? `\n${stack}` : ''}`);
        res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
          jsonrpc: '2.0',
          error: { code: ErrorCode.InternalError, message: 'An internal server error occurred.' },
          id: null,
        });
        return;
      }

      // The parser's own message quotes the body, so only its reason is logged.
      logger.warn(`[${requestId}] Request body refused: ${refusal.status} ${refusal.type}`);
      res.status(refusal.status).json({
        jsonrpc: '2.0',
        error:
          refusal.type === TOO_MANY_VALUES
            ? {
                code: ErrorCode.InvalidRequest,
                message: `Request too large: it holds more than ${CONSTANTS.MAX_BODY_VALUES} JSON values.`,
              }
            : refusal.type === NO_STYLE_TOO_LARGE
              ? { code: ErrorCode.InvalidRequest, message: this.noStyleTooLarge() }
              : refusal.type === UNSUPPORTED_ENCODING
                ? {
                    code: ErrorCode.InvalidRequest,
                    message:
                      'Unsupported Content-Encoding: send the JSON body as it is, or packed with gzip, deflate or br.',
                  }
                : // A charset the parser itself does not take is answered the same way as one this server refuses.
                  refusal.status === StatusCodes.UNSUPPORTED_MEDIA_TYPE
                  ? {
                      code: ErrorCode.InvalidRequest,
                      message: 'Unsupported charset: send the JSON body as UTF-8.',
                    }
                  : refusal.status === StatusCodes.REQUEST_TOO_LONG
                    ? {
                        code: ErrorCode.InvalidRequest,
                        message: `Request too large. Maximum size: ${this.bodyLimit()} bytes`,
                      }
                    : {
                        code: ErrorCode.ParseError,
                        message: 'Parse error: the request body could not be read as JSON',
                      },
        id: null,
      });
    });
  }

  /** The limit of a body that carries no style: MAX_PLAIN_BODY_BYTES, or the whole limit when that is smaller. */
  private plainBodyLimit(): number {
    return Math.min(CONSTANTS.MAX_PLAIN_BODY_BYTES, this.config.maxBodyBytes);
  }

  /** The largest body this server takes: the whole limit where a style can be sent, otherwise the plain one. */
  private bodyLimit(): number {
    return this.takesStyles ? this.config.maxBodyBytes : this.plainBodyLimit();
  }

  /** What a caller is told about a large body whose size is not that of a style it carries. */
  private noStyleTooLarge(): string {
    return (
      `Request too large: a body may be over ${this.plainBodyLimit()} bytes only by a style document it carries, ` +
      `as the data of ${STYLE_BODY_TOOLS.join(', ').replace(/, ([^,]*)$/, ' or $1')} (up to ` +
      `${this.config.maxBodyBytes} bytes in all).`
    );
  }

  /**
   * Starts the HTTP server and begins accepting connections.
   * Logs all registered tool names and the listen address on startup.
   */
  async start(): Promise<void> {
    logger.info(`Toolsets: ${config.MAGICLANE_TOOLSETS.join(', ')}`);
    for (const name of this.toolNames) {
      logger.info(`Tool available: ${name}`);
    }

    return new Promise<void>((resolve, reject) => {
      // A server of our own, not the web framework's listen(): a request goes through
      // serveRequest first, which refuses what the framework would answer without any check.
      this.httpServer = createServer(
        {
          headersTimeout: CONSTANTS.HTTP.HEADERS_TIMEOUT_MS,
          requestTimeout: CONSTANTS.HTTP.REQUEST_TIMEOUT_MS,
          connectionsCheckingInterval: CONSTANTS.HTTP.TIMEOUT_CHECK_MS,
        },
        (req, res) => this.serveRequest(req, res)
      );
      // Not Node's own maxConnections: past it, every new connection is closed, so a caller
      // without the key who holds that many open keeps every client out.
      this.httpServer.on('connection', (socket) => this.admitConnection(socket));
      // A request whose Expect header is not 100-continue never reaches serveRequest. Left to
      // Node, it gets an empty 417, and its whole body is then read, however long, with no check
      // made and no line logged. Answered here, it is refused like any request the server cannot
      // take: as JSON-RPC, and with little of its body read. 100-continue goes on as before.
      this.httpServer.on('checkExpectation', (req: IncomingMessage, res: ServerResponse) =>
        this.refuseEarly(
          req,
          res,
          StatusCodes.EXPECTATION_FAILED,
          'Expectation Failed: this server meets only Expect: 100-continue.',
          'its Expect header is not 100-continue'
        )
      );

      // A failure to listen (a port that is taken) is the 'error' event below, which logs it and rejects.
      this.httpServer.listen(this.config.port, this.config.host, () => {
        logger.info(`${NAME} v${VERSION} started on ${this.config.host}:${this.config.port} (PID: ${process.pid})`);
        logger.info(`Endpoints: POST /mcp and GET /metrics (with the key), GET /health`);

        resolve();
      });

      this.httpServer.on('error', (error: unknown) => {
        logger.error(`HTTP server error: ${error}`);
        reject(error);
      });
    });
  }

  /**
   * Counts a new connection against the limits, and closes the one that has to go for it: an
   * older connection that has shown no key, or the new one itself when every connection counted
   * has shown the key (see {@link ConnectionLimit}).
   */
  private admitConnection(socket: Socket): void {
    // A connection that closed before it was handed over has no address: counted under "".
    const address = socket.remoteAddress ?? '';
    const closed = this.connections.admit(socket, address);
    if (closed === socket) {
      // Not counted, and not closed at once: its first request is answered 503 with a Retry-After
      // (serveRequest), so a client learns to come back rather than seeing its connection reset.
      // One that sends nothing is closed soon.
      this.connectionWarnings.warn(
        `Connection from ${address} refused: the connection limit is reached, by clients with the key`
      );
      this.refusedConnections.add(socket);
      const timer = setTimeout(() => socket.destroy(), CONSTANTS.HTTP.REFUSED_WAIT_MS);
      timer.unref();
      socket.once('close', () => clearTimeout(timer));
      return;
    }
    socket.once('close', () => this.connections.release(socket));
    if (closed === undefined) return;
    this.connectionWarnings.warn(
      `A connection that had shown no key was closed to make room for a new one from ${address}`
    );
    closed.destroy();
  }

  /**
   * Hands a request to the web framework, unless its target is not a path the framework can read.
   *
   * The framework's router cannot read a target such as `http://[::1/x` or `//a@xn--/#x`: it
   * then skips every middleware, the origin, host and key checks included, and its own last
   * handler reads the whole body, however long, before it answers an HTML 404. So a target that
   * does not start with `/` is refused here, as JSON-RPC, and only a little of its body is
   * taken. MCP clients send a path; the full URL form (`POST http://host/mcp`) is meant for
   * proxies. A target with a fragment (`#`) is refused the same way: a fragment is never part
   * of a request target, no HTTP client sends one, and only for such a target does the router
   * fall back to Node's old URL parser. For a target such as `//user@host:port/#x` that parser
   * writes a deprecation warning that quotes the target of a caller who has shown no key. For
   * any other target the router cannot read, the
   * framework is given a last handler of our own in place of its own: the router calls it only
   * when no middleware answered, and every request it can read is answered by one (the last is
   * the 404), so whatever arrives there was not read, whatever its form.
   */
  private serveRequest(req: IncomingMessage, res: ServerResponse): void {
    if (this.refusedConnections.has(req.socket)) {
      // Refused at the connection limit (admitConnection), and already logged there.
      this.refuseEarly(
        req,
        res,
        StatusCodes.SERVICE_UNAVAILABLE,
        `Service unavailable: the server holds as many connections as it can, all of them clients with the key. ` +
          `Try again in ${CONSTANTS.HTTP.REFUSED_RETRY_AFTER_S} seconds.`,
        undefined,
        { 'Retry-After': String(CONSTANTS.HTTP.REFUSED_RETRY_AFTER_S) }
      );
      return;
    }
    const target = String(req.url);
    if (!target.startsWith('/') || target.includes('#')) {
      this.refuseTarget(req, res);
      return;
    }
    (this.app as unknown as (req: IncomingMessage, res: ServerResponse, unanswered: () => void) => void)(req, res, () =>
      this.refuseTarget(req, res)
    );
  }

  /**
   * Answers a request whose target is not a path the router can read, or carries a fragment,
   * and takes little of its body. The caller is told both rules: `/mcp#x` looks like a path.
   */
  private refuseTarget(req: IncomingMessage, res: ServerResponse): void {
    this.refuseEarly(
      req,
      res,
      StatusCodes.BAD_REQUEST,
      'Bad request: the request target must be a path without a fragment (#), such as /mcp.',
      'its target is not a path'
    );
  }

  /**
   * Answers, as JSON-RPC, a request that none of the checks of the web framework's middleware
   * saw (it was not given the request, or could not read it), and takes little of its body. The
   * line logged names the reason only: everything in such a request comes from a caller who has
   * shown no key, and the lines are capped.
   *
   * @param req - The request
   * @param res - Its answer, which nothing has started yet, unless the request was answered already
   * @param status - The HTTP status of the answer
   * @param message - What the JSON-RPC error says to the caller
   * @param reason - Why the request is refused, for the log line; never text from the request.
   *   Undefined when the refusal was logged already.
   * @param headers - Headers to add to the answer, such as Retry-After
   */
  private refuseEarly(
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    message: string,
    reason: string | undefined,
    headers: Record<string, string> = {}
  ): void {
    // Nothing answers a request twice.
    if (res.headersSent) return;
    if (reason !== undefined) this.malformedWarnings.warn(`[${randomUUID()}] Request refused: ${reason}`);
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    // Answered as the request arrives, before any of its body is read: what follows is taken
    // only up to the limits of a caller without the key. A request without a body ends at once.
    takeRestOfBody(req, CONSTANTS.UNREAD_BODY.WITHOUT_KEY_BYTES, CONSTANTS.UNREAD_BODY.WITHOUT_KEY_MS);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: ErrorCode.InvalidRequest, message }, id: null }));
  }

  /**
   * Gracefully shuts down the HTTP server.
   *
   * Stops accepting new connections and waits for in-flight requests to finish,
   * up to {@link CONSTANTS.SHUTDOWN_TIMEOUT_MS}. Calls `process.exit(1)` on timeout
   * or error.
   *
   * @param {number} exitCode - Process exit code on successful shutdown. Pass a
   *   non-zero code when shutting down after a crash so supervisors restart us.
   */
  async shutdown(exitCode = 0): Promise<void> {
    logger.info('Graceful shutdown initiated');

    const timeout = setTimeout(() => {
      logger.warn('Forcing shutdown after timeout');
      process.exit(1);
    }, CONSTANTS.SHUTDOWN_TIMEOUT_MS);

    try {
      if (this.httpServer) {
        await new Promise<void>((resolve, reject) => {
          this.httpServer!.close((err) => {
            if (err) return reject(err);
            resolve();
          });
        });
      }

      clearTimeout(timeout);
      logger.info(`HTTP server closed successfully (uptime: ${process.uptime().toFixed(1)}s)`);
      process.exit(exitCode);
    } catch (error) {
      clearTimeout(timeout);
      logger.error(`Error during shutdown: ${error}`);
      process.exit(1);
    }
  }

  /**
   * Returns the underlying Express application instance.
   * Intended for testing and advanced middleware injection.
   */
  getApp(): express.Application {
    return this.app;
  }

  /**
   * Returns the underlying `http.Server` instance, or null before `start()` is called.
   * Intended for testing scenarios that need direct socket access.
   */
  getHTTPServer(): Server | null {
    return this.httpServer;
  }
}

// Exports for testing
export { metrics, recordToolExecution, percentile };

/**
 * Takes what is still to come of a request's body, up to a limit, then closes the connection.
 *
 * Called when the answer is ready before the body has all arrived. Reading here, by a listener
 * of our own, keeps the HTTP layer from reading the whole rest by itself. A body that ends
 * within the limits leaves the connection open for the next request; one that does not has its
 * connection closed, which stops the sender.
 *
 * @param req - The request whose answer is being sent
 * @param maxBytes - How many more bytes of the body are taken
 * @param maxMs - How long the rest of the body may take to arrive
 */
export function takeRestOfBody(req: IncomingMessage, maxBytes: number, maxMs: number): void {
  const socket = req.socket;
  const close = (): void => {
    socket.destroy();
  };
  const timer = setTimeout(close, maxMs);
  timer.unref();
  let taken = 0;
  req.on('data', (chunk: Buffer) => {
    taken += chunk.length;
    if (taken > maxBytes) close();
  });
  // The whole body has arrived, or the connection has ended: nothing is left to wait for. A
  // connection serves many requests, so the listener on it is taken off again.
  const done = (): void => {
    clearTimeout(timer);
    socket.off('close', done);
  };
  req.once('end', done);
  socket.once('close', done);
}

/**
 * Whether a request's `Connection` header asks for the connection to be closed after the answer.
 * The header is a list (`TE, close`), and its names are read whatever their case.
 *
 * @param connection - The header's value, undefined when the request has none
 */
export function asksToClose(connection: string | undefined): boolean {
  return (connection ?? '').split(',').some((option) => option.trim().toLowerCase() === 'close');
}

/**
 * Makes the answer end the connection, whatever head is written for it. The MCP transport writes
 * its own head with `Connection: keep-alive`, and a header given to `writeHead` replaces one set
 * before it: so `Connection` is taken out of the headers `writeHead` is given, and set to
 * `close`. Headers given as an object are covered, which is how the transport gives them.
 *
 * @param res - The response, before its head is written
 */
export function closeAfterAnswer(res: Pick<ServerResponse, 'writeHead' | 'setHeader'>): void {
  const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse;
  res.writeHead = ((...args: unknown[]) => {
    for (const arg of args) {
      if (typeof arg !== 'object' || arg === null) continue;
      const headers = arg as Record<string, unknown>;
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === 'connection') delete headers[name];
      }
    }
    res.setHeader('Connection', 'close');
    return writeHead(...args);
  }) as ServerResponse['writeHead'];
}

/**
 * Describes a JSON-RPC body for a log line: the method of each message and, for a tool call,
 * the tool's name and its arguments as {@link summarizeArgs} shows them (short, secrets
 * masked). The body itself is never logged: tool arguments can hold a whole style or a secret.
 */
export function describeRpc(body: unknown): string {
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  return messages.map(describeRpcMessage).join('; ');
}

/** A JSON-RPC message for the log: its method and, for a tool call, the tool name and a summary of its arguments. */
function describeRpcMessage(message: unknown): string {
  if (typeof message !== 'object' || message === null) return '(no JSON-RPC message)';
  const { method, params } = message as { method?: unknown; params?: unknown };
  if (method !== 'tools/call' || typeof params !== 'object' || params === null) return loggedName(method);
  const { name, arguments: args } = params as { name?: unknown; arguments?: unknown };
  return `tools/call ${loggedName(name)} ${summarizeArgs(args ?? {})}`;
}

/**
 * The address a request is counted under by the limits per address. With MCP_TRUST_PROXY the
 * web framework takes it from `X-Forwarded-For`, where it is whatever was written there: a proxy
 * that passes a caller's own header on, or adds a port (`203.0.113.7:51234`), would let callers
 * pick a new name for every request. So only an address counts, with its port taken off; for
 * anything else the address of the connection is used, which is the proxy's.
 */
export function clientAddress(req: {
  ip?: string | undefined;
  socket?: { remoteAddress?: string | undefined };
}): string {
  const given = req.ip ?? '';
  if (isIP(given) !== 0) return given;
  const withPort = /^\[([^\]]+)\]:\d+$/.exec(given) ?? /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(given);
  if (withPort && isIP(withPort[1]) !== 0) return withPort[1];
  return req.socket?.remoteAddress ?? 'unknown';
}

/**
 * Why a request cannot be taken as made on this computer, or undefined when it can: it carries
 * a header a reverse proxy adds, or its `Host` names something other than a loopback address.
 * The reason is for the log; the host name in it is cut short and quoted.
 */
export function remoteRequestProblem(req: Pick<Request, 'headers'>): string | undefined {
  const forwarded = FORWARDING_HEADERS.find((name) => req.headers[name] !== undefined);
  if (forwarded !== undefined) return `it came through a proxy (${forwarded} header)`;
  const host = req.headers.host;
  if (host === undefined) return 'it names no host';
  if (!LOCAL_HOSTS.has(hostName(host))) return `it was sent to ${loggedName(host)}, not to this computer`;
  return undefined;
}

/** The name in a `Host` header, lower case, without the port and the brackets of an IPv6 address. */
function hostName(host: string): string {
  const match = /^\[([^\]]*)\](?::\d*)?$/.exec(host) ?? /^([^:]*)(?::\d*)?$/.exec(host);
  return (match?.[1] ?? host).toLowerCase();
}

/** The reason a body is refused for holding too many JSON values. */
const TOO_MANY_VALUES = 'entity.too.many.values';

/** The reason of a refusal for a large body that carries no style document (see CONSTANTS.MAX_PLAIN_BODY_BYTES). */
const NO_STYLE_TOO_LARGE = 'entity.too.large.without.style';

/** The reason of a refusal for a body declared in a charset other than UTF-8. */
const NOT_UTF8 = 'charset.not.utf8';

/** The reason of a refusal for a body packed in a way this server does not unpack (`Content-Encoding: zstd`, say). */
const UNSUPPORTED_ENCODING = 'encoding.unsupported';

/** The `Content-Encoding` values a request body may have: not packed, or packed in a way every supported Node unpacks. */
const BODY_ENCODINGS = ['identity', 'gzip', 'deflate', 'br'];

/** The reason of a refusal for a batch of more messages than CONSTANTS.MAX_BATCH_MESSAGES. */
const BATCH_TOO_LONG = 'batch.too.long';

/** The reason of a refusal for a batch that holds no message (`[]`). */
const BATCH_EMPTY = 'batch.empty';

/** The reason of a refusal for a body that is not declared as JSON. */
const NOT_JSON_TYPE = 'content.type.not.json';

/**
 * Whether a `Host` header names a host the MCP transport takes: a name or an address, with or
 * without a port. The transport's own HTTP layer judges it the same way, and answers one it
 * cannot use (`localhost:`, a name with a space) with an empty 400.
 */
export function usableHost(host: string | undefined): boolean {
  if (!host) return false;
  let name: string;
  try {
    name = new URL(`http://${host}/`).hostname;
  } catch {
    return false;
  }
  return name.length === host.length || name === (host.includes(':') ? host.replace(/:\d+$/, '') : host).toLowerCase();
}

/**
 * About how many JSON values a body holds, counted without parsing it: one for each `{`, `[`
 * and `,` outside a string, plus one. Empty objects and arrays make it count a little more than
 * there are, never fewer. Counting stops once it is past `max`.
 */
export function countJsonValues(buf: Uint8Array, max: number): number {
  const QUOTE = 0x22;
  const BACKSLASH = 0x5c;
  let count = 1;
  let inString = false;
  let escaped = false;
  for (const byte of buf) {
    if (inString) {
      if (escaped) escaped = false;
      else if (byte === BACKSLASH) escaped = true;
      else if (byte === QUOTE) inString = false;
    } else if (byte === QUOTE) {
      inString = true;
    } else if (byte === 0x7b || byte === 0x5b || byte === 0x2c) {
      count += 1;
      if (count > max) return count;
    }
  }
  return count;
}

/** The 4xx status an error carries, as the web framework's own errors do; undefined for any other error. */
function clientErrorStatus(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const { status } = err as { status?: unknown };
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}

/**
 * A JSON-RPC message without the style document it carries: the `data` of a `tools/call` of one
 * of {@link STYLE_BODY_TOOLS}, when that is an object. Any other message is returned as it is.
 */
function withoutStyle(message: unknown): unknown {
  const { method, params } = (message ?? {}) as { method?: unknown; params?: unknown };
  const { name, arguments: args } = (params ?? {}) as { name?: unknown; arguments?: unknown };
  const data = (args as { data?: unknown } | null | undefined)?.data;
  const carries =
    method === 'tools/call' &&
    typeof name === 'string' &&
    STYLE_BODY_TOOLS.includes(name) &&
    typeof data === 'object' &&
    data !== null;
  if (!carries) return message;
  return { ...(message as object), params: { ...(params as object), arguments: { ...(args as object), data: null } } };
}

/**
 * The size in bytes of a parsed request body without the style documents it carries, as JSON.
 * A large body is allowed for the style in it: an empty `data` must not open that allowance to
 * whatever else the body holds, in the same message or in the other messages of a batch.
 *
 * What is nested too deep to be written out again counts as too large: its size is
 * `Infinity`, so the body is refused like any other too large, and no stack overflow reaches
 * the error handler. A body parsed from JSON holds no cycle and no BigInt, so depth is the only
 * thing that can make the count fail.
 */
export function bytesBesideStyles(body: unknown): number {
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  try {
    return Buffer.byteLength(JSON.stringify(messages.map(withoutStyle)));
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * What the body parser says about a request it refused: its HTTP status (a 4xx) and its
 * reason (`entity.parse.failed`, `entity.too.large`, …). Undefined for any other error: the
 * parser's errors always name a reason, which tells them from another error with a 4xx status.
 */
function bodyRefusal(err: unknown): { status: number; type: string } | undefined {
  const status = clientErrorStatus(err);
  if (status === undefined) return undefined;
  const { type } = err as { type?: unknown };
  return typeof type === 'string' ? { status, type } : undefined;
}

/** The most reverse proxies MCP_TRUST_PROXY can name: a chain is one or two long, and a large number trusts what callers write. */
const MAX_TRUSTED_PROXIES = 8;

/** Requests one client may send in one rate-limit window, unless RATE_LIMIT_MAX says otherwise. */
const DEFAULT_RATE_LIMIT_MAX = 1000;

/** The rate-limit window in milliseconds (15 minutes), unless RATE_LIMIT_WINDOW says otherwise. */
const DEFAULT_RATE_LIMIT_WINDOW_MS = 900_000;

/** The longest delay a timer takes, in milliseconds (about 24.8 days): a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The browser-origin, rate-limit and body-size settings of the HTTP server, from the
 * environment: ALLOWED_ORIGINS (comma-separated, each one admitted; none when unset), RATE_LIMIT_MAX (requests per window, default 1000), RATE_LIMIT_WINDOW (ms, default
 * 15 minutes, at most {@link MAX_TIMER_MS}), MCP_TRUST_PROXY (the number of reverse proxies in
 * front of the server, none by default) and MCP_MAX_BODY_BYTES, by default what the portal
 * accepts for a style (40 MiB), so that a style that can be saved can also be sent to this
 * server. A style is usually under 200 KB, but one that carries its own font or many images
 * is larger. Its size in bytes is not what parsing costs: the number of values is, and that is
 * capped separately (CONSTANTS.MAX_BODY_VALUES).
 *
 * A limit that cannot be read stops the server (see {@link positiveWholeNumber}).
 *
 * @throws {Error} When one of the three limits is set to anything but a positive whole number,
 *   MCP_TRUST_PROXY to anything but 0 or a positive whole number of at most
 *   {@link MAX_TRUSTED_PROXIES}, or RATE_LIMIT_WINDOW to more than a timer takes
 */
export function resolveHttpSettings(
  env: NodeJS.ProcessEnv = process.env
): Pick<ServerConfig, 'allowedOrigins' | 'rateLimitMax' | 'rateLimitWindow' | 'maxBodyBytes' | 'trustedProxies'> {
  return {
    // A number of proxies, never "all": trusting every entry of X-Forwarded-For would let any
    // caller name the address it is counted under, and so escape the limits per address.
    // 0 is how one writes "none".
    trustedProxies:
      env.MCP_TRUST_PROXY?.trim() === '0'
        ? 0
        : positiveWholeNumber('MCP_TRUST_PROXY', env.MCP_TRUST_PROXY, 0, 'proxies', MAX_TRUSTED_PROXIES),
    allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS),
    rateLimitMax: positiveWholeNumber('RATE_LIMIT_MAX', env.RATE_LIMIT_MAX, DEFAULT_RATE_LIMIT_MAX, 'requests'),
    rateLimitWindow: positiveWholeNumber(
      'RATE_LIMIT_WINDOW',
      env.RATE_LIMIT_WINDOW,
      DEFAULT_RATE_LIMIT_WINDOW_MS,
      'milliseconds',
      MAX_TIMER_MS
    ),
    maxBodyBytes: positiveWholeNumber(
      'MCP_MAX_BODY_BYTES',
      env.MCP_MAX_BODY_BYTES,
      STYLE_LIMITS.MAX_BODY_BYTES,
      'bytes'
    ),
  };
}

/**
 * The origins of ALLOWED_ORIGINS in the form browsers send in the `Origin` header
 * (`https://studio.example`): trimmed, lower case, without a trailing slash, each once. A
 * written `https://Studio.example/` would otherwise match no request.
 */
function parseOrigins(value: string | undefined): string[] {
  const origins = (value ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, '').toLowerCase())
    .filter((o) => o.length > 0);
  return [...new Set(origins)];
}

/**
 * Reads a limit from the environment: `fallback` when it is unset or blank, otherwise a
 * positive whole number no larger than `max`.
 *
 * Any other value stops the server. Read leniently, a typo would leave the server with no
 * limit at all, and say nothing: a rate limit of "abc" is a limit nothing ever reaches, and so
 * is a window of "abc" or one longer than a timer takes, which ends as soon as it starts.
 *
 * @param name - The environment variable, for the message
 * @param value - Its value
 * @param fallback - The value when it is unset or blank
 * @param unit - What the number counts, for the message ("bytes", "requests", "milliseconds")
 * @param max - The largest value that can be honoured
 * @throws {Error} When the value is not a positive whole number, or is over `max`
 */
function positiveWholeNumber(
  name: string,
  value: string | undefined,
  fallback: number,
  unit: string,
  max: number = Number.MAX_SAFE_INTEGER
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`${name} must be a positive whole number of ${unit}, not "${value}"`);
  }
  if (number > max) {
    throw new Error(`${name} can be at most ${max} ${unit}, not "${value}"`);
  }
  return number;
}

/** Fewest characters in MCP_AUTH_TOKEN, so that it cannot be guessed (24 random bytes in base64url). */
const MIN_AUTH_TOKEN_LENGTH = 32;

/**
 * Fewest different characters in MCP_AUTH_TOKEN. A random token of 32 characters has more even
 * when it is written in hexadecimal (16 possible characters, about 14 of them in such a token).
 */
const MIN_AUTH_TOKEN_CHARACTERS = 8;

/** How to make a token, for the messages that ask for one. */
const MAKE_TOKEN =
  "Make one with: node -e \"console.log(require('node:crypto').randomBytes(32).toString('base64url'))\"";

/**
 * The token clients present (MCP_AUTH_TOKEN), or undefined when they present the secret key.
 *
 * Without a token every client must hold the portal secret key, and it travels with every
 * request. That is accepted only while the server listens on this computer alone: on an
 * address other machines can reach, the server does not start without a token. With one, the
 * secret key stays on the server, and a token that leaks can be replaced by restarting the
 * server with another.
 *
 * @param host - The address the server listens on
 * @param env - Where MCP_AUTH_TOKEN is read; a parameter so tests need not change the real one
 * @param secretKey - The secret key, which the token must not be
 * @throws {Error} When the token is missing on an address other machines can reach or on a
 *   server that has no secret key, or is
 *   unfit: a space, a line break or a character outside plain ASCII in it, fewer than
 *   {@link MIN_AUTH_TOKEN_LENGTH} characters, fewer than {@link MIN_AUTH_TOKEN_CHARACTERS}
 *   different ones, or the secret key itself. The message never holds the token.
 */
export function resolveClientToken(
  host: string,
  env: NodeJS.ProcessEnv = process.env,
  secretKey: string = config.MAGICLANE_SECRET_KEY
): string | undefined {
  const token = env.MCP_AUTH_TOKEN;
  if (token === undefined || token.trim() === '') {
    if (secretKey === '') {
      throw new Error(
        'MCP_AUTH_TOKEN must be set: this server has no secret key (it offers the offline maps tools only), so ' +
          `clients need a token of at least ${MIN_AUTH_TOKEN_LENGTH} characters to present. ${MAKE_TOKEN}`
      );
    }
    if (LOCAL_HOSTS.has(host)) return undefined;
    throw new Error(
      `The server would listen on "${host}", which other machines can reach, so MCP_AUTH_TOKEN must be set: a ` +
        `token of at least ${MIN_AUTH_TOKEN_LENGTH} characters that clients send instead of the secret key, which ` +
        `then stays on the server. ${MAKE_TOKEN}`
    );
  }
  const problem = secretProblem('MCP_AUTH_TOKEN', token);
  if (problem) throw new Error(problem);
  if (token.length < MIN_AUTH_TOKEN_LENGTH) {
    throw new Error(
      `MCP_AUTH_TOKEN has ${token.length} characters; it needs at least ${MIN_AUTH_TOKEN_LENGTH}, so that it ` +
        `cannot be guessed. ${MAKE_TOKEN}`
    );
  }
  if (token === secretKey) {
    throw new Error(
      'MCP_AUTH_TOKEN is the secret key. Set a token of its own, so that clients never hold the secret key. ' +
        MAKE_TOKEN
    );
  }
  // Long is not enough: 32 times the same letter can be guessed. A random token of that length
  // has far more different characters than this, whatever alphabet it is written in.
  const different = new Set(token).size;
  if (different < MIN_AUTH_TOKEN_CHARACTERS) {
    throw new Error(
      `MCP_AUTH_TOKEN is made of only ${different} different characters; it needs at least ` +
        `${MIN_AUTH_TOKEN_CHARACTERS}, so that it cannot be guessed. ${MAKE_TOKEN}`
    );
  }
  return token;
}

/** The SHA-256 digest of a text: 32 bytes, whatever the text's length. */
function sha256(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}

/**
 * The address to listen on: MCP_PORT (or MCP_HTTP_PORT), default 3000, and MCP_HOST,
 * default 127.0.0.1 (local only; any other address needs MCP_AUTH_TOKEN, see
 * {@link resolveClientToken}).
 */
export function resolveListenAddress(env: NodeJS.ProcessEnv = process.env): { port: number; host: string } {
  return {
    port: parseInt(env.MCP_PORT || env.MCP_HTTP_PORT || '3000', 10),
    host: env.MCP_HOST || '127.0.0.1',
  };
}

// Main Entry Point

/**
 * Logs startup configuration details before the server begins accepting requests.
 */
function logStartupConfig(): void {
  logger.info(`Authentication: ${REQUIRED_HEADER} header (or Authorization: Bearer) required`);
  logger.info(`Styles Access API: ${STYLES_API.BASE_URL}`);
  logger.info(`HTTP timeout: ${timeoutSummary(config.HTTP_TIMEOUT_SECONDS)}`);
}

// Main server startup. A configuration problem stops it: the operator of a service reads its log.
export async function main(): Promise<void> {
  if (configProblem) throw configProblem;
  logStartupConfig();

  const { port, host } = resolveListenAddress();

  const httpServer = new DevKitHTTPServer(port, host);

  // Graceful shutdown handlers
  process.on('SIGINT', async () => {
    logger.info('Received SIGINT signal');
    await httpServer.shutdown();
  });

  process.on('SIGTERM', async () => {
    logger.info('Received SIGTERM signal');
    await httpServer.shutdown();
  });

  // An uncaught exception leaves the process in an unknown state: exit non-zero so
  // supervisors (systemd, Docker, MCP hosts) restart us.
  process.on('uncaughtException', (error) => {
    logger.error(`Uncaught exception: ${error}`);
    void httpServer.shutdown(1);
  });

  // A promise nobody awaited failed. Every request has its own MCP server, so the fault stays
  // with the request that caused it: it is logged, and the server keeps serving the others.
  // Exiting here would let one request end the service for every client.
  process.on('unhandledRejection', (reason) => {
    const stack = reason instanceof Error ? reason.stack : undefined;
    logger.error(`Unhandled rejection: ${errorMessage(reason)}${stack ? `\n${stack}` : ''}`);
  });

  await httpServer.start();
}

// Nothing starts when this module is loaded: the commands are the start files in src/bin/,
// which call main(). So a test, or any other code, can load the server without starting one,
// and whether a command starts never depends on a variable in its environment.
