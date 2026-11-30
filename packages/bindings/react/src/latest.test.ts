import { describe, expect, it } from "vitest";
import { newestOnly } from "./latest.js";

describe("newestOnly", () => {
  it("drops the answer of an older call that finishes after a newer one", async () => {
    const waits: Array<(v: string) => void> = [];
    const read = newestOnly(() => new Promise<string>((r) => waits.push(r)));
    const first = read();
    const second = read();
    waits[1]!("new");
    waits[0]!("old");
    expect(await second).toBe("new");
    expect(await first).toBeUndefined();
  });

  it("keeps the answer when nothing newer was asked", async () => {
    const read = newestOnly(async (n: number) => n * 2);
    expect(await read(2)).toBe(4);
    expect(await read(3)).toBe(6);
  });

  it("passes a failure of the newest call on", async () => {
    const read = newestOnly(async () => {
      throw new Error("down");
    });
    await expect(read()).rejects.toThrow("down");
  });
});
