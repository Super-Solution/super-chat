// The server side of actions: `POST /actions/:name`, plus the gate and runner
// the MCP server shares with it.
//
// Every path runs the action through `executeToolCall`, the function a model's
// call goes through, so `side: "confirm"` is enforced in the same place: nothing
// confirm-side runs without an explicit yes. Over HTTP that yes can only come
// from `authorize` (`{ confirmed: true }`); without it the route answers 409
// `needs_confirmation` with the approval card's wording, so the caller can ask
// its person and call again.

import {
  CARD_KEY,
  ToolRegistry,
  approvalCard,
  checkSchema,
  executeToolCall,
  registerActions,
  surfaceActionTools,
  type ActionDefinition,
  type CardSpec,
  type PresetName,
  type ToolDefinition,
  type ToolSide,
} from "@supersolutions/super-chat-core";
import { BodyTooLarge, readBounded } from "./handler.js";

/** What `authorize` is asked about. */
export type ActionCall = {
  name: string;
  input: Record<string, unknown>;
  side: ToolSide;
  /** Which door it came through. */
  via: "http" | "mcp";
  /** Who is calling, when the MCP server's `authenticate` named them. */
  subject?: string;
};

/**
 * `authorize`'s answer. `false` refuses; a `Response` is sent as is (HTTP only;
 * over MCP it refuses); `true` or nothing allows; an object allows and may carry
 * `confirmed: true` (the person already said yes, so a `confirm` action runs
 * without asking again) and `vars` for the action's `ctx.vars`.
 */
export type ActionVerdict = boolean | Response | void | { confirmed?: boolean; vars?: Record<string, unknown> };

/** `request` is absent for a call that did not come over HTTP (MCP over stdio). */
export type ActionAuthorize = (request: Request | undefined, call: ActionCall) => ActionVerdict | Promise<ActionVerdict>;

/** Which actions a server exposes: the presets' grant, deny applied last, exactly as for a run. */
export type ActionSource = {
  /** Actions to expose; each is registered under its own presets. */
  actions?: readonly ActionDefinition<any>[];
  /** Or an existing registry (tools that are not actions included). Both may be given. */
  registry?: ToolRegistry;
  /** Presets enabled for this server. A tool in none of them is not exposed. */
  presets: readonly PresetName[];
  deny?: readonly string[];
};

/**
 * The tools a server may run: granted by an enabled preset, not denied, not one of
 * the conversation tools (`visualize`, surfaces…) and not host-executed. A skill's
 * `allow` has no place here: there is no conversation for it to be relevant to.
 */
export function exposedTools(source: ActionSource): ToolDefinition[] {
  const registry = source.registry ?? new ToolRegistry();
  if (source.actions?.length) {
    // Never mutate the host's registry: copy it, then add the actions.
    const merged = new ToolRegistry();
    for (const tool of registry.list()) merged.register(tool, registry.presetsFor(tool.name));
    registerActions(merged, source.actions);
    return surfaceActionTools(merged, { presets: source.presets, ...(source.deny ? { deny: source.deny } : {}) }).filter((t) => typeof t.execute === "function");
  }
  return surfaceActionTools(registry, { presets: source.presets, ...(source.deny ? { deny: source.deny } : {}) }).filter((t) => typeof t.execute === "function");
}

/**
 * A server that exposes anything but reads must say who may run it. Throws when
 * `authorize` is missing and an exposed tool is `side: "write"` or `"confirm"`;
 * read-only exposure may leave it out. `who` names the factory in the message.
 */
export function assertAuthorizeFor(tools: readonly ToolDefinition[], authorize: ActionAuthorize | undefined, who: string): void {
  if (authorize) return;
  const unguarded = tools.filter((t) => (t.side ?? "read") !== "read").map((t) => `"${t.name}" (${t.side})`);
  if (!unguarded.length) return;
  throw new Error(
    `${who} needs \`authorize\`: it exposes ${unguarded.join(", ")}, which change something. ` +
      "Pass `authorize(request, call)` with your session check (return `{ confirmed: true }` once your person has said yes to a confirm action), " +
      'or expose only `side: "read"` actions.',
  );
}

