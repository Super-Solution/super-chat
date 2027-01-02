// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextBuilder, ToolRegistry, createOpenAIProvider, type Transport } from "@supersolutions/super-harness-core";
import { AgentClient } from "@supersolutions/super-chat-client";
import { h, render, unmount, view } from "./dom.js";
import { mountSuperChat } from "./index.js";

/** A model that answers every turn with the same words, in the OpenAI Responses stream. */
function answering(text: string): Transport {
  return {
    kind: "custom",
    credentialSafe: true,
    async fetch() {
      const response = { id: "r1", object: "response", created_at: 0, model: "test", status: "completed", usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
      const events = [
        { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        { type: "response.output_text.delta", delta: text },
        { type: "response.completed", response: { ...response, output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }] } },
      ];
      const body = events.map((e, i) => `event: ${e.type}\ndata: ${JSON.stringify({ ...e, sequence_number: i + 1 })}\n\n`).join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  };
}

const client = (text = "Hello **there**") =>
  new AgentClient({
    provider: createOpenAIProvider({ transport: answering(text), dialect: "responses" }),
    model: "test",
    tools: new ToolRegistry(),
    toolResolution: { presets: [] },
    contextBuilder: new ContextBuilder({ identity: "test" }),
  });

const host = () => document.body.appendChild(document.createElement("div"));
const field = (el: HTMLElement) => el.querySelector<HTMLTextAreaElement>("textarea.sc-composer__input")!;
const type = (el: HTMLElement, words: string) => {
  field(el).value = words;
  field(el).dispatchEvent(new Event("input"));
};

afterEach(() => void (document.body.innerHTML = ""));

describe("mountSuperChat", () => {
  it("sends a suggestion and draws the reply as Markdown", async () => {
    const el = host();
    mountSuperChat(el, { client: client(), welcome: { title: "Start here", suggestions: ["Say hello"] } });
    expect(el.querySelector(".sc-emptystate__title")?.textContent).toBe("Start here");
    el.querySelector<HTMLButtonElement>(".sc-suggestion")!.click();
    await vi.waitFor(() => expect(el.querySelector(".sc-msg--assistant strong")?.textContent).toBe("there"));
    await vi.waitFor(() => expect(el.querySelector(".sc-msgmeta")?.textContent).toContain("Copy"));
    expect(el.querySelector(".sc-bubble")?.textContent).toBe("Say hello");
    expect(el.querySelector(".sc-emptystate")).toBeNull();
  });

  it("sends on Enter and clears the box, keeping the same box", async () => {
    const el = host();
    mountSuperChat(el, { client: client() });
    const before = field(el);
    type(el, "What can you do?");
    before.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(el.querySelector(".sc-msg--assistant")).not.toBeNull());
    expect(field(el)).toBe(before);
    expect(before.value).toBe("");
  });

  it("takes new options without starting over", () => {
    const el = host();
    const chat = mountSuperChat(el, { client: client() });
    type(el, "half typed");
    chat.update({ placeholder: "Ask away", labels: { send: "Go" } });
    expect(field(el).placeholder).toBe("Ask away");
    expect(field(el).value).toBe("half typed");
    expect(el.querySelector('button[type="submit"]')?.textContent).toBe("Go");
  });

  it("empties the element on destroy and leaves the conversation", async () => {
    const el = host();
    const agent = client();
    const chat = mountSuperChat(el, { client: agent });
    await agent.send("hi");
    chat.destroy();
    expect(el.childNodes).toHaveLength(0);
    expect(agent.store.get().messages).toHaveLength(2);
  });
});

describe("the renderer", () => {
  it("moves a keyed view with its state instead of drawing a new one", () => {
    const el = host();
    let destroyed = 0;
    const counter = view<{ name: string }, { seen: string }>({
      state: (props) => ({ seen: props.name }),
      render: (props, state) => h("li", null, `${props.name}:${state.seen}`),
      destroy: () => void destroyed++,
    });
    const list = (...names: string[]) => h("ul", null, names.map((name) => counter({ key: name, name })));
    render(el, list("a", "b", "c"));
    const [a, , c] = el.querySelectorAll("li");
    render(el, list("c", "a"));
    expect([...el.querySelectorAll("li")]).toEqual([c, a]);
    expect(el.textContent).toBe("c:ca:a");
    expect(destroyed).toBe(1);
    unmount(el);
    expect(destroyed).toBe(3);
    expect(el.childNodes).toHaveLength(0);
  });

  it("writes text as text", () => {
    const el = host();
    render(el, h("p", { title: "<b>x</b>" }, "<img src=x onerror=alert(1)>"));
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("p")!.textContent).toBe("<img src=x onerror=alert(1)>");
  });
});
