// What the person pointed at, on its way to the composer: "Add to chat" on a selection, or clips another component
// owns and shows here (an editor's annotations). The same rules as the React binding's clip bus.

import { clipPreview, type ContextClip } from "@supersolutions/super-harness-core";
import type { Labels } from "@supersolutions/super-chat-ui-core";
import { h, type VNode } from "./dom.js";
import { createStore } from "./store.js";

/** Clips another component owns and shows in the composer. */
export type ClipSource = {
  clips: readonly ContextClip[];
  /** The person took a chip off the composer. The owner keeps the thing the chip stood for. */
  remove?(id: string): void;
  /** A message went out with these clips. */
  sent?(clips: readonly ContextClip[]): void;
};

export type Clips = {
  /** Everything the next message carries: provided clips first, then the ones added here. */
  get(): readonly ContextClip[];
  /** Add a clip. The same id twice is one chip. */
  add(clip: ContextClip): void;
  remove(id: string): void;
  /** Hand over the clips a component owns, under a key of its own. `null` withdraws them. */
  provide(key: string, source: ClipSource | null): void;
  /** The clips of the message being sent. Empties the list and tells each owner they went out. */
  take(): ContextClip[];
  subscribe(listener: () => void): () => void;
};

export function createClips(): Clips {
  const store = createStore<{ own: ContextClip[]; provided: ReadonlyMap<string, ClipSource> }>({ own: [], provided: new Map() });
  const all = () => {
    const { own, provided } = store.get();
    return [...[...provided.values()].flatMap((source) => source.clips), ...own];
  };
  return {
    get: all,
    add: (clip) => {
      const { own } = store.get();
      store.set({ own: own.some((c) => c.id === clip.id) ? own.map((c) => (c.id === clip.id ? clip : c)) : [...own, clip] });
    },
    remove: (id) => {
      store.set({ own: store.get().own.filter((c) => c.id !== id) });
      for (const source of store.get().provided.values()) if (source.clips.some((c) => c.id === id)) source.remove?.(id);
    },
    provide: (key, source) => {
      const provided = new Map(store.get().provided);
      if (source) provided.set(key, source);
      else if (!provided.delete(key)) return;
      store.set({ provided });
    },
    take: () => {
      const out = all();
      const { provided } = store.get();
      store.set({ own: [] });
      for (const source of provided.values()) if (source.clips.length) source.sent?.(source.clips);
      return out;
    },
    subscribe: store.subscribe,
  };
}

const clipIcon = (clip: ContextClip): VNode =>
  clip.kind === "annotations"
    ? h(
        "svg",
        { class: "sc-clip__icon", viewBox: "0 0 16 16", width: 14, height: 14, fill: "none", stroke: "currentColor", "stroke-width": "1.4", "stroke-linejoin": "round", "aria-hidden": true },
        h("path", { d: "M2.5 3.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H7.2L4.4 13.3v-2.6h-.9a1 1 0 0 1-1-1V3.5Z" }),
      )
    : h(
        "svg",
        { class: "sc-clip__icon", viewBox: "0 0 16 16", width: 14, height: 14, fill: "currentColor", "aria-hidden": true },
        h("path", { d: "M3 4.2C3 3.5 3.5 3 4.2 3h2.3c.7 0 1.2.5 1.2 1.2v2.3c0 .7-.5 1.2-1.2 1.2H5c0 1 .6 1.7 1.6 2l-.4.9C4.3 10.2 3 8.9 3 6.9V4.2Zm5.3 0c0-.7.5-1.2 1.2-1.2h2.3c.7 0 1.2.5 1.2 1.2v2.3c0 .7-.5 1.2-1.2 1.2h-1.5c0 1 .6 1.7 1.6 2l-.4.9c-1.9-.4-3.2-1.7-3.2-3.7V4.2Z" }),
      );

function words(clip: ContextClip, labels: Labels): { text: string; name: string } {
  if (clip.kind === "annotations") {
    const count = labels.annotationCount(clip.marks.length);
    return { text: count, name: `${count} · ${clip.title}` };
  }
  const preview = clipPreview(clip, 64);
  return { text: preview || labels.excerpt, name: preview || labels.excerpt };
}

/** Chips above the composer (`remove` given) or on a sent message (not given). */
export function clipChips(clips: readonly ContextClip[], labels: Labels, remove?: (id: string) => void): VNode | null {
  if (!clips.length) return null;
  return h(
    "ul",
    { key: "clips", class: remove ? "sc-clips" : "sc-clips sc-clips--sent", "aria-label": labels.clipsAdded },
    clips.map((clip) => {
      const { text, name } = words(clip, labels);
      return h(
        "li",
        { key: clip.id, class: `sc-clip sc-clip--${clip.kind}` },
        clipIcon(clip),
        h("span", { class: "sc-clip__text", title: clip.kind === "excerpt" ? clip.text : clip.title }, text),
        remove ? h("button", { type: "button", class: "sc-clip__remove", "aria-label": labels.removeClip(name), onClick: () => remove(clip.id) }, "✕") : null,
      );
    }),
  );
}
