import { describe, expect, it } from "vitest";
import { assistantMessage, userMessage } from "../content/parts.js";
import type { ContentPart, Message } from "../content/types.js";
import { checkCitations } from "./citation-check.js";

const card = (id: string, items: unknown[]) => ({ kind: "citations", id, items });
const turn = (...parts: ContentPart[]): Message => ({ id: `a${Math.random()}`, role: "assistant", parts });
const call = (callId: string, spec: unknown): ContentPart => ({ type: "tool-call", callId, name: "visualize", input: { kind: "citations", spec }, status: "done" });
const stored = (spec: unknown): ContentPart => ({ type: "artifact", id: "c1", kind: "card:citations", data: spec });

const law = { id: "civil-184", title: "Civil Code art. 184", url: "https://example.test/184" };
const made = { title: "A ruling nobody looked up" };

describe("checkCitations", () => {
  it("lands a marker on a card from this turn's call or an earlier stored card, by id or number", () => {
    const messages = [userMessage("q1"), turn(stored(card("old", [law]))), userMessage("q2"), turn(call("t1", card("src", [law, made])))];
    const out = checkCitations("A [[1]](ref:old?cite=civil-184) and B [[2]](ref:src?cite=2). Again [[1]](ref:old?cite=civil-184).", messages);
    expect(out.cited.map((c) => c.item.title)).toEqual([law.title, made.title]);
    expect(out.invalid).toEqual([]);
  });

  it("names the markers that land on nothing, and leaves other cards' links and code alone", () => {
    const messages = [userMessage("q"), turn(call("t1", card("src", [law])))];
    const answer = "[[1]](ref:src?cite=7) [[2]](ref:nope?cite=1) [x](ref:src?cite=%) [chart](ref:chart1?key=a) `[[3]](ref:no?cite=1)`";
    expect(checkCitations(answer, messages).invalid).toEqual([
      { href: "ref:src?cite=7", reason: "no-source" },
      { href: "ref:nope?cite=1", reason: "no-card" },
      { href: "ref:src?cite=%", reason: "bad-ref" },
    ]);
  });

  it("does not count a card the tool refused", () => {
    const messages = [
      userMessage("q"),
      turn(call("t1", card("src", [law])), { type: "tool-result", callId: "t1", name: "visualize", output: {}, failure: "invalid-input" }),
    ];
    expect(checkCitations("[[1]](ref:src?cite=1)", messages).invalid[0]!.reason).toBe("no-card");
  });

  it("lists this turn's sources nobody looked up, not an old turn's", () => {
    const messages = [userMessage("q1"), turn(stored(card("old", [made]))), userMessage("q2"), turn(call("t1", card("src", [law, made])))];
    const known = (s: { url?: string }) => s.url === law.url;
    expect(checkCitations("no markers", messages, { known }).unverified).toEqual([made]);
    expect(checkCitations("no markers", [...messages, userMessage("q3"), assistantMessage("ok")], { known }).unverified).toEqual([]);
  });
});
