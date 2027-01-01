import { describe, expect, it } from "vitest";
import { threadToMarkdown } from "./export.js";
import type { Message } from "@supersolutions/super-harness-core";

const msg = (role: Message["role"], parts: Message["parts"]): Message => ({ id: `${role}_1`, role, parts });

describe("threadToMarkdown", () => {
  it("renders a turn per speaker and drops the system prompt", () => {
    const md = threadToMarkdown([
      msg("system", [{ type: "text", text: "secret instructions" }]),
      msg("user", [{ type: "text", text: "hi" }]),
      msg("assistant", [{ type: "text", text: "hello" }]),
    ]);
    expect(md).not.toContain("secret instructions");
    expect(md).toContain("## You");
    expect(md).toContain("## Assistant");
  });

  it("renders a table card as a markdown table, not as JSON", () => {
    const md = threadToMarkdown([
      msg("assistant", [
        {
          type: "artifact",
          id: "c1",
          kind: "card:table",
          data: {
            spec: {
              kind: "table",
              columns: [
                { key: "n", label: "Name" },
                { key: "v", label: "Value" },
              ],
              rows: [{ n: "TVL", v: 42 }],
            },
          },
        },
      ]),
    ]);
    expect(md).toContain("| Name | Value |");
    expect(md).toContain("| TVL | 42 |");
    expect(md).not.toContain('"kind"');
  });

  it("keeps an unrecognised card's data rather than dropping it", () => {
    const md = threadToMarkdown([
      msg("assistant", [{ type: "artifact", id: "c2", kind: "card:weird", data: { spec: { kind: "weird", payload: 7 } } }]),
    ]);
    expect(md).toContain("payload");
  });

  it("reports a failed tool call and stays quiet about successful ones", () => {
    const md = threadToMarkdown([
      msg("assistant", [
        { type: "tool-result", callId: "a", name: "ok", output: { fine: true } },
        { type: "tool-result", callId: "b", name: "boom", output: {}, failure: "execution-error" },
      ]),
    ]);
    expect(md).toContain("`boom` failed: execution-error");
    expect(md).not.toContain("`ok`");
  });
});

describe("threadToMarkdown on odd data", () => {
  const card = (spec: unknown): Message => msg("assistant", [{ type: "artifact", id: "c", kind: "card:x", data: { spec } } as never]);

  it("keeps a table in shape when a cell holds a pipe or a line break, and shows an object cell as JSON", () => {
    const md = threadToMarkdown([card({ kind: "table", columns: [{ key: "a", label: "A|B" }, { key: "b", label: "B" }], rows: [{ a: "x|y", b: "l1\nl2" }, { a: { k: 1 }, b: null }] })]);
    const lines = md.split("\n").filter((l) => l.startsWith("|"));
    expect(lines).toEqual(["| A\\|B | B |", "| --- | --- |", "| x\\|y | l1<br>l2 |", '| {"k":1} |  |']);
  });

  it("uses a fence the code inside cannot close", () => {
    const md = threadToMarkdown([card({ kind: "code", language: "md", code: "a\n```js\nb\n```\nc" })]);
    expect(md).toContain("````md\na\n```js\nb\n```\nc\n````");
  });

  it("does not throw on a createdAt that is not a time, a table with null columns or rows, null card data or an input that cannot be stringified", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const out = threadToMarkdown([
      { ...msg("user", [{ type: "text", text: "hi" }]), createdAt: 1e21 },
      { ...msg("user", [{ type: "text", text: "hi" }]), createdAt: "yesterday" as never },
      card({ kind: "table", columns: [null, { key: "a", label: "A" }], rows: [null, { a: 1 }] }),
      msg("assistant", [{ type: "artifact", id: "n", kind: "card:x", data: null } as never]),
      msg("assistant", [{ type: "tool-call", callId: "c", name: "t", input: cyclic, status: "done" }]),
      card({ kind: "chart", data: cyclic }),
    ]);
    expect(out).toContain("## You\n");
    expect(out).toContain("| A |");
    expect(out).toContain("- `t(…)`");
  });
});
