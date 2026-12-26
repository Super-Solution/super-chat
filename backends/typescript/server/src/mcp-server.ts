// An MCP server for actions: the mirror of core's `McpClient` and `importMcpTools`.
//
// It speaks the same slice of the protocol the client does (initialize,
// notifications/initialized, ping, tools/list, tools/call) with the same
// hand-rolled wire types, over Streamable HTTP (`handle`, a `Request` in and a
// `Response` out) or stdio (`serveStdio`, newline-delimited JSON-RPC).
//
// The gate is the one every other caller meets:
//   • only tools granted by an enabled preset are listed or callable;
//   • input is checked against the schema before anything runs;
//   • `side: "confirm"` never runs without a yes. The server asks the person
//     through the MCP client with `elicitation/create` (the reverse of core's
//     `elicitViaCard`), or takes `authorize`'s `{ confirmed: true }`. A client
//     that cannot elicit, with no confirmation from `authorize`, is refused.
//
// A door for people's own agents: when `authenticate` returns who is calling
// (`createAccessTokens().authenticate`), calls run as that person, a session
// belongs to them alone, and they are rate-limited. `enabled` switches the door
// off, `onCall` is told about every tool call (never its input or output).
//
// A card a tool produces travels as `structuredContent` (the output) plus a
// short text, so a client that ignores structure still reads something.

import { USER_DECLINED, checkSchema, type CardSpec, type FormField, type ToolDefinition, type ToolSide } from "@supersolutions/super-chat-core";
import { assertAuthorizeFor, exposedTools, needsAuthorize, readVerdict, runAction, type ActionAuthorize, type ActionOutcome, type ActionSource } from "./actions.js";
import { BodyTooLarge, readBounded } from "./handler.js";
import type { AccessIdentity } from "./access.js";
import { createRateLimiter, type RateLimit } from "./limit.js";

/** Newest first. A client asking for one of these gets it; anything else gets the newest. */
export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

type RpcId = number | string;
type RpcMessage = {
  jsonrpc?: "2.0";
  id?: RpcId | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

type Session = {
  id: string;
  protocolVersion: string;
  /** The client declared `capabilities.elicitation`. */
  elicitation: boolean;
  /** Elicitations awaiting the client's answer, by request id. */
  pending: Map<RpcId, (message: RpcMessage) => void>;
  nextRequest: number;
  lastSeen: number;
  /** The person who opened it, when `authenticate` names one. Nobody else may use it. */
  subject?: string;
};

/** What `onCall` is told about one `tools/call`. No input, no output: a log of calls is not a copy of the data. */
export type McpCallRecord = {
  at: number;
  subject?: string;
  tokenId?: string;
  tool: string;
  side?: ToolSide;
  outcome: "ok" | "failed" | "invalid" | "denied" | "limited" | "unknown";
  ms: number;
};

export type McpServerConfig = ActionSource & {
  /** `serverInfo.name`. Default "superchat-actions". */
  name?: string;
  version?: string;
  /** Sent as `instructions` on initialize: how the client's model should use these tools. */
  instructions?: string;
  /**
   * Called on every `tools/call` that passed validation. Return `false` to refuse,
   * `{ confirmed: true }` when your person already said yes (no elicitation then),
   * `{ vars }` for the action's `ctx.vars`. `request` is absent over stdio.
   * Required when any exposed action is not `side: "read"`: `createMcpServer`
   * throws without it. Read-only exposure may leave it out.
   */
  authorize?: ActionAuthorize;
  /**
   * Called on every HTTP request before anything else: the bearer-token or session
   * check for the endpoint as a whole. Return `false` (401) or a `Response` to refuse,
   * or the person's `AccessIdentity` so calls run as them.
   */
  authenticate?: (request: Request) => boolean | Response | AccessIdentity | Promise<boolean | Response | AccessIdentity>;
  /** The switch for the door: `false` refuses every request (403). A function decides per caller (a team turned it off). Default on. */
  enabled?: boolean | ((identity: AccessIdentity | undefined, request: Request) => boolean | Promise<boolean>);
  /**
   * Tool calls a named person may make. Default 60 a minute, counted in this process; pass
   * `createRateLimiter` numbers of your own, a shared counter, or `false`. Applies only
   * when `authenticate` names a `subject`.
   */
  limit?: RateLimit | false;
  /** Told about every `tools/call`, allowed or not. A throw is warned about and does not fail the call. */
  onCall?: (record: McpCallRecord) => void | Promise<void>;
  /**
   * Origins allowed to call over HTTP from a browser. A request with an `Origin`
   * header that is neither one of these nor the endpoint's own is refused (403),
   * which is the DNS-rebinding defence the MCP spec asks of local servers.
   */
  allowOrigins?: readonly string[];
  vars?: Record<string, unknown>;
  toolTimeoutMs?: number;
  /** How long a person has to answer an elicitation. Default 5 minutes. */
  elicitationTimeoutMs?: number;
  /** Largest accepted HTTP body in bytes. Default 1 MiB. */
  maxBodyBytes?: number;
  /** Sessions kept at once; the least recently used is dropped past this. Default 1000. */
  maxSessions?: number;
};

export type McpToolListing = {
  name: string;
  description: string;
  inputSchema: ToolDefinition["inputSchema"];
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean };
  _meta: { "superchat/side": string };
};

