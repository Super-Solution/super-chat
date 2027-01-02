// The conversation: saved turns, the turn being written, and what goes around them. The rules and the class names are
// the React binding's, so one stylesheet draws both.

import {
  SURFACE_CARD_KIND,
  SURFACE_EVENT_METADATA_KEY,
  UI_ACTION_METADATA_KEY,
  clipsOf,
  hasTurnOrder,
  isCardCarrier,
  layoutTurn,
  siblingsOf,
  stripClips,
  type Card,
  type CardAction,
  type ContentPart,
  type ContextClip,
  type FeedbackDetail,
  type MediaSource,
  type Message,
  type RunState,
  type SurfaceEventRecord,
} from "@supersolutions/super-harness-core";
import type { ThreadState, TurnMeta } from "@supersolutions/super-chat-client";
import {
  describeCall,
  newMarkdownStream,
  previewJson,
  renderMarkdown,
  renderMarkdownBlocks,
  type Labels,
} from "@supersolutions/super-chat-ui-core";
import { h, view, type Child, type VNode } from "./dom.js";
import { chevron, fileIcon, imageIcon, pencilIcon, speakerIcon, statusMark, temporaryIcon, thumbIcon, toolIcon } from "./icons.js";
import { prose } from "./prose.js";
import { thinking } from "./thinking.js";
import { cardView, isInteractive, skeleton } from "./renderer.js";
import type { Env, MessageFeedback, Respond } from "./env.js";
import { clipChips } from "./clips.js";
import { feedbackForm, type FeedbackFormConfig } from "./feedback.js";
import { memoryNotes } from "./notes.js";
import { orb } from "./orb.js";

export type ToolCallPart = Extract<ContentPart, { type: "tool-call" }>;
export type ToolResultPart = Extract<ContentPart, { type: "tool-result" }>;
type MediaPart = Extract<ContentPart, { type: "image" | "file" | "audio" }>;

/** A prompt to offer. A bare string is both its label and what is sent. */
export type Suggestion = string | { label: string; prompt?: string };

/** What the empty conversation shows. Pressing a suggestion sends it. */
export type Welcome = { title?: string; text?: string; suggestions?: Suggestion[] };

/** A button of yours under an answer. */
export type MessageAction = { label: string; onClick: () => void; pressed?: boolean };

export type ThreadOptions = {
  welcome?: Welcome;
  /** Your own element to show before the first message, in place of the built-in one. `null`: nothing. */
  empty?: Node | null;
  /** What a failed turn says. Default: the error's own message. Return an empty string for the generic line. */
  formatError?: (error: unknown) => string;
  /**
   * Shows thumbs under answers and reports each press. Omit and none are drawn. With `feedbackForm`, a bad verdict
   * arrives with its `detail`. A rejected promise puts the earlier verdict back.
   */
  onFeedback?: (message: Message, value: MessageFeedback | null, detail?: FeedbackDetail) => void | Promise<void>;
  /** Turns the bad thumb into a form (reasons, note, optional consent). */
  feedbackForm?: FeedbackFormConfig;
  /** Your own buttons under an answer. Gets the answer's Markdown source. */
  actions?: (message: Message, source: string) => MessageAction[];
  /** Makes the "Remembered" / "Forgot" note beside an answer a button that opens your memory screen at that fact. */
  onOpenMemory?: (key: string) => void;
};

const isRunning = (state: ThreadState) => state.status === "running" || state.status === "awaiting-user";

const respondWith =
  (env: Env): Respond =>
  (action) =>
    env.client.respond({ ...action, at: Date.now() } as CardAction);

function partsOf(message: Message) {
  const cards: Card[] = [];
  const rest: ContentPart[] = [];
  const providerTools: { id: string; kind: string }[] = [];
  for (const p of message.parts) {
    if (p.type === "artifact" && p.kind.startsWith("provider-tool:")) {
      providerTools.push({ id: p.id, kind: p.kind.slice("provider-tool:".length) });
    } else if (p.type === "artifact" && p.kind.startsWith("card:")) {
      // A stored card whose data is not an object has no spec to draw: leave it out rather than fail the thread.
      if (typeof p.data !== "object" || p.data === null || Array.isArray(p.data)) continue;
      cards.push({
        id: p.id,
        spec: p.data as Card["spec"],
        ...(p.action ? { action: p.action as Card["action"] } : {}),
        ...(p.callId ? { callId: p.callId } : {}),
        ...(p.placement === "panel" ? { placement: "panel" as const } : {}),
        ...((p.data as { expired?: boolean }).expired === true ? { expired: true } : {}),
      });
    } else rest.push(p);
  }
  return { cards, rest, providerTools };
}

