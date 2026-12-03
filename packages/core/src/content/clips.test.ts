import { describe, expect, it } from "vitest";
import {
  CLIPS_METADATA_KEY,
  MAX_CLIP_CHARS,
  clipPreview,
  clipsOf,
  formatClips,
  stripClips,
  withClips,
  type AnnotationClip,
  type ExcerptClip,
} from "./clips.js";

const excerpt = (over: Partial<ExcerptClip> = {}): ExcerptClip => ({
  kind: "excerpt",
  id: "e1",
  text: "FIPS 205 is a stateless hash-based signature.",
  from: { role: "assistant", messageId: "m1" },
  ...over,
});

const annotations = (over: Partial<AnnotationClip> = {}): AnnotationClip => ({
  kind: "annotations",
  id: "doc_1",
  docId: "doc_1",
  title: "Vendor review",
  revision: 4,
  marks: [{ id: "a1", note: "Is this cap per claim or aggregate?", quote: "liability cap is 12 months", blockId: "b7", author: "zou" }],
  ...over,
});

describe("context clips", () => {
  it("flattens an excerpt as fenced text the model can tell from the user's own words", () => {
    const out = formatClips([excerpt()]);
    expect(out).toContain("an earlier answer in this conversation");
    expect(out).toContain("```text\nFIPS 205 is a stateless hash-based signature.\n```");
  });

  it("says whose words an excerpt is when the user selected their own message", () => {
    expect(formatClips([excerpt({ from: { role: "user" } })])).toContain("the user's own earlier message");
  });

  it("grows the fence past one inside the selection instead of corrupting it", () => {
    const out = formatClips([excerpt({ text: "run:\n```sh\nls\n```" })]);
    expect(out).toContain("````text");
    expect(out).toContain("```sh");
    expect(out.trimEnd().endsWith("````")).toBe(true);
  });

  it("cuts a very long selection and says so", () => {
    const out = formatClips([excerpt({ text: "x".repeat(MAX_CLIP_CHARS + 500) })]);
    expect(out).toContain(`[cut: the selection is longer than ${MAX_CLIP_CHARS} characters]`);
    expect(out).not.toContain("x".repeat(MAX_CLIP_CHARS + 1));
  });

  it("names the document, revision, place and comment of an annotation, and says it is not document text", () => {
    const out = formatClips([annotations()]);
    expect(out).toContain('1 annotation on the document "Vendor review" (doc_1 v4)');
    expect(out).toContain('On "liability cap is 12 months" (block b7): Is this cap per claim or aggregate? — zou');
    expect(out).toContain("not part of its text");
  });

  it("counts annotations and carries the replies of a thread", () => {
    const out = formatClips([
      annotations({
        marks: [
          { id: "a1", note: "First", replies: [{ author: "agent", text: "Answered in section 3." }] },
          { id: "a2", note: "Second", blockId: "b9" },
        ],
      }),
    ]);
    expect(out).toContain("2 annotations");
    expect(out).toContain("1. On the document: First");
    expect(out).toContain("Reply from agent: Answered in section 3.");
    expect(out).toContain("2. On block b9: Second");
  });

  it("leaves out a clip with nothing in it", () => {
    expect(formatClips([excerpt({ text: "   " }), annotations({ marks: [] })])).toBe("");
  });

  it("puts the clips before the user's words with a blank line between", () => {
    const out = withClips("what does this mean?", [excerpt()]);
    expect(out.endsWith("\n\nwhat does this mean?")).toBe(true);
    expect(withClips("   ", [excerpt()])).toBe(formatClips([excerpt()]));
    expect(withClips("hello", [])).toBe("hello");
  });

  it("takes the prefix off again, so a bubble shows only what the user wrote", () => {
    const clips = [excerpt(), annotations()];
    expect(stripClips(withClips("what does this mean?", clips), clips)).toBe("what does this mean?");
    expect(stripClips(withClips("", clips), clips)).toBe("");
  });

  it("leaves a text alone when it does not start with the clips' prefix", () => {
    expect(stripClips("an edited message", [excerpt()])).toBe("an edited message");
    expect(stripClips("hello", [])).toBe("hello");
  });

  it("reads clips back from message metadata and drops what is not a clip", () => {
    const good = [excerpt(), annotations()];
    expect(clipsOf({ [CLIPS_METADATA_KEY]: good })).toEqual(good);
    expect(clipsOf({ [CLIPS_METADATA_KEY]: [{ kind: "excerpt" }, null, 3, { kind: "other" }, ...good] })).toEqual(good);
    expect(clipsOf(undefined)).toEqual([]);
    expect(clipsOf({ [CLIPS_METADATA_KEY]: "nope" })).toEqual([]);
  });

  it("previews a clip on one line", () => {
    expect(clipPreview(excerpt({ text: "line one\n\n  line two" }))).toBe("line one line two");
    expect(clipPreview(excerpt({ text: "a".repeat(200) }), 20)).toHaveLength(20);
    expect(clipPreview(annotations({ marks: [{ id: "1", note: "One" }, { id: "2", note: "Two" }] }))).toBe("One · Two");
  });
});