export type McpStdio = {
  /** Lines of JSON-RPC from the client: `process.stdin` works as is. */
  input: AsyncIterable<string | Uint8Array>;
  /** Where replies go: `process.stdout` works as is. Nothing else may write to it. */
  output: { write(chunk: string): unknown };
};

export type McpServer = {
  /** Streamable HTTP: mount on a POST/DELETE route (`/mcp`). */
  handle(request: Request): Promise<Response>;
  /** Serve one client over stdio until `input` ends. */
  serveStdio(io: McpStdio): Promise<void>;
  /** What `tools/list` returns right now. */
  listTools(): McpToolListing[];
};

const DEFAULT_ELICITATION_MS = 5 * 60_000;
const DEFAULT_BODY_BYTES = 1024 * 1024;
const MAX_TEXT_CHARS = 4000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const rpcError = (id: RpcId | null | undefined, code: number, message: string): RpcMessage => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function listing(tool: ToolDefinition): McpToolListing {
  const side = tool.side ?? "read";
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: { readOnlyHint: side === "read", ...(side !== "read" ? { destructiveHint: side === "confirm" } : {}) },
    _meta: { "superchat/side": side },
  };
}

/** An action's outcome as an MCP tool result. */
export function toMcpResult(outcome: ActionOutcome): { content: { type: "text"; text: string }[]; structuredContent?: unknown; isError?: true } {
  if (!outcome.ok) return { content: [{ type: "text", text: outcome.error ?? "The tool failed." }], isError: true };
  const { output, card } = outcome;
  if (output === undefined || output === null) return { content: card ? [{ type: "text", text: cardLine(card) }] : [] };
  if (typeof output === "string") return { content: [{ type: "text", text: output }] };
  const text = JSON.stringify(output);
  if (!isRecord(output)) return { content: [{ type: "text", text }] };
  // Structured for clients that read it; a short text for those that do not.
  return {
    structuredContent: output,
    content: [
      { type: "text", text: text.length <= MAX_TEXT_CHARS ? text : `${text.slice(0, MAX_TEXT_CHARS - 1)}…` },
      ...(card ? [{ type: "text" as const, text: cardLine(card) }] : []),
    ],
  };
}

function cardLine(card: CardSpec): string {
  const kind = (card as { kind?: string }).kind ?? "card";
  const title = (card as { title?: unknown }).title;
  return `Shown in the app as a ${kind} card${typeof title === "string" && title ? `: ${title}` : ""}.`;
}

