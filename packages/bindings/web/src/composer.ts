// What the person types into, with attachments and the passages they picked from documents. The rules (what can be
// sent, what a key does, which files are taken) are ui-core's, shared with the React composer.

import { estimateTokens } from "@supersolutions/super-chat-core";
import type { ThreadState } from "@supersolutions/super-chat-client";
import {
  DEFAULT_ACCEPT,
  composeParts,
  composerKeyAction,
  formatBytes,
  hasComposerContent,
  mergeAttachments,
  readFileAsAttachment,
  screenFiles,
  type ComposerAttachment,
} from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";
import { attachIcon } from "./icons.js";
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
};

type State = { value: string; files: ComposerAttachment[]; rejected: string[] };

export const composer = view<{ env: Env; state: ThreadState; options: ComposerOptions }, State>({
  state: () => ({ value: "", files: [], rejected: [] }),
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
    const hasContent = hasComposerContent(state.value, attachments.length, quotes.length);
    const field = () => api.el()?.querySelector("textarea") ?? undefined;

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
      if (env.client.isRunning || !hasComposerContent(state.value, staged, env.quotes.get().length)) return;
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
      void env.client.send(parts, sending.length ? { quotes: sending } : undefined);
      api.redraw();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const action = composerKeyAction(
        { key: event.key, shiftKey: event.shiftKey, keyCode: event.keyCode, isComposing: event.isComposing },
        { menuOpen: false, menuLength: 0, activeIndex: 0, running: env.client.isRunning, empty: !state.value },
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
      else return;
      event.preventDefault();
    };

    const placeholder = options.placeholder ?? labels.placeholder;
    return h(
      "form",
      {
        class: "sc-composer",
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
      h("textarea", {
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
          api.redraw();
        },
        onKeyDown,
        onPaste: (event: ClipboardEvent) => {
          const files = [...(event.clipboardData?.files ?? [])];
          if (!files.length) return;
          event.preventDefault();
          void addFiles(files);
        },
      }),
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
      tokens > 400 ? h("span", { key: "tokens", class: `sc-composer__tokens${overLimit ? " sc-tone--negative" : ""}` }, `${tokens.toLocaleString()} tok`) : null,
      running
        ? h(
            "button",
            { key: "stop", type: "button", class: "sc-btn sc-btn--ghost", disabled: stopping, onClick: () => env.client.stop() },
            stopping ? labels.stopping : labels.stop,
          )
        : h("button", { key: "send", type: "submit", class: "sc-btn sc-btn--primary", disabled: !hasContent || overLimit }, labels.send),
    );
  },
});
