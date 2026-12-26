import { describe, expect, it } from "vitest";
import { watchKeyboardViewport, type KeyboardViewport } from "./keyboard-viewport.js";

function page() {
  const doc = Object.assign(new EventTarget(), { activeElement: null as unknown });
  const vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
  const win = Object.assign(new EventTarget(), {
    visualViewport: vv,
    document: doc,
    requestAnimationFrame: (f: () => void) => (f(), 0),
    cancelAnimationFrame: () => {},
  });
  const seen: KeyboardViewport[] = [];
  const stop = watchKeyboardViewport((v) => seen.push(v), win as unknown as Window);
  const set = (next: Partial<typeof vv>, focus: unknown = doc.activeElement) => {
    Object.assign(vv, next);
    doc.activeElement = focus;
    vv.dispatchEvent(new Event("resize"));
    return seen.at(-1)!;
  };
  return { seen, set, stop };
}
const field = { tagName: "TEXTAREA" };

describe("watchKeyboardViewport", () => {
  it("reads a big shrink while typing as the keyboard, and follows the pan", () => {
    const { set } = page();
    expect(set({ height: 760 }, field).keyboardOpen).toBe(false);
    expect(set({ height: 470, offsetTop: 40 })).toEqual({ height: 470, offsetTop: 40, keyboardOpen: true });
    expect(set({ height: 800, offsetTop: 0 }, null).keyboardOpen).toBe(false);
  });

  it("does not take a shrink with nothing focused, or a pinch zoom, for a keyboard", () => {
    const { set } = page();
    expect(set({ height: 500 }, { tagName: "BUTTON" }).keyboardOpen).toBe(false);
    expect(set({ height: 250, scale: 2, offsetTop: 90 }, field)).toEqual({ height: 500, offsetTop: 0, keyboardOpen: false });
  });

  it("says nothing when nothing changed, and stops", () => {
    const { seen, set, stop } = page();
    set({ height: 800 });
    expect(seen).toHaveLength(1);
    stop();
    set({ height: 300 }, field);
    expect(seen).toHaveLength(1);
  });

  it("is quiet where there is no visual viewport", () => {
    expect(() => watchKeyboardViewport(() => {}, undefined)()).not.toThrow();
  });
});
