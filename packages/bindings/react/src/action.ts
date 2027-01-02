"use client";

// `useAction`: an action's UI caller. The button runs the same definition the
// agent, the HTTP route and the MCP server run, through `AgentClient.invokeTool`,
// so it meets the same preset gate and the same approval card.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ActionDefinition } from "@supersolutions/super-harness-core";
import type { ToolInvocation } from "@supersolutions/super-chat-client";
import { useAgentClient, useAgentState } from "./hooks.js";

const isBusy = (s: { status: string }) => s.status === "running" || s.status === "awaiting-user";

export type ActionState = "idle" | "running" | ToolInvocation["state"];

export type UseActionResult<I> = {
  /** Run it. Resolves with the outcome; never throws for a refusal or a failed tool. */
  run: (input: I) => Promise<ToolInvocation>;
  state: ActionState;
  /** The last run's output, when it ran. */
  output: unknown;
  /** The last refusal or failure, as a sentence for the person. */
  message: string | undefined;
  /** False while a run of this action, or any turn on the thread, is in progress, and when no enabled preset grants it. */
  available: boolean;
};

/**
 * Bind an action to a control.
 *
 * ```tsx
 * const purchase = useAction(requestPurchase, { label: "Request purchase" });
 * <button disabled={!purchase.available} onClick={() => purchase.run({ vendor, amount })}>Request</button>
 * ```
 *
 * The action must be registered on the client's tool registry (see
 * `registerActions`) and granted by one of the run's presets.
 */
export function useAction<I = Record<string, unknown>>(action: Pick<ActionDefinition<I>, "name">, opts: { label?: string } = {}): UseActionResult<I> {
  const client = useAgentClient();
  const [state, setState] = useState<ActionState>("idle");
  const [last, setLast] = useState<ToolInvocation | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const label = opts.label;

  const run = useCallback(
    async (input: I): Promise<ToolInvocation> => {
      setState("running");
      const outcome = await client.invokeTool(action.name, (input ?? {}) as Record<string, unknown>, label ? { label } : {});
      if (mounted.current) {
        setLast(outcome);
        setState(outcome.state);
      }
      return outcome;
    },
    [client, action.name, label],
  );

  const busy = useAgentState(isBusy);
  const { tools, toolResolution } = client.getConfig();
  const granted = toolResolution.presets.some((p) => tools.namesInPreset(p).includes(action.name)) && !(toolResolution.deny ?? []).includes(action.name);

  return {
    run,
    state,
    output: last?.output,
    message: last?.message,
    available: granted && !busy && state !== "running",
  };
}
