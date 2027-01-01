// What the person types into, with attachments and the passages they picked from documents. The rules (what can be
// sent, what a key does, which files are taken) are ui-core's, shared with the React composer.

import { estimateTokens } from "@supersolutions/super-harness-core";
import type { ThreadState } from "@supersolutions/super-chat-client";
import {
  DEFAULT_ACCEPT,
  applyPick,
  composeParts,
  composerKeyAction,
  findTrigger,
  formatBytes,
  hasComposerContent,
  mergeAttachments,
  rankItems,
  readFileAsAttachment,
  screenFiles,
  suggestItems,
  type ComposerAttachment,
  type SuggestItem,
  type TriggerState,
} from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";
import { clipChips } from "./clips.js";
import { attachIcon, temporaryIcon } from "./icons.js";
import { richField } from "./rich.js";
import type { Env } from "./env.js";

export type ComposerOptions = {
  placeholder?: string;
  /** The file picker's `accept` list, and the rule a dropped or pasted file is held to. Default: images, PDF, text. */
  accept?: string;
  /** Refuse a file larger than this many bytes, with a message. */
  maxFileBytes?: number;
  /** Refuse to send past this many (estimated) tokens. */
  maxInputTokens?: number;
  /** Upload a picked file yourself and stage it with `client.attach(…)`, instead of sending it inline as base64. */
  onAttachFile?: (file: File) => void | Promise<void>;
  /** The `/` skill and `@` tool menu. Default true. */
  suggest?: boolean;
  /** A text field where a picked `/skill` or `@tool` is a chip that deletes as one unit. */
  richInput?: boolean;
  /** Draw a model picker with these. */
  models?: string[];
  model?: string;
  onModelChange?: (model: string) => void;
  /** On/off chips for capabilities you define (web search, a preset, …). */
  toolToggles?: ToolToggle[];
  /** Draw the temporary-chat switch. */
  temporaryChat?: boolean;
};

export type ToolToggle = { id: string; label: string; on: boolean; onChange: (on: boolean) => void };

type State = {
  value: string;
  files: ComposerAttachment[];
  rejected: string[];
  trigger: TriggerState;
  active: number;
  /** A rich field's own way of inserting a pick. */
  pickRich?: (item: SuggestItem, trigger: TriggerState) => void;
};

