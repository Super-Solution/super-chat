"use client";

// Composer.RichInput: the composer's text field as a contenteditable, so a picked `/skill` or
// `@tool` sits in the text as a chip that deletes as one unit. It is the editor `AgentInput` always
// had, moved here so every composer can use it; `AgentInput` is now this primitive plus its layout.
//
// It is a field, not a second composer: the text it holds goes to the composer's `value`, the keys go
// to the composer's rules (`inputProps.onKeyDown`, so IME, menu, send, stop and recall behave exactly
// as in `Composer.Input`), files pasted or dropped go to `addFiles`. What it adds is only what a
// contenteditable needs and a textarea does not:
//
// - The caret is a DOM position, not an index, so it finds the trigger itself and reports it
//   (`setTrigger`), and inserts the picked item itself (`attachField`).
// - The DOM is the source of the text. `value` mirrors it as plain text (chips as their `text`, line
//   breaks as "\n"), and a `value` the field did not write (cleared by a send, recalled with ArrowUp)
//   is written back into the DOM.
// - Paste and drop are plain text only: HTML from a page must not arrive as markup (or as a spoofed
//   chip), and Ctrl+B / I / U are swallowed for the same reason.
// - While an IME is composing (Bopomofo, Cangjie, pinyin, kana) it neither rewrites the DOM, opens
//   the menu, nor passes a key on: the Enter that confirms a candidate is the IME's.

import { useEffect, useImperativeHandle, useRef, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent, type Ref } from "react";
import { findTrigger, type SuggestItem, type TriggerState } from "./Autocomplete.js";
import { useComposerContext } from "./composer-context.js";
import type { ComposerField, ComposerState } from "./composer.js";
import { useLabels } from "./labels.js";

// ---------------------------------------------------------------------------------------------
// Rules that need no DOM. Exported for the tests; not part of the package's public surface.
// ---------------------------------------------------------------------------------------------

/** A chip in the editor. `label` is what it shows after the trigger; `text` is what `value` holds for it. */
export type RichChip = { id: string; trigger: string; label: string; text: string };

/** The least of a DOM node the serializer reads, so it can be tested on plain objects. */
export type RichNodeLike = {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<RichNodeLike>;
  getAttribute?(name: string): string | null;
};

const CHIP_ID = "data-chip";
const CHIP_TRIGGER = "data-chip-trigger";
const CHIP_LABEL = "data-chip-label";
const CHIP_TEXT = "data-chip-text";

/**
 * The editor's content as plain text. A chip is its `text`; a `<br>` or a block (what a browser
 * inserts for Shift+Enter) is a line break. A `<br>` that ends its container is the placeholder a
 * browser keeps so an empty line has height, not a line of its own, so it adds nothing.
 */
export function richTextOf(root: RichNodeLike): string {
  let out = "";
  const walk = (node: RichNodeLike) => {
    const kids = Array.from(node.childNodes);
    kids.forEach((child, i) => {
      if (child.nodeType === 3) {
        out += child.nodeValue ?? "";
        return;
      }
      if (child.nodeType !== 1) return;
      const chipText = child.getAttribute?.(CHIP_TEXT);
      if (chipText != null) {
        out += chipText;
        return;
      }
      const name = child.nodeName.toUpperCase();
      if (name === "BR") {
        if (i < kids.length - 1) out += "\n";
        return;
      }
      if ((name === "DIV" || name === "P") && out && !out.endsWith("\n")) out += "\n";
      walk(child);
    });
  };
  walk(root);
  return out;
}

/** The chips in the editor, in document order. */
export function chipsOf(root: RichNodeLike): RichChip[] {
  const out: RichChip[] = [];
  const walk = (node: RichNodeLike) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== 1) continue;
      const id = child.getAttribute?.(CHIP_ID);
      if (id != null) {
        out.push({
          id,
          trigger: child.getAttribute?.(CHIP_TRIGGER) ?? "",
          label: child.getAttribute?.(CHIP_LABEL) ?? "",
          text: child.getAttribute?.(CHIP_TEXT) ?? "",
        });
        continue;
      }
      walk(child);
    }
  };
  walk(root);
  return out;
}

