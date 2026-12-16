"use client";

// The composer, split in two: `useComposer` owns every rule (what can be sent, what a key does,
// which files are taken, what a send clears and in what order), and small primitives draw one
// piece each from a context. `<Composer />` is the primitives in the default arrangement.
//
// The split exists so a host with its own layout (an `<input>` in a header, a send button that is
// an icon) reuses the rules instead of re-deriving them. Every rule here was in the one component
// before, and each has a test in composer.test.tsx: a rule that is only written down in a component
// is a rule the next hand-written composer silently drops.

import {
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { estimateTokens, type ContentPart, type DocumentQuoteRef } from "@supersolutions/super-chat-core";
import { useAttachments, useSkills, useThread, useTools } from "@supersolutions/super-chat-react";
import { AttachIcon } from "./cards/icons.js";
import { useDocumentQuotes, type QuoteBus } from "./quotes.js";
import { ClipChips, useContextClips, type ClipBus } from "./clips.js";
import {
  applyPick,
  findTrigger,
  rankItems,
  SuggestMenu,
  useActiveIndex,
  useSuggestItems,
  type SuggestItem,
  type TriggerState,
} from "./Autocomplete.js";
import { formatBytes, useLabels, type Labels } from "./labels.js";
import { ComposerContext, useComposerContext } from "./composer-context.js";
import { ComposerRichInput } from "./rich-input.js";
import { TemporaryChatToggle } from "./temporary.js";

export { useComposerContext };

// ---------------------------------------------------------------------------------------------
// Rules that need no React. Exported for the tests; the package exposes them through the hook.
// ---------------------------------------------------------------------------------------------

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

/** The text field the composer drives: the kit's `<textarea>`, or a host's `<input>`. */
export type ComposerField = HTMLTextAreaElement | HTMLInputElement;

/**
 * A field that is not a text control (`Composer.RichInput`'s contenteditable) and so inserts a
 * picked suggestion itself, as a chip, over the trigger it found at its own caret.
 */
export type ComposerRichField = {
  pick(item: SuggestItem, trigger: TriggerState): void;
};

export type UseComposerOptions = {
  /** Refuse to send past this. Omit for no limit — the kit does not guess. */
  maxInputTokens?: number;
  /**
   * Turn a picked browser File into staged attachment part(s) — typically
   * upload via `provider.uploadFile` and then `client.attach(file(ref, …))`.
   *
   * Without it the composer inlines files as base64 itself, which is the
   * zero-config path. With it, staging belongs to the host and the chips are
   * read back from `useAttachments()` — the two never both hold a file.
   */
  onAttachFile?: (file: File) => void | Promise<void>;
  /**
   * The `accept` list of the file picker, and the rule a dropped or pasted file is held to.
   * Default: images, PDF and text. A file outside it is refused with a message, not dropped.
   */
  accept?: string;
  /** Refuse a file larger than this many bytes, with a message. Omit for no limit: the kit does not guess. */
  maxFileBytes?: number;
  /** Own the text yourself (controlled). Omit and the hook keeps it. */
  value?: string;
  /** Called with every change of the text, controlled or not. */
  onValueChange?: (value: string) => void;
  /** The quote bus to read and clear. Default: the `DocumentQuoteProvider` above, if any. `null`: none. */
  quoteBus?: QuoteBus | null;
  /** The clip bus to take from. Default: the `ContextClipProvider` above, if any. `null`: none. */
  clipBus?: ClipBus | null;
};

export type ComposerState = {
  value: string;
  setValue(value: string): void;
  /** Estimated tokens in `value`. */
  tokens: number;
  overLimit: boolean;
  maxInputTokens?: number;
  /** Text, an attachment, a quote or a clip: something to send. */
  hasContent: boolean;
  /** `hasContent`, not over the limit, and no run in flight: what `submit()` will act on. */
  canSend: boolean;
  /** Send what is in the composer, if `canSend`. Clears the text, files, refusals, quotes and clips. */
  submit(): void;
  running: boolean;
  /** A stop was requested; the run has not unwound yet. */
  stopping: boolean;
  stop(): void;
  /** One list, whichever path staged the files. */
  attachments: ComposerAttachment[];
  /** Files are staged by the host's `onAttachFile` (and read back from the client), not held here. */
  hostStaged: boolean;
  addFiles(files: FileList | File[]): Promise<void>;
  removeAttachment(index: number): void;
  /** Why the last files that were not attached were refused, in the active language. */
  rejected: string[];
  accept: string;
  quotes: DocumentQuoteRef[];
  removeQuote(index: number): void;
  clipBus: ClipBus | null;
  /** The open `/` or `@` trigger, if any. */
  trigger: TriggerState;
  /** What the open trigger offers; empty when none is open. */
  suggestions: SuggestItem[];
  activeIndex: number;
  setActiveIndex(index: number): void;
  pick(item: SuggestItem): void;
  closeSuggestions(): void;
  /**
   * Report the open `/` or `@` trigger from a field the composer cannot read a caret from
   * (`Composer.RichInput`). A `<textarea>` or `<input>` never needs it: `inputProps` reads their caret.
   */
  setTrigger?(trigger: TriggerState): void;
  /** Hand `pick` to a field that inserts the choice itself, or `null` to take it back. */
  attachField?(field: ComposerRichField | null): void;
  /** Spread on the text field (`<textarea>` or `<input>`). */
  inputProps: {
    ref: (el: ComposerField | null) => void;
    value: string;
    onChange(e: ChangeEvent<ComposerField>): void;
    onKeyDown(e: KeyboardEvent<ComposerField>): void;
    onSelect(e: SyntheticEvent<ComposerField>): void;
    onBlur(): void;
    onPaste(e: ClipboardEvent<ComposerField>): void;
  };
  /** Spread on the `<form>` (or any element files may be dropped on). */
  rootProps: {
    onSubmit(e: FormEvent<HTMLElement>): void;
    onDragOver(e: DragEvent<HTMLElement>): void;
    onDrop(e: DragEvent<HTMLElement>): void;
  };
  /** Spread on an `<input type="file">`. */
  fileInputProps: {
    type: "file";
    multiple: true;
    accept: string;
    disabled: boolean;
    onChange(e: ChangeEvent<HTMLInputElement>): void;
  };
};

/**
 * Everything a composer decides, for a host that draws its own. Needs an `AgentProvider` above it.
 * Reads the quote and clip buses from their providers when mounted.
 */
export function useComposer(options: UseComposerOptions = {}): ComposerState {
  const { maxInputTokens, onAttachFile, accept = DEFAULT_ACCEPT, maxFileBytes, onValueChange } = options;
  const labels = useLabels();
  const { send, stop, isRunning, stopping, messages } = useThread();
  const quoteContext = useDocumentQuotes();
  const quoteBus = options.quoteBus === undefined ? quoteContext : options.quoteBus;
  const quotes = quoteBus?.quotes ?? [];
  const clipContext = useContextClips();
  const clipBus = options.clipBus === undefined ? clipContext : options.clipBus;
  const clipCount = clipBus?.clips.length ?? 0;
  const { skills } = useSkills();
  const { all: allTools } = useTools();
  const staged = useAttachments();
  const [ownValue, setOwnValue] = useState("");
  const controlled = options.value !== undefined;
  const value = controlled ? options.value! : ownValue;
  const setValue = (next: string) => {
    if (!controlled) setOwnValue(next);
    onValueChange?.(next);
  };
  const inputRef = useRef<ComposerField | null>(null);
  // One function for the life of the hook, so React does not detach and reattach it every render.
  const [setInputEl] = useState(() => (el: ComposerField | null) => {
    inputRef.current = el;
  });
  // A rich field (Composer.RichInput) that picks for itself. Stable, like setInputEl.
  const fieldRef = useRef<ComposerRichField | null>(null);
  const [attachField] = useState(() => (field: ComposerRichField | null) => {
    fieldRef.current = field;
  });
  const tokens = useMemo(() => (value ? estimateTokens(value) : 0), [value]);
  const overLimit = maxInputTokens != null && tokens > maxInputTokens;
  const [local, setLocal] = useState<ComposerAttachment[]>([]);
  // Files that were not attached, and why. Said out loud (role="alert"): a file that vanishes with
  // no word reads as the button being broken.
  const [rejected, setRejected] = useState<string[]>([]);

  // One list to render and to gate "can send", whichever path staged the file.
  const hostStaged = Boolean(onAttachFile);
  const attachments: ComposerAttachment[] = hostStaged
    ? staged.attachments.map((p, i) => ({
        id: `staged:${i}`,
        name: (p as { filename?: string }).filename ?? p.type,
        size: 0,
        part: p,
      }))
    : local;

  // `/` skills, `@` tools. Both read the live registries, so a host that
  // registers something new gets it in the menu with no extra wiring.
  const [trigger, setTrigger] = useState<TriggerState>(null);
  const catalogue = useSuggestItems(skills, allTools);
  const suggestions = trigger ? rankItems(catalogue[trigger.trigger as "/" | "@"] ?? [], trigger.query) : [];
  const [activeIdx, setActiveIdx] = useActiveIndex(suggestions.length);

  const syncTrigger = (el: ComposerField) => setTrigger(findTrigger(el.value, el.selectionStart ?? 0, ["/", "@"]));

  const pick = (item: SuggestItem) => {
    // A rich field knows where its trigger is (a text node and offset, not an index into `value`).
    if (fieldRef.current) {
      fieldRef.current.pick(item, trigger);
      setTrigger(null);
      return;
    }
    const el = inputRef.current;
    if (!el || !trigger) return;
    const next = applyPick(el.value, trigger, el.selectionStart ?? el.value.length, item.id);
    setValue(next.text);
    setTrigger(null);
    // Restore the caret after React re-renders with the new value.
    requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = next.caret;
      el.focus();
    });
  };

  const addFiles = async (files: FileList | File[]) => {
    const { accepted, refusals } = screenFiles(files, accept, maxFileBytes, labels);
    setRejected(refusals);
    // With a host seam, staging is the host's job — it may need to upload and
    // hand back a providerFile reference, which base64 here cannot produce.
    if (onAttachFile) {
      for (const f of accepted) {
        try {
          await onAttachFile(f);
        } catch {
          refusals.push(labels.fileNotAccepted(f.name));
          setRejected([...refusals]);
        }
      }
      return;
    }
    const settled = await Promise.allSettled(accepted.map((f) => readFileAsAttachment(f)));
    // A file the browser could not read is reported like any other refusal.
    const read: ComposerAttachment[] = [];
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") read.push(r.value);
      else refusals.push(labels.fileNotAccepted(accepted[i]!.name));
    });
    if (refusals.length) setRejected([...refusals]);
    setLocal((prev) => mergeAttachments(prev, read));
  };

  const hasContent = hasComposerContent(value, attachments.length, quotes.length + clipCount);

  const submit = () => {
    const text = value.trim();
    // Attachments alone are a valid send — "summarize this file" is the text-less
    // case — and so is a quote alone: pointing at a paragraph and hitting send
    // is a complete request ("what about this?").
    if (!hasContent || isRunning || overLimit) return;
    const parts = composeParts(text, local, hostStaged);
    setValue("");
    setLocal([]);
    setRejected([]);
    // Cleared before the run, not after: a quote left in the composer would be
    // re-sent with the next message, which is the stale-context bug that keeping
    // quotes off app-state was meant to avoid in the first place.
    const sending = quotes;
    quoteBus?.clear();
    // Clips are taken the same way: what the user pointed at belongs to this message, and the
    // bus tells whoever owns them (an editor's annotations) that they went out with it.
    const clipped = clipBus ? clipBus.take() : [];
    void send(parts, sending.length || clipped.length ? { ...(sending.length ? { quotes: sending } : {}), ...(clipped.length ? { clips: clipped } : {}) } : undefined);
    // Auto-grow only expands the box; clearing the value must collapse it
    // back to the CSS base height instead of leaving a tall empty textarea.
    const el = inputRef.current;
    if (el) el.style.height = "";
  };

  const removeAttachment = (index: number) => {
    if (hostStaged) staged.remove(index);
    else {
      const id = attachments[index]?.id;
      setLocal((prev) => prev.filter((p) => p.id !== id));
    }
  };

  const onKeyDown = (e: KeyboardEvent<ComposerField>) => {
    const action = composerKeyAction(
      { key: e.key, shiftKey: e.shiftKey, keyCode: e.keyCode, isComposing: e.nativeEvent.isComposing },
      {
        menuOpen: Boolean(trigger) && suggestions.length > 0,
        menuLength: suggestions.length,
        activeIndex: activeIdx,
        running: isRunning,
        empty: !value,
      },
    );
    if (!action) return;
    if (action.type === "recall") {
      const lastUser = [...messages].reverse().find((m) => m.role === "user");
      const prior = lastUser?.parts.find((p) => p.type === "text") as { text?: string } | undefined;
      if (prior?.text) {
        e.preventDefault();
        setValue(prior.text);
      }
      return;
    }
    e.preventDefault();
    if (action.type === "menu-move") setActiveIdx(action.index);
    else if (action.type === "menu-pick") {
      const chosen = suggestions[action.index];
      if (chosen) pick(chosen);
    } else if (action.type === "menu-close") setTrigger(null);
    else if (action.type === "submit") submit();
    else if (action.type === "stop") stop();
  };

  return {
    value,
    setValue,
    tokens,
    overLimit,
    maxInputTokens,
    hasContent,
    canSend: hasContent && !overLimit && !isRunning,
    submit,
    running: isRunning,
    stopping,
    stop,
    attachments,
    hostStaged,
    addFiles,
    removeAttachment,
    rejected,
    accept,
    quotes,
    removeQuote: (index) => quoteBus?.remove(index),
    clipBus,
    trigger,
    suggestions,
    activeIndex: activeIdx,
    setActiveIndex: setActiveIdx,
    pick,
    closeSuggestions: () => setTrigger(null),
    setTrigger,
    attachField,
    inputProps: {
      ref: setInputEl,
      value,
      onChange: (e) => {
        setValue(e.target.value);
        syncTrigger(e.target);
        // Auto-grow: collapse first so a shrinking edit doesn't stick at its
        // previous (taller) scrollHeight, then clamp to the CSS max-height.
        // Only a textarea grows; a host's single-line <input> keeps its height.
        const el = e.target;
        if (el.tagName !== "TEXTAREA") return;
        el.style.height = "auto";
        el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
      },
      onKeyDown,
      onSelect: (e) => syncTrigger(e.currentTarget),
      onBlur: () => setTrigger(null),
      onPaste: (e) => {
        const files = [...e.clipboardData.files];
        if (!files.length) return;
        e.preventDefault();
        void addFiles(files);
      },
    },
    rootProps: {
      onSubmit: (e) => {
        e.preventDefault();
        submit();
      },
      onDragOver: (e) => e.preventDefault(),
      onDrop: (e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void addFiles(e.dataTransfer.files);
      },
    },
    fileInputProps: {
      type: "file",
      multiple: true,
      accept,
      disabled: isRunning,
      onChange: (e) => {
        // Copied before the input is cleared: the FileList is live, and clearing the value (so
        // the same file can be picked again) empties it.
        const files = e.target.files ? [...e.target.files] : [];
        e.target.value = "";
        if (files.length) void addFiles(files);
      },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Primitives. Each reads the composer from context and draws nothing when it has nothing to show.
// ---------------------------------------------------------------------------------------------

export type ComposerRootProps = UseComposerOptions & {
  children?: ReactNode;
  /** Added after `sc-composer`. */
  className?: string;
  /** A composer from your own `useComposer()` call, to share it with code outside the form. */
  composer?: ComposerState;
};

/** The `<form>`: submits, takes dropped files, and gives the primitives inside it their composer. */
export function ComposerRoot({ children, className, composer, ...options }: ComposerRootProps) {
  const own = useComposer(options);
  const state = composer ?? own;
  return (
    <ComposerContext.Provider value={state}>
      <form
        className={className ? `sc-composer ${className}` : "sc-composer"}
        onSubmit={state.rootProps.onSubmit}
        onDragOver={state.rootProps.onDragOver}
        onDrop={state.rootProps.onDrop}
      >
        {children}
      </form>
    </ComposerContext.Provider>
  );
}

/** The text field. Enter sends, Shift+Enter breaks the line, `/` and `@` open the menu. */
export function ComposerInput({ placeholder }: { placeholder?: string }) {
  const state = useComposerContext();
  const labels = useLabels();
  const p = state.inputProps;
  return (
    <textarea
      ref={p.ref}
      className="sc-composer__input"
      rows={1}
      value={state.value}
      placeholder={placeholder ?? labels.placeholder}
      aria-label={placeholder ?? labels.placeholder}
      onPaste={p.onPaste}
      onSelect={p.onSelect}
      onBlur={p.onBlur}
      onChange={p.onChange}
      onKeyDown={p.onKeyDown}
    />
  );
}

/** The `/` skill and `@` tool menu. Nothing while no trigger is open. */
export function ComposerSuggest() {
  const state = useComposerContext();
  if (!state.trigger || !state.suggestions.length) return null;
  return <SuggestMenu items={state.suggestions} active={state.activeIndex} onPick={state.pick} />;
}

/** The chips of the clips the next message carries. */
export function ComposerClips() {
  const state = useComposerContext();
  return <ClipChips bus={state.clipBus} />;
}

/** The document quotes the next message carries, each removable. */
export function ComposerQuotes() {
  const state = useComposerContext();
  const labels = useLabels();
  if (!state.quotes.length) return null;
  return (
    <ul className="sc-quotes" aria-label={labels.quotedFromDocument}>
      {state.quotes.map((q, i) => (
        <li key={`${q.docId}:${q.start}:${q.end}`} className="sc-quote">
          <span className="sc-quote__doc">{q.title}</span>
          <span className="sc-quote__text">{q.text.trim().replace(/\s+/g, " ")}</span>
          <button type="button" className="sc-quote__remove" aria-label={labels.removeQuote(q.title)} onClick={() => state.removeQuote(i)}>
            ✕
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Files that were not attached, and why (`role="alert"`). */
export function ComposerRejected() {
  const state = useComposerContext();
  if (!state.rejected.length) return null;
  return (
    <ul className="sc-composer__rejected" role="alert">
      {state.rejected.map((r) => (
        <li key={r}>{r}</li>
      ))}
    </ul>
  );
}

/** The files the next message carries, each removable. */
export function ComposerAttachments() {
  const state = useComposerContext();
  const labels = useLabels();
  if (!state.attachments.length) return null;
  return (
    <ul className="sc-attachments">
      {state.attachments.map((a, i) => (
        <li key={a.id} className="sc-attachment">
          <span className="sc-attachment__name">{a.name}</span>
          {/* Host-staged parts carry no byte count — omit rather than print "0 B". */}
          {a.size ? <span className="sc-attachment__size sc-muted">{formatBytes(a.size)}</span> : null}
          <button type="button" className="sc-attachment__remove" aria-label={labels.removeAttachment(a.name)} onClick={() => state.removeAttachment(i)}>
            ✕
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The file picker. Drag-and-drop is not discoverable on its own, and does not exist at all on
 * a touch device — so the picker is always offered too.
 */
export function ComposerAttachButton() {
  const state = useComposerContext();
  const labels = useLabels();
  const f = state.fileInputProps;
  return (
    <label className="sc-btn sc-btn--ghost sc-btn--sm" title={labels.attachFile} aria-disabled={state.running}>
      <AttachIcon />
      <span className="sc-sr-only">{labels.attachFile}</span>
      <input type={f.type} multiple={f.multiple} accept={f.accept} className="sc-composer__file" disabled={f.disabled} onChange={f.onChange} />
    </label>
  );
}

/**
 * The token estimate. Only once the input is long enough for the number to matter — a token
 * count next to three words is clutter, not information.
 */
export function ComposerTokenCount() {
  const state = useComposerContext();
  if (state.tokens <= 400) return null;
  return <span className={`sc-composer__tokens${state.overLimit ? " sc-tone--negative" : ""}`}>{state.tokens.toLocaleString()} tok</span>;
}

/** The send button. Nothing while a run is in flight (`ComposerStop` takes its place). */
export function ComposerSend({ children }: { children?: ReactNode }) {
  const state = useComposerContext();
  const labels = useLabels();
  if (state.running) return null;
  return (
    <button type="submit" className="sc-btn sc-btn--primary" disabled={!state.hasContent || state.overLimit}>
      {children ?? labels.send}
    </button>
  );
}

/** The stop button. Nothing while no run is in flight. */
export function ComposerStop({ children }: { children?: ReactNode }) {
  const state = useComposerContext();
  const labels = useLabels();
  if (!state.running) return null;
  return (
    // Disabled once requested: pressing Stop twice does nothing extra, and a
    // still-live button after a stop reads as the button being broken.
    <button type="button" className="sc-btn sc-btn--ghost" onClick={state.stop} disabled={state.stopping}>
      {children ?? (state.stopping ? labels.stopping : labels.stop)}
    </button>
  );
}

/** Model picker. Nothing without a list — the kit never invents one. */
export function ComposerModelPicker({ models, model, onModelChange }: { models?: string[]; model?: string; onModelChange?: (model: string) => void }) {
  const labels = useLabels();
  if (!models?.length) return null;
  return (
    <select className="sc-composer__model" value={model ?? models[0]} onChange={(e) => onModelChange?.(e.target.value)} aria-label={labels.model}>
      {models.map((m) => (
        <option key={m} value={m}>
          {m}
        </option>
      ))}
    </select>
  );
}

export type ComposerToolToggle = { id: string; label: string; on: boolean; onChange: (on: boolean) => void };

/** On/off chips for host-defined capabilities (web search, a preset, …). */
export function ComposerToggles({ toggles }: { toggles?: ComposerToolToggle[] }) {
  if (!toggles?.length) return null;
  return (
    <>
      {toggles.map((t) => (
        <button key={t.id} type="button" className={`sc-toggle${t.on ? " sc-toggle--on" : ""}`} aria-pressed={t.on} onClick={() => t.onChange(!t.on)}>
          {t.label}
        </button>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// The default arrangement.
// ---------------------------------------------------------------------------------------------

export type ComposerProps = {
  placeholder?: string;
  /** Refuse to send past this. Omit for no limit — the kit does not guess. */
  maxInputTokens?: number;
  /** Model picker. Omit to hide it — the kit never invents a model list. */
  models?: string[];
  model?: string;
  onModelChange?: (model: string) => void;
  /** On/off chips for host-defined capabilities (web search, a preset, …). */
  toolToggles?: ComposerToolToggle[];
  /**
   * Turn a picked browser File into staged attachment part(s) — typically
   * upload via `provider.uploadFile` and then `client.attach(file(ref, …))`.
   *
   * Without it the composer inlines files as base64 itself, which is the
   * zero-config path. With it, staging belongs to the host and the chips are
   * read back from `useAttachments()` — the two never both hold a file.
   */
  onAttachFile?: (file: File) => void | Promise<void>;
  /**
   * The `accept` list of the file picker, and the rule a dropped or pasted file is held to.
   * Default: images, PDF and text. A file outside it is refused with a message, not dropped.
   */
  accept?: string;
  /** Refuse a file larger than this many bytes, with a message. Omit for no limit: the kit does not guess. */
  maxFileBytes?: number;
  /** Show the temporary-chat switch (`TemporaryChatToggle`) in the bar. Default false. */
  temporaryChat?: boolean;
};

function DefaultComposer({ placeholder, maxInputTokens, models, model, onModelChange, toolToggles, onAttachFile, accept, maxFileBytes, temporaryChat }: ComposerProps) {
  // Accessories move the controls onto their own row. Without them the
  // composer stays a single line, which is the whole point of the default.
  const stacked = Boolean(models?.length || toolToggles?.length || temporaryChat);
  const controls = (
    <>
      <ComposerAttachButton />
      <ComposerTokenCount />
      <ComposerSend />
      <ComposerStop />
    </>
  );
  return (
    <ComposerRoot
      className={stacked ? "sc-composer--stacked" : undefined}
      maxInputTokens={maxInputTokens}
      onAttachFile={onAttachFile}
      accept={accept}
      maxFileBytes={maxFileBytes}
    >
      <ComposerSuggest />
      <ComposerClips />
      <ComposerQuotes />
      <ComposerRejected />
      <ComposerAttachments />
      <ComposerInput placeholder={placeholder} />
      {stacked ? (
        <div className="sc-composer__bar">
          <ComposerModelPicker models={models} model={model} onModelChange={onModelChange} />
          <ComposerToggles toggles={toolToggles} />
          {temporaryChat ? <TemporaryChatToggle /> : null}
          <span className="sc-composer__spacer" />
          {controls}
        </div>
      ) : (
        controls
      )}
    </ComposerRoot>
  );
}

/**
 * The composer: `ComposerRoot` and the primitives in the default arrangement. The primitives are
 * also reachable as `Composer.Root`, `Composer.Input`, … for a host that lays them out itself.
 */
export const Composer = /* @__PURE__ */ Object.assign(
  function Composer(props: ComposerProps) {
    // Called, not rendered: it uses no hooks, and the DOM stays one form deep.
    return DefaultComposer(props);
  },
  {
    Root: ComposerRoot,
    Input: ComposerInput,
    RichInput: ComposerRichInput,
    Suggest: ComposerSuggest,
    Clips: ComposerClips,
    Quotes: ComposerQuotes,
    Rejected: ComposerRejected,
    Attachments: ComposerAttachments,
    AttachButton: ComposerAttachButton,
    TokenCount: ComposerTokenCount,
    Send: ComposerSend,
    Stop: ComposerStop,
    ModelPicker: ComposerModelPicker,
    Toggles: ComposerToggles,
  },
);
