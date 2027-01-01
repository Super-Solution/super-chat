// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ContextBuilder, ToolRegistry, createOpenAIProvider } from "@supersolutions/super-harness-core";
import { AgentClient } from "@supersolutions/super-chat-client";
import { mountCard, mountCardCatalog, mountSuperChat, mountRollingCount } from "./index.js";

const client = () =>
  new AgentClient({
    provider: createOpenAIProvider({ transport: { kind: "custom", credentialSafe: true, fetch: async () => new Response("", { status: 500 }) }, dialect: "responses" }),
    model: "test",
    tools: new ToolRegistry(),
    toolResolution: { presets: [] },
    contextBuilder: new ContextBuilder({ identity: "test" }),
  });

const box = () => document.body.appendChild(document.createElement("div"));
const stats = { kind: "stats", title: "Today", items: [{ label: "Orders", value: "12" }] } as const;

describe("one card on its own", () => {
  it("draws a spec, and reports the answer to a card that asks", () => {
    const element = box();
    const card = mountCard(element, { spec: stats });
    expect(element.textContent).toContain("Orders");
    const respond = vi.fn();
    card.update({ spec: { kind: "confirm", title: "Send it?" } as never, respond });
    const buttons = [...element.querySelectorAll("button")];
    buttons.at(-1)!.click();
    expect(respond).toHaveBeenCalled();
    card.destroy();
    expect(element.textContent).toBe("");
  });
});

describe("the card catalogue", () => {
  it("lists every kind, draws the samples and replays one arriving", async () => {
    vi.useFakeTimers();
    const element = box();
    const catalog = mountCardCatalog(element, { samples: { stats } });
    expect(element.querySelector("#card-stats .sc-card")).toBeTruthy();
    expect(element.querySelector("#card-table .sc-catalog__empty")?.textContent).toContain("No sample");
    const replay = element.querySelector<HTMLButtonElement>(".sc-catalog__replay")!;
    replay.click();
    await Promise.resolve();
    expect(element.querySelector(".sc-catalog__preview")!.getAttribute("aria-busy")).toBe("true");
    vi.runAllTimers();
    await Promise.resolve();
    expect(element.querySelector(".sc-catalog__preview")!.hasAttribute("aria-busy")).toBe(false);
    catalog.update({ kinds: ["stats"], title: null });
    expect(element.querySelectorAll(".sc-catalog__kind")).toHaveLength(1);
    expect(element.querySelector(".sc-catalog__title")).toBeNull();
    catalog.destroy();
    vi.useRealTimers();
  });
});

describe("the chat in separate places", () => {
  it("draws the composer in another element, moves it, and takes it down", () => {
    const element = box();
    const bar = box();
    const agent = client();
    const chat = mountSuperChat(element, { client: agent, composerIn: bar });
    expect(element.querySelector(".sc-composer__input")).toBeNull();
    expect(bar.querySelector(".sc-composer__input")).toBeTruthy();
    chat.update({ composerIn: null });
    expect(bar.children).toHaveLength(0);
    expect(element.querySelector(".sc-composer__input")).toBeTruthy();
    chat.update({ composerIn: false });
    expect(element.querySelector(".sc-composer__input")).toBeNull();
    chat.update({ composerIn: bar });
    chat.destroy();
    expect(bar.children).toHaveLength(0);
  });

  it("shows your own element before the first message", () => {
    const element = box();
    const mine = document.createElement("p");
    mine.textContent = "Ask about an order.";
    const chat = mountSuperChat(element, { client: client(), empty: mine });
    expect(element.querySelector(".sc-empty")!.firstChild).toBe(mine);
    chat.update({ empty: null });
    expect(element.querySelector(".sc-empty")).toBeNull();
    chat.destroy();
  });
});

describe("rolling count", () => {
  it("shows the value and follows it", () => {
    const element = box();
    const count = mountRollingCount(element, { value: "3/5" });
    expect(element.textContent).toContain("3");
    count.update({ value: "4/5" });
    expect(element.textContent).toContain("4");
    count.destroy();
  });
});
