/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { LoggingMessageNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool } from '../../src/tools/base-tool.js';
import { withoutResultCheck } from '../output-schema-check.js';
import { callSignal } from '../../src/utils/call-signal.js';

const Input = z
  .object({ a: z.number().optional(), b: z.number().optional(), mode: z.string().default('x') })
  .refine((v) => v.a !== undefined || v.b !== undefined, { message: 'Send a or b.', path: ['a'] });

const Output = z.object({ sum: z.number() });

/** Exercises every BaseTool helper through a small concrete tool; `readOnly: false` makes it a write. */
class ProbeTool extends BaseTool<typeof Input, typeof Output> {
  readonly name = 'probe';
  readonly description = 'Test tool';
  readonly annotations: ToolAnnotations;
  constructor(readOnly = true) {
    super({ inputSchema: Input, outputSchema: Output });
    this.annotations = { title: 'Probe', readOnlyHint: readOnly };
  }
  async run(rawInput: unknown): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if ('error' in input) return this.errorResponse(input);
    if (input.mode === 'throw') throw new Error('secret internal path /etc/x');
    if (input.mode === 'throw-value') throw 'secret value /etc/y';
    if (input.mode === 'log') this.log('info', 'a message for the client');
    // Built by hand: structuredResponse is checked in the tests (test/output-schema-check.ts).
    if (input.mode === 'bad-output')
      return { content: [{ type: 'text', text: '{}' }], structuredContent: { sum: 'nope' } };
    if (input.mode === 'text') return this.structuredResponse({ sum: 0 }, 'zero');
    // 1 when the call's cancellation signal is there for the requests the tool makes.
    if (input.mode === 'signal') return this.structuredResponse({ sum: callSignal()?.aborted === false ? 1 : 0 });
    if (input.mode === 'bad-helper') return this.structuredResponse({ sum: 'nope' } as unknown as { sum: number });
    if (input.mode === 'bad-root') return this.structuredResponse(null as unknown as { sum: number });
    return this.structuredResponse({ sum: (input.a ?? 0) + (input.b ?? 0) });
  }
}

/** Returns portal-like text with hidden characters, as a result, as a given text or as an error. */
const CleanInput = z.object({ mode: z.enum(['result', 'text', 'error']) });
const CleanOutput = z.object({ name: z.string(), data: z.object({ label: z.string() }) });
class CleanTool extends BaseTool<typeof CleanInput, typeof CleanOutput> {
  readonly name = 'clean';
  readonly description = 'Clean';
  readonly annotations = { title: 'Clean', readOnlyHint: true, destructiveHint: false };
  constructor() {
    super({ inputSchema: CleanInput, outputSchema: CleanOutput });
  }
  async run(rawInput: unknown): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if ('error' in input) return this.errorResponse(input);
    const hidden = `Dark\u202e${String.fromCharCode(0x1b)}[2J`;
    if (input.mode === 'error') return this.errorResponse({ error: `No style "${hidden}".`, status_code: 404 });
    const result = { name: hidden, data: { label: hidden } };
    return input.mode === 'text' ? this.structuredResponse(result, `Read ${hidden}`) : this.structuredResponse(result);
  }
}

/** A tool whose cross-field rule reports on the whole input (no field path). */
const RootInput = z.object({ x: z.number().optional() }).refine((v) => v.x !== undefined, { message: 'Send x.' });
const RootOutput = z.object({ x: z.number() });
class RootRuleTool extends BaseTool<typeof RootInput, typeof RootOutput> {
  readonly name = 'root-rule';
  readonly description = 'Root rule';
  readonly annotations = { title: 'Root rule' };
  constructor() {
    super({ inputSchema: RootInput, outputSchema: RootOutput });
  }
  async run(rawInput: unknown): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if ('error' in input) return this.errorResponse(input);
    return this.structuredResponse({ x: input.x! });
  }
}

/** A tool whose input schema is piped (a transform), as `.transform()` or `z.preprocess` produce. */
const PipedInput = z.object({ n: z.number() }).transform((v) => ({ doubled: v.n * 2 }));
const PipedOutput = z.object({ doubled: z.number() }).meta({ additionalProperties: true });
class PipedTool extends BaseTool<typeof PipedInput, typeof PipedOutput> {
  readonly name = 'piped';
  readonly description = 'Piped';
  readonly annotations = { title: 'Piped' };
  constructor() {
    super({ inputSchema: PipedInput, outputSchema: PipedOutput });
  }
  async run(rawInput: unknown): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if ('error' in input) return this.errorResponse(input);
    return this.structuredResponse(input);
  }
}

