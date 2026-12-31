import type { AgentClient } from "@supersolutions/super-chat-client";
import type { CardAction, CardRefHost, CardRegistry, DocumentQuoteRef } from "@supersolutions/super-chat-core";
import type { FormatOptions, Labels, MarkdownOptions } from "@supersolutions/super-chat-ui-core";
import type { CardMount } from "@supersolutions/super-protocol";

/** What every part of one chat shares. Parts take it as `env`; nothing is global. */
export type Env = {
  client: AgentClient;
  labels: Labels;
  registry: CardRegistry;
  /** Custom card kinds, by kind: a plugin's mounts, or a component wrapped by a framework package. */
  renderers: Record<string, CardMount>;
  refHost: CardRefHost;
  /** Cards on screen that a card link can point at, by card id. */
  targets: Map<string, RefTarget>;
  markdown: MarkdownOptions;
  format?: FormatOptions;
  /** Passages picked from documents, waiting to go with the next message. */
  quotes: QuoteStore;
  /** Say something to screen readers. */
  announce: (text: string) => void;
};

export type RefTarget = (ref: Parameters<CardRefHost["ref"]>[0], event: Parameters<CardRefHost["ref"]>[1]) => ReturnType<CardRefHost["ref"]>;

export type Respond = (action: Omit<CardAction, "at">) => void;

export type MessageFeedback = "up" | "down";

export type QuoteStore = {
  get(): readonly DocumentQuoteRef[];
  add(quote: DocumentQuoteRef): void;
  remove(index: number): void;
  clear(): void;
};

export function createQuoteStore(changed: () => void): QuoteStore {
  let quotes: readonly DocumentQuoteRef[] = [];
  const set = (next: readonly DocumentQuoteRef[]) => {
    quotes = next;
    changed();
  };
  return {
    get: () => quotes,
    add: (quote) => {
      // Quoting the same span twice is a slip, not a wish to send it twice.
      if (!quotes.some((q) => q.docId === quote.docId && q.start === quote.start && q.end === quote.end)) set([...quotes, quote]);
    },
    remove: (index) => set(quotes.filter((_, i) => i !== index)),
    clear: () => {
      if (quotes.length) set([]);
    },
  };
}
