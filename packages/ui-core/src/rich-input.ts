// The rules and the chip of a contenteditable composer field, where a picked `/skill` or `@tool` sits in the text as one unit.

import type { SuggestItem } from "./suggest.js";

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

export const CHIP_ID = "data-chip";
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
export function buildChip(doc: Document, chip: RichChip, removeLabel: string): HTMLElement {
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
export function markChipStarts(editor: HTMLElement) {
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
