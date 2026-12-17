"use client";

// The form that opens when a reader marks an answer bad: which of the host's fixed reasons apply (so they can be
// counted), an optional note, and, only if the host asks for it, a consent to let the team read the question and the
// answer. Thread shows it under the thumbs when it is given `feedbackForm`; it can also be drawn on its own.
//
// Two rules: the consent starts unchecked and only the reader checks it, and the form never decides what happens to the
// verdict: it hands a `FeedbackDetail` to the host and says what went wrong if the host refuses.

import { useState, type FormEvent } from "react";
import { FEEDBACK_NOTE_LIMIT, normalizeFeedback, type FeedbackDetail, type FeedbackReason, type Message } from "@supersolutions/super-chat-core";

export type FeedbackFormLabels = {
  /** The heading of the reasons. */
  reasons: string;
  note: string;
  send: string;
  cancel: string;
  /** Withdraws an earlier bad verdict; shown only when there is one. */
  takeBack: string;
  /** Shown when the host's callback failed and gave no words of its own. */
  failed: string;
};

export const feedbackFormLabelsEn: FeedbackFormLabels = {
  reasons: "What was wrong? (pick any)",
  note: "Anything to add? (optional)",
  send: "Send",
  cancel: "Cancel",
  takeBack: "Take back",
  failed: "Not sent. Please try again.",
};

export const feedbackFormLabelsZhTW: FeedbackFormLabels = {
  reasons: "哪裡有問題？（可複選）",
  note: "想補充的話（選填）",
  send: "送出",
  cancel: "取消",
  takeBack: "收回",
  failed: "沒有送出，請稍後再試",
};

/** What a host gives `Thread` (`feedbackForm`) to turn the bad thumb into a form. */
export type FeedbackFormConfig = {
  /** The reasons offered, in the order shown. Required: a form with nothing to pick is just a note box. */
  reasons: readonly FeedbackReason[];
  /** Show the free note. Default true. */
  note?: boolean;
  /**
   * Ask whether the team may read this question and answer. Absent means the form does not ask and `share` is always false.
   * `label` is the words of the consent, `hint` what happens if it is left unchecked.
   */
  share?: { label: string; hint?: string };
  /** What the reader said before, to start the form from. */
  initial?: (message: Message) => FeedbackDetail | undefined;
  labels?: Partial<FeedbackFormLabels>;
};

export type FeedbackFormProps = {
  reasons: readonly FeedbackReason[];
  note?: boolean;
  share?: { label: string; hint?: string };
  initial?: FeedbackDetail;
  labels?: Partial<FeedbackFormLabels>;
  /** Gets the detail already normalized (`normalizeFeedback`). May reject: the form stays open and shows the error's message. */
  onSubmit: (detail: FeedbackDetail) => void | Promise<void>;
  onCancel: () => void;
  /** Present when an earlier bad verdict exists: adds a Take back button. */
  onTakeBack?: () => void | Promise<void>;
  className?: string;
};

export function FeedbackForm({ reasons, note: withNote = true, share, initial, labels, onSubmit, onCancel, onTakeBack, className }: FeedbackFormProps) {
  const words = { ...feedbackFormLabelsEn, ...labels };
  const [picked, setPicked] = useState<string[]>(initial?.reasons ?? []);
  const [text, setText] = useState(initial?.note ?? "");
  const [agreed, setAgreed] = useState(initial?.share ?? false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (work: () => void | Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : words.failed);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { reasons: kept, note, share: consent } = normalizeFeedback("down", { reasons: picked, note: withNote ? text : "", share: share ? agreed : false }, reasons.map((r) => r.key));
    void run(() => onSubmit({ reasons: kept, note, share: consent }));
  };

  return (
    <form className={`sc-feedback-form${className ? ` ${className}` : ""}`} onSubmit={submit} aria-busy={busy}>
      <fieldset className="sc-feedback-form__reasons">
        <legend>{words.reasons}</legend>
        {reasons.map((r) => (
          <label key={r.key} className="sc-feedback-form__choice">
            <input type="checkbox" checked={picked.includes(r.key)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.key] : picked.filter((k) => k !== r.key))} />
            <span>{r.label}</span>
          </label>
        ))}
      </fieldset>
      {withNote ? (
        <label className="sc-feedback-form__note">
          <span>{words.note}</span>
          <textarea value={text} maxLength={FEEDBACK_NOTE_LIMIT} rows={3} onChange={(e) => setText(e.target.value)} />
        </label>
      ) : null}
      {share ? (
        <label className="sc-feedback-form__share">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>
            {share.label}
            {share.hint ? <small className="sc-muted">{share.hint}</small> : null}
          </span>
        </label>
      ) : null}
      {problem ? (
        <p className="sc-feedback-form__problem sc-tone--negative" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="sc-feedback-form__actions">
        <button type="submit" className="sc-btn sc-btn--sm" disabled={busy}>
          {words.send}
        </button>
        <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm" disabled={busy} onClick={onCancel}>
          {words.cancel}
        </button>
        {onTakeBack ? (
          <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm" disabled={busy} onClick={() => void run(onTakeBack)}>
            {words.takeBack}
          </button>
        ) : null}
      </div>
    </form>
  );
}
