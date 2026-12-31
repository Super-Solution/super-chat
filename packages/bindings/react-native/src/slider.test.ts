import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({ PanResponder: {}, View: "View" }));
vi.mock("./theme.js", () => ({ NO_SELECT: {}, useChatLayout: () => ({ touchTarget: 44 }) }));
const { sliderValue } = await import("./slider.js");

describe("where a finger on the track lands", () => {
  it("snaps to a step and reaches both ends", () => {
    expect(sliderValue(0, 200, 0, 10, 3)).toBe(0);
    expect(sliderValue(80, 200, 0, 10, 3)).toBe(3);
    expect(sliderValue(200, 200, 0, 10, 3)).toBe(10);
    expect(sliderValue(-40, 200, 5, 10, 1)).toBe(5);
    expect(sliderValue(999, 200, 5, 10, 1)).toBe(10);
    expect(sliderValue(10, 0, 5, 10, 1)).toBe(5);
    expect(sliderValue(100, 200, 0, 1, 0.1)).toBe(0.5);
  });
});
