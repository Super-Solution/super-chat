// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContextBuilder, SurfaceCatalogue, ToolRegistry, createMemoryMemoryStore, createOpenAIProvider, type Card, type Transport,
} from "@supersolutions/super-harness-core";
import { AgentClient } from "@supersolutions/super-chat-client";
import {
  createChatPanel, createSideChat, createToasts, mountChatPanel, mountCodeBlock, mountContextInspector, mountMemoryPanel,
  mountOrb, mountPlanProgress, mountSideChat, mountStreamingText, mountSuperChat, mountSurface, mountThinking, mountThreadList,
  mountToasts, mountTodoList,
} from "./index.js";

const silent: Transport = { kind: "custom", credentialSafe: true, fetch: async () => new Response("", { status: 500 }) };
const client = (tools = new ToolRegistry()) =>
  new AgentClient({
    provider: createOpenAIProvider({ transport: silent, dialect: "responses" }),
    model: "test",
    tools,
    toolResolution: { presets: [] },
    contextBuilder: new ContextBuilder({ identity: "test" }),
  });

const host = () => document.body.appendChild(document.createElement("div"));
const texts = (el: HTMLElement, selector: string) => [...el.querySelectorAll(selector)].map((node) => node.textContent);
const press = (el: HTMLElement, selector: string) => el.querySelector<HTMLElement>(selector)!.click();

afterEach(() => void (document.body.innerHTML = ""));

describe("thread list", () => {
  const thread = (id: string, title: string) => ({ id, title, createdAt: Date.now(), updatedAt: Date.now(), messageCount: 1 });

  it("lists the host's threads, narrows them by the search box and opens one", async () => {
    const el = host();
    const onOpen = vi.fn();
    mountThreadList(el, { threads: [thread("a", "Quarterly report"), thread("b", "Travel plan")], onOpen, groupBy: "none" });
    expect(texts(el, ".sc-threads__title")).toEqual(expect.arrayContaining(["Quarterly report", "Travel plan"]));
    const search = el.querySelector<HTMLInputElement>(".sc-threads__searchinput")!;
    search.value = "travel";
    search.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(texts(el, ".sc-threads__title")).toEqual(["Travel plan"]));
    press(el, ".sc-threads__open");
    expect(onOpen).toHaveBeenCalledWith("b");
  });

  it("is taken down whole", () => {
    const el = host();
    mountThreadList(el, { threads: [] }).destroy();
    expect(el.children).toHaveLength(0);
  });
});

describe("memory panel", () => {
  it("shows what is stored and follows a change", async () => {
    const el = host();
    const store = createMemoryMemoryStore();
    await store.set("city", "Lives in Taipei");
    mountMemoryPanel(el, { store });
    await vi.waitFor(() => expect(el.textContent).toContain("Lives in Taipei"));
  });
});

describe("context inspector, toasts", () => {
  it("draws before any request was made", () => {
    const el = host();
    mountContextInspector(el, { client: client() });
    expect(el.textContent).not.toBe("");
  });

  it("shows a toast in a region that was already there", async () => {
    const el = host();
    const toasts = createToasts();
    mountToasts(el, { toasts });
    const region = el.querySelector('[role="status"]')!;
    toasts.show("Saved", "positive");
    await vi.waitFor(() => expect(region.querySelector(".sc-toast--positive")?.textContent).toBe("Saved"));
  });
});

describe("side chat and panel", () => {
  it("opens a second conversation and closes it", async () => {
    const el = host();
    const side = createSideChat({ client: client() });
    mountSideChat(el, { side });
    expect(el.querySelector("textarea")).toBeNull();
    side.open();
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    side.close();
    await vi.waitFor(() => expect(side.isOpen()).toBe(false));
  });

  it("holds a card in tabs", async () => {
    const el = host();
    const panel = createChatPanel({ tabs: true });
    mountChatPanel(el, { client: client(), panel, empty: "Nothing open" });
    expect(el.textContent).toContain("Nothing open");
    panel.open({ id: "c1", spec: { kind: "markdown", title: "Notes", body: "**kept**" } } as unknown as Card);
    await vi.waitFor(() => expect(el.querySelector("strong")?.textContent).toBe("kept"));
  });
});