/** A call that reached a non-read tool with no `authorize` (a host registry gained one after construction). */
export const needsAuthorize = (side: ToolSide, authorize: ActionAuthorize | undefined): boolean => !authorize && side !== "read";

export type ActionOutcome = {
  ok: boolean;
  /** What the action returned, card payload removed. */
  output: unknown;
  /** The card it produced, if any. */
  card?: CardSpec;
  failure?: string;
  /** The failure as a sentence. */
  error?: string;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Normalise a verdict. `undefined` means refused. */
export function readVerdict(verdict: ActionVerdict): { confirmed: boolean; vars: Record<string, unknown> } | undefined {
  if (verdict === false || verdict instanceof Response) return undefined;
  if (isRecord(verdict)) {
    return { confirmed: verdict["confirmed"] === true, vars: isRecord(verdict["vars"]) ? (verdict["vars"] as Record<string, unknown>) : {} };
  }
  return { confirmed: false, vars: {} };
}

/** Run one tool through the shared executor. `ask` answers `ctx.requestCard` (and the approval); absent means nobody can be asked. */
export async function runAction(
  tool: ToolDefinition,
  input: Record<string, unknown>,
  opts: { vars?: Record<string, unknown>; signal?: AbortSignal; timeoutMs?: number; ask?: (spec: CardSpec) => Promise<unknown> },
): Promise<ActionOutcome> {
  const outcome = await executeToolCall(
    { callId: `call_${Math.random().toString(36).slice(2, 12)}`, name: tool.name, input },
    {
      tools: [tool],
      vars: opts.vars ?? {},
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts.ask ? { requestCard: (_callId: string, spec: CardSpec) => opts.ask!(spec) } : {}),
    },
  );
  const output = isRecord(outcome.output) && CARD_KEY in outcome.output ? withoutCard(outcome.output) : outcome.output;
  const error = isRecord(output) && typeof output["error"] === "string" ? (output["error"] as string) : undefined;
  return {
    ok: !outcome.failure,
    output,
    ...(outcome.card ? { card: outcome.card.spec } : {}),
    ...(outcome.failure ? { failure: outcome.failure, error: error ?? `${tool.name} failed.` } : {}),
  };
}

function withoutCard(output: Record<string, unknown>): unknown {
  const { [CARD_KEY]: _card, ...rest } = output;
  // `executeToolCall` wraps a non-object output as `{ result }` to attach a card; unwrap it again.
  const keys = Object.keys(rest);
  return keys.length === 1 && keys[0] === "result" ? rest["result"] : rest;
}

export type ActionHandlerConfig = ActionSource & {
  /**
   * Called for every call that passed validation. This is where the session check
   * goes, and the only way a `confirm` action runs over HTTP: return
   * `{ confirmed: true }` once your person has said yes. Required when any
   * exposed action is not `side: "read"`: `createActionHandler` throws without
   * it. Read-only exposure may leave it out, and then anyone who can reach the
   * route may run those reads.
   */
  authorize?: ActionAuthorize;
  /** Default `ctx.vars`; `authorize`'s `vars` are merged over it. */
  vars?: Record<string, unknown>;
  /** Path prefix the route is mounted at. Default "/actions". */
  basePath?: string;
  /** Largest accepted body in bytes. Default 1 MiB. */
  maxBodyBytes?: number;
  toolTimeoutMs?: number;
};

const DEFAULT_ACTION_BODY_BYTES = 1024 * 1024;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Tool failure kind → HTTP status. */
const STATUS: Record<string, number> = { "invalid-input": 400, denied: 403, "not-found": 404, timeout: 504, "execution-error": 500 };

