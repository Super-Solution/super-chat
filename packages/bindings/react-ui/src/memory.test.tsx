import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createMemoryMemoryStore, scopedMemoryStore, type Message } from "@supersolutions/super-harness-core";
import { createMemoryManager } from "@supersolutions/super-chat-ui-core";
import { AgentClient, serverRunConfig } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { MemoryNotes, MemoryPanel, memoryTime, useMemoryManager, type MemoryManagerState } from "./memory.js";
import { MessageView } from "./Thread.js";
import { LabelsProvider, enLabels, zhTW } from "./labels.js";

// No DOM in this suite: a component is rendered once on the server. A manager that has already
// listed is passed in, so the render shows its data; the hook's actions are captured and called.

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const settle = () => new Promise((r) => setTimeout(r, 0));

async function loadedManager(facts: [string, string][] = []) {
  const store = createMemoryMemoryStore();
  for (const [key, value] of facts) {
    await store.set(key, value);
    await new Promise((r) => setTimeout(r, 2));
  }
  const manager = createMemoryManager(store);
  const off = manager.subscribe(() => {});
  await settle();
  return { store, manager, off };
}

describe("useMemoryManager", () => {
  it("returns the snapshot and actions that change the store", async () => {
    const { store, manager } = await loadedManager([["lang", "Prefers TypeScript."]]);
    let state: MemoryManagerState | undefined;
    const Probe = () => {
      state = useMemoryManager(manager);
      return null;
    };
    renderToStaticMarkup(<Probe />);
    expect(state?.status).toBe("ready");
    expect(state?.entries.map((e) => e.key)).toEqual(["lang"]);

    await state!.update("lang", "Prefers Rust.");
    expect((await store.list())[0]?.value).toBe("Prefers Rust.");
    await state!.remove("lang");
    expect(await store.list()).toEqual([]);
    expect(manager.get().removed?.kind).toBe("one");
    await state!.undo();
    expect((await store.list())[0]?.value).toBe("Prefers Rust.");
  });

  it("takes a store directly and starts loading", () => {
    let state: MemoryManagerState | undefined;
    const Probe = () => {
      state = useMemoryManager(createMemoryMemoryStore(), { vars: { userId: "u1" } });
      return null;
    };
    renderToStaticMarkup(<Probe />);
    expect(state?.status).toBe("loading");
    expect(typeof state?.clear).toBe("function");
  });
});

