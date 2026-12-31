// The composer's text field as a contenteditable, so a picked `/skill` or `@tool` sits in the text as a chip that
// deletes as one unit. It is a field, not a second composer: its text goes to the composer's value and its keys to the
// composer's rules; it only adds what a contenteditable needs and a textarea does not.

import { CHIP_ID, buildChip, defaultRichChip, findTrigger, isImeKey, markChipStarts, richPastePlan, richTextOf, type SuggestItem, type TriggerState } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";

export type RichFieldProps = {
  value: string;
  label: string;
  /** Says what a chip's × removes. */
  removeLabel: (chip: string) => string;
  onValue: (value: string) => void;
  onTrigger: (trigger: TriggerState) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onFiles: (files: File[]) => void;
  /** Gets the field's own way of inserting a picked item, over the trigger at its caret. */
  attach: (pick: (item: SuggestItem, trigger: TriggerState) => void) => void;
  key?: string;
};

type State = {
  /** The text the DOM holds, as last read from it or written to it. */
  written: string;
  composing: boolean;
  saved?: Range;
  token?: { node: Text; start: number; end: number };
  props?: RichFieldProps;
};

export const richField = view<RichFieldProps, State>({
  state: () => ({ written: "", composing: false }),
  render: (props, state, api): VNode => {
    state.props = props;
    const el = () => api.el();
    const read = () => {
      const node = el();
      if (!node) return;
      markChipStarts(node);
      state.written = richTextOf(node);
      state.props!.onValue(state.written);
    };
    const detect = () => {
      const node = el();
      const selection = window.getSelection();
      const close = () => {
        state.token = undefined;
        state.props!.onTrigger(null);
      };
      if (!node || !selection?.rangeCount || !selection.isCollapsed) return close();
      const range = selection.getRangeAt(0);
      const at = range.startContainer;
      if (at.nodeType !== 3 || !node.contains(at)) return close();
      const found = findTrigger(at.textContent ?? "", range.startOffset, ["/", "@"]);
      if (!found) return close();
      state.token = { node: at as Text, start: found.start, end: range.startOffset };
      state.props!.onTrigger(found);
    };
    const save = () => {
      const node = el();
      const selection = window.getSelection();
      if (selection?.rangeCount && node?.contains(selection.anchorNode)) state.saved = selection.getRangeAt(0).cloneRange();
    };
    const place = (range: Range) => {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      state.saved = range.cloneRange();
    };
    /** The caret if it is in the field, else where it last was, else the end. */
    const caret = (): Range | undefined => {
      const node = el();
      if (!node) return undefined;
      const selection = window.getSelection();
      if (selection?.rangeCount && node.contains(selection.anchorNode)) return selection.getRangeAt(0).cloneRange();
      if (state.saved && node.contains(state.saved.startContainer)) return state.saved.cloneRange();
      const range = document.createRange();
      range.selectNodeContents(node);
      range.collapse(false);
      return range;
    };
    const after = (node: Node) => {
      const range = document.createRange();
      range.setStartAfter(node);
      range.collapse(true);
      place(range);
    };
    const insertText = (text: string) => {
      const range = caret();
      if (!range) return;
      range.deleteContents();
      const node = document.createTextNode(text);
      range.insertNode(node);
      after(node);
      read();
      detect();
    };
    state.props.attach((item, trigger) => {
      const node = el();
      const token = state.token;
      state.token = undefined;
      if (!node || !token?.node.isConnected || !node.contains(token.node) || token.end > (token.node.textContent?.length ?? 0)) return;
      const range = document.createRange();
      range.setStart(token.node, token.start);
      range.setEnd(token.node, token.end);
      const sign = trigger?.trigger ?? "/";
      const chip = { id: item.id, trigger: sign, ...defaultRichChip(item, sign) };
      range.deleteContents();
      const made = buildChip(document, chip, state.props!.removeLabel(chip.label));
      range.insertNode(made);
      const space = document.createTextNode(" ");
      made.after(space);
      node.focus();
      after(space);
      read();
    });

    const paste = (data: DataTransfer | null, event: Event, point?: { x: number; y: number }) => {
      const plan = richPastePlan(data);
      if (!plan) return;
      // Plain text or files only, and handled here rather than again by the form around it.
      event.preventDefault();
      event.stopPropagation();
      if (plan.kind === "files") return state.props!.onFiles(plan.files);
      const doc = document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null };
      const at = point ? doc.caretRangeFromPoint?.(point.x, point.y) : undefined;
      if (at && el()?.contains(at.startContainer)) place(at);
      insertText(plan.text);
    };

    return h("div", {
      class: "sc-composer__input sc-composer__rich",
      external: true,
      contenteditable: "true",
      role: "textbox",
      "aria-multiline": "true",
      "aria-label": props.label,
      "aria-autocomplete": "list",
      "data-placeholder": props.label,
      "data-empty": props.value.length === 0 ? "" : undefined,
      onInput: () => {
        read();
        if (!state.composing) detect();
      },
      onCompositionStart: () => {
        state.composing = true;
      },
      onCompositionEnd: () => {
        state.composing = false;
        read();
        detect();
      },
      onKeyDown: (event: KeyboardEvent) => {
        // The input method's window owns every key while it is open, Enter and Esc included.
        if (isImeKey({ isComposing: event.isComposing, keyCode: event.keyCode }, state.composing)) return;
        // Bold, italic and underline would put markup in a plain-text message.
        if ((event.ctrlKey || event.metaKey) && !event.altKey && /^[biu]$/i.test(event.key)) return event.preventDefault();
        state.props!.onKeyDown(event);
      },
      onKeyUp: (event: KeyboardEvent) => {
        save();
        // Escape closed the menu on the way down: looking again now would reopen it.
        if (!state.composing && event.key !== "Escape") detect();
      },
      onMouseUp: save,
      onBlur: () => {
        save();
        state.token = undefined;
        state.props!.onTrigger(null);
      },
      onPaste: (event: ClipboardEvent) => paste(event.clipboardData, event),
      onDragOver: (event: Event) => event.preventDefault(),
      onDrop: (event: DragEvent) => paste(event.dataTransfer, event, { x: event.clientX, y: event.clientY }),
      // The × on a chip removes the chip, not the character next to it.
      onClick: (event: Event) => {
        const button = (event.target as HTMLElement).closest?.("[data-remove]");
        if (!button) return;
        event.preventDefault();
        button.closest(`[${CHIP_ID}]`)?.remove();
        read();
      },
    });
  },
  effect: (el, props, state) => {
    // A value this field did not write (cleared by a send, recalled with ↑) is written back. Never under an input method.
    if (state.composing || props.value === state.written) return;
    el.textContent = props.value;
    state.written = props.value;
    state.token = undefined;
  },
});
