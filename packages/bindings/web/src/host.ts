// What every `mount…` shares: an element of its own, drawn once per frame while things change, and the `env` the cards
// in it read.

import type { AgentClient } from "@supersolutions/super-chat-client";
import { BUILTIN_CARDS, CardRegistry, type CardRefHost } from "@supersolutions/super-harness-core";
import { CardSourceStore, clientCardSourceRunner, enLabels, mergeLabels, type CardSourceCheck, type FormatOptions, type LabelsOverride, type MarkdownOptions } from "@supersolutions/super-chat-ui-core";
import type { CardSourceRunner } from "@supersolutions/super-harness-core";
import type { CardMount } from "@supersolutions/super-protocol";
import { render, unmount, type Child } from "./dom.js";
import { createClips, type Clips } from "./clips.js";
import { createQuoteStore, type Env, type SurfaceOptions } from "./env.js";
import type { ChatPanel } from "./panel.js";

export type MountHandle<O> = {
  /** Change any option. What is not named stays as it is. */
  update(options: Partial<O>): void;
  /** Stop following and empty the element. The client and its conversation stay. */
  destroy(): void;
};

/** How cards and words are drawn. Shared by every `mount…` that draws them. */
export type CardOptions = {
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
  /**
   * Refresh bound cards (those with a `source`). `true`: the client runs the card's read tool. An object: your own
   * runner. Omit and a bound card is drawn as the reply left it.
   */
  cardSources?: boolean | { run?: CardSourceRunner; check?: CardSourceCheck; store?: CardSourceStore };
  /** The side panel cards with `placement: "panel"` open in (`createChatPanel`). Omit and they are drawn inline. */
  panel?: ChatPanel;
  /** Your surface catalogue, your own surface components, and where surfaces are drawn. */
  surfaces?: SurfaceOptions;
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

export type EnvBase = {
  targets: Env["targets"];
  quotes: Env["quotes"];
  clips: Clips;
  sources: CardSourceStore;
  announce: Env["announce"];
  announcement(): string;
};

export function createEnvBase(redraw: () => void, clips: Clips = createClips()): EnvBase {
  let announcement = "";
  return {
    targets: new Map(),
    quotes: createQuoteStore(redraw),
    clips,
    sources: new CardSourceStore(),
    announce: (text) => {
      if (text === announcement) return;
      announcement = text;
      redraw();
    },
    announcement: () => announcement,
  };
}

const builtin = /* @__PURE__ */ new CardRegistry(BUILTIN_CARDS);

export function makeEnv(client: AgentClient, options: CardOptions, base: EnvBase): Env {
  const sources = options.cardSources;
  let runtime: Env["sources"];
  if (sources) {
    const own = sources === true ? undefined : sources;
    const store = own?.store ?? base.sources;
    if (own?.run) runtime = { run: own.run, store, ...(own.check ? { check: own.check } : {}) };
    else {
      const fromClient = clientCardSourceRunner(client);
      runtime = { run: fromClient.run, check: own?.check ?? fromClient.check, store };
    }
  }
  return {
    client,
    labels: mergeLabels(enLabels, options.labels ?? {}),
    registry: options.registry ?? builtin,
    renderers: options.renderers ?? {},
    refHost: refHost(base.targets, options.cardRefHost),
    targets: base.targets,
    markdown: options.markdown ?? {},
    format: options.format,
    quotes: base.quotes,
    clips: base.clips,
    announce: base.announce,
    ...(runtime ? { sources: runtime } : {}),
    ...(options.panel ? { panel: options.panel } : {}),
    ...(options.surfaces ? { surfaces: options.surfaces } : {}),
  };
}

type Setup<O> = {
  /** Class of the element this owns. */
  class: string;
  /** What to show now. */
  draw: (options: O) => Child;
  /** Start listening; `redraw` asks for a draw. Returns the stop. Run again when `changed` says so. */
  follow?: (options: O, redraw: () => void, root: HTMLElement) => (() => void) | void;
  changed?: (before: O, after: O) => boolean;
  /** Before each draw that follows new options. */
  options?: (options: O) => void;
};

/** `setup` gets the redraw first, so what it keeps (an env, a store) can ask for one. */
export function mount<O extends object>(container: HTMLElement, initial: O, setup: (redraw: () => void) => Setup<O>): MountHandle<O> {
  let current = initial;
  let frame: number | undefined;
  let gone = false;
  let stop: (() => void) | void;
  const root = document.createElement("div");

  // A token at a time would be a draw at a time: while a turn runs, draw once per frame.
  const redraw = () => {
    if (gone || frame !== undefined) return;
    if (typeof requestAnimationFrame === "function" && !document.hidden) frame = requestAnimationFrame(draw);
    else frame = setTimeout(draw, 16) as unknown as number;
  };
  const made = setup(redraw);
  const draw = () => {
    frame = undefined;
    if (!gone) render(root, made.draw(current));
  };

  root.className = made.class;
  container.appendChild(root);
  made.options?.(current);
  stop = made.follow?.(current, redraw, root);
  draw();

  return {
    update(next) {
      const before = current;
      current = { ...current, ...next };
      made.options?.(current);
      if (made.changed?.(before, current)) {
        stop?.();
        stop = made.follow?.(current, redraw, root);
      }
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

/**
 * A copy of a list and of the plain objects in it. A framework binding passes options through this so that reading
 * them is seen by the framework's tracking, and a change made in place (`items[0].status = "done"`) draws again.
 */
export function snapshot<T>(value: T): T {
  if (!Array.isArray(value)) return value;
  return value.map((item) => (item && typeof item === "object" && Object.getPrototypeOf(item) === Object.prototype ? { ...item } : item)) as T;
}
