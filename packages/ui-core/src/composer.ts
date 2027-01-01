// What a composer decides without a framework: which files it takes, what it sends, what a key means.

import type { ContentPart } from "@supersolutions/super-harness-core";
import { formatBytes, type Labels } from "./labels.js";

/** Does `file` match an `accept` list (`image/*,.pdf,text/plain`)? */
export function matchesAccept(file: { name: string; type: string }, accept: string): boolean {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
    .some((t) =>
      t.startsWith(".") ? name.endsWith(t) : t.endsWith("/*") ? type.startsWith(t.slice(0, -1)) : type === t,
    );
}

/** Keep keyboard submission and the Send button on one content rule. */
export function hasComposerContent(value: string, attachmentCount: number, quoteCount: number): boolean {
  return Boolean(value.trim() || attachmentCount > 0 || quoteCount > 0);
}

export const DEFAULT_ACCEPT = "image/*,application/pdf,text/*";

/** A file waiting in the composer. Host-staged parts carry no byte count, so `size` is 0 for them. */
export type ComposerAttachment = { id: string; name: string; size: number; part: ContentPart };

/** Split picked, dropped or pasted files into the ones taken and the reasons the others were not. */
export function screenFiles<F extends { name: string; type: string; size: number }>(
  files: Iterable<F> | ArrayLike<F>,
  accept: string,
  maxFileBytes: number | undefined,
  labels: Pick<Labels, "fileNotAccepted" | "fileTooLarge">,
): { accepted: F[]; refusals: string[] } {
  const refusals: string[] = [];
  const accepted = Array.from(files).filter((f) => {
    if (!matchesAccept(f, accept)) {
      refusals.push(labels.fileNotAccepted(f.name));
      return false;
    }
    if (maxFileBytes != null && f.size > maxFileBytes) {
      refusals.push(labels.fileTooLarge(f.name, formatBytes(maxFileBytes)));
      return false;
    }
    return true;
  });
  return { accepted, refusals };
}

/**
 * Read a browser File into an inline base64 part. Files become base64 parts here rather than being
 * uploaded: the kit has no storage of its own, and `MediaSource` already carries inline data. A host
 * with a file API can swap these for `providerFile` sources before sending.
 */
export function readFileAsAttachment(f: File): Promise<ComposerAttachment> {
  return new Promise<ComposerAttachment>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(f.name));
    reader.onload = () => {
      const data = String(reader.result).split(",")[1] ?? "";
      const source = { kind: "base64" as const, data };
      resolve({
        id: `${f.name}:${f.size}:${f.lastModified}`,
        name: f.name,
        size: f.size,
        part: f.type.startsWith("image/")
          ? { type: "image", source, mediaType: f.type }
          : { type: "file", source, mediaType: f.type, filename: f.name },
      });
    };
    reader.readAsDataURL(f);
  });
}

/** Dedupe by identity so dropping the same file twice does not send it twice. */
export function mergeAttachments(prev: ComposerAttachment[], read: ComposerAttachment[]): ComposerAttachment[] {
  return [...prev, ...read.filter((r) => !prev.some((p) => p.id === r.id))];
}

/**
 * The parts a send carries. Host-staged parts are already on the client and get appended by
 * send(); inlining them here too would send every file twice.
 */
export function composeParts(text: string, local: ComposerAttachment[], hostStaged: boolean): ContentPart[] {
  return [...(hostStaged ? [] : local.map((a) => a.part)), ...(text ? [{ type: "text" as const, text }] : [])];
}

/** What a key press in the composer's input means. `null`: let the browser have it. */
export type ComposerKeyAction =
  | { type: "menu-move"; index: number }
  | { type: "menu-pick"; index: number }
  | { type: "menu-close" }
  | { type: "submit" }
  | { type: "stop" }
  | { type: "recall" }
  | null;

export function composerKeyAction(
  key: { key: string; shiftKey?: boolean; keyCode?: number; isComposing?: boolean },
  state: { menuOpen: boolean; menuLength: number; activeIndex: number; running: boolean; empty: boolean },
): ComposerKeyAction {
  const composing = Boolean(key.isComposing);
  // The suggestion menu owns the arrows, Enter/Tab and Esc while it is
  // open — otherwise Enter would send the half-typed `/legal` instead of
  // completing it.
  if (state.menuOpen && !composing) {
    const n = state.menuLength;
    if (key.key === "ArrowDown") return { type: "menu-move", index: (state.activeIndex + 1) % n };
    if (key.key === "ArrowUp") return { type: "menu-move", index: (state.activeIndex - 1 + n) % n };
    if (key.key === "Enter" || key.key === "Tab") return { type: "menu-pick", index: state.activeIndex };
    if (key.key === "Escape") return { type: "menu-close" };
  }
  // Enter sends, Shift+Enter breaks the line — the convention every
  // chat UI has trained users on. isComposing (plus the keyCode 229
  // fallback Safari uses once composition ends) guards against an
  // IME candidate-confirm Enter — e.g. Bopomofo/Japanese — sending.
  if (key.key === "Enter" && !key.shiftKey && !composing && key.keyCode !== 229) return { type: "submit" };
  // Esc stops the run. Guarded on composition too: Esc cancels an IME
  // candidate window, and that keystroke must not also kill the turn.
  if (key.key === "Escape" && state.running && !composing && key.keyCode !== 229) return { type: "stop" };
  // ArrowUp on an empty box recalls the last thing you sent, so a typo
  // does not have to be retyped. Only when empty — otherwise it is a
  // cursor key and stealing it would break editing.
  if (key.key === "ArrowUp" && state.empty && !composing) return { type: "recall" };
  return null;
}

// ---------------------------------------------------------------------------------------------
// The hook.
// ---------------------------------------------------------------------------------------------