/** What a paste (or a drop) puts in the editor: the files, or the plain text, or nothing to do. */
export type RichPastePlan = { kind: "files"; files: File[] } | { kind: "text"; text: string } | null;

export function richPastePlan(data: { files?: ArrayLike<File> | null; getData(type: string): string } | null | undefined): RichPastePlan {
  if (!data) return null;
  const files = data.files ? Array.from(data.files) : [];
  if (files.length) return { kind: "files", files };
  // Only ever the plain text: a page's HTML would arrive as markup, styling and all.
  const text = data.getData("text/plain").replace(/\r\n?/g, "\n");
  return text ? { kind: "text", text } : null;
}

/**
 * Does this key belong to an input method that is composing? `isComposing` while the candidate
 * window is open, Safari's `keyCode` 229 on the keydown that ends it, and the field's own
 * compositionstart/compositionend flag for a browser that reports neither.
 */
export function isImeKey(key: { isComposing?: boolean; keyCode?: number }, composing: boolean): boolean {
  return composing || Boolean(key.isComposing) || key.keyCode === 229;
}

/** The default chip for a picked item: shows the item's label, sends `/id` (as `Composer.Input` would). */
export const defaultRichChip = (item: SuggestItem, trigger: string): { label: string; text: string } => ({
  label: item.label,
  text: `${trigger}${item.id}`,
});

// ---------------------------------------------------------------------------------------------
// The DOM side.
// ---------------------------------------------------------------------------------------------

const SVG = "http://www.w3.org/2000/svg";