describe("MemoryPanel", () => {
  it("lists facts newest first, each with its time, an edit and a delete, and offers clear all", async () => {
    const { manager } = await loadedManager([
      ["a", "Older fact."],
      ["b", "Newer fact."],
    ]);
    const html = renderToStaticMarkup(<MemoryPanel store={manager} onClose={() => {}} />);
    const items = html.match(/<li[^>]*>.*?<\/li>/g) ?? [];
    expect(items).toHaveLength(2);
    expect(text(items[0]!)).toContain("Newer fact.");
    expect(text(items[1]!)).toContain("Older fact.");
    expect(items[0]).toContain("<time");
    expect(items[0]).toContain('aria-label="Edit"');
    expect(items[0]).toContain('aria-label="Delete"');
    expect(text(html)).toContain("Clear all");
    expect(html).toContain('aria-label="Close memory"');
  });

  it("says one sentence when there is nothing, with no clear-all", async () => {
    const { manager } = await loadedManager();
    const html = renderToStaticMarkup(<MemoryPanel store={manager} />);
    expect(text(html)).toBe("Memory Nothing remembered yet.");
    expect(html).not.toContain("<ul");
  });

  it("offers undo after a clear, in zh-TW too", async () => {
    const { manager } = await loadedManager([
      ["a", "1"],
      ["b", "2"],
    ]);
    await manager.clear();
    expect(text(renderToStaticMarkup(<MemoryPanel store={manager} />))).toBe("Memory Cleared 2 memories. Undo Nothing remembered yet.");
    expect(text(renderToStaticMarkup(<LabelsProvider labels={zhTW}><MemoryPanel store={manager} /></LabelsProvider>))).toBe(
      "記憶 已清除 2 條記憶。 復原 目前沒有記憶。",
    );
  });

  it("names who wrote a fact when it was not the model, and draws no buttons for a shared one", async () => {
    const vars = { userId: "ann" };
    const store = scopedMemoryStore({
      scope: (v) => v.userId as string,
      create: () => createMemoryMemoryStore({ seed: { start: "Seeded fact." } }),
      shared: createMemoryMemoryStore({ seed: { policy: "Shared fact." } }),
    });
    await store.list(vars); // makes ann's scope, seeded
    await new Promise((r) => setTimeout(r, 2));
    await store.set("edited", "Edited fact.", vars, { source: "user" });
    await new Promise((r) => setTimeout(r, 2));
    await store.set("model", "Model fact.", vars, { source: "model" });
    const manager = createMemoryManager(store, { vars });
    manager.subscribe(() => {});
    await settle();
    const items = renderToStaticMarkup(<MemoryPanel store={manager} />).match(/<li[^>]*>.*?<\/li>/g) ?? [];
    expect(items.map((i) => (i.match(/sc-memory__source--(\w+)/) ?? [])[1] ?? "-")).toEqual(["-", "user", "seed", "shared"]);
    expect(text(items[1]!)).toContain("Edited by you");
    expect(text(items[2]!)).toContain("Preset");
    expect(text(items[3]!)).toContain("Shared");
    expect(items[3]).not.toContain('aria-label="Delete"');
    expect(items[2]).toContain('aria-label="Delete"');
    const zh = renderToStaticMarkup(<LabelsProvider labels={zhTW}><MemoryPanel store={manager} /></LabelsProvider>);
    expect(text(zh)).toContain("你編輯過");
    expect(text(zh)).toContain("預設");
    expect(text(zh)).toContain("共用");
  });

  it("offers no clear-all when every fact is shared", async () => {
    const store = scopedMemoryStore({ scope: () => "me", create: () => createMemoryMemoryStore(), shared: createMemoryMemoryStore({ seed: { p: "Shared." } }) });
    const manager = createMemoryManager(store);
    manager.subscribe(() => {});
    await settle();
    expect(text(renderToStaticMarkup(<MemoryPanel store={manager} />))).not.toContain("Clear all");
  });

  it("marks the fact it was opened at", async () => {
    const { manager } = await loadedManager([
      ["a", "1"],
      ["b", "2"],
    ]);
    const html = renderToStaticMarkup(<MemoryPanel store={manager} focusKey="a" />);
    expect(html.match(/sc-memory__item--focus/g)).toHaveLength(1);
    // and tints it, once: the tint is the only mark in the list
    expect(html.match(/sc-memory__mark/g)).toHaveLength(1);
    expect(html.indexOf("sc-memory__mark")).toBeGreaterThan(html.indexOf('data-key="a"'));
  });

  it("draws rows still, with no entering or leaving state, when nothing has changed yet", async () => {
    const { manager } = await loadedManager([["a", "1"]]);
    const html = renderToStaticMarkup(<MemoryPanel store={manager} />);
    expect(html).not.toMatch(/sc-memory__item--(enter|leaving)|sc-memory__mark/);
  });
});

describe("memoryTime", () => {
  const now = new Date(2026, 11, 15, 18, 0).getTime();
  it("says today and yesterday with a 24-hour clock, and a date before that", () => {
    expect(memoryTime(new Date(2026, 11, 15, 9, 5).getTime(), enLabels, now)).toBe("Today 09:05");
    expect(memoryTime(new Date(2026, 11, 14, 21, 30).getTime(), zhTW, now)).toBe("昨天 21:30");
    expect(memoryTime(new Date(2026, 10, 2).getTime(), enLabels, now)).not.toMatch(/Today|Yesterday/);
  });
});

