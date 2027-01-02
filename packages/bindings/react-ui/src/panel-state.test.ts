import { describe, expect, it } from "vitest";
import type { Card } from "@supersolutions/super-harness-core";
import { initialPanelState, panelReducer, type PanelAction, type PanelState } from "./panel-state.js";

const card = (id: string, title = id): Card => ({ id, placement: "panel", spec: { kind: "x.board", title } }) as unknown as Card;
const run = (state: PanelState, ...actions: PanelAction[]) => actions.reduce(panelReducer, state);
const ids = (s: PanelState) => s.cards.map((c) => c.id);

describe("panel without tabs", () => {
  it("shows one card at a time: a new one replaces the old", () => {
    const s = run(initialPanelState(null), { type: "open", card: card("a"), tabs: false }, { type: "open", card: card("b"), tabs: false });
    expect(ids(s)).toEqual(["b"]);
    expect(s.activeId).toBe("b");
  });
  it("forgets the card when it closes", () => {
    expect(run(initialPanelState(card("a")), { type: "close", tabs: false })).toEqual({ cards: [], activeId: null, unseen: [] });
  });
});

describe("panel with tabs", () => {
  const open = (...names: string[]) => run(initialPanelState(null), ...names.map((n): PanelAction => ({ type: "open", card: card(n), tabs: true })));

  it("keeps every card, the last opened is active", () => {
    const s = open("a", "b", "c");
    expect(ids(s)).toEqual(["a", "b", "c"]);
    expect(s.activeId).toBe("c");
  });
  it("opening a card that is already a tab revises it in place and activates it", () => {
    const s = run(open("a", "b"), { type: "open", card: card("a", "A, revised"), tabs: true });
    expect(ids(s)).toEqual(["a", "b"]);
    expect(s.activeId).toBe("a");
    expect((s.cards[0]!.spec as { title: string }).title).toBe("A, revised");
  });
  it("closing the panel keeps the tabs; select brings it back", () => {
    const closed = run(open("a", "b"), { type: "close", tabs: true });
    expect(closed.activeId).toBeNull();
    expect(ids(closed)).toEqual(["a", "b"]);
    expect(run(closed, { type: "select", id: "a" }).activeId).toBe("a");
  });
  it("select ignores an id that is not a tab", () => {
    const s = open("a");
    expect(run(s, { type: "select", id: "zzz" })).toBe(s);
  });
  it("closing the active tab hands over to the one on its right, else on its left, else closes", () => {
    expect(run(open("a", "b", "c"), { type: "select", id: "b" }, { type: "closeTab", id: "b" }).activeId).toBe("c");
    expect(run(open("a", "b", "c"), { type: "closeTab", id: "c" }).activeId).toBe("b");
    const last = run(open("a"), { type: "closeTab", id: "a" });
    expect(last).toEqual({ cards: [], activeId: null, unseen: [] });
  });
  it("closing another tab does not move the active one", () => {
    const s = run(open("a", "b", "c"), { type: "closeTab", id: "a" });
    expect(s.activeId).toBe("c");
    expect(ids(s)).toEqual(["b", "c"]);
  });
  it("closing a tab that is not there changes nothing", () => {
    const s = open("a");
    expect(run(s, { type: "closeTab", id: "nope" })).toBe(s);
  });
});

describe("cards that arrive by themselves", () => {
  it("the one that may open takes the active slot", () => {
    const s = run(initialPanelState(card("a")), { type: "arrive", open: card("b"), waiting: [], tabs: true });
    expect(s.activeId).toBe("b");
    expect(ids(s)).toEqual(["a", "b"]);
  });
  it("the ones that wait join the tabs marked unseen and leave what is being read alone", () => {
    const s = run(initialPanelState(card("a")), { type: "arrive", waiting: [card("b"), card("c")], tabs: true });
    expect(s.activeId).toBe("a");
    expect(ids(s)).toEqual(["a", "b", "c"]);
    expect(s.unseen).toEqual(["b", "c"]);
  });
  it("looking at an unseen tab clears its mark, and so does closing it", () => {
    const waiting = run(initialPanelState(card("a")), { type: "arrive", waiting: [card("b"), card("c")], tabs: true });
    expect(run(waiting, { type: "select", id: "b" }).unseen).toEqual(["c"]);
    expect(run(waiting, { type: "closeTab", id: "c" }).unseen).toEqual(["b"]);
  });
  it("a waiting card already in the tabs is not added twice", () => {
    const s = run(initialPanelState(card("a")), { type: "arrive", waiting: [card("a")], tabs: true });
    expect(ids(s)).toEqual(["a"]);
    expect(s.unseen).toEqual([]);
  });
});

describe("a card revised by the client", () => {
  it("takes its new content and keeps its slot", () => {
    const a = card("a");
    const s = run(initialPanelState(a), { type: "refresh", latest: [card("a", "new")] });
    expect((s.cards[0]!.spec as { title: string }).title).toBe("new");
    expect(s.activeId).toBe("a");
  });
  it("returns the same state when nothing changed, so nothing is drawn again", () => {
    const a = card("a");
    const s = initialPanelState(a);
    expect(run(s, { type: "refresh", latest: [a, card("other")] })).toBe(s);
  });
});
