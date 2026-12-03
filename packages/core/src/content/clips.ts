// Context clips — things the user pointed at and asked the agent to look at, carried into one request.
//
// A clip is the sibling of a document quote (content/quotes.ts) for what a quote cannot name:
//
//   - an EXCERPT: words the user selected anywhere in the conversation ("Add to chat"), which
//     have no document, revision or block to point back to;
//   - ANNOTATIONS: comments the user pinned on a document in an editor, which are not part of
//     the document's text and so cannot be quoted out of it.
//
// The reasoning in quotes.ts holds for clips unchanged and is not repeated: a clip is part of
// what the user SAID, so it is flattened into the message's own text (it must not go stale
// between turns and must not be droppable under budget pressure) and kept structurally on
// `Message.metadata`, which never reaches a provider, so the chips can be drawn again from
// history. Nothing in the provider adapters changes.
//
// Unlike a quote, a clip needs no store to be checked against: an excerpt is what was on screen,
// an annotation set is what the editor held when the user pressed send.

/** Words the user selected in the conversation and added to the next message. */
export type ExcerptClip = {
  kind: "excerpt";
  /** Stable within a composer, so the same selection added twice is one chip. */
  id: string;
  text: string;
  /** Whose message the words were in, and which one when the host knows. */
  from?: { role: "user" | "assistant"; messageId?: string };
};

/** One comment pinned on a document. */
export type AnnotationMark = {
  id: string;
  /** The comment, in the author's own words. */
  note: string;
  /** The words of the document it is pinned to; absent for a comment on a whole block. */
  quote?: string;
  blockId?: string;
  author?: string;
  /** Replies in the thread, oldest first. */
  replies?: { author?: string; text: string }[];
};

/** The comments pinned on one document, ready to ride with the next message. */
export type AnnotationClip = {
  kind: "annotations";
  /** Stable per document, so a second batch for the same document replaces the first. */
  id: string;
  docId: string;
  title: string;
  /** The document's revision when the comments were gathered, when the editor says. */
  revision?: number;
  marks: AnnotationMark[];
};

export type ContextClip = ExcerptClip | AnnotationClip;

/** Key under `Message.metadata` where clips are stored for re-rendering. */
export const CLIPS_METADATA_KEY = "contextClips";

/** A clip's text is cut here when it is flattened: one selection is context, not a whole document. */
export const MAX_CLIP_CHARS = 8000;

const fence = (text: string) => {
  // The text can itself contain a ``` fence, so the wrapper grows past the longest run inside
  // it rather than truncating or escaping the words the user chose.
  const longest = [...text.matchAll(/`{3,}/g)].reduce((n, m) => Math.max(n, m[0].length), 2);
  return "`".repeat(longest + 1);
};

const clipped = (text: string): string =>
  text.length > MAX_CLIP_CHARS ? `${text.slice(0, MAX_CLIP_CHARS)}\n[cut: the selection is longer than ${MAX_CLIP_CHARS} characters]` : text;

const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");

function formatExcerpt(clip: ExcerptClip): string {
  const source = clip.from?.role === "user" ? "the user's own earlier message" : "an earlier answer in this conversation";
  const body = clipped(clip.text);
  const f = fence(body);
  return `Excerpt the user selected from ${source}:\n${f}text\n${body}\n${f}`;
}

function formatAnnotations(clip: AnnotationClip): string {
  const count = clip.marks.length;
  const where = `${JSON.stringify(clip.title)} (${clip.docId}${clip.revision === undefined ? "" : ` v${clip.revision}`})`;
  const lines = clip.marks.map((mark, i) => {
    const on = mark.quote ? `On "${oneLine(clipped(mark.quote))}"` : mark.blockId ? `On block ${mark.blockId}` : "On the document";
    const block = mark.quote && mark.blockId ? ` (block ${mark.blockId})` : "";
    const who = mark.author ? ` — ${mark.author}` : "";
    const replies = (mark.replies ?? []).map((r) => `\n   Reply${r.author ? ` from ${r.author}` : ""}: ${oneLine(r.text)}`).join("");
    return `${i + 1}. ${on}${block}: ${oneLine(clipped(mark.note))}${who}${replies}`;
  });
  return (
    `The user pinned ${count === 1 ? "1 annotation" : `${count} annotations`} on the document ${where}. ` +
    `They are comments about places in the document, not part of its text:\n${lines.join("\n")}`
  );
}

/** Render clips as the prefix of the user's message. */
export function formatClips(clips: readonly ContextClip[]): string {
  return clips
    .filter((c) => (c.kind === "excerpt" ? c.text.trim() : c.marks.length > 0))
    .map((c) => (c.kind === "excerpt" ? formatExcerpt(c) : formatAnnotations(c)))
    .join("\n\n");
}

/** Prefix `text` with the clips, keeping a blank line between them. */
export function withClips(text: string, clips: readonly ContextClip[]): string {
  const prefix = formatClips(clips);
  if (!prefix) return text;
  return text.trim() ? `${prefix}\n\n${text}` : prefix;
}

/**
 * The user's own words, with the clips' prefix taken off: what a message bubble shows beside the
 * chips. A text that does not start with exactly what `withClips` would have written (an edited
 * message, a thread from before clips) comes back unchanged.
 */
export function stripClips(text: string, clips: readonly ContextClip[]): string {
  const prefix = formatClips(clips);
  if (!prefix || !text.startsWith(prefix)) return text;
  return text.slice(prefix.length).replace(/^\n+/, "");
}

/** Read clips back off a message, for re-rendering the chips in history. */
export function clipsOf(metadata: Record<string, unknown> | undefined): ContextClip[] {
  const raw = metadata?.[CLIPS_METADATA_KEY];
  if (!Array.isArray(raw)) return [];
  // History is data from storage: keep only what has the shape the chips are drawn from.
  return raw.filter((c): c is ContextClip => {
    if (!c || typeof c !== "object") return false;
    const clip = c as Record<string, unknown>;
    if (clip.kind === "excerpt") return typeof clip.id === "string" && typeof clip.text === "string";
    if (clip.kind === "annotations") {
      return typeof clip.id === "string" && typeof clip.docId === "string" && typeof clip.title === "string" && Array.isArray(clip.marks);
    }
    return false;
  });
}

/** The words a chip shows for a clip. Plain text, one line, cut to `limit` characters. */
export function clipPreview(clip: ContextClip, limit = 90): string {
  const text =
    clip.kind === "excerpt"
      ? clip.text
      : clip.marks
          .map((m) => m.note)
          .filter(Boolean)
          .join(" · ");
  const flat = oneLine(text);
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}