/** contenteditable=false so the chip deletes as one unit, not glyph by glyph. Built with DOM calls, so nothing is parsed as HTML. */
function buildChip(doc: Document, chip: RichChip, removeLabel: string): HTMLElement {
  const el = doc.createElement("span");
  el.className = "sc-ai__pill";
  el.setAttribute("contenteditable", "false");
  el.setAttribute(CHIP_ID, chip.id);
  el.setAttribute(CHIP_TRIGGER, chip.trigger);
  el.setAttribute(CHIP_LABEL, chip.label);
  el.setAttribute(CHIP_TEXT, chip.text);
  const label = doc.createElement("span");
  label.className = "sc-ai__pill-label";
  label.textContent = chip.trigger + chip.label;
  const x = doc.createElement("button");
  x.type = "button";
  x.className = "sc-ai__pill-x";
  x.setAttribute("data-remove", "1");
  x.setAttribute("aria-label", removeLabel);
  const svg = doc.createElementNS(SVG, "svg");
  for (const [k, v] of Object.entries({
    width: "11",
    height: "11",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(k, v);
  const path = doc.createElementNS(SVG, "path");
  path.setAttribute("d", "M18 6 6 18M6 6l12 12");
  svg.appendChild(path);
  x.appendChild(svg);
  el.append(label, x);
  return el;
}

/** Mark chips with nothing but whitespace before them, so CSS can drop their left margin (:first-child cannot see text nodes). */
function markChipStarts(editor: HTMLElement) {
  editor.querySelectorAll<HTMLElement>(`[${CHIP_ID}]`).forEach((chip) => {
    let atStart = true;
    for (let n = chip.previousSibling; n; n = n.previousSibling) {
      if (n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() === "") continue;
      atStart = false;
      break;
    }
    chip.toggleAttribute("data-start", atStart);
  });
}

/** What a host (or `AgentInput`) can do to the editor from outside it. */
export type RichInputHandle = {
  /** Put a chip at the caret, else where the caret last was, else at the end. */
  insertChip(chip: RichChip): void;
  /** Replace everything with `text` and put the caret at the end. */
  setText(text: string): void;
  /** The chips in the editor, in order. */
  chips(): RichChip[];
  focus(): void;
};

export type ComposerRichInputProps = {
  placeholder?: string;
  /** Replaces the default `sc-composer__input sc-composer__rich`. */
  className?: string;
  /** The characters that open the menu. Default `/` and `@`, as `Composer.Input`; `[]` for none. */
  triggers?: string[];
  /** The chip a picked item becomes. Default: shows the item's label, puts `/id` (or `@id`) in the text. */
  chip?: (item: SuggestItem, trigger: string) => { label: string; text: string };
  /** Not editable, and announced as such. */
  disabled?: boolean;
  /** Insert chips, set the text or focus from outside. */
  handleRef?: Ref<RichInputHandle>;
};

const DEFAULT_TRIGGERS = ["/", "@"];

/** The props `ComposerRichInput` puts on its editor, from a composer. Split out so a test can call the handlers. */
export function useRichInput(
  state: ComposerState,
  { placeholder, className, triggers = DEFAULT_TRIGGERS, chip = defaultRichChip, disabled = false, handleRef }: ComposerRichInputProps,
) {
  const labels = useLabels();
  const label = placeholder ?? labels.placeholder;
  const ref = useRef<HTMLDivElement>(null);
  // The text the DOM holds, as last read from it or written to it. A `value` that differs came from
  // outside (a send cleared it, ArrowUp recalled a message) and is written into the DOM.
  const written = useRef("");
  const composing = useRef(false);
  const savedRange = useRef<Range | null>(null);
  // Where the open trigger is: a text node and the span in it to replace on a pick.
  const token = useRef<{ node: Text; start: number; end: number } | null>(null);

  const read = () => {
    const el = ref.current;
    if (!el) return;
    markChipStarts(el);
    const text = richTextOf(el);
    written.current = text;
    if (text !== state.value) state.setValue(text);
  };

  const closeTrigger = () => {
    token.current = null;
    if (state.trigger) state.setTrigger?.(null);
  };

  /** Open the menu when the caret sits right after a trigger at a word boundary. */
  const detect = () => {
    if (!state.setTrigger) return;
    const el = ref.current;
    const sel = typeof window === "undefined" ? null : window.getSelection();
    if (!triggers.length || !el || !sel || !sel.rangeCount || !sel.isCollapsed) return closeTrigger();
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE || !el.contains(node)) return closeTrigger();
    const found = findTrigger(node.textContent ?? "", range.startOffset, triggers);
    if (!found) return closeTrigger();
    token.current = { node: node as Text, start: found.start, end: range.startOffset };
    const cur = state.trigger;
    if (!cur || cur.trigger !== found.trigger || cur.query !== found.query || cur.start !== found.start) state.setTrigger(found);
  };

  const saveSelection = () => {
    const el = ref.current;
    const sel = typeof window === "undefined" ? null : window.getSelection();
    if (sel && sel.rangeCount && el && el.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0).cloneRange();
  };

  const placeCaret = (range: Range) => {
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    savedRange.current = range.cloneRange();
  };

  const focusEnd = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    placeCaret(range);
  };

  /** The live caret if it is in the editor, else where it last was, else the end. */
  const caretRange = (): Range | null => {
    const el = ref.current;
    if (!el) return null;
    const sel = window.getSelection();
    if (sel && sel.rangeCount && el.contains(sel.anchorNode)) return sel.getRangeAt(0).cloneRange();
    if (savedRange.current && el.contains(savedRange.current.startContainer)) return savedRange.current.cloneRange();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    return range;
  };

  const insertChipAt = (range: Range, c: RichChip) => {
    const el = ref.current;
    if (!el) return;
    range.deleteContents();
    const node = buildChip(el.ownerDocument, c, labels.removeAttachment(c.label));
    range.insertNode(node);
    const space = el.ownerDocument.createTextNode(" ");
    node.after(space);
    const after = el.ownerDocument.createRange();
    after.setStartAfter(space);
    after.collapse(true);
    el.focus();
    placeCaret(after);
    read();
  };

  const insertText = (text: string) => {
    const el = ref.current;
    if (!el) return;
    const range = caretRange();
    if (!range) return;
    range.deleteContents();
    const node = el.ownerDocument.createTextNode(text);
    range.insertNode(node);
    const after = el.ownerDocument.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    placeCaret(after);
    read();
    detect();
  };

  const pickRef = useRef<(item: SuggestItem, trigger: TriggerState) => void>(() => {});
  pickRef.current = (item, trigger) => {
    const el = ref.current;
    const t = token.current;
    token.current = null;
    if (!el || !t || !t.node.isConnected || !el.contains(t.node) || t.end > (t.node.textContent?.length ?? 0)) return;
    const range = el.ownerDocument.createRange();
    range.setStart(t.node, t.start);
    range.setEnd(t.node, t.end);
    const trig = trigger?.trigger ?? t.node.textContent?.[t.start] ?? "";
    insertChipAt(range, { id: item.id, trigger: trig, ...chip(item, trig) });
  };

  // The composer's `pick` (Enter, Tab or a click in the menu) comes back here.
  const attach = state.attachField;
  useEffect(() => {
    if (!attach) return;
    attach({ pick: (item, trigger) => pickRef.current(item, trigger) });
    return () => attach(null);
  }, [attach]);

  // A `value` this field did not write: put it in the DOM. Never under an IME, which owns the DOM then.
  useEffect(() => {
    const el = ref.current;
    if (!el || composing.current || state.value === written.current) return;
    el.textContent = state.value;
    written.current = state.value;
    token.current = null;
  }, [state.value]);

  useImperativeHandle(
    handleRef,
    () => ({
      insertChip: (c) => {
        const range = caretRange();
        if (range) insertChipAt(range, c);
      },
      setText: (text) => {
        const el = ref.current;
        if (!el) return;
        el.textContent = text;
        read();
        focusEnd();
      },
      chips: () => (ref.current ? chipsOf(ref.current) : []),
      focus: focusEnd,
    }),
  );

  return {
    ref,
    className: className ?? "sc-composer__input sc-composer__rich",
    contentEditable: !disabled,
    suppressContentEditableWarning: true,
    role: "textbox",
    "aria-multiline": true,
    "aria-label": label,
    "aria-disabled": disabled || undefined,
    "aria-autocomplete": triggers.length ? ("list" as const) : undefined,
    "data-placeholder": label,
    "data-empty": state.value.length === 0 ? "" : undefined,
    onInput: () => {
      read();
      if (!composing.current) detect();
    },
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: () => {
      composing.current = false;
      read();
      detect();
    },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      // The candidate window owns every key while it is open, Enter and Esc included.
      if (isImeKey({ isComposing: e.nativeEvent?.isComposing, keyCode: e.keyCode }, composing.current)) return;
      // A contenteditable would apply bold, italic and underline; the composer sends plain text.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[biu]$/i.test(e.key)) {
        e.preventDefault();
        return;
      }
      state.inputProps.onKeyDown(e as unknown as KeyboardEvent<ComposerField>);
    },
    onKeyUp: () => {
      saveSelection();
      if (!composing.current) detect();
    },
    onMouseUp: saveSelection,
    onBlur: () => {
      saveSelection();
      closeTrigger();
    },
    onPaste: (e: ClipboardEvent<HTMLDivElement>) => {
      const plan = richPastePlan(e.clipboardData);
      if (!plan) return;
      e.preventDefault();
      if (plan.kind === "files") void state.addFiles(plan.files);
      else insertText(plan.text);
    },
    onDragOver: (e: DragEvent<HTMLDivElement>) => e.preventDefault(),
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      const plan = richPastePlan(e.dataTransfer);
      if (!plan) return;
      // Handled here, not again by a form around it.
      e.preventDefault();
      e.stopPropagation();
      if (plan.kind === "files") {
        void state.addFiles(plan.files);
        return;
      }
      const doc = ref.current?.ownerDocument as (Document & { caretRangeFromPoint?(x: number, y: number): Range | null }) | undefined;
      const at = doc?.caretRangeFromPoint?.(e.clientX, e.clientY);
      if (at && ref.current?.contains(at.startContainer)) placeCaret(at);
      insertText(plan.text);
    },
    // The × on a chip removes the chip, not the character next to it.
    onClick: (e: MouseEvent<HTMLDivElement>) => {
      const btn = (e.target as HTMLElement).closest?.("[data-remove]");
      if (!btn) return;
      e.preventDefault();
      btn.closest(`[${CHIP_ID}]`)?.remove();
      read();
    },
  };
}

/**
 * The composer's text field as a contenteditable: a picked `/skill` or `@tool` becomes a chip in the
 * text that deletes as one unit. Same keys, IME handling, paste and send as `Composer.Input`; use one
 * or the other in a composer, not both.
 */
export function ComposerRichInput(props: ComposerRichInputProps) {
  const state = useComposerContext();
  const editor = useRichInput(state, props);
  return <div {...editor} />;
}