describe("composer", () => {
  it("offers tools after a slash", async () => {
    const el = host();
    const tools = new ToolRegistry();
    tools.register({ name: "lookup_order", description: "Find an order", parameters: { type: "object", properties: {} }, execute: async () => "" } as never);
    mountSuperChat(el, { client: client(tools) });
    const field = el.querySelector<HTMLTextAreaElement>("textarea")!;
    field.value = "@look";
    field.setSelectionRange(5, 5);
    field.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(el.textContent).toContain("lookup_order"));
  });
});

describe("agent widgets", () => {
  it("counts a to-do list and follows a change", async () => {
    const el = host();
    const list = mountTodoList(el, { items: [{ label: "Read", status: "done" }, { label: "Write", status: "active" }] });
    expect(el.querySelector(".sc-roll")?.getAttribute("aria-label")).toBe("1/2");
    list.update({ items: [{ label: "Read", status: "done" }, { label: "Write", status: "done" }] });
    expect(el.querySelector(".sc-roll")?.getAttribute("aria-label")).toBe("2/2");
    expect(el.querySelector(".sc-todo__headcheck")).not.toBeNull();
    press(el, ".sc-todo__head");
    await vi.waitFor(() => expect(el.querySelector(".sc-todo__collapsible--closed")).not.toBeNull());
  });

  it("says which step the plan is on when folded", async () => {
    const el = host();
    mountPlanProgress(el, { steps: [{ label: "Search", status: "done" }, { label: "Compare", status: "active" }] });
    press(el, ".sc-plan__head");
    await vi.waitFor(() => expect(el.querySelector(".sc-plan__title")?.textContent).toBe("Compare"));
  });

  it("draws code with its lines, streamed text with a caret, the orb and the thinking block", () => {
    const code = host();
    mountCodeBlock(code, { code: "a\nb\n", highlight: [2] });
    expect(code.querySelectorAll(".sc-code__row")).toHaveLength(2);
    expect(code.querySelector(".sc-code__row--mark")?.textContent).toContain("b");

    const text = host();
    const streamed = mountStreamingText(text, { text: "Hi", streaming: true });
    expect(text.querySelector(".sc-caret")).not.toBeNull();
    streamed.update({ streaming: false });
    expect(text.querySelector(".sc-caret")).toBeNull();

    const orb = host();
    mountOrb(orb, { label: "Searching", pill: true });
    expect(orb.querySelector(".sc-orb__label")?.textContent).toBe("Searching");

    const thought = host();
    mountThinking(thought, { text: "Looking it up.", elapsedMs: 3000 });
    expect(thought.querySelector(".sc-think__head")?.textContent).toContain("3");
  });
});

describe("surfaces", () => {
  it("draws a component of the host's own, with the values the surface bound to it", () => {
    const el = host();
    const catalogue = new SurfaceCatalogue({ components: [{ name: "Signature", category: "custom", summary: "A signature.", props: { text: { type: "string" } } } as never] });
    const spec = { kind: "surface", surfaceId: "s1", root: "root", data: { who: "Ada" }, components: [{ id: "root", component: "Stack", children: ["b"] }, { id: "b", component: "Signature", text: { $path: "/who" } }] };
    mountSurface(el, {
      client: client(),
      surfaceId: "s1",
      fallback: spec as never,
      surfaces: {
        catalogue,
        components: {
          Signature: (element, props) => {
            element.textContent = String(props.props.text);
            return { update: (next) => (element.textContent = String(next.props.text)), destroy: () => {} };
          },
        },
      },
    });
    expect(el.querySelector(".sc-surface-custom")?.textContent).toBe("Ada");
  });
});
