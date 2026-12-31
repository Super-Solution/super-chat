import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({}));
vi.mock("./card.js", () => ({ CardHost: () => null }));
vi.mock("./theme.js", () => ({ useChatLayout: () => ({}), useChatTheme: () => ({}) }));
const { SHEET, sheetAfterDrag } = await import("./panel.js");

describe("dragging the card panel", () => {
  it("grows, shrinks, stops at its limits and closes when pulled far down", () => {
    expect(sheetAfterDrag(0.6, -200, 800)).toBeCloseTo(0.85);
    expect(sheetAfterDrag(0.6, -800, 800)).toBe(SHEET.max);
    expect(sheetAfterDrag(0.6, 160, 800)).toBeCloseTo(0.4);
    expect(sheetAfterDrag(0.6, 260, 800)).toBe(SHEET.min);
    expect(sheetAfterDrag(0.6, 400, 800)).toBeNull();
  });
});
