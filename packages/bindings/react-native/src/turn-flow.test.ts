import { describe, expect, it } from "vitest";
import type { Card, ContentPart } from "@supersolutions/super-harness-core";
import { savedCards, turnFlow } from "./turn-flow.js";

const lead: ContentPart = { type: "text", text: "Before" };
const tail: ContentPart = { type: "text", text: "After" };
const call: ContentPart = { type: "tool-call", callId: "lookup", name: "Lookup", status: "running", input: null };
const action = { cardId: "card-result", callId: "lookup", kind: "callout", type: "dismiss" as const, at: 412 };
const card: Card = { id: "card-result", callId: "lookup", spec: { kind: "callout", title: "Result", body: "Value", tone: "info" } };
const preview = { ...card.spec, title: "Partial" };
const partialTools = { lookup: { callId: "lookup", name: "Lookup", partialInput: {}, partialCard: preview } };

describe("native turn layout", () => {
  it("keeps one ordered slot from streaming arguments through the final card and saved turn", () => {
    const pending = turnFlow([lead], [], { pendingTools: {}, partialTools });
    expect(pending).toMatchObject([
      { type: "text", key: "text:0", text: "Before" },
      { type: "output", key: "call:lookup", status: "pending", preview },
    ]);

    const active = turnFlow([lead, call, tail], [], { pendingTools: {}, partialTools });
    expect(active).toMatchObject([
      { type: "text", key: "text:0" },
      { type: "output", key: "call:lookup", status: "running", preview },
      { type: "text", key: "text:1", text: "After" },
    ]);

    const result: ContentPart = { type: "tool-result", callId: "lookup", name: "Lookup", output: { ok: true } };
    const settled = turnFlow([lead, call, result, tail], [card], { pendingTools: {}, partialTools });
    const saved = turnFlow([lead, call, result, tail], [card]);
    expect(settled).toEqual(saved);
    expect(settled[1]).toMatchObject({ type: "output", key: "call:lookup", status: "done", cards: [card], result });
    expect(settled[1]).not.toMatchObject({ preview });
  });

  it("keeps a suspended decision visible and reports outcomes including result-only history", () => {
    const result: ContentPart = { type: "tool-result", callId: "lookup", name: "Lookup", output: null, failure: "denied" };
    expect(turnFlow([call], [], { pendingTools: {}, pendingCard: card })).toMatchObject([
      { type: "output", key: "call:lookup", status: "awaiting-approval", cards: [card] },
    ]);
    expect(turnFlow([lead, result, tail], [])).toMatchObject([
      { type: "text", text: "Before" },
      { type: "output", key: "call:lookup", status: "denied", result },
      { type: "text", text: "After" },
    ]);
    expect(turnFlow([call], [])).toMatchObject([{ type: "output", status: "interrupted" }]);
  });

  it("uses provisional and resolved loading hints in the same output slot", () => {
    const provisional = { kind: "generic", label: "Preparing query" } as const;
    const resolved = { kind: "chart", label: "Building chart" } as const;
    const partial = { ...partialTools.lookup, partialCard: undefined, loading: provisional };
    expect(turnFlow([], [], { pendingTools: {}, partialTools: { lookup: partial } })).toMatchObject([
      { key: "call:lookup", status: "pending", loading: provisional },
    ]);
    expect(turnFlow([call], [], { pendingTools: {
      lookup: { callId: "lookup", name: "Lookup", loading: resolved },
    }, partialTools: { lookup: partial } })).toMatchObject([
      { key: "call:lookup", status: "running", loading: resolved },
    ]);
  });

  it("preserves saved action and panel placement and routes invalid artifacts to the card fallback", () => {
    const parts: ContentPart[] = [
      { type: "artifact", id: card.id, kind: "card:callout", data: card.spec, callId: "lookup", placement: "panel", action },
      { type: "artifact", id: "broken", kind: "card:table", title: "Broken chart", data: [] },
    ];
    expect(savedCards(parts)).toMatchObject([
      { ...card, action, placement: "panel" },
      { id: "broken", spec: { kind: "", title: "Broken chart" } },
    ]);
  });
});