/** A card a tool asks with → an `elicitation/create` request, or undefined when it has no form an MCP client can show. */
export function elicitationFor(spec: CardSpec): { message: string; requestedSchema: Record<string, unknown> } | undefined {
  const kind = (spec as { kind?: string }).kind;
  if (kind === "confirm") {
    const card = spec as Extract<CardSpec, { kind: "confirm" }>;
    const rows = (card.summary ?? []).map((row) => `- ${row.label}: ${row.value}`);
    return {
      message: [card.description, ...rows, card.title].filter(Boolean).join("\n"),
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean", title: card.confirmLabel ?? "Allow", description: card.title, default: true } },
        required: ["confirm"],
      },
    };
  }
  if (kind === "form") {
    const card = spec as Extract<CardSpec, { kind: "form" }>;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const field of card.fields as FormField[]) {
      properties[field.name] =
        field.type === "select"
          ? { type: "string", title: field.label, enum: field.options.map((o) => o.value), enumNames: field.options.map((o) => o.label) }
          : field.type === "number"
            ? { type: "number", title: field.label, ...(field.min != null ? { minimum: field.min } : {}), ...(field.max != null ? { maximum: field.max } : {}) }
            : field.type === "boolean"
              ? { type: "boolean", title: field.label, ...(field.value != null ? { default: field.value } : {}) }
              : { type: "string", title: field.label, ...(field.placeholder ? { description: field.placeholder } : {}) };
      if ("required" in field && field.required) required.push(field.name);
    }
    return {
      message: [card.title, card.description].filter(Boolean).join("\n") || "This tool needs your input.",
      requestedSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
    };
  }
  return undefined;
}

/** The client's elicitation answer → what `requestCard` resolves with. */
function answerFrom(spec: CardSpec, reply: RpcMessage): unknown {
  const result = isRecord(reply.result) ? reply.result : {};
  if (reply.error || result["action"] !== "accept") return { cancelled: true, reason: USER_DECLINED };
  const content = isRecord(result["content"]) ? result["content"] : {};
  if ((spec as { kind?: string }).kind === "confirm") {
    return content["confirm"] === false ? { cancelled: true, reason: USER_DECLINED } : { confirmed: true };
  }
  return content;
}

/**
 * Expose actions (or a registry's tools) as an MCP server.
 *
 * ```ts
 * const mcp = createMcpServer({ actions: [simulate, execute], presets: ["observer", "executor"], authorize: checkSession });
 * export const POST = mcp.handle;   // Next.js route; `claude mcp add --transport http app http://localhost:3000/api/mcp`
 * ```
 */
