import { describe, expect, it } from "vitest";
import { nativeLabels } from "./labels.js";

describe("nativeLabels", () => {
  it("picks Traditional Chinese by locale and lets the host override", () => {
    expect(nativeLabels("zh-TW").threads.newThread).toBe("新對話");
    expect(nativeLabels("zh-Hant-HK").threads.newThread).toBe("新對話");
    expect(nativeLabels("zh-CN").threads.newThread).toBe("New chat");
    expect(nativeLabels(undefined, { threads: { newThread: "Start over" } }).threads.newThread).toBe("Start over");
  });
});