export const composer = view<{ env: Env; state: ThreadState; options: ComposerOptions }, State>({
  state: () => ({ value: "", files: [], rejected: [], trigger: null, active: 0 }),
  render: ({ env, state: thread, options }, state, api): VNode => {
    const labels = env.labels;
    const running = thread.status === "running" || thread.status === "awaiting-user";
    const stopping = thread.stopping ?? false;
    const accept = options.accept ?? DEFAULT_ACCEPT;
    const hostStaged = Boolean(options.onAttachFile);
    const attachments: ComposerAttachment[] = hostStaged
      ? thread.attachments.map((p, i) => ({ id: `staged:${i}`, name: (p as { filename?: string }).filename ?? p.type, size: 0, part: p }))
      : state.files;
    const quotes = env.quotes.get();
    const tokens = state.value ? estimateTokens(state.value) : 0;
    const overLimit = options.maxInputTokens != null && tokens > options.maxInputTokens;
    const clips = env.clips.get();
    const hasContent = hasComposerContent(state.value, attachments.length, quotes.length + clips.length);
    const field = () => api.el()?.querySelector("textarea") ?? undefined;

    let suggestions: SuggestItem[] = [];
    if (state.trigger && options.suggest !== false) {
      const config = env.client.getConfig();
      const items = suggestItems(config.contextBuilder.skillRegistry?.list() ?? [], config.tools?.list() ?? []);
      suggestions = rankItems(items[state.trigger.trigger as "/" | "@"] ?? [], state.trigger.query);
    }
    const active = state.active < suggestions.length ? state.active : 0;
    const setTrigger = (trigger: TriggerState) => {
      const before = state.trigger;
      if (before?.trigger === trigger?.trigger && before?.query === trigger?.query && before?.start === trigger?.start) return;
      if (!trigger || before?.query !== trigger.query) state.active = 0;
      state.trigger = trigger;
      api.redraw();
    };
    const syncTrigger = (box: HTMLTextAreaElement) => setTrigger(findTrigger(box.value, box.selectionStart ?? 0, ["/", "@"]));
    const pick = (item: SuggestItem) => {
      const trigger = state.trigger;
      setTrigger(null);
      if (options.richInput) return state.pickRich?.(item, trigger);
      const box = field();
      if (!box || !trigger) return;
      const next = applyPick(box.value, trigger, box.selectionStart ?? box.value.length, item.id);
      state.value = box.value = next.text;
      box.selectionStart = box.selectionEnd = next.caret;
      box.focus();
      api.redraw();
    };

    const addFiles = async (files: FileList | File[]) => {
      const { accepted, refusals } = screenFiles(files, accept, options.maxFileBytes, labels);
      state.rejected = refusals;
      api.redraw();
      const refuse = (name: string) => {
        state.rejected = [...state.rejected, labels.fileNotAccepted(name)];
        api.redraw();
      };
      if (options.onAttachFile) {
        for (const file of accepted) {
          try {
            await options.onAttachFile(file);
          } catch {
            refuse(file.name);
          }
        }
        return;
      }
      const settled = await Promise.allSettled(accepted.map((f) => readFileAsAttachment(f)));
      const read: ComposerAttachment[] = [];
      settled.forEach((r, i) => {
        if (r.status === "fulfilled") read.push(r.value);
        else refuse(accepted[i]!.name);
      });
      state.files = mergeAttachments(state.files, read);
      api.redraw();
    };

    const submit = () => {
      // What is there now, not what this draw saw: a press can land before the next one.
      const staged = hostStaged ? env.client.store.get().attachments.length : state.files.length;
      if (env.client.isRunning || !hasComposerContent(state.value, staged, env.quotes.get().length + env.clips.get().length)) return;
      if (options.maxInputTokens != null && estimateTokens(state.value) > options.maxInputTokens) return;
      const parts = composeParts(state.value.trim(), state.files, hostStaged);
      const sending = [...env.quotes.get()];
      state.value = "";
      state.files = [];
      state.rejected = [];
      const box = field();
      if (box) {
        box.value = "";
        box.style.height = "";
      }
      env.quotes.clear();
      // What the person pointed at belongs to this message; whoever owns a clip is told it went out.
      const clipped = env.clips.take();
      void env.client.send(parts, sending.length || clipped.length ? { ...(sending.length ? { quotes: sending } : {}), ...(clipped.length ? { clips: clipped } : {}) } : undefined);
      api.redraw();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const action = composerKeyAction(
        { key: event.key, shiftKey: event.shiftKey, keyCode: event.keyCode, isComposing: event.isComposing },
        { menuOpen: suggestions.length > 0, menuLength: suggestions.length, activeIndex: active, running: env.client.isRunning, empty: !state.value },
      );
      if (!action) return;
      if (action.type === "recall") {
        const last = [...thread.messages].reverse().find((m) => m.role === "user");
        const prior = last?.parts.find((p) => p.type === "text") as { text?: string } | undefined;
        if (!prior?.text) return;
        state.value = prior.text;
        api.redraw();
      } else if (action.type === "submit") submit();
      else if (action.type === "stop") env.client.stop();
      else if (action.type === "menu-move") {
        state.active = action.index;
        api.redraw();
      } else if (action.type === "menu-close") setTrigger(null);
      else if (action.type === "menu-pick") {
        const chosen = suggestions[action.index];
        if (chosen) pick(chosen);
      } else return;
      event.preventDefault();
    };

    const placeholder = options.placeholder ?? labels.placeholder;
    // Extra controls move onto a row of their own; without them the composer stays one line.
    const stacked = Boolean(options.models?.length || options.toolToggles?.length || options.temporaryChat);

    const controls: VNode[] = [
      h(
        "label",
        { key: "attach", class: "sc-btn sc-btn--ghost sc-btn--sm", title: labels.attachFile, "aria-disabled": running },
        attachIcon(),
        h("span", { class: "sc-sr-only" }, labels.attachFile),
        h("input", {
          type: "file",
          multiple: true,
          accept,
          class: "sc-composer__file",
          disabled: running,
          onChange: (event: Event) => {
            const input = event.target as HTMLInputElement;
            // Copied before the input is cleared: the list is live, and clearing lets the same file be picked again.
            const files = [...(input.files ?? [])];
            input.value = "";
            if (files.length) void addFiles(files);
          },
        }),
      ),
      ...(tokens > 400 ? [h("span", { key: "tokens", class: `sc-composer__tokens${overLimit ? " sc-tone--negative" : ""}` }, `${tokens.toLocaleString()} tok`)] : []),
      running
        ? h("button", { key: "stop", type: "button", class: "sc-btn sc-btn--ghost", disabled: stopping, onClick: () => env.client.stop() }, stopping ? labels.stopping : labels.stop)
        : h("button", { key: "send", type: "submit", class: "sc-btn sc-btn--primary", disabled: !hasContent || overLimit }, labels.send),
    ];

    return h(
      "form",
      {
        class: stacked ? "sc-composer sc-composer--stacked" : "sc-composer",
        onSubmit: (event: Event) => {
          event.preventDefault();
          submit();
        },
        onDragOver: (event: Event) => event.preventDefault(),
        onDrop: (event: DragEvent) => {
          if (!event.dataTransfer?.files.length) return;
          event.preventDefault();
          void addFiles(event.dataTransfer.files);
        },
      },
      suggestions.length
        ? h(
            "ul",
            { key: "suggest", class: "sc-suggest", role: "listbox" },
            suggestions.map((item, i) =>
              h(
                "li",
                { key: item.id },
                h(
                  "button",
                  {
                    type: "button",
                    role: "option",
                    "aria-selected": i === active,
                    class: `sc-suggest__item${i === active ? " sc-suggest__item--active" : ""}`,
                    // mousedown, not click: a click comes after blur, and blur closes the menu.
                    onMouseDown: (event: Event) => {
                      event.preventDefault();
                      pick(item);
                    },
                  },
                  h("span", { class: "sc-suggest__label" }, item.label),
                  item.hint ? h("span", { class: "sc-suggest__hint sc-muted" }, item.hint) : null,
                ),
              ),
            ),
          )
        : null,
      clipChips(clips, labels, env.clips.remove),
      quotes.length
        ? h(
            "ul",
            { key: "quotes", class: "sc-quotes", "aria-label": labels.quotedFromDocument },
            quotes.map((q, i) =>
              h(
                "li",
                { key: `${q.docId}:${q.start}:${q.end}`, class: "sc-quote" },
                h("span", { class: "sc-quote__doc" }, q.title),
                h("span", { class: "sc-quote__text" }, q.text.trim().replace(/\s+/g, " ")),
                h("button", { type: "button", class: "sc-quote__remove", "aria-label": labels.removeQuote(q.title), onClick: () => env.quotes.remove(i) }, "✕"),
              ),
            ),
          )
        : null,
      state.rejected.length
        ? h("ul", { key: "rejected", class: "sc-composer__rejected", role: "alert" }, state.rejected.map((r) => h("li", null, r)))
        : null,
      attachments.length
        ? h(
            "ul",
            { key: "files", class: "sc-attachments" },
            attachments.map((a, i) =>
              h(
                "li",
                { key: a.id, class: "sc-attachment" },
                h("span", { class: "sc-attachment__name" }, a.name),
                a.size ? h("span", { class: "sc-attachment__size sc-muted" }, formatBytes(a.size)) : null,
                h(
                  "button",
                  {
                    type: "button",
                    class: "sc-attachment__remove",
                    "aria-label": labels.removeAttachment(a.name),
                    onClick: () => {
                      if (hostStaged) env.client.removeAttachment(i);
                      else {
                        state.files = state.files.filter((f) => f.id !== a.id);
                        api.redraw();
                      }
                    },
                  },
                  "✕",
                ),
              ),
            ),
          )
        : null,
      options.richInput
        ? richField({
            key: "rich",
            value: state.value,
            label: placeholder,
            removeLabel: labels.removeAttachment,
            onValue: (value) => {
              if (value === state.value) return;
              state.value = value;
              api.redraw();
            },
            onTrigger: setTrigger,
            onKeyDown,
            onFiles: (files) => void addFiles(files),
            attach: (fn) => (state.pickRich = fn),
          })
        : h("textarea", {
            key: "input",
            class: "sc-composer__input",
            rows: 1,
            value: state.value,
            placeholder,
            "aria-label": placeholder,
            onInput: (event: Event) => {
              const box = event.target as HTMLTextAreaElement;
              state.value = box.value;
              // Collapse first, so a shrinking edit does not keep its taller height.
              box.style.height = "auto";
              box.style.height = `${Math.min(box.scrollHeight, 180)}px`;
              syncTrigger(box);
              api.redraw();
            },
            onKeyDown,
            onKeyUp: (event: KeyboardEvent) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") syncTrigger(event.target as HTMLTextAreaElement);
            },
            onClick: (event: Event) => syncTrigger(event.target as HTMLTextAreaElement),
            onBlur: () => setTrigger(null),
            onPaste: (event: ClipboardEvent) => {
              const files = [...(event.clipboardData?.files ?? [])];
              if (!files.length) return;
              event.preventDefault();
              void addFiles(files);
            },
          }),
      stacked
        ? h(
            "div",
            { key: "bar", class: "sc-composer__bar" },
            options.models?.length
              ? h(
                  "select",
                  {
                    key: "model",
                    class: "sc-composer__model",
                    value: options.model ?? options.models[0],
                    "aria-label": labels.model,
                    onChange: (event: Event) => options.onModelChange?.((event.target as HTMLSelectElement).value),
                  },
                  options.models.map((m) => h("option", { key: m, value: m }, m)),
                )
              : null,
            (options.toolToggles ?? []).map((t) =>
              h("button", { key: t.id, type: "button", class: `sc-toggle${t.on ? " sc-toggle--on" : ""}`, "aria-pressed": t.on, onClick: () => t.onChange(!t.on) }, t.label),
            ),
            options.temporaryChat
              ? h(
                  "button",
                  {
                    key: "temporary",
                    type: "button",
                    class: `sc-toggle sc-temporary-toggle${thread.temporary ? " sc-toggle--on" : ""}`,
                    "aria-pressed": Boolean(thread.temporary),
                    onClick: () => env.client.setTemporary(!thread.temporary),
                  },
                  temporaryIcon(),
                  labels.temporaryChat,
                )
              : null,
            h("span", { key: "spacer", class: "sc-composer__spacer" }),
            controls,
          )
        : controls,
    );
  },
});
