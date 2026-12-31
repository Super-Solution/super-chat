// Draws a chat into an element and keeps it up to date with its AgentClient.

import type { AgentClient } from "@supersolutions/super-chat-client";
import { BUILTIN_CARDS, CardRegistry, type CardRefHost } from "@supersolutions/super-chat-core";
import { enLabels, mergeLabels, type FormatOptions, type LabelsOverride, type MarkdownOptions } from "@supersolutions/super-chat-ui-core";
import type { CardMount } from "@supersolutions/super-protocol";
import { h, render, unmount } from "./dom.js";
import { threadView, type ThreadOptions } from "./thread.js";
import { composer, type ComposerOptions } from "./composer.js";
import { createQuoteStore, type Env } from "./env.js";

export type SuperChatOptions = ThreadOptions &
  ComposerOptions & {
    /** The agent this chat talks to. */
    client: AgentClient;
    /** Custom card kinds, by kind. A plugin's `mounts` fit here, and so does a component wrapped by a framework package. */
    renderers?: Record<string, CardMount>;
    /** Card kinds and their validators. Default: the built-in cards. Add yours here when the agent can produce them. */
    registry?: CardRegistry;
    /** Answers `[words](ref:card?…)` links for cards the built-in ones do not, for example a plugin's. */
    cardRefHost?: CardRefHost;
    /** UI strings, any subset, for example `zhTW`. */
    labels?: LabelsOverride;
    /** How Markdown is turned into HTML. */
    markdown?: MarkdownOptions;
    /** How numbers and dates are written. */
    format?: FormatOptions;
    /** Reopen the conversation saved last. Needs a `threadStore` on the client. */
    resume?: boolean;
  };

export type SuperChatHandle = {
  /** Change any option. What is not named stays as it is. */
  update(options: Partial<SuperChatOptions>): void;
  /** Stop following the client and empty the element. The client and its conversation stay. */
  destroy(): void;
};

/** A card's own link targets first, then the host's. */
function refHost(targets: Env["targets"], host: CardRefHost | undefined): CardRefHost {
  return {
    ref(ref, event) {
      if (ref === null) {
        for (const target of new Set(targets.values())) target(null, event);
        host?.ref(null, event);
        return { ok: true };
      }
      const target = targets.get(ref.target);
      if (target) return target(ref, event);
      return host?.ref(ref, event) ?? { ok: false, code: "ref_no_card", reason: `no card "${ref.target}" is on screen.` };
    },
  };
}

export function mountSuperChat(container: HTMLElement, options: SuperChatOptions): SuperChatHandle {
  let current = options;
  let stop: (() => void) | undefined;
  let frame: number | undefined;
  let gone = false;
  let resumed = false;

  const root = document.createElement("div");
  root.className = "sc-chat";
  container.appendChild(root);

  const targets: Env["targets"] = new Map();
  const quotes = createQuoteStore(() => schedule());
  let announcement = "";
  const announce = (text: string) => {
    if (text === announcement) return;
    announcement = text;
    schedule();
  };
  const registry = new CardRegistry(BUILTIN_CARDS);
  let env: Env;

  const makeEnv = (): Env => ({
    client: current.client,
    labels: mergeLabels(enLabels, current.labels ?? {}),
    registry: current.registry ?? registry,
    renderers: current.renderers ?? {},
    refHost: refHost(targets, current.cardRefHost),
    targets,
    markdown: current.markdown ?? {},
    format: current.format,
    quotes,
    announce,
  });

  const draw = () => {
    frame = undefined;
    if (gone) return;
    const state = env.client.store.get();
    render(root, [
      threadView({ key: "thread", env, state, options: current }),
      composer({ key: "composer", env, state, options: current }),
      h("div", { key: "refs", class: "sc-sr-only", role: "status", "aria-live": "polite" }, announcement),
    ]);
  };

  // A token at a time would be a draw at a time: while a turn runs, draw once per frame.
  const schedule = () => {
    if (gone || frame !== undefined) return;
    if (typeof requestAnimationFrame === "function" && !document.hidden) frame = requestAnimationFrame(draw);
    else frame = setTimeout(draw, 16) as unknown as number;
  };

  /** Open the conversation saved last, once, if nothing is on screen yet. */
  const resume = async (client: AgentClient) => {
    const store = client.getConfig().threadStore;
    if (!store) return;
    const [latest] = await store.list();
    if (gone || client !== current.client) return;
    const state = client.store.get();
    if (latest && !state.messages.length && latest.id !== state.id) await client.openThread(latest.id);
  };

  const follow = () => {
    stop?.();
    const client = current.client;
    stop = client.store.subscribe(schedule);
    // A background job outlives the page, so a reload picks it back up.
    void client.resumeBackgroundJobs();
    if (current.resume && !resumed) {
      resumed = true;
      void resume(client).catch((error) => console.error("[super-chat] The saved conversation could not be opened.", error));
    }
  };

  env = makeEnv();
  follow();
  draw();

  return {
    update(next) {
      const client = current.client;
      current = { ...current, ...next };
      env = makeEnv();
      if (current.client !== client) follow();
      draw();
    },
    destroy() {
      if (gone) return;
      gone = true;
      stop?.();
      unmount(root);
      root.remove();
    },
  };
}