/** Tools whose input or output schema is not an object. */
class BrokenInputTool extends BaseTool<z.ZodString, typeof Output> {
  readonly name = 'broken-input';
  readonly description = 'Broken';
  readonly annotations = { title: 'Broken' };
  constructor() {
    super({ inputSchema: z.string(), outputSchema: Output });
  }
  async run(): Promise<CallToolResult> {
    return this.structuredResponse({ sum: 0 });
  }
}
class BrokenOutputTool extends BaseTool<typeof RootOutput, z.ZodString> {
  readonly name = 'broken-output';
  readonly description = 'Broken';
  readonly annotations = { title: 'Broken' };
  constructor() {
    super({ inputSchema: RootOutput, outputSchema: z.string() });
  }
  async run(): Promise<CallToolResult> {
    return this.structuredResponse('x');
  }
}

async function connectedPair(...tools: BaseTool<any, any>[]): Promise<{ client: Client; server: McpServer }> {
  const server = new McpServer({ name: 't', version: '0' }, { capabilities: { tools: {}, logging: {} } });
  for (const t of tools) t.installTo(server);
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: 'c', version: '0' });
  await client.connect(c);
  return { client, server };
}

async function connected(...tools: BaseTool<any, any>[]): Promise<Client> {
  return (await connectedPair(...tools)).client;
}

/** What the logger wrote to stderr, one string per line. */
const stderrLines = (spy: { mock: { calls: unknown[][] } }): string[] => spy.mock.calls.map((c) => String(c[0]));

