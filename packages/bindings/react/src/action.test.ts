// useAction, run with a stand-in hook dispatcher (this package depends on no DOM renderer).

import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { ContextBuilder, ToolRegistry, createOpenAIProvider, defineAction, registerActions, type Card, type Transport } from "@supersolutions/super-harness-core";
import { AgentClient } from "@supersolutions/super-chat-client";
import { useAction } from "./action.js";

type HookInternals = { H: unknown };
const reactModule = React as unknown as Record<string, unknown> & { default?: Record<string, unknown> };
const internals = (reactModule.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE ??
  reactModule.default?.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE) as HookInternals | undefined;

/** Enough of React's dispatcher for useAction: state and refs by slot, effects run once, stores re-render on change. */
function mountHook<T>(client: AgentClient, hook: () => T): { readonly current: T } {
  if (!internals) throw new Error("React hook dispatcher not found (expected React 19).");
  const host = internals;
  const slots: unknown[] = [];
  const effects: (() => void)[] = [];
  let slot = 0;
  let current: T | undefined;
  const subscriptions = new Map<number, { get: () => unknown; value: unknown }>();
  const dispatcher = {
    useContext: () => client,
    useRef: (initial: unknown) => {
      const at = slot++;
      return (slots[at] ??= { current: initial });
    },
    useState: (initial: unknown) => {
      const at = slot++;
      if (!(at in slots)) slots[at] = initial;
      return [slots[at], (next: unknown) => {
        slots[at] = next;
        render();
      }];
    },
    useEffect: (fn: () => void) => {
      const at = slot++;
      if (!(at in slots)) {
        slots[at] = true;
        effects.push(fn);
      }
    },
    useCallback: <F>(fn: F) => fn,
    useMemo: <V>(create: () => V) => create(),
    useSyncExternalStore: (subscribe: (onChange: () => void) => () => void, get: () => unknown) => {
      const at = slot++;
      if (!subscriptions.has(at)) {
        subscriptions.set(at, { get, value: get() });
        subscribe(() => {
          const entry = subscriptions.get(at)!;
          const next = entry.get();
          if (!Object.is(next, entry.value)) {
            entry.value = next;
            render();
          }
        });
      }
      const entry = subscriptions.get(at)!;
      entry.get = get;
      entry.value = get();
      return entry.value;
    },
  };
  const render = () => {
    const previous = host.H;
    host.H = dispatcher;
    slot = 0;
    try {
      current = hook();
    } finally {
      host.H = previous;
    }
    for (const fn of effects.splice(0)) fn();
  };
  render();
  return {
    get current() {
      return current as T;
    },
  };
}

const transport: Transport = { kind: "custom", credentialSafe: true, fetch: async () => { throw new Error("no model call"); } };

const quote = defineAction<{ amount: number }>({
  name: "quote",
  description: "Quote.",
  input: { type: "object", required: ["amount"], properties: { amount: { type: "number" } } },
  side: "read",
  presets: ["observer"],
  run: (input) => ({ fee: input.amount / 100 }),
});
const send = defineAction<{ amount: number }>({ name: "send", description: "Send.", input: quote.input, side: "confirm", presets: ["executor"], run: (i) => ({ sent: i.amount }) });

function client(presets: string[]) {
  return new AgentClient({
    provider: createOpenAIProvider({ transport, dialect: "responses" }),
    model: "m",
    contextBuilder: new ContextBuilder({ identity: "t", contextWindow: 32_000 }),
    tools: registerActions(new ToolRegistry(), [quote, send]),
    toolResolution: { presets },
    mode: "sync",
  });
}

describe("useAction", () => {
  it("runs the action through the client and keeps its state and output", async () => {
    const c = client(["observer"]);
    const hook = mountHook(c, () => useAction(quote, { label: "Quote" }));
    expect(hook.current).toMatchObject({ state: "idle", available: true });
    const outcome = await hook.current.run({ amount: 300 });
    expect(outcome).toEqual({ state: "done", output: { fee: 3 } });
    expect(hook.current).toMatchObject({ state: "done", output: { fee: 3 }, available: true });
  });

  it("is unavailable when no enabled preset grants the action, and says why when run anyway", async () => {
    const c = client(["observer"]);
    const hook = mountHook(c, () => useAction(send));
    expect(hook.current.available).toBe(false);
    await hook.current.run({ amount: 1 });
    expect(hook.current).toMatchObject({ state: "refused", message: expect.stringMatching(/not permitted/) });
  });

  it("is unavailable while its approval card waits", async () => {
    const c = client(["observer", "executor"]);
    const hook = mountHook(c, () => useAction(send));
    const running = hook.current.run({ amount: 2 });
    await vi.waitFor(() => expect(c.pendingCard()).toBeDefined());
    expect(hook.current).toMatchObject({ state: "running", available: false });
    const card = c.pendingCard() as Card;
    c.respond({ cardId: card.id, callId: card.callId, kind: "confirm", type: "confirm", value: { confirmed: true }, at: 0 });
    expect(await running).toEqual({ state: "done", output: { sent: 2 } });
    expect(hook.current).toMatchObject({ state: "done", available: true });
  });
});
