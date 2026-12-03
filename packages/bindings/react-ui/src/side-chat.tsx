"use client";

// The side chat: a second, small conversation beside the main one.
//
// "Ask in side chat" on a selection (selection.tsx) opens it with the selected words already
// attached, so a question about one sentence is asked there and answered there, and the main
// thread keeps reading as the conversation it was. Nothing said in the side chat is added to the
// main one; "Add to chat" on a selection inside it is how an answer is carried back.
//
// The shape is the same as the panel's (panel.tsx): state plus one component, and where it sits is
// the host's layout.
//
//   <SideChatProvider>
//     <Thread /> <Composer />        the main conversation
//     <SelectionActions />           the bar beside a selection
//     <SideChat />                   put it in a column, a drawer or a tab of the panel
//   </SideChatProvider>
//
// The side chat runs on a client of its own, so it has its own messages, its own run and its own
// composer chips. By default that client is made from the main one's configuration (same provider,
// model and tools, a fresh thread that is not saved anywhere); a host that runs turns on a server
// passes `createClient` to say how.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ExcerptClip } from "@supersolutions/super-chat-core";
import { AgentClient } from "@supersolutions/super-chat-client";
import { AgentProvider, useOptionalAgentClient } from "@supersolutions/super-chat-react";
import { ContextClipProvider, useContextClips } from "./clips.js";
import { useLabels } from "./labels.js";
import { Composer, Thread, type ComposerProps, type ThreadProps } from "./Thread.js";

export type SideChatState = {
  /** The side chat is showing. */
  isOpen: boolean;
  /**
   * Open the side chat with `clip` attached to its composer. The same side conversation continues
   * when it is already going: the clip is added to it rather than starting over.
   */
  openWith(clip: ExcerptClip): void;
  /** Open it with nothing attached. */
  open(): void;
  /** Hide it. The conversation is kept: opening it again shows it as it was. */
  close(): void;
  /** Throw the conversation away and start a new one the next time it opens. */
  restart(): void;
  /** @internal The side chat's own pieces use these. */
  readonly client: AgentClient | null;
  readonly pending: readonly ExcerptClip[];
  takePending(): ExcerptClip[];
};

const SideChatContext = /* @__PURE__ */ createContext<SideChatState | null>(null);

/** The side chat's state, inside a `SideChatProvider`. Throws outside one. */
export function useSideChat(): SideChatState {
  const side = useContext(SideChatContext);
  if (!side) throw new Error("useSideChat must be used inside <SideChatProvider>.");
  return side;
}

/** The side chat's state, or `null` when the host has none: "Ask in side chat" is then not offered. */
export function useOptionalSideChat(): SideChatState | null {
  return useContext(SideChatContext);
}

export type SideChatProviderProps = {
  children: ReactNode;
  /**
   * Make the client the side conversation runs on. Called the first time it opens and again after
   * `restart`. Default: a copy of the main client's configuration with a fresh, unsaved thread, which
   * needs an `AgentProvider` above.
   */
  createClient?: (first: ExcerptClip | null) => AgentClient;
  /** Called whenever it opens or closes, for a host that lays itself out around it. */
  onOpenChange?: (open: boolean) => void;
};

/** The main client's configuration, for a thread of its own: nothing carried over, nothing saved. */
export function sideChatConfigFrom(main: AgentClient): ConstructorParameters<typeof AgentClient>[0] {
  const { threadStore: _store, initialMessages: _messages, initialHeadId: _head, threadId: _id, ...rest } = main.getConfig();
  return rest;
}