describe('BaseTool', () => {
  it('registers a refined schema by its object shape, with title and output schema', async () => {
    const client = await connected(new ProbeTool());
    const { tools } = await client.listTools();
    const probe = tools.find((t) => t.name === 'probe')!;
    expect(probe.title).toBe('Probe');
    expect(Object.keys(probe.inputSchema.properties ?? {})).toEqual(['a', 'b', 'mode']);
    expect(probe.outputSchema?.properties).toHaveProperty('sum');
    await client.close();
  });

  it('registers the output schema whole, so its own additionalProperties is advertised', async () => {
    const client = await connected(new ProbeTool(), new PipedTool());
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === 'probe')!.outputSchema?.additionalProperties).toBe(false);
    expect(tools.find((t) => t.name === 'piped')!.outputSchema?.additionalProperties).toBe(true);
    await client.close();
  });

  it('returns a result as structured content and as its JSON text, or a text the tool gives', async () => {
    const client = await connected(new ProbeTool());
    const r = (await client.callTool({ name: 'probe', arguments: { a: 1, b: 2 } })) as CallToolResult;
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toEqual({ sum: 3 });
    expect(r.content).toEqual([{ type: 'text', text: '{"sum":3}' }]);
    const t = (await client.callTool({ name: 'probe', arguments: { a: 1, mode: 'text' } })) as CallToolResult;
    expect(t.structuredContent).toEqual({ sum: 0 });
    expect(t.content).toEqual([{ type: 'text', text: 'zero' }]);
    await client.close();
  });

  it('removes control and bidi characters from results, texts and errors, but not from the style JSON', async () => {
    const client = await connected(new CleanTool());
    const kept = `Dark\u202e${String.fromCharCode(0x1b)}[2J`;
    const r = (await client.callTool({ name: 'clean', arguments: { mode: 'result' } })) as CallToolResult;
    expect(r.structuredContent).toEqual({ name: 'Dark[2J', data: { label: kept } });
    expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual(r.structuredContent);
    const t = (await client.callTool({ name: 'clean', arguments: { mode: 'text' } })) as CallToolResult;
    expect(t.content).toEqual([{ type: 'text', text: 'Read Dark[2J' }]);
    const e = (await client.callTool({ name: 'clean', arguments: { mode: 'error' } })) as CallToolResult;
    expect(e.isError).toBe(true);
    expect(JSON.parse((e.content[0] as { text: string }).text).error).toBe('No style "Dark[2J".');
    await client.close();
  });

  it('fails a test whose tool builds a result that does not match its output schema', async () => {
    // test/output-schema-check.ts checks every structuredResponse in the tests, so a unit test
    // that calls run() directly, without the SDK, still catches a result the SDK would refuse.
    await expect(new ProbeTool().run({ a: 1, mode: 'bad-helper' })).rejects.toThrow(
      /probe returned a result that does not match its output schema/
    );
  });

  it('fails a call whose result does not match the output schema', async () => {
    // The SDK checks structuredContent against the output schema before it leaves the server:
    // what a result built without structuredResponse runs into.
    const client = await connected(new ProbeTool());
    const r = (await client.callTool({ name: 'probe', arguments: { a: 1, mode: 'bad-output' } })) as CallToolResult;
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toMatch(/Output validation error/);
    await client.close();
  });

  describe('a result that does not match its output schema, in a real call', () => {
    const body = (r: CallToolResult): any => JSON.parse((r.content[0] as { text: string }).text);

    it('comes back from a read as a result_mismatch error that carries the result, and is logged', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const r = await withoutResultCheck(() => new ProbeTool().run({ a: 1, mode: 'bad-helper' }));
      expect(r.isError).toBe(true);
      expect(r.structuredContent).toBeUndefined();
      expect(body(r)).toMatchObject({
        code: 'result_mismatch',
        status_code: 500,
        details: { result: { sum: 'nope' }, problems: [expect.stringMatching(/^sum: /)] },
      });
      expect(body(r).error).toMatch(/^probe worked, but its result does not match .* Use it as it is\.$/);
      const logged = spy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toMatch(/\[ERROR\]: probe: result does not match its output schema: sum: /);
      expect(logged).not.toContain('nope'); // paths and messages only: a value could be an API key
      spy.mockRestore();
    });

    it('tells the model that a write completed, so that it does not repeat it', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const r = await withoutResultCheck(() => new ProbeTool(false).run({ a: 1, mode: 'bad-root' }));
      expect(body(r).error).toMatch(/^probe completed: the change was made\. .*Do not repeat the call/);
      expect(body(r).details).toEqual({ result: null, problems: [expect.stringMatching(/^\(result\): /)] });
      spy.mockRestore();
    });

    it('reaches a client that checks results, instead of an Output validation error', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const client = await connected(new ProbeTool(false));
      await client.listTools(); // the client now checks structuredContent against the output schema too
      const r = (await withoutResultCheck(() =>
        client.callTool({ name: 'probe', arguments: { a: 1, mode: 'bad-helper' } })
      )) as CallToolResult;
      expect(r.isError).toBe(true);
      expect(body(r).code).toBe('result_mismatch');
      expect(body(r).details.result).toEqual({ sum: 'nope' });
      await client.close();
      spy.mockRestore();
    });
  });

  it('runs a tool with the cancellation signal of its call, for the requests it makes', async () => {
    const client = await connected(new ProbeTool());
    const res = await client.callTool({ name: 'probe', arguments: { a: 1, mode: 'signal' } });
    expect(res.structuredContent).toEqual({ sum: 1 });
    expect(callSignal()).toBeUndefined();
  });

  it('runs the refinement in parseInput and reports it as a validation error', async () => {
    const r = await new ProbeTool().run({});
    expect(r.isError).toBe(true);
    const body = JSON.parse((r.content[0] as { text: string }).text);
    expect(body.code).toBe('validation');
    expect(body.error).toContain('a: Send a or b.');
  });

  it('hides an internal error from the client and writes its cause to stderr, VERBOSE or not', async () => {
    const saved = process.env.VERBOSE;
    process.env.VERBOSE = 'false';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = await connected(new ProbeTool());
    const logs: unknown[] = [];
    client.setNotificationHandler(LoggingMessageNotificationSchema, (n) => {
      logs.push(n.params.data);
    });
    const r = (await client.callTool({ name: 'probe', arguments: { a: 1, mode: 'throw' } })) as CallToolResult;
    expect(r.isError).toBe(true);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toContain('probe failed due to an unexpected internal error');
    expect(text).not.toContain('/etc/x');
    // The operator gets the message and the stack; the client gets neither, not even as a log message.
    const lines = stderrLines(spy);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /\[ERROR\]: probe failed unexpectedly: secret internal path \/etc\/x\nError: secret internal path/
    );
    expect(lines[0]).toContain('base-tool.test.ts');
    await client.ping();
    expect(logs).toEqual([]);
    spy.mockRestore();
    process.env.VERBOSE = saved;
    await client.close();
  });

  it('reports a rule on the whole input without a field prefix', async () => {
    const r = await new RootRuleTool().run({});
    const body = JSON.parse((r.content[0] as { text: string }).text);
    expect(body.code).toBe('validation');
    expect(body.error).toBe('Invalid input for root-rule: Send x.');
  });

  it('also hides a thrown non-Error value, logging it as text for the operator', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = await connected(new ProbeTool());
    const r = (await client.callTool({ name: 'probe', arguments: { a: 1, mode: 'throw-value' } })) as CallToolResult;
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).not.toContain('/etc/y');
    // No stack to add: the line ends with the value.
    expect(stderrLines(spy).some((l) => l.endsWith('[ERROR]: probe failed unexpectedly: secret value /etc/y'))).toBe(
      true
    );
    spy.mockRestore();
    await client.close();
  });

  it('sends a tool log message to the client', async () => {
    const client = await connected(new ProbeTool());
    const logs: unknown[] = [];
    client.setNotificationHandler(LoggingMessageNotificationSchema, (n) => {
      logs.push(n.params.data);
    });
    await client.callTool({ name: 'probe', arguments: { a: 1, mode: 'log' } });
    await vi.waitFor(() => expect(logs).toEqual(['a message for the client']));
    await client.close();
  });

  it('drops a log message for a connection that has closed, instead of failing', async () => {
    // The send is not awaited. Its rejection, left alone, would be an unhandled one, and both
    // servers treat that as a crash.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const tool = new ProbeTool();
    const { client, server } = await connectedPair(tool);
    await client.close();
    await server.close();
    const r = await tool.run({ a: 1, mode: 'log' });
    expect(r.structuredContent).toEqual({ sum: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
  });

  it('does nothing when asked to log before it is installed on a server', async () => {
    const r = await new ProbeTool().run({ a: 2, mode: 'log' });
    expect(r.structuredContent).toEqual({ sum: 2 });
  });

  it('registers a piped schema by the shape of its input object and runs the transform', async () => {
    const client = await connected(new PipedTool());
    const { tools } = await client.listTools();
    expect(Object.keys(tools[0].inputSchema.properties ?? {})).toEqual(['n']);
    const r = (await client.callTool({ name: 'piped', arguments: { n: 4 } })) as CallToolResult;
    expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual({ doubled: 8 });
    await client.close();
  });

  it('refuses an input or output schema that is not an object', () => {
    const server = new McpServer({ name: 't', version: '0' });
    expect(() => new BrokenInputTool().installTo(server)).toThrow(/object schemas/);
    expect(() => new BrokenOutputTool().installTo(server)).toThrow(/object schemas/);
  });
});