/**
 * `POST {basePath}/:name` runs an action; `GET {basePath}` lists the exposed ones.
 * Framework-agnostic, like `createProxyHandler`: a `Request` in, a `Response` out.
 *
 * | status | body |
 * | --- | --- |
 * | 200 | `{ ok: true, output, card? }` |
 * | 400 | `{ ok: false, error: "invalid_input", problems }` (or a bad body) |
 * | 403 | `{ ok: false, error: "forbidden" }` (`authorize` said no), or the action was declined |
 * | 404 | `{ ok: false, error: "unknown_action" }`: not defined, or not granted by an enabled preset |
 * | 409 | `{ ok: false, error: "needs_confirmation", approval }`: a `confirm` action `authorize` did not confirm |
 * | 500 / 504 | `{ ok: false, error, failure }`: the action ran and failed / timed out |
 */
export function createActionHandler(config: ActionHandlerConfig): (request: Request) => Promise<Response> {
  const basePath = `/${(config.basePath ?? "/actions").replace(/^\/+|\/+$/g, "")}`;
  const maxBodyBytes = config.maxBodyBytes ?? DEFAULT_ACTION_BODY_BYTES;
  // Resolved per request: a host registry may gain tools after construction.
  const tools = () => exposedTools(config);
  assertAuthorizeFor(tools(), config.authorize, "createActionHandler");

  return async function handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    if (path !== basePath && !path.startsWith(`${basePath}/`)) return json({ ok: false, error: "not_found" }, 404);
    const rest = path.slice(basePath.length).replace(/^\//, "");

    if (!rest) {
      if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "GET" });
      return json({
        actions: tools().map((t) => ({ name: t.name, description: t.description, input: t.inputSchema, side: t.side ?? "read" })),
      });
    }
    if (rest.includes("/")) return json({ ok: false, error: "unknown_action" }, 404);
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });

    let name: string;
    try {
      name = decodeURIComponent(rest);
    } catch {
      return json({ ok: false, error: "unknown_action" }, 404);
    }
    const tool = tools().find((t) => t.name === name);
    if (!tool) return json({ ok: false, error: "unknown_action", message: `No action "${name}" here.` }, 404);

    let input: unknown;
    try {
      const text = await readBounded(request, maxBodyBytes);
      input = text.trim() ? JSON.parse(text) : {};
    } catch (e) {
      if (e instanceof BodyTooLarge) return json({ ok: false, error: "body_too_large" }, 413);
      return json({ ok: false, error: "invalid_json" }, 400);
    }
    if (!isRecord(input)) return json({ ok: false, error: "invalid_input", problems: [{ path: "", message: "The body must be a JSON object." }] }, 400);

    const problems = checkSchema(tool.inputSchema, input);
    if (problems.length) return json({ ok: false, error: "invalid_input", message: problems[0]!.message, problems }, 400);

    const side = tool.side ?? "read";
    if (needsAuthorize(side, config.authorize)) return json({ ok: false, error: "forbidden", message: `"${name}" changes something and this server has no \`authorize\`.` }, 403);
    const raw = config.authorize ? await config.authorize(request, { name, input, side, via: "http" }) : true;
    if (raw instanceof Response) return raw;
    const verdict = readVerdict(raw);
    if (!verdict) return json({ ok: false, error: "forbidden" }, 403);

    if (side === "confirm" && !verdict.confirmed) {
      return json({ ok: false, error: "needs_confirmation", approval: approvalCard(tool, input) }, 409);
    }

    // A confirmed call answers its approval with yes; any other question the action
    // asks mid-run cannot be put to anyone over HTTP, so it is declined.
    const ask = verdict.confirmed
      ? async (spec: CardSpec) =>
          (spec as { kind?: string }).kind === "confirm" ? { confirmed: true } : { cancelled: true, reason: "This caller cannot be asked." }
      : undefined;

    const outcome = await runAction(tool, input, {
      vars: { ...config.vars, ...verdict.vars },
      signal: request.signal,
      ...(config.toolTimeoutMs ? { timeoutMs: config.toolTimeoutMs } : {}),
      ...(ask ? { ask } : {}),
    });
    if (outcome.ok) return json({ ok: true, output: outcome.output, ...(outcome.card ? { card: outcome.card } : {}) });
    return json({ ok: false, error: outcome.error, failure: outcome.failure, output: outcome.output }, STATUS[outcome.failure ?? ""] ?? 500);
  };
}
