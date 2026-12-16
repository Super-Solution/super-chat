// Actions: one definition, four callers.
//
// An action is a tool written once (name, input schema, handler, side and the
// presets that grant it) and then handed to whoever needs it:
//
//   agent → `action.toTool()` is an ordinary `ToolDefinition`;
//   UI    → `useAction(action)` (react) calls `AgentClient.invokeTool`;
//   HTTP  → `createActionHandler` (server) answers `POST /actions/:name`;
//   MCP   → `createMcpServer` (server) lists and calls it as an MCP tool.
//
// The four share one gate, so there is no lighter path for any of them: the
// presets decide whether the action may run at all (an action in no preset is
// reachable only by a skill, which none of the non-agent callers have), and
// `side: "confirm"` means nothing runs without a person's explicit yes, asked
// for the way that caller can ask (a card, a 409, an MCP elicitation).

import { checkSchema } from "../surfaces/schema-check.js";
import type { JSONSchema } from "../providers/types.js";
import type { ToolRegistry } from "../tools/registry.js";
import type {
  PresetName,
  ToolApproval,
  ToolDefinition,
  ToolDisplay,
  ToolExecutionContext,
  ToolLoading,
  ToolResult,
  ToolSide,
} from "../tools/types.js";

export type ActionInput<I = Record<string, unknown>> = {
  /** The name every caller uses: the tool name, the `/actions/:name` path segment, the MCP tool name. Verb-shaped. */
  name: string;
  /** What it does, for the model (and the MCP client's model). */
  description: string;
  /** JSON Schema of the input. Checked before `run` on every path. */
  input: JSONSchema;
  /** `read` (default `write`) acts on nothing; `confirm` asks a person first, wherever it is called from. */
  side?: ToolSide;
  /**
   * Presets that grant this action: its authority tier. With none, the action is
   * private: a skill can surface it to the agent, but the UI, HTTP and MCP paths,
   * which have no skills, never reach it.
   */
  presets?: readonly PresetName[];
  /** See `ToolDefinition.confirmation`. */
  confirmation?: ToolDefinition["confirmation"];
  /** The approval card's wording (and the MCP elicitation's, and the 409's). */
  approval?: (input: I) => ToolApproval | undefined;
  display?: ToolDisplay;
  loading?: ToolLoading;
  costHint?: number;
  strict?: boolean;
  render?: string;
  /**
   * Check `input` against the schema before `run` (default true). An invalid call
   * fails with `invalid-input` and the problems, which a model can act on.
   */
  validate?: boolean;
  /**
   * Do it. Return a `ToolResult` (`{ output, card? }`) or a bare value, which
   * becomes the output. `undefined` reads as `{ ok: true }`: an outcome nobody
   * can observe is an action a model will repeat.
   */
  run(input: I, ctx: ToolExecutionContext): Promise<ToolResult | unknown> | ToolResult | unknown;
};

export type ActionDefinition<I = Record<string, unknown>> = Readonly<
  Omit<ActionInput<I>, "side" | "presets"> & {
    side: ToolSide;
    presets: readonly PresetName[];
    /** The action as an agent tool. A fresh object each call. */
    toTool(): ToolDefinition;
  }
>;

/**
 * Define an action once. See the module comment for where it can be used.
 *
 * ```ts
 * export const requestPurchase = defineAction({
 *   name: "requestPurchase",
 *   description: "Send a purchase request to a vendor.",
 *   input: { type: "object", required: ["vendor", "amount"], properties: { vendor: { type: "string" }, amount: { type: "number" } } },
 *   side: "confirm",
 *   presets: ["executor"],
 *   run: async (input) => ({ output: { requestId: "r_1" } }),
 * });
 * ```
 */
export function defineAction<I = Record<string, unknown>>(definition: ActionInput<I>): ActionDefinition<I> {
  if (typeof definition.name !== "string" || !definition.name.trim()) throw new Error("defineAction: `name` is required.");
  // It is also a path segment (`/actions/:name`). Providers are stricter still
  // (letters, digits, "_" and "-"); that is left to the provider's own error.
  if (/[\s/?#%]/.test(definition.name)) throw new Error(`defineAction: "${definition.name}" cannot contain spaces, "/", "?", "#" or "%".`);
  if (typeof definition.run !== "function") throw new Error(`defineAction: "${definition.name}" needs a \`run\` function.`);
  const side: ToolSide = definition.side ?? "write";
  const presets = Object.freeze([...(definition.presets ?? [])]);
  const validate = definition.validate !== false;

  const toTool = (): ToolDefinition => ({
    name: definition.name,
    description: definition.description,
    inputSchema: definition.input,
    side,
    ...(definition.confirmation ? { confirmation: definition.confirmation } : {}),
    ...(definition.approval ? { approval: definition.approval as (input: unknown) => ToolApproval | undefined } : {}),
    ...(definition.display ? { display: definition.display } : {}),
    ...(definition.loading ? { loading: definition.loading } : {}),
    ...(definition.costHint != null ? { costHint: definition.costHint } : {}),
    ...(definition.strict ? { strict: true } : {}),
    ...(definition.render ? { render: definition.render } : {}),
    execute: async (raw, ctx) => {
      const input = raw ?? {};
      if (validate) {
        const problems = checkSchema(definition.input, input);
        if (problems.length) {
          return {
            output: { error: `"${definition.name}" received invalid input: ${problems[0]!.message}`, problems },
            failure: "invalid-input",
          } satisfies ToolResult;
        }
      }
      const result = await definition.run(input as I, ctx);
      return result === undefined ? { output: { ok: true } } : result;
    },
  });

  return Object.freeze({ ...definition, side, presets, toTool });
}

/** Register each action's tool under its own presets. Returns the registry. */
export function registerActions(registry: ToolRegistry, actions: readonly ActionDefinition<any>[]): ToolRegistry {
  for (const action of actions) registry.register(action.toTool(), action.presets);
  return registry;
}

/** Metadata key on the user message a UI action produces, so a transcript can show a press rather than a sentence. */
export const UI_ACTION_METADATA_KEY = "uiAction" as const;

/** What `UI_ACTION_METADATA_KEY` holds. */
export type UiActionRecord = { name: string; label?: string };