export function SideChatProvider({ children, createClient, onOpenChange }: SideChatProviderProps) {
  const main = useOptionalAgentClient();
  const [isOpen, setOpen] = useState(false);
  const [client, setClient] = useState<AgentClient | null>(null);
  const [pending, setPending] = useState<ExcerptClip[]>([]);
  const changed = useRef(onOpenChange);
  changed.current = onOpenChange;
  const live = useRef({ client, pending, main, createClient });
  live.current = { client, pending, main, createClient };

  const ensureClient = useCallback((first: ExcerptClip | null): AgentClient | null => {
    const { client: existing, main: mainClient, createClient: make } = live.current;
    if (existing) return existing;
    const made = make ? make(first) : mainClient ? new AgentClient(sideChatConfigFrom(mainClient)) : null;
    if (!made) throw new Error("SideChatProvider needs a createClient, or an AgentProvider above it to copy.");
    live.current.client = made;
    setClient(made);
    return made;
  }, []);

  const shown = useRef(false);
  const show = useCallback((value: boolean) => {
    if (shown.current === value) return;
    shown.current = value;
    setOpen(value);
    changed.current?.(value);
  }, []);

  const openWith = useCallback(
    (clip: ExcerptClip) => {
      ensureClient(clip);
      setPending((prev) => (prev.some((c) => c.id === clip.id) ? prev : [...prev, clip]));
      show(true);
    },
    [ensureClient, show],
  );
  const open = useCallback(() => {
    ensureClient(null);
    show(true);
  }, [ensureClient, show]);
  const close = useCallback(() => show(false), [show]);
  const restart = useCallback(() => {
    live.current.client?.stop();
    live.current.client = null;
    setClient(null);
    setPending([]);
    if (live.current.createClient || live.current.main) ensureClient(null);
  }, [ensureClient]);
  const takePending = useCallback(() => {
    const taken = live.current.pending;
    setPending([]);
    return [...taken];
  }, []);

  // A conversation still running when the page lets go of it must not keep streaming into nothing.
  useEffect(
    () => () => {
      live.current.client?.stop();
    },
    [],
  );

  const value = useMemo<SideChatState>(
    () => ({ isOpen, openWith, open, close, restart, client, pending, takePending }),
    [isOpen, openWith, open, close, restart, client, pending, takePending],
  );
  return <SideChatContext.Provider value={value}>{children}</SideChatContext.Provider>;
}

export type SideChatProps = {
  className?: string;
  /** Draw the heading row (title, new, close). Default true. */
  header?: boolean;
  /** What the thread shows before the first message. Default: one line saying what this is. */
  empty?: ReactNode;
  /** Passed to the side conversation's thread and composer. */
  thread?: Omit<ThreadProps, "empty">;
  composer?: ComposerProps;
};

/** Moves the clips waiting on the provider onto this composer's bus, once they have somewhere to go. */
function PendingClips() {
  const side = useSideChat();
  const bus = useContextClips();
  const waiting = side.pending.length;
  useEffect(() => {
    if (!bus || !waiting) return;
    for (const clip of side.takePending()) bus.add(clip);
    // The composer is where the user goes next.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".sc-sidechat .sc-composer__input")?.focus({ preventScroll: true }));
  }, [bus, side, waiting]);
  return null;
}

/**
 * The side conversation. Draws nothing while the side chat is closed. It fills its container: give it the
 * height of the column, drawer or sheet it sits in.
 */
export function SideChat({ className, header = true, empty, thread, composer }: SideChatProps) {
  const side = useSideChat();
  const labels = useLabels();
  if (!side.isOpen || !side.client) return null;
  return (
    <section className={`sc-sidechat${className ? ` ${className}` : ""}`} aria-label={labels.sideChat}>
      {header ? (
        <header className="sc-sidechat__header">
          <h2 className="sc-sidechat__title">{labels.sideChat}</h2>
          <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm" onClick={side.restart}>
            {labels.sideChatNew}
          </button>
          <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm sc-panel__close" aria-label={labels.sideChatClose} onClick={side.close}>
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </header>
      ) : null}
      {/* A client and a composer bus of its own: nothing here lands in the main conversation. */}
      <AgentProvider client={side.client}>
        <ContextClipProvider>
          <PendingClips />
          <div className="sc-sidechat__body">
            <Thread {...thread} empty={empty === undefined ? <p className="sc-muted sc-sidechat__empty">{labels.sideChatEmpty}</p> : empty} />
          </div>
          <Composer placeholder={labels.sideChatPlaceholder} {...composer} />
        </ContextClipProvider>
      </AgentProvider>
    </section>
  );
}