const textOf = (parts: readonly ContentPart[], type: "text" | "reasoning") =>
  parts.filter((p) => p.type === type).map((p) => (p as { text: string }).text).join("");

/** `840ms` under a second, `1.4s` above it. */
const formatMs = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`);

const providerToolChips = (env: Env, items: { id: string; kind: string }[]): VNode =>
  h(
    "div",
    { class: "sc-providertools" },
    items.map((t) => h("span", { key: t.id, class: "sc-pill", title: t.kind }, toolIcon(), " ", env.labels.providerTools[t.kind] ?? env.labels.providerToolFallback)),
  );

const toolActivity = view<{ env: Env; calls: ToolCallPart[]; results: ToolResultPart[]; key?: string | number }, { open: boolean }>({
  state: () => ({ open: false }),
  render: ({ env, calls, results }, state, api) => {
    const labels = env.labels;
    const tools = env.client.getConfig().tools;
    const byId = new Map(results.map((r) => [r.callId, r]));
    const items: { callId: string; name: string; input?: unknown }[] = calls.length ? calls : results.map((r) => ({ callId: r.callId, name: r.name }));
    const failures = results.filter((r) => r.failure).length;
    const running = items.filter((c) => !byId.has(c.callId));
    const current = running[0];
    // Sum, not wall clock: tools can run side by side, so this is total work done.
    const totalMs = results.reduce((sum, r) => sum + (r.ms ?? 0), 0);
    const slowest = Math.max(0, ...results.map((r) => r.ms ?? 0));
    const summary = current
      ? labels.toolsRunning(items.length - running.length, items.length, current.name)
      : labels.toolCalls(items.length, totalMs ? formatMs(totalMs) : undefined);

    const row = (c: (typeof items)[number]) => {
      const result = byId.get(c.callId);
      const kind = !result ? "running" : result.failure ? "failed" : "done";
      // The tool's own words for the call, when it has some; its name is still on hover.
      const said = describeCall(tools.get(c.name), c.input, result?.output, Boolean(result) && !result?.failure);
      const output = result ? (isCardCarrier(result.output) ? { ...result.output, $card: "[card]" } : result.output) : undefined;
      return h(
        "li",
        { key: c.callId, class: "sc-tools__item" },
        h(
          "div",
          { class: "sc-tools__row" },
          h("span", { class: "sc-tools__status", "aria-hidden": true }, kind === "running" ? h("span", { class: "sc-spinner" }) : statusMark(kind)),
          said.label ? h("span", { class: "sc-tools__label", title: c.name }, said.label) : h("code", { class: "sc-mono" }, c.name),
          said.summary ? h("span", { class: "sc-tools__summary-text sc-muted" }, said.summary) : null,
          result?.failure ? h("span", { class: "sc-pill sc-pill--negative" }, result.failure) : null,
          result?.ms != null ? h("span", { class: "sc-tools__ms sc-muted" }, formatMs(result.ms)) : null,
        ),
        result?.ms != null && slowest > 0 && items.length > 1
          ? h("div", { class: "sc-tools__bar", "aria-hidden": true, style: { "--sc-bar": `${Math.max(2, Math.round((result.ms / slowest) * 100))}%` } })
          : null,
        state.open && c.input !== undefined ? h("pre", { class: "sc-pre sc-pre--sm" }, previewJson(c.input)) : null,
        state.open && result ? h("pre", { class: "sc-pre sc-pre--sm" }, previewJson(output).slice(0, 1200)) : null,
      );
    };

    return h(
      "div",
      { class: "sc-tools" },
      h(
        "button",
        {
          type: "button",
          class: "sc-tools__head",
          "aria-expanded": state.open,
          onClick: () => {
            state.open = !state.open;
            api.redraw();
          },
        },
        h("span", { class: "sc-tools__icon", "aria-hidden": true }, state.open ? "▾" : "▸"),
        h("span", { class: "sc-tools__summary" }, summary),
        failures ? h("span", { class: "sc-pill sc-pill--negative" }, labels.toolsFailed(failures)) : null,
      ),
      // While running, the call in flight shows without opening the group.
      state.open ? h("ul", { class: "sc-tools__list" }, items.map(row)) : current ? h("ul", { class: "sc-tools__list" }, row(current)) : null,
    );
  },
});

const mediaSrc = (source: MediaSource, mediaType?: string): string | undefined => {
  if (source.kind === "url") return source.url;
  if (source.kind === "base64") return `data:${mediaType ?? "image/png"};base64,${source.data}`;
  return undefined; // a provider file lives server-side; there is nothing to inline
};

const clipped = (text: string) => `${text.slice(0, 60)}${text.length > 60 ? "…" : ""}`;

/** Attached files stay visible in the transcript, also after a reload. */
function media(env: Env, parts: MediaPart[]): VNode {
  const labels = env.labels;
  return h(
    "div",
    { class: "sc-media" },
    parts.map((p) => {
      if (p.type === "image") {
        const src = mediaSrc(p.source, p.mediaType);
        return src ? h("img", { class: "sc-media__img", src, alt: labels.attachedImage }) : h("span", { class: "sc-pill" }, imageIcon(), " ", labels.attachedImage);
      }
      if (p.type === "file") {
        const name = p.filename ?? (p.source.kind === "providerFile" ? p.source.id : labels.attachment);
        return h("span", { class: "sc-pill", title: p.mediaType }, fileIcon(), " ", name);
      }
      const src = mediaSrc(p.source, p.mediaType);
      return src
        ? h(
            "span",
            { class: "sc-media__audio" },
            h("audio", { src, controls: true, preload: "metadata", "aria-label": labels.attachedAudio }),
            p.transcript ? h("span", { class: "sc-muted" }, clipped(p.transcript)) : null,
          )
        : h("span", { class: "sc-pill" }, speakerIcon(), " ", labels.attachedAudio, p.transcript ? `: “${clipped(p.transcript)}”` : "");
    }),
  );
}

type BubbleProps = { env: Env; message: Message; text: string; clips: readonly ContextClip[]; busy: boolean };

/** The person's words. Saving an edit forks the conversation; what the message carried besides words stays with it. */
const bubble = view<BubbleProps, { editing: boolean; draft: string; focus?: "box" | "button" }>({
  state: () => ({ editing: false, draft: "" }),
  render: ({ env, message, text, clips, busy }, state, api) => {
    const labels = env.labels;
    if (!state.editing) {
      if (!text) return h("span", { hidden: true });
      return h(
        "div",
        { class: "sc-bubblerow" },
        h(
          "button",
          {
            type: "button",
            class: "sc-bubble__edit",
            disabled: busy,
            "aria-label": labels.editMessage,
            title: labels.editHint,
            onClick: () => {
              state.draft = text;
              state.editing = true;
              state.focus = "box";
              api.redraw();
            },
          },
          pencilIcon(),
        ),
        h("div", { class: "sc-bubble" }, text),
      );
    }
    const close = () => {
      state.editing = false;
      // Back to the button that opened the box, so a keyboard user is not dropped at the top of the page.
      state.focus = "button";
      api.redraw();
    };
    const save = () => {
      const words = state.draft.trim();
      if (!words || isRunning(env.client.store.get())) return;
      state.editing = false;
      const kept = message.parts.filter((p) => p.type !== "text");
      void env.client.editMessage(message.id, kept.length ? [...kept, { type: "text", text: words }] : words, clips.length ? { clips } : {});
      api.redraw();
    };
    return h(
      "div",
      { class: "sc-bubble sc-bubble--editing" },
      h("textarea", {
        class: "sc-composer__input",
        rows: 2,
        value: state.draft,
        "aria-label": labels.editMessage,
        onInput: (event: Event) => {
          state.draft = (event.target as HTMLTextAreaElement).value;
          api.redraw();
        },
        onKeyDown: (event: KeyboardEvent) => {
          if (event.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            save();
          }
        },
      }),
      h(
        "div",
        { class: "sc-bubble__editbar" },
        h("button", { type: "button", class: "sc-btn sc-btn--primary sc-btn--sm", disabled: !state.draft.trim() || busy, onClick: save }, labels.sendEdited),
        h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm", onClick: close }, labels.cancel),
      ),
    );
  },
  effect: (el, _props, state) => {
    if (state.focus === "box") {
      const box = el.querySelector("textarea");
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    } else if (state.focus === "button") el.querySelector<HTMLElement>(".sc-bubble__edit")?.focus();
    state.focus = undefined;
  },
});

type MetaProps = {
  env: Env;
  meta?: TurnMeta;
  source: string;
  onRegenerate?: () => void;
  feedback?: MessageFeedback;
  onFeedback?: (value: MessageFeedback | null, detail?: FeedbackDetail) => Promise<void>;
  /** The bad thumb opens this form instead of reporting at once. */
  form?: { config: FeedbackFormConfig; initial?: FeedbackDetail };
  extra?: readonly MessageAction[];
};

/** The line under a finished answer: what it cost, and what can be done with it. Copy takes the Markdown source. */
const messageMeta = view<MetaProps, { copy?: "copied" | "failed"; form?: boolean }>({
  state: () => ({}),
  render: ({ env, meta, source, onRegenerate, feedback, onFeedback, form, extra }, state, api) => {
    const labels = env.labels;
    const facts = [
      meta?.ms ? formatMs(meta.ms) : undefined,
      meta?.steps && meta.steps > 1 ? `${meta.steps} steps` : undefined,
      meta?.model,
      meta?.usage?.totalTokens ? `${meta.usage.totalTokens.toLocaleString()} tok` : undefined,
    ].filter(Boolean);
    const settle = (result: "copied" | "failed") => {
      state.copy = result;
      api.redraw();
      setTimeout(() => {
        state.copy = undefined;
        api.redraw();
      }, 1500);
    };
    const open = (on: boolean) => {
      state.form = on;
      api.redraw();
    };
    const press = (value: MessageFeedback) => {
      if (value === "down" && form) return open(!state.form);
      open(false);
      // A host that could not keep the verdict rejects; the thread has already put the mark back.
      void onFeedback?.(feedback === value ? null : value).catch(() => {});
    };
    const row = h(
      "div",
      { class: "sc-msgmeta" },
      facts.length ? h("span", { class: "sc-msgmeta__facts" }, facts.join(" · ")) : null,
      h(
        "button",
        {
          type: "button",
          class: `sc-btn sc-btn--ghost sc-btn--sm${state.copy === "failed" ? " sc-tone--negative" : ""}`,
          onClick: () => void (navigator.clipboard?.writeText(source) ?? Promise.reject()).then(() => settle("copied"), () => settle("failed")),
        },
        state.copy === "copied" ? labels.copied : state.copy === "failed" ? labels.copyFailed : labels.copy,
      ),
      onRegenerate ? h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm", onClick: onRegenerate }, labels.retry) : null,
      onFeedback
        ? h(
            "span",
            { class: "sc-feedback", role: "group", "aria-label": labels.feedback },
            (["up", "down"] as const).map((value) =>
              h(
                "button",
                {
                  type: "button",
                  class: "sc-btn sc-btn--ghost sc-btn--sm sc-feedback__btn",
                  "aria-pressed": feedback === value,
                  "aria-expanded": value === "down" && form ? Boolean(state.form) : undefined,
                  "aria-label": value === "up" ? labels.feedbackGood : labels.feedbackBad,
                  title: value === "up" ? labels.feedbackGood : labels.feedbackBad,
                  onClick: () => press(value),
                },
                thumbIcon(value === "down"),
              ),
            ),
          )
        : null,
      (extra ?? []).map((action) =>
        h("button", { key: action.label, type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm", "aria-pressed": action.pressed, onClick: action.onClick }, action.label),
      ),
    );
    // The wrapper is always there, so opening the form does not replace the row and drop the keyboard's place.
    return h(
      "div",
      null,
      row,
      state.form && form && onFeedback
        ? feedbackForm({
            key: "form",
            config: form.config,
            initial: form.initial,
            onSubmit: async (detail) => {
              await onFeedback("down", detail);
              open(false);
            },
            onCancel: () => open(false),
            onTakeBack:
              feedback === "down"
                ? async () => {
                    await onFeedback(null);
                    open(false);
                  }
                : undefined,
          })
        : null,
    );
  },
});

/** "‹ 2/3 ›", only when the message has siblings. */
function branchNav(env: Env, position: { index: number; count: number }, id: string, busy: boolean): VNode | null {
  if (position.count < 2) return null;
  const button = (delta: number, label: string, glyph: string) =>
    h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm", disabled: busy, "aria-label": label, onClick: () => env.client.switchBranch(id, delta) }, glyph);
  return h(
    "div",
    { class: "sc-branchnav" },
    button(-1, env.labels.previousBranch, "‹"),
    h("span", { class: "sc-muted" }, `${position.index + 1}/${position.count}`),
    button(+1, env.labels.nextBranch, "›"),
  );
}

type MessageProps = {
  env: Env;
  message: Message;
  state: ThreadState;
  position: { index: number; count: number };
  retry: boolean;
  feedback?: MessageFeedback;
  onFeedback?: (message: Message, value: MessageFeedback | null, detail?: FeedbackDetail) => Promise<void>;
  options: ThreadOptions;
  divider: string;
  key?: string | number;
};

const messageView = view<MessageProps, Record<never, never>>({
  state: () => ({}),
  // Every streamed token draws the thread again; a finished message is only drawn again when something of its own changed.
  memo: ({ env, message, state, position, retry, feedback, divider, options }) => [
    env, message, isRunning(state), position.index, position.count, retry, feedback, divider, state.surfaces, state.surfaceActivity, options,
  ],
  render: (props) => {
    const { divider } = props;
    return h("div", null, divider ? h("div", { key: "day", class: "sc-daydivider" }, h("span", null, divider)) : null, messageBody(props));
  },
});

function messageBody({ env, message, state, position, retry, feedback, onFeedback, options }: MessageProps): Child {
  const labels = env.labels;
  const busy = isRunning(state);
  const { cards, rest, providerTools } = partsOf(message);
  const segments = hasTurnOrder(message.parts) ? layoutTurn(message.parts, cards) : undefined;
  const text = textOf(rest, "text");
  const reasoning = textOf(rest, "reasoning");
  const calls = rest.filter((p): p is ToolCallPart => p.type === "tool-call");
  const results = rest.filter((p): p is ToolResultPart => p.type === "tool-result");
  const attached = rest.filter((p): p is MediaPart => p.type === "image" || p.type === "file" || p.type === "audio");
  const nav = branchNav(env, position, message.id, busy);

  // A press on a surface (or a UI action) reads as what it was, not as words the person typed.
  const event = (message.metadata?.[SURFACE_EVENT_METADATA_KEY] ?? message.metadata?.[UI_ACTION_METADATA_KEY]) as
    | Pick<SurfaceEventRecord, "name" | "label" | "title">
    | undefined;
  if (message.role === "user" && event) {
    return h(
      "div",
      { class: "sc-msg sc-msg--user" },
      h(
        "div",
        { class: "sc-surface-event" },
        h("span", { class: "sc-surface-event__label" }, event.label ?? event.name),
        event.title ? h("span", { class: "sc-muted" }, event.title) : null,
      ),
    );
  }
  if (message.role === "user") {
    const clips = clipsOf(message.metadata);
    return h(
      "div",
      { class: "sc-msg sc-msg--user", "data-message-id": message.id },
      attached.length ? media(env, attached) : null,
      clipChips(clips, env.labels),
      bubble({ env, message, text: stripClips(text, clips), clips, busy }),
      nav,
    );
  }
  if (message.role === "tool") return results.length ? toolActivity({ env, calls: [], results }) : null;

  const respond = respondWith(env);
  const card = (c: Card) =>
    isInteractive(env, (c.spec as { kind: string }).kind) ? cardView({ env, card: c, respond, answered: true }) : cardView({ env, card: c });
  const written = (words: string, key: string) => prose({ key, env, class: "sc-prose sc-msg__text", html: renderMarkdown(words, env.markdown) });

  // Turns saved before order was recorded keep the layout they were written for.
  const body = segments
    ? segments.map((segment) =>
        segment.type === "text"
          ? written(segment.text, segment.key)
          : segment.type === "output"
            ? h("div", { key: segment.key, class: "sc-tooloutput", "data-call-id": segment.callId }, segment.cards.map(card))
            : card(segment.card),
      )
    : [
        ...cards.filter((c) => !isInteractive(env, (c.spec as { kind: string }).kind)).map(card),
        ...cards.filter((c) => isInteractive(env, (c.spec as { kind: string }).kind)).map(card),
        text ? written(text, "text") : null,
      ];

  const turn = (message.metadata as { turn?: TurnMeta } | undefined)?.turn;
  // What Copy hands over: the answer's own Markdown, its text parts in the order they were written.
  const source = segments ? segments.flatMap((s) => (s.type === "text" ? [s.text] : [])).join("\n\n") : text;
  return h(
    "div",
    { class: "sc-msg sc-msg--assistant", "data-message-id": message.id },
    reasoning ? thinking({ key: "thinking", env, text: reasoning }) : null,
    attached.length ? media(env, attached) : null,
    providerTools.length ? providerToolChips(env, providerTools) : null,
    calls.length || results.length ? toolActivity({ key: "tools", env, calls, results }) : null,
    body,
    memoryNotes(results, labels, options.onOpenMemory),
    !text && !cards.length && !calls.length ? h("div", { class: "sc-muted" }, labels.noResponse) : null,
    (text || cards.length) && turn?.origin !== "surface-action"
      ? messageMeta({
          env,
          meta: turn,
          source,
          onRegenerate: retry ? () => void env.client.regenerate() : undefined,
          feedback,
          onFeedback: onFeedback ? (value, detail) => onFeedback(message, value, detail) : undefined,
          form: options.feedbackForm ? { config: options.feedbackForm, initial: options.feedbackForm.initial?.(message) } : undefined,
          extra: options.actions?.(message, source),
        })
      : null,
    nav,
  );
}

/** What the agent is doing now, in words taken from the run. */
function statusLine(run: RunState, labels: Labels): string {
  if (run.job) return labels.statusBackground(run.job.status);
  if (run.pendingCard) return labels.statusWaiting;
  const writing = Object.values(run.partialTools ?? {}).find((p) => !run.parts.some((part) => part.type === "tool-call" && part.callId === p.callId));
  if (writing) return labels.statusPreparing(writing.name);
  const last = [...run.parts].reverse().find((p): p is ToolCallPart => p.type === "tool-call");
  if (last && last.status === "running") return labels.statusRunning(last.name);
  if (run.parts.some((p) => p.type === "reasoning")) return labels.thinking;
  if (run.steps > 1) return labels.statusStep(run.steps);
  return labels.thinking;
}

type LiveState = {
  markdown: ReturnType<typeof newMarkdownStream>;
  thinkingSince?: number;
  thoughtMs?: number;
  text: string;
  quiet: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

/** The turn being written. */
const liveTurn = view<{ env: Env; state: ThreadState; onOpenMemory?: (key: string) => void; key?: string | number }, LiveState>({
  state: () => ({ markdown: newMarkdownStream(), text: "", quiet: false }),
  destroy: (state) => clearTimeout(state.timer),
  render: ({ env, state: thread, onOpenMemory }, state, api) => {
    const { run } = thread;
    const labels = env.labels;
    const running = run.status === "running";
    const text = textOf(run.parts, "text");
    const reasoning = textOf(run.parts, "reasoning");
    if (reasoning) state.thinkingSince ??= Date.now();
    if (text && state.thinkingSince !== undefined) state.thoughtMs ??= Date.now() - state.thinkingSince;
    // The write head blinks only after a short quiet gap: blinking means "open but waiting".
    if (text !== state.text) {
      state.text = text;
      state.quiet = false;
      clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        state.quiet = true;
        api.redraw();
      }, 420);
    }

    const segments = layoutTurn(run.parts, run.cards, { keepEmptyOutputs: true });
    const lastText = [...segments].reverse().find((s) => s.type === "text");
    const calls = run.parts.filter((p): p is ToolCallPart => p.type === "tool-call");
    const results = run.parts.filter((p): p is ToolResultPart => p.type === "tool-result");
    const providerTools = run.parts.flatMap((p) =>
      p.type === "artifact" && p.kind.startsWith("provider-tool:") ? [{ id: p.id, kind: p.kind.slice("provider-tool:".length) }] : [],
    );
    const respond = respondWith(env);
    // A card waiting on the person stays in its own slot and answerable.
    const liveCard = (card: Card) => (card.id === run.pendingCard?.id ? cardView({ env, card, respond }) : cardView({ env, card }));
    const callIds = new Set(calls.map((c) => c.callId));
    const partialTools = run.partialTools ?? {};
    // A call whose arguments are still being written has no tool-call part yet, but already owns an output slot.
    const writing = Object.keys(partialTools).filter((id) => !callIds.has(id));

    const outputOf = (callId: string, correlated: Card[]): VNode | null => {
      const preview = partialTools[callId];
      const loading = run.pendingTools?.[callId]?.loading ?? preview?.loading;
      const surface = correlated.find((card) => (card.spec as { kind?: string }).kind === SURFACE_CARD_KIND);
      let content: Child = null;
      if (surface || (!correlated.length && preview?.partialCard?.kind === SURFACE_CARD_KIND)) {
        // One element from the first streamed part to the finished card, so the interface is not drawn twice.
        const current: Card = surface ?? { id: `partial:${callId}`, callId, spec: preview!.partialCard! };
        content = [cardView({ env, card: current, partial: !surface, key: `surface:${callId}` }), correlated.filter((c) => c !== surface).map(liveCard)];
      } else if (correlated.length) content = correlated.map(liveCard);
      else if (preview?.partialCard) {
        // Keyed apart from the finished card that replaces it, so that card starts fresh.
        content = h(
          "div",
          { key: `partial:${callId}`, class: "sc-cardstream", "aria-busy": true },
          cardView({ env, card: { id: `partial:${callId}`, callId, spec: preview.partialCard }, partial: true }),
        );
      } else if (loading) content = skeleton({ env, hint: loading });
      return content ? h("div", { key: `call:${callId}`, class: "sc-tooloutput", "data-call-id": callId }, content) : null;
    };

    const flow: (VNode | null)[] = segments.map((segment) => {
      if (segment.type === "output") return outputOf(segment.callId, segment.cards);
      if (segment.type === "card") return liveCard(segment.card);
      if (segment !== lastText) return prose({ key: segment.key, env, class: "sc-prose sc-msg__text", html: renderMarkdown(segment.text, env.markdown) });
      return prose({
        key: segment.key,
        env,
        class: `sc-prose sc-msg__text${running ? ` sc-msg__text--streaming sc-msg__text--${state.quiet ? "paused" : "receiving"}` : ""}`,
        // Block by block: settled blocks keep their DOM, and a selection in them, while the tail grows.
        html: renderMarkdownBlocks(segment.text, state.markdown, env.markdown),
      });
    });
    flow.push(...writing.map((callId) => outputOf(callId, [])));
    const drawn = flow.some(Boolean);

    return h(
      "div",
      { class: "sc-msg sc-msg--assistant", "aria-busy": running },
      run.job
        ? h(
            "div",
            { key: "job", class: "sc-jobchip" },
            h("span", { class: "sc-spinner", "aria-hidden": true }),
            " Background job ",
            h("code", { class: "sc-mono" }, `${run.job.handle.id.slice(0, 18)}…`),
            " ",
            h("span", { class: "sc-muted" }, run.job.status),
          )
        : null,
      reasoning ? thinking({ key: "thinking", env, text: reasoning, streaming: !text, elapsedMs: state.thoughtMs }) : null,
      providerTools.length ? providerToolChips(env, providerTools) : null,
      calls.length ? toolActivity({ key: "tools", env, calls, results }) : null,
      flow,
      memoryNotes(results, labels, onOpenMemory, true),
      // The orb carries the wait; the words come from the run's state.
      running && !text && !calls.length && !drawn ? h("div", { key: "status", class: "sc-status", "aria-live": "polite" }, orb({ variant: "S1", pill: true, label: statusLine(run, labels) })) : null,
      // Holds the place of the saved turn's meta row, so the turn does not grow when it is saved.
      text || drawn ? h("div", { key: "reserve", class: "sc-msgmeta sc-msgmeta--reserve", "aria-hidden": true }) : null,
    );
  },
});

/** `Today`, `Yesterday`, or a written date. */
function dayLabel(at: number, labels: Labels): string {
  const d = new Date(at);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(d)) / 86_400_000);
  if (days === 0) return labels.today;
  if (days === 1) return labels.yesterday;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function errorDetail(error: unknown, format?: (error: unknown) => string): string {
  if (format) {
    try {
      return format(error) ?? "";
    } catch {
      return "";
    }
  }
  return error != null ? (error instanceof Error ? error.message : String(error)) : "";
}

/** The host's element, placed and left alone. */
const given = view<{ node: Node; key?: string }, object>({
  state: () => ({}),
  render: () => h("div", { class: "sc-empty", external: true }),
  effect: (el, { node }) => {
    if (el.firstChild !== node) el.replaceChildren(node);
  },
});

function emptyState(env: Env, welcome: Welcome | undefined, busy: boolean): VNode {
  const title = welcome ? welcome.title : env.labels.emptyTitle;
  const text = welcome ? welcome.text : env.labels.emptyDescription;
  return h(
    "div",
    { key: "empty", class: "sc-empty" },
    h(
      "div",
      { class: "sc-emptystate" },
      title ? h("h2", { class: "sc-emptystate__title" }, title) : null,
      text ? h("p", { class: "sc-emptystate__text" }, text) : null,
      welcome?.suggestions?.length
        ? h(
            "ul",
            { class: "sc-suggestions", "aria-label": env.labels.suggestions },
            welcome.suggestions.map((item) => {
              const label = typeof item === "string" ? item : item.label;
              const prompt = typeof item === "string" ? item : (item.prompt ?? item.label);
              return h("li", { key: label }, h("button", { type: "button", class: "sc-suggestion", disabled: busy, onClick: () => void env.client.send(prompt) }, label));
            }),
          )
        : null,
    ),
  );
}

/** Each message's place among its siblings, one pass per draw of the thread. */
function positions(state: ThreadState): (id: string) => { index: number; count: number } {
  return (id) => {
    const siblings = siblingsOf(state.tree as Message[], id);
    return { index: siblings.findIndex((m) => m.id === id), count: siblings.length };
  };
}

type ThreadViewState = {
  /** Following the newest words. Scrolling up lets go. */
  pinned: boolean;
  top: number;
  grown?: ResizeObserver;
  verdicts: Record<string, MessageFeedback>;
  running: boolean;
  announcement: string;
  pendingCard?: string;
  tree?: readonly Message[];
  positions: Map<string, { index: number; count: number }>;
};

export const threadView = view<{ env: Env; state: ThreadState; options: ThreadOptions }, ThreadViewState>({
  state: () => ({ pinned: true, top: 0, verdicts: {}, running: false, announcement: "", positions: new Map() }),
  render: ({ env, state: thread, options }, state, api) => {
    const labels = env.labels;
    const running = isRunning(thread);
    const failed = thread.status === "error";
    // The log stays quiet while an answer streams; this line says that a turn began and that it ended.
    if (running !== state.running) {
      state.running = running;
      state.announcement = running ? labels.responding : failed ? "" : labels.replied;
    }
    // A question the person has to answer is brought into view wherever they had scrolled to.
    const pending = thread.run.pendingCard?.id;
    if (pending && pending !== state.pendingCard) state.pinned = true;
    state.pendingCard = pending;
    // Sibling positions change only with the tree, not with each token.
    if (state.tree !== thread.tree) {
      state.tree = thread.tree;
      state.positions = new Map();
    }
    const find = positions(thread);
    const position = (id: string) => {
      let at = state.positions.get(id);
      if (!at) state.positions.set(id, (at = find(id)));
      return at;
    };

    const onFeedback = options.onFeedback
      ? async (message: Message, value: MessageFeedback | null, detail?: FeedbackDetail) => {
          const before = state.verdicts[message.id];
          const mark = (to: MessageFeedback | null | undefined) => {
            const next = { ...state.verdicts };
            if (to) next[message.id] = to;
            else delete next[message.id];
            state.verdicts = next;
            api.redraw();
          };
          mark(value);
          try {
            await options.onFeedback!(message, value, detail);
          } catch (error) {
            // The host could not keep it: show what was true before, and let a form say why.
            mark(before);
            throw error;
          }
        }
      : undefined;

    // Only the last answer can be retried: retrying rewinds to the last thing the person said.
    const lastAssistant = [...thread.messages].reverse().find((m) => m.role === "assistant")?.id;
    let lastDay = "";
    const problem = failed ? errorDetail(thread.error, options.formatError) : "";
    const live = thread.run.status !== "idle" && thread.run.status !== "done";

    return h(
      "div",
      { class: "sc-threadwrap" },
      h(
        "div",
        {
          class: "sc-thread",
          role: "log",
          "aria-label": labels.thread,
          onScroll: (event: Event) => {
            const el = event.currentTarget as HTMLElement;
            // Only a move up lets go: a card that grows after a scroll also leaves the end far away.
            const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            const pinned = near || (state.pinned && el.scrollTop >= state.top);
            state.top = el.scrollTop;
            if (pinned === state.pinned) return;
            state.pinned = pinned;
            api.redraw();
          },
        },
        thread.temporary
          ? h("p", { key: "temporary", class: "sc-temporary-note", role: "status" }, temporaryIcon(), h("span", null, labels.temporaryChatNote(Boolean(env.client.getConfig().temporaryChat?.persist))))
          : null,
        !thread.messages.length && thread.run.status === "idle" && options.empty !== null
          ? options.empty
            ? given({ key: "empty", node: options.empty })
            : emptyState(env, options.welcome, running)
          : null,
        thread.messages.map((message) => {
          const day = message.createdAt ? dayLabel(message.createdAt, labels) : "";
          const divider = day && day !== lastDay ? day : "";
          if (day) lastDay = day;
          return messageView({
            key: message.id,
            env,
            message,
            state: thread,
            position: position(message.id),
            retry: message.id === lastAssistant && !running,
            feedback: state.verdicts[message.id],
            onFeedback,
            options,
            divider,
          });
        }),
        live ? liveTurn({ key: `live:${thread.run.runId}`, env, state: thread, onOpenMemory: options.onOpenMemory }) : null,
        failed
          ? h(
              "div",
              { key: "error", class: "sc-card sc-card--error", role: "alert" },
              problem || labels.somethingWrong,
              h("div", { class: "sc-card__actions" }, h("button", { type: "button", class: "sc-btn sc-btn--sm", onClick: () => void env.client.regenerate() }, labels.retry)),
            )
          : null,
      ),
      h("div", { class: "sc-sr-only", role: "status", "aria-live": "polite", "data-sc-announcer": true }, state.announcement),
      state.pinned
        ? null
        : h(
            "button",
            {
              type: "button",
              class: "sc-jump",
              onClick: () => {
                state.pinned = true;
                api.redraw();
              },
            },
            chevron(),
            " ",
            labels.latest,
          ),
    );
  },
  effect: (el, _props, state) => {
    const log = el.querySelector<HTMLElement>(":scope > .sc-thread");
    if (!log) return;
    const follow = () => {
      if (state.pinned) log.scrollTop = log.scrollHeight;
    };
    follow();
    // Plots, images and editors take their height after they are drawn.
    if (typeof ResizeObserver !== "function") return;
    state.grown ??= new ResizeObserver(follow);
    for (const child of log.children) state.grown.observe(child);
  },
  destroy: (state) => state.grown?.disconnect(),
});
