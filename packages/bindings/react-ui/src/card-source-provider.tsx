"use client";

// `CardSourceProvider`: turns card refreshing on for the cards below it, and says who runs a card's tool.
// Its own module so a host that never refreshes a card does not carry the runner wiring (card-source.tsx).

import { useMemo, type ReactNode } from "react";
import type { CardSourceRunner } from "@supersolutions/super-harness-core";
import { clientCardSourceRunner } from "@supersolutions/super-chat-ui-core";
import { useOptionalAgentClient } from "@supersolutions/super-chat-react";
import { CardSourceContext, CardSourceStore, type CardSourceCheck, type CardSourceRuntime } from "./card-source.js";

export { clientCardSourceRunner };

export type CardSourceProviderProps = {
  /**
   * Runs a card's source. Left out, the `AgentClient` in context runs it (`clientCardSourceRunner`). `null` turns
   * refreshing off below this provider. A runner of your own (`invokeTool`, a server route) must apply the same rule:
   * only tools that read.
   */
  run?: CardSourceRunner | null;
  /**
   * Asked before a Refresh button is drawn and before every timed refresh. Without it (and with your own `run`) a card
   * refreshes only when the person asks, and a refusal shows once the runner gives one.
   */
  check?: CardSourceCheck;
  /** Where refreshed data is kept. Pass one to share it between providers (a thread and its side panel). */
  store?: CardSourceStore;
  children: ReactNode;
};

/**
 * Turns on refreshing for bound cards below it (cards with a `source`, of a kind that is `bindable`). The refreshed
 * data is kept here, by card id, so it survives a card remounting when its turn commits; it is never written to the
 * conversation.
 */
export function CardSourceProvider({ run, check, store: storeProp, children }: CardSourceProviderProps) {
  const client = useOptionalAgentClient();
  const own = useMemo(() => new CardSourceStore(), []);
  const store = storeProp ?? own;
  const value = useMemo<CardSourceRuntime | null>(() => {
    if (run === null) return null;
    if (run) return { run, store, ...(check ? { check } : {}) };
    if (!client) return null;
    const fromClient = clientCardSourceRunner(client);
    return { run: fromClient.run, check: check ?? fromClient.check, store };
  }, [run, check, client, store]);
  return <CardSourceContext.Provider value={value}>{children}</CardSourceContext.Provider>;
}