export function createMcpServer(config: McpServerConfig): McpServer {
  const serverInfo = { name: config.name ?? "superchat-actions", version: config.version ?? "1.0.0" };
  const elicitationMs = config.elicitationTimeoutMs ?? DEFAULT_ELICITATION_MS;
  const maxBodyBytes = config.maxBodyBytes ?? DEFAULT_BODY_BYTES;
  const maxSessions = config.maxSessions ?? 1000;
  const sessions = new Map<string, Session>();

  const tools = () => exposedTools(config);
  const limit = config.limit === false ? undefined : (config.limit ?? createRateLimiter());
  assertAuthorizeFor(tools(), config.authorize, "createMcpServer");

  function openSession(params: unknown, subject?: string): Session {
    const p = isRecord(params) ? params : {};
    const asked = typeof p["protocolVersion"] === "string" ? p["protocolVersion"] : "";
    const capabilities = isRecord(p["capabilities"]) ? p["capabilities"] : {};
    const session: Session = {
      id: `mcp_${crypto.randomUUID()}`,
      protocolVersion: (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
      elicitation: isRecord(capabilities["elicitation"]),
      pending: new Map(),
      nextRequest: 0,
      lastSeen: Date.now(),
      ...(subject ? { subject } : {}),
    };
    sessions.set(session.id, session);
    while (sessions.size > maxSessions) {
      const oldest = [...sessions.values()].reduce((a, b) => (a.lastSeen <= b.lastSeen ? a : b));
      closeSession(oldest);
    }
    return session;
  }

  function closeSession(session: Session): void {
    sessions.delete(session.id);
    for (const settle of session.pending.values()) settle({ error: { code: -32000, message: "Session closed." } });
    session.pending.clear();
  }

  function initializeResult(session: Session) {
    return {
      protocolVersion: session.protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo,
      ...(config.instructions ? { instructions: config.instructions } : {}),
    };
  }

  /** Put `spec` to the person through the client, and wait. */
  function elicit(session: Session, send: (m: RpcMessage) => void, spec: CardSpec, signal?: AbortSignal): Promise<unknown> {
    const request = elicitationFor(spec);
    if (!request) return Promise.resolve({ cancelled: true, reason: "This client cannot show that question." });
    session.nextRequest += 1;
    const id = `elicit_${session.nextRequest}`;
    return new Promise((resolve) => {
      const done = (reply: RpcMessage) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        session.pending.delete(id);
        resolve(answerFrom(spec, reply));
      };
      const onAbort = () => done({ error: { code: -32000, message: "Cancelled." } });
      const timer = setTimeout(() => done({ error: { code: -32000, message: "No answer in time." } }), elicitationMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      session.pending.set(id, done);
      send({ jsonrpc: "2.0", id, method: "elicitation/create", params: request });
    });
  }

  type CallContext = { session?: Session; request?: Request; identity?: AccessIdentity; send?: (m: RpcMessage) => void; signal?: AbortSignal };
  type CallReply = { result?: unknown; error?: { code: number; message: string } };

  /** One `tools/call`, limited and recorded around `runTool`. */
  async function callTool(params: unknown, ctx: CallContext): Promise<CallReply> {
    const p = isRecord(params) ? params : {};
    const name = typeof p["name"] === "string" ? p["name"] : "";
    const tool = tools().find((t) => t.name === name);
    const started = Date.now();
    const record = async (outcome: McpCallRecord["outcome"]) => {
      if (!config.onCall) return;
      const { identity } = ctx;
      try {
        await config.onCall({
          at: started,
          ...(identity ? { subject: identity.subject, ...(identity.tokenId ? { tokenId: identity.tokenId } : {}) } : {}),
          // An unknown name is the caller's own text: keep the log's column bounded.
          tool: name.slice(0, 200),
          ...(tool ? { side: tool.side ?? "read" } : {}),
          outcome,
          ms: Date.now() - started,
        });
      } catch (e) {
        console.warn(`[superchat] onCall failed for "${tool?.name ?? "an unknown tool"}": ${e instanceof Error ? e.message : String(e)}`);
      }
    };

    // Before anything else, unknown names included: guessing is a call too.
    const wait = limit && ctx.identity ? await limit(ctx.identity.subject) : 0;
    if (wait > 0) {
      await record("limited");
      const error = `Too many calls. Try again in ${Math.ceil(wait / 1000)} seconds.`;
      return { result: toMcpResult({ ok: false, output: null, failure: "denied", error }) };
    }
    // Not granted reads exactly like not defined: a preset is an allowlist.
    if (!tool) {
      await record("unknown");
      return { error: { code: -32602, message: `Unknown tool: ${name || "(no name)"}` } };
    }
    let outcome: ActionOutcome;
    try {
      outcome = await runTool(tool, p["arguments"] ?? {}, ctx);
    } catch (e) {
      await record("failed");
      throw e;
    }
    await record(outcome.ok ? "ok" : outcome.failure === "invalid-input" ? "invalid" : outcome.failure === "denied" ? "denied" : "failed");
    return { result: toMcpResult(outcome) };
  }

  async function runTool(tool: ToolDefinition, given: unknown, ctx: CallContext): Promise<ActionOutcome> {
    const { name } = tool;
    const refuse = (failure: string, error: string): ActionOutcome => ({ ok: false, output: null, failure, error });
    if (!isRecord(given)) return refuse("invalid-input", "Arguments must be an object.");
    // Before `authorize` and before anyone is asked: a call that cannot run is not worth a person's attention.
    const problems = checkSchema(tool.inputSchema, given);
    if (problems.length) {
      const detail = problems.map((problem) => problem.message).join(" ");
      return refuse("invalid-input", `"${name}" received invalid input: ${detail}`);
    }

    const side = tool.side ?? "read";
    if (needsAuthorize(side, config.authorize)) return refuse("denied", `"${name}" changes something and this server has no \`authorize\`.`);
    const subject = ctx.identity?.subject;
    const raw = config.authorize ? await config.authorize(ctx.request, { name, input: given, side, via: "mcp", ...(subject ? { subject } : {}) }) : true;
    const verdict = readVerdict(raw);
    if (!verdict) return refuse("denied", `Not authorized to run "${name}".`);

    const { session, send } = ctx;
    const canElicit = Boolean(session?.elicitation && send);
    const ask =
      verdict.confirmed || canElicit
        ? async (spec: CardSpec) => {
            if (verdict.confirmed && (spec as { kind?: string }).kind === "confirm") return { confirmed: true };
            if (canElicit) return elicit(session!, send!, spec, ctx.signal);
            return { cancelled: true, reason: "This client cannot be asked." };
          }
        : undefined;

    return runAction(tool, given, {
      vars: { ...config.vars, ...ctx.identity?.vars, ...verdict.vars },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      ...(config.toolTimeoutMs ? { timeoutMs: config.toolTimeoutMs } : {}),
      ...(ask ? { ask } : {}),
    });
  }

  /** One request or notification. Returns the reply, or undefined for a notification. */
  async function dispatch(message: RpcMessage, ctx: CallContext): Promise<RpcMessage | undefined> {
    const isNotification = message.id === undefined || message.id === null;
    const method = message.method ?? "";
    if (isNotification) return undefined; // initialized, cancelled, progress: nothing to answer
    const id = message.id as RpcId;
    switch (method) {
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: tools().map(listing) } };
      case "tools/call": {
        const { result, error } = await callTool(message.params, ctx);
        return error ? rpcError(id, error.code, error.message) : { jsonrpc: "2.0", id, result };
      }
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  const isResponse = (m: RpcMessage) => m.method === undefined && m.id !== undefined && m.id !== null && ("result" in m || "error" in m);

  function sameOrigin(request: Request, origin: string): boolean {
    try {
      return new URL(request.url).origin === new URL(origin).origin;
    } catch {
      return false;
    }
  }

  async function handle(request: Request): Promise<Response> {
    const origin = request.headers.get("origin");
    if (origin && !sameOrigin(request, origin) && !(config.allowOrigins ?? []).includes(origin)) {
      return json(rpcError(null, -32000, "Origin not allowed."), 403);
    }
    let identity: AccessIdentity | undefined;
    if (config.authenticate) {
      const ok = await config.authenticate(request);
      if (ok instanceof Response) return ok;
      if (!ok) return json(rpcError(null, -32001, "Unauthorized."), 401);
      if (typeof ok === "object") identity = ok;
    }
    const enabled = typeof config.enabled === "function" ? await config.enabled(identity, request) : (config.enabled ?? true);
    if (!enabled) return json(rpcError(null, -32000, "This server is turned off."), 403);
    const who = identity ? { identity } : {};

    const sessionHeader = request.headers.get("mcp-session-id");
    const found = sessionHeader ? sessions.get(sessionHeader) : undefined;
    // Someone else's session reads like no session: they could otherwise answer its approval questions.
    const session = found && found.subject === identity?.subject ? found : undefined;

    if (request.method === "DELETE") {
      if (session) closeSession(session);
      return new Response(null, { status: 204 });
    }
    // No server-initiated stream: everything this server sends rides on a POST's response.
    if (request.method !== "POST") return json(rpcError(null, -32000, "Method not allowed."), 405, { allow: "POST, DELETE" });

    let message: RpcMessage;
    try {
      const parsed: unknown = JSON.parse(await readBounded(request, maxBodyBytes));
      if (Array.isArray(parsed)) return json(rpcError(null, -32600, "Batches are not supported."), 400);
      if (!isRecord(parsed)) return json(rpcError(null, -32600, "Invalid Request"), 400);
      message = parsed as RpcMessage;
    } catch (e) {
      if (e instanceof BodyTooLarge) return json(rpcError(null, -32600, "Request too large."), 413);
      return json(rpcError(null, -32700, "Parse error"), 400);
    }

    if (message.method === "initialize") {
      const opened = openSession(message.params, identity?.subject);
      return json({ jsonrpc: "2.0", id: message.id ?? null, result: initializeResult(opened) }, 200, { "mcp-session-id": opened.id });
    }
    // A session this server does not know (expired, or another instance's) must re-initialize.
    if (sessionHeader && !session) return json(rpcError(message.id, -32001, "Session not found."), 404);
    if (session) session.lastSeen = Date.now();

    if (isResponse(message)) {
      session?.pending.get(message.id as RpcId)?.(message);
      return new Response(null, { status: 202 });
    }
    if (typeof message.method !== "string") return json(rpcError(message.id, -32600, "Invalid Request"), 400);
    if (message.id === undefined || message.id === null) return new Response(null, { status: 202 });

    // A confirm-side call may need to ask the person mid-call, which only an SSE response can carry.
    const name = isRecord(message.params) ? message.params["name"] : undefined;
    const tool = message.method === "tools/call" ? tools().find((t) => t.name === name) : undefined;
    const streams =
      tool?.side === "confirm" && session?.elicitation === true && (request.headers.get("accept") ?? "").includes("text/event-stream");

    if (!streams) {
      const reply = await dispatch(message, { ...(session ? { session } : {}), ...who, request, signal: request.signal });
      return json(reply);
    }

    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (m: RpcMessage) => controller.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify(m)}\n\n`));
        try {
          const reply = await dispatch(message, { session: session!, ...who, request, send, signal: request.signal });
          if (reply) send(reply);
        } catch (e) {
          send(rpcError(message.id, -32603, e instanceof Error ? e.message : "Internal error"));
        } finally {
          controller.close();
        }
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }

  async function serveStdio(io: McpStdio): Promise<void> {
    const write = (m: RpcMessage) => io.output.write(`${JSON.stringify(m)}\n`);
    let session: Session | undefined;
    const inflight = new Map<RpcId, AbortController>();
    const decoder = new TextDecoder();
    let buffer = "";

    const onLine = (line: string) => {
      if (!line.trim()) return;
      let message: RpcMessage;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!isRecord(parsed)) throw new Error("not an object");
        message = parsed as RpcMessage;
      } catch {
        write(rpcError(null, -32700, "Parse error"));
        return;
      }
      if (message.method === "initialize") {
        session = openSession(message.params);
        write({ jsonrpc: "2.0", id: message.id ?? null, result: initializeResult(session) });
        return;
      }
      if (isResponse(message)) {
        session?.pending.get(message.id as RpcId)?.(message);
        return;
      }
      if (message.method === "notifications/cancelled" && isRecord(message.params)) {
        inflight.get(message.params["requestId"] as RpcId)?.abort();
        return;
      }
      // Handled concurrently: a call waiting on an elicitation must not block the answer to it.
      const controller = new AbortController();
      if (message.id !== undefined && message.id !== null) inflight.set(message.id, controller);
      void dispatch(message, { ...(session ? { session } : {}), send: write, signal: controller.signal })
        .then((reply) => {
          if (reply) write(reply);
        })
        .catch((e) => write(rpcError(message.id, -32603, e instanceof Error ? e.message : "Internal error")))
        .finally(() => {
          if (message.id !== undefined && message.id !== null) inflight.delete(message.id);
        });
    };

    for await (const chunk of io.input) {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        onLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    }
    if (buffer.trim()) onLine(buffer);
    for (const controller of inflight.values()) controller.abort();
    if (session) closeSession(session);
  }

  return { handle, serveStdio, listTools: () => tools().map(listing) };
}
