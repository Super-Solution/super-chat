import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ContextBuilder, ToolRegistry, createOpenAIProvider, type Message, type Transport } from "@supersolutions/super-harness-core";
import { AgentClient } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { CardRendererProvider } from "./renderer-registry.js";
import { Thread } from "./Thread.js";
import { BUILTIN_RENDERERS } from "./cards/index.js";

const transport: Transport = { kind: "custom", credentialSafe: true, fetch: () => Promise.reject(new Error("offline")) };
const html = (messages: Message[]) => {
  const client = new AgentClient({
    provider: createOpenAIProvider({ transport }),
    model: "m",
    contextBuilder: new ContextBuilder({ identity: "T", contextWindow: 32_000 }),
    tools: new ToolRegistry(),
    toolResolution: { presets: [] },
    initialMessages: messages,
  });
  return renderToStaticMarkup(
    <AgentProvider client={client}>
      <CardRendererProvider renderers={BUILTIN_RENDERERS}>
        <Thread />
      </CardRendererProvider>
    </AgentProvider>,
  );
};

describe("a thread loaded from storage", () => {
  const user: Message = { id: "u", role: "user", parts: [{ type: "text", text: "show me" }] };
  const withCard = (data: unknown): Message[] => [user, { id: "a", role: "assistant", parentId: "u", parts: [{ type: "text", text: "here" }, { type: "artifact", id: "c", kind: "card:table", data } as never] }];

  it("draws the rest of the thread when a stored card has no spec to draw (null, a list, text)", () => {
    for (const data of [null, undefined, [], "x", 7]) {
      const out = html(withCard(data));
      expect(out).toContain("show me");
      expect(out).toContain("here");
    }
  });

  it("still draws a card whose data is a spec", () => {
    const out = html(withCard({ kind: "table", columns: [{ key: "a", label: "Colonne" }], rows: [{ a: 1 }] }));
    expect(out).toContain("Colonne");
  });
});