describe("memory notes in the conversation", () => {
  const remembered = { type: "tool-result", callId: "c1", name: "remember", output: { ok: true, remembered: { key: "lang", value: "Prefers Rust." } } } as const;
  const forgot = { type: "tool-result", callId: "c2", name: "remember", output: { ok: true, forgot: "tone" } } as const;

  it("say Remembered and Forgot, once per kind, as buttons when the host can open memory", () => {
    const html = renderToStaticMarkup(<MemoryNotes parts={[remembered, forgot, { ...remembered, callId: "c3" }]} onOpen={() => {}} />);
    expect(text(html)).toBe("Remembered Forgot");
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toContain('title="Prefers Rust.');
  });

  it("arrive with motion only in the live turn, not when drawn from history", () => {
    expect(renderToStaticMarkup(<MemoryNotes parts={[{ ...remembered, callId: "hist" }]} />)).not.toContain("sc-memnote--new");
    const live = renderToStaticMarkup(<MemoryNotes parts={[{ ...remembered, callId: "live" }]} live />);
    expect(live).toContain("sc-memnote--new");
    // The saved answer that replaces the live turn draws the note again and carries on, not restarts.
    expect(renderToStaticMarkup(<MemoryNotes parts={[{ ...remembered, callId: "live" }]} />)).toContain("sc-memnote--new");
  });

  it("mark what happened with a check or a struck line, drawn as one stroke, beside the words", () => {
    const html = renderToStaticMarkup(<MemoryNotes parts={[remembered, forgot]} />);
    const [kept, gone] = html.split("sc-memnote--forgot");
    expect(kept).toContain('d="M3.5 8.5l3 3 6-6.5"');
    expect(gone).toContain('d="M4 8h8"');
    expect(html.match(/pathLength="1"/g)).toHaveLength(2);
    expect(html.match(/class="sc-memnote__label"/g)).toHaveLength(2);
  });

  it("are plain text without a way to open memory, and absent when nothing changed", () => {
    expect(renderToStaticMarkup(<MemoryNotes parts={[remembered]} />)).not.toContain("<button");
    expect(renderToStaticMarkup(<MemoryNotes parts={[{ ...remembered, output: { ok: false }, failure: "invalid-input" }]} />)).toBe("");
  });

  it("show beside a saved answer whose turn called remember", () => {
    const client = new AgentClient(serverRunConfig({ runner: async function* () {} }));
    const message: Message = {
      id: "m1",
      role: "assistant",
      parts: [
        { type: "tool-call", callId: "c1", name: "remember", input: { key: "lang", value: "Prefers Rust." }, status: "done" },
        remembered,
        { type: "text", text: "Noted." },
      ],
    };
    const wrap = (node: ReactNode) => renderToStaticMarkup(<AgentProvider client={client}>{node}</AgentProvider>);
    const html = wrap(<LabelsProvider labels={zhTW}><MessageView message={message} onOpenMemory={() => {}} /></LabelsProvider>);
    expect(html).toContain("sc-memnote--remembered");
    expect(text(html)).toContain("已記住");
  });
});

describe("MemoryPanel suggestions", () => {
  async function queue() {
    const { createMemoryExtractor } = await import("@supersolutions/super-harness-core");
    const store = createMemoryMemoryStore();
    await store.set("answer-length", "Prefers short answers.");
    const replies = [{ key: "pet", value: "Has a cat named Mochi." }, { key: "answer-length", value: "Prefers detailed answers." }];
    const provider = { id: "m", generate: async () => ({ parts: [{ type: "text", text: JSON.stringify({ facts: replies }) }], finishReason: "stop", usage: {}, modelId: "m" }) } as never;
    const extractor = createMemoryExtractor({ provider, model: "m", store, approval: "queue" });
    await extractor.extract([{ id: "u", role: "user", parts: [{ type: "text", text: "..." }] }]);
    const manager = createMemoryManager(store, { suggestions: extractor.suggestions });
    manager.subscribe(() => {});
    await settle();
    return manager;
  }

  it("lists suggested facts above the kept ones, with what they would replace", async () => {
    const manager = await queue();
    const html = renderToStaticMarkup(<MemoryPanel store={manager} />);
    expect(html).toContain("sc-memory__suggested");
    const words = text(html);
    expect(words).toContain("Suggested");
    expect(words).toContain("Has a cat named Mochi. Remember Dismiss");
    expect(words).toContain("Replaces: Prefers short answers.");
    expect(words.indexOf("Suggested")).toBeLessThan(words.indexOf("Prefers short answers. Today"));
  });

  it("reads in zh-TW", async () => {
    const manager = await queue();
    const words = text(renderToStaticMarkup(<LabelsProvider labels={zhTW}><MemoryPanel store={manager} /></LabelsProvider>));
    expect(words).toContain("建議記住");
    expect(words).toContain("記住 略過");
    expect(words).toContain("取代：Prefers short answers.");
  });

  it("draws nothing extra without suggestions", async () => {
    const { manager } = await loadedManager([["a", "b"]]);
    expect(renderToStaticMarkup(<MemoryPanel store={manager} />)).not.toContain("sc-memory__suggested");
  });
});
