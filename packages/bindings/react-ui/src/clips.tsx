"use client";

// The clip bus: whatever the user points at → the composer.
//
// "Add to chat" on a selection, and the comments pinned on a document in an editor, both end the
// same way: a chip above the composer that rides with the next message. The bus is the one
// place they meet, so the composer knows nothing of where a clip came from — the same split as
// the quote bus (quotes.tsx), and for the same reason: a host that has to wire each source into
// its own state and hand the result back to the composer has been given the friction this
// feature exists to remove.
//
// Two kinds of owner share it:
//   - clips the bus itself holds, added with `add` (a selection) and dropped when sent;
//   - clips another component owns and merely shows here, handed over with `provide` (the
//     annotations an editor keeps). Those stay the owner's: removing the chip asks the owner,
//     and a send tells it the clips went out, so it can mark them sent rather than keep them.
//
// The provider is optional. A composer without one offers no clips, and a host that renders no
// selection actions and no editor loses nothing.

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { clipPreview, type ContextClip } from "@supersolutions/super-harness-core";
import { useLabels } from "./labels.js";

/** Clips another component owns and shows in the composer. */
export type ClipSource = {
  clips: readonly ContextClip[];
  /** The user took a chip off the composer. The owner keeps the thing the chip stood for. */
  remove?(id: string): void;
  /** A message went out with these clips. */
  sent?(clips: readonly ContextClip[]): void;
};

export type ClipBus = {
  /** Everything the next message carries: provided clips first, then the ones added here. */
  clips: ContextClip[];
  /** Add a clip. The same id twice is one chip: adding it again replaces it. */
  add(clip: ContextClip): void;
  remove(id: string): void;
  /**
   * Hand over the clips a component owns, under a key of its own. `null` withdraws them. Call it
   * from an effect that depends on the clips themselves, not on a new object each render.
   */
  provide(key: string, source: ClipSource | null): void;
  /** The clips of the message being sent. Empties the bus and tells each owner they went out. */
  take(): ContextClip[];
};

const ClipContext = /* @__PURE__ */ createContext<ClipBus | null>(null);

export function ContextClipProvider({ children }: { children: ReactNode }) {
  const [own, setOwn] = useState<ContextClip[]>([]);
  const [provided, setProvided] = useState<ReadonlyMap<string, ClipSource>>(() => new Map());
  // `take` runs inside an event handler and must see what is on screen now, not the render it
  // was created in, or a chip added a moment ago would be left behind.
  const live = useRef({ own, provided });
  live.current = { own, provided };

  const add = useCallback((clip: ContextClip) => {
    setOwn((prev) => (prev.some((c) => c.id === clip.id) ? prev.map((c) => (c.id === clip.id ? clip : c)) : [...prev, clip]));
  }, []);

  const remove = useCallback((id: string) => {
    setOwn((prev) => prev.filter((c) => c.id !== id));
    for (const source of live.current.provided.values()) {
      if (source.clips.some((c) => c.id === id)) source.remove?.(id);
    }
  }, []);

  const provide = useCallback((key: string, source: ClipSource | null) => {
    setProvided((prev) => {
      if (!source && !prev.has(key)) return prev;
      const next = new Map(prev);
      if (source) next.set(key, source);
      else next.delete(key);
      return next;
    });
  }, []);

  const take = useCallback((): ContextClip[] => {
    const { own: mine, provided: theirs } = live.current;
    const out: ContextClip[] = [];
    for (const source of theirs.values()) out.push(...source.clips);
    out.push(...mine);
    setOwn([]);
    for (const source of theirs.values()) if (source.clips.length) source.sent?.(source.clips);
    return out;
  }, []);

  const value = useMemo<ClipBus>(() => {
    const clips: ContextClip[] = [];
    for (const source of provided.values()) clips.push(...source.clips);
    clips.push(...own);
    return { clips, add, remove, provide, take };
  }, [own, provided, add, remove, provide, take]);

  return <ClipContext.Provider value={value}>{children}</ClipContext.Provider>;
}

/** Null when no provider is mounted: callers branch on it rather than getting a bus that does nothing. */
export function useContextClips(): ClipBus | null {
  return useContext(ClipContext);
}

function ClipIcon({ clip }: { clip: ContextClip }) {
  return clip.kind === "annotations" ? (
    <svg className="sc-clip__icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden>
      <path d="M2.5 3.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H7.2L4.4 13.3v-2.6h-.9a1 1 0 0 1-1-1V3.5Z" />
    </svg>
  ) : (
    <svg className="sc-clip__icon" viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden>
      <path d="M3 4.2C3 3.5 3.5 3 4.2 3h2.3c.7 0 1.2.5 1.2 1.2v2.3c0 .7-.5 1.2-1.2 1.2H5c0 1 .6 1.7 1.6 2l-.4.9C4.3 10.2 3 8.9 3 6.9V4.2Zm5.3 0c0-.7.5-1.2 1.2-1.2h2.3c.7 0 1.2.5 1.2 1.2v2.3c0 .7-.5 1.2-1.2 1.2h-1.5c0 1 .6 1.7 1.6 2l-.4.9c-1.9-.4-3.2-1.7-3.2-3.7V4.2Z" />
    </svg>
  );
}

/** The words on a clip's chip, and the name its remove button gives the clip. */
export function clipLabel(clip: ContextClip, labels: ReturnType<typeof useLabels>): { text: string; name: string } {
  if (clip.kind === "annotations") {
    const count = labels.annotationCount(clip.marks.length);
    return { text: count, name: `${count} · ${clip.title}` };
  }
  const preview = clipPreview(clip, 64);
  return { text: preview || labels.excerpt, name: preview || labels.excerpt };
}

/**
 * The chips of the clips on the bus, above the composer. Draws nothing without a provider or
 * without clips. A host with its own composer renders this where its chips go.
 */
export function ClipChips({ bus: given }: { bus?: ClipBus | null }) {
  const context = useContextClips();
  const bus = given === undefined ? context : given;
  const labels = useLabels();
  if (!bus || bus.clips.length === 0) return null;
  return (
    <ul className="sc-clips" aria-label={labels.clipsAdded}>
      {bus.clips.map((clip) => {
        const { text, name } = clipLabel(clip, labels);
        return (
          <li key={clip.id} className={`sc-clip sc-clip--${clip.kind}`}>
            <ClipIcon clip={clip} />
            <span className="sc-clip__text" title={clip.kind === "excerpt" ? clip.text : clip.title}>
              {text}
            </span>
            <button type="button" className="sc-clip__remove" aria-label={labels.removeClip(name)} onClick={() => bus.remove(clip.id)}>
              ✕
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The chips of a message that was sent: the same look, nothing to remove. */
export function SentClips({ clips }: { clips: readonly ContextClip[] }) {
  const labels = useLabels();
  if (clips.length === 0) return null;
  return (
    <ul className="sc-clips sc-clips--sent" aria-label={labels.clipsAdded}>
      {clips.map((clip) => (
        <li key={clip.id} className={`sc-clip sc-clip--${clip.kind}`}>
          <ClipIcon clip={clip} />
          <span className="sc-clip__text" title={clip.kind === "excerpt" ? clip.text : clip.title}>
            {clipLabel(clip, labels).text}
          </span>
        </li>
      ))}
    </ul>
  );
}
