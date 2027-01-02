// The form that opens when a reader marks an answer bad: the host's reasons, an optional note, and, only if the host
// asks, a consent that starts unchecked and that only the reader checks.

import { FEEDBACK_NOTE_LIMIT, normalizeFeedback, type FeedbackDetail, type FeedbackReason, type Message } from "@supersolutions/super-harness-core";
import { feedbackFormLabelsEn, type FeedbackFormLabels } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";

/** What a host passes (`feedbackForm`) to turn the bad thumb into a form. */
export type FeedbackFormConfig = {
  /** The reasons offered, in the order shown. */
  reasons: readonly FeedbackReason[];
  /** Show the free note. Default true. */
  note?: boolean;
  /** Ask whether the team may read this question and answer. Absent: not asked, and `share` is always false. */
  share?: { label: string; hint?: string };
  /** What the reader said before, to start the form from. */
  initial?: (message: Message) => FeedbackDetail | undefined;
  labels?: Partial<FeedbackFormLabels>;
};

type Props = {
  config: FeedbackFormConfig;
  initial?: FeedbackDetail;
  /** May reject: the form stays open and shows the error's message. */
  onSubmit: (detail: FeedbackDetail) => void | Promise<void>;
  onCancel: () => void;
  /** Present when an earlier bad verdict exists. */
  onTakeBack?: () => void | Promise<void>;
  key?: string;
};

type State = { picked: readonly string[]; note: string; share: boolean; busy: boolean; problem?: string };

export const feedbackForm = view<Props, State>({
  state: ({ initial }) => ({ picked: initial?.reasons ?? [], note: initial?.note ?? "", share: initial?.share ?? false, busy: false }),
  render: ({ config, onSubmit, onCancel, onTakeBack }, state, api): VNode => {
    const words = { ...feedbackFormLabelsEn, ...config.labels };
    const withNote = config.note !== false;
    const run = async (work: () => void | Promise<void>) => {
      state.busy = true;
      state.problem = undefined;
      api.redraw();
      try {
        await work();
      } catch (error) {
        state.problem = error instanceof Error && error.message ? error.message : words.failed;
      } finally {
        state.busy = false;
        api.redraw();
      }
    };
    const submit = (event: Event) => {
      event.preventDefault();
      const { reasons, note, share } = normalizeFeedback(
        "down",
        { reasons: [...state.picked], note: withNote ? state.note : "", share: config.share ? state.share : false },
        config.reasons.map((r) => r.key),
      );
      void run(() => onSubmit({ reasons, note, share }));
    };
    const button = (label: string, props: Record<string, unknown>) => h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm", disabled: state.busy, ...props }, label);
    return h(
      "form",
      { class: "sc-feedback-form", onSubmit: submit, "aria-busy": state.busy },
      h(
        "fieldset",
        { class: "sc-feedback-form__reasons" },
        h("legend", null, words.reasons),
        config.reasons.map((r) =>
          h(
            "label",
            { key: r.key, class: "sc-feedback-form__choice" },
            h("input", {
              type: "checkbox",
              checked: state.picked.includes(r.key),
              onChange: (event: Event) => {
                state.picked = (event.target as HTMLInputElement).checked ? [...state.picked, r.key] : state.picked.filter((k) => k !== r.key);
                api.redraw();
              },
            }),
            h("span", null, r.label),
          ),
        ),
      ),
      withNote
        ? h(
            "label",
            { key: "note", class: "sc-feedback-form__note" },
            h("span", null, words.note),
            h("textarea", { value: state.note, maxlength: FEEDBACK_NOTE_LIMIT, rows: 3, onInput: (event: Event) => (state.note = (event.target as HTMLTextAreaElement).value) }),
          )
        : null,
      config.share
        ? h(
            "label",
            { key: "share", class: "sc-feedback-form__share" },
            h("input", { type: "checkbox", checked: state.share, onChange: (event: Event) => (state.share = (event.target as HTMLInputElement).checked) }),
            h("span", null, config.share.label, config.share.hint ? h("small", { class: "sc-muted" }, config.share.hint) : null),
          )
        : null,
      state.problem ? h("p", { key: "problem", class: "sc-feedback-form__problem sc-tone--negative", role: "alert" }, state.problem) : null,
      h(
        "div",
        { class: "sc-feedback-form__actions" },
        h("button", { type: "submit", class: "sc-btn sc-btn--sm", disabled: state.busy }, words.send),
        button(words.cancel, { onClick: onCancel }),
        onTakeBack ? button(words.takeBack, { onClick: () => void run(onTakeBack) }) : null,
      ),
    );
  },
});
