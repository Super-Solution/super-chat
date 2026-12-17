// A reader's verdict on an answer, in the shape a product stores and counts.
//
// The thumbs (`MessageFeedback`) say good or bad. A product that wants to improve from them also wants to know WHY, from
// a short fixed list it can count, an optional note, and whether the team may read the question and answer behind the
// verdict. This is only the data and the one rule that keeps it clean; where it is sent and kept is the host's.

/** One reason a reader can pick for a bad answer. `key` is what is counted; `label` is what the reader sees. */
export type FeedbackReason = { key: string; label: string };

/** What a reader said when they marked an answer bad. */
export type FeedbackDetail = {
  /** Keys from the host's reason list, each at most once, in the order the reader picked them. */
  reasons: string[];
  /** Free words, trimmed and cut to `FEEDBACK_NOTE_LIMIT`. */
  note: string;
  /** The reader agreed that the team may read this question and its answer. Starts false and is only ever the reader's own choice. */
  share: boolean;
};

/** The longest note kept, in characters. A form cuts typing at this, so a long note is not refused after the reader pressed send. */
export const FEEDBACK_NOTE_LIMIT = 1000;

export type FeedbackVerdict = { value: "up" | "down" } & FeedbackDetail;

/**
 * The verdict a host should store. An up verdict carries nothing but itself: no reasons, no note, no consent, whatever was
 * passed. A down verdict keeps only the reasons the host offered (`allowed`, when given; unknown keys are dropped, not
 * trusted), once each, the trimmed note, and `share` only when it is exactly `true`.
 */
export function normalizeFeedback(value: "up" | "down", detail?: Partial<FeedbackDetail>, allowed?: readonly string[]): FeedbackVerdict {
  if (value === "up") return { value, reasons: [], note: "", share: false };
  const known = allowed ? new Set(allowed) : undefined;
  const reasons = [...new Set((detail?.reasons ?? []).filter((r): r is string => typeof r === "string" && r !== "" && (!known || known.has(r))))];
  const note = typeof detail?.note === "string" ? Array.from(detail.note.trim()).slice(0, FEEDBACK_NOTE_LIMIT).join("") : "";
  return { value, reasons, note, share: detail?.share === true };
}
