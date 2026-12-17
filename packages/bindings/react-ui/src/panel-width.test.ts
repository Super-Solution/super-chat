import { describe, expect, it } from "vitest";
import { CHAT_PANEL_DEFAULT_WIDTH, CHAT_PANEL_MAX_WIDTH, CHAT_PANEL_MIN_WIDTH, clampChatPanelWidth } from "./panel.js";

describe("clampChatPanelWidth", () => {
  it("holds a width between the narrowest and the widest", () => {
    expect(clampChatPanelWidth(10)).toBe(CHAT_PANEL_MIN_WIDTH);
    expect(clampChatPanelWidth(99)).toBe(CHAT_PANEL_MAX_WIDTH);
    expect(clampChatPanelWidth(50)).toBe(50);
    expect(clampChatPanelWidth(33.34)).toBe(33.3);
  });
  it("reads a stored string, and falls back to the default for anything that is not a number", () => {
    expect(clampChatPanelWidth("45")).toBe(45);
    for (const bad of [null, undefined, "", "wide", NaN, Infinity, {}]) expect(clampChatPanelWidth(bad)).toBe(CHAT_PANEL_DEFAULT_WIDTH);
  });
});
