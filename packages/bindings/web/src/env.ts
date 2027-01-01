import type { AgentClient } from "@supersolutions/super-chat-client";
import type { CardAction, CardRefHost, CardRegistry, DocumentQuoteRef, SurfaceCatalogue, SurfaceSpec } from "@supersolutions/super-harness-core";
import type { CardSourceRuntime, FormatOptions, Labels, MarkdownOptions } from "@supersolutions/super-chat-ui-core";
import type { CardMount } from "@supersolutions/super-protocol";
import type { Clips } from "./clips.js";
import type { ChatPanel } from "./panel.js";
import type { SurfacePart } from "./surface-part.js";

/** How the interfaces the agent composes are drawn here. */
export type SurfaceOptions = {
  /** Validate against this catalogue. Needed when it holds components of yours. */
  catalogue?: SurfaceCatalogue;
  /** Your own components, by catalogue name. */
  components?: Record<string, SurfacePart>;
  /** `"elsewhere"` for surfaces you draw yourself (`mountSurface`): the chat leaves a line that points at them. */
  placement?: (spec: SurfaceSpec) => "inline" | "elsewhere";
};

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
  /** What was pointed at, waiting to go with the next message. */
  clips: Clips;
  /** Say something to screen readers. */
  announce: (text: string) => void;
  /** How bound cards are refreshed. Absent: they are not. */
  sources?: CardSourceRuntime;
  /** The side panel, when the host has one. */
  panel?: ChatPanel;
  surfaces?: SurfaceOptions;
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