describe('BaseTool verbose call logging', () => {
  const callLines = (spy: { mock: { calls: unknown[][] } }): string[] =>
    spy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((l: string) => l.includes('Tool call:') || l.includes('Tool done:'));

  it('logs each call and its outcome to stderr when VERBOSE is on', async () => {
    const saved = process.env.VERBOSE;
    process.env.VERBOSE = 'true';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = await connected(new ProbeTool());
    await client.callTool({ name: 'probe', arguments: { a: 1, b: 2 } });
    await client.callTool({ name: 'probe', arguments: {} });
    await client.callTool({ name: 'probe', arguments: { a: 1, mode: 'throw' } });
    const lines = callLines(spy);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toMatch(/\[INFO\]: Tool call: probe a=1 b=2 mode="x"$/);
    expect(lines[1]).toMatch(/\[INFO\]: Tool done: probe ok in \d+ ms$/);
    expect(lines[3]).toMatch(/Tool done: probe error in \d+ ms$/);
    expect(lines[5]).toMatch(/Tool done: probe crashed in \d+ ms$/);
    spy.mockRestore();
    process.env.VERBOSE = saved;
    await client.close();
  });

  it('logs nothing about calls when VERBOSE is off', async () => {
    const saved = process.env.VERBOSE;
    process.env.VERBOSE = 'false';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = await connected(new ProbeTool());
    await client.callTool({ name: 'probe', arguments: { a: 1 } });
    expect(callLines(spy)).toEqual([]);
    spy.mockRestore();
    process.env.VERBOSE = saved;
    await client.close();
  });
});
