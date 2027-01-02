import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BUILTIN_CARDS,
  CardRegistry,
  ContextBuilder,
  ToolRegistry,
  createOpenAIProvider,
  type Card,
  type CardSourceRunner,
  type ToolDefinition,
  type Transport,
} from "@supersolutions/super-harness-core";
import { AgentClient } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { CardSourceStore, useCardSourceBinding, type CardSourceBinding } from "./card-source.js";
import { CardSourceProvider } from "./card-source-provider.js";
import { BUILTIN_RENDERERS } from "./cards/index.js";
import { CardRenderer, CardRendererProvider } from "./renderer-registry.js";
import { LabelsProvider, zhTW } from "./labels.js";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const registry = new CardRegistry(BUILTIN_CARDS);

const bound = (source: Record<string, unknown> = { tool: "readStats" }): Card => ({
  id: "c1",
  spec: { kind: "stats", title: "Tickets", items: [{ label: "Open", value: 12 }], source } as Card["spec"],
});

function draw(card: Card, wrap: (node: ReactElement) => ReactElement = (n) => n) {
  return renderToStaticMarkup(wrap(<CardRendererProvider renderers={BUILTIN_RENDERERS}><CardRenderer card={card} /></CardRendererProvider>));
}

/** Renders once to get the card's binding, the way a Refresh press would reach it. */
function bindingOf(card: Card, run: CardSourceRunner, store: CardSourceStore): CardSourceBinding {
  let got: CardSourceBinding | null = null;
  function Probe() {
    got = useCardSourceBinding(card, registry);
    return null;
  }
  renderToStaticMarkup(
    <CardSourceProvider run={run} store={store}>
      <Probe />
    </CardSourceProvider>,
  );
  if (!got) throw new Error("no binding");
  return got;
}

describe("bound cards", () => {
  it("draw as the reply left them when nothing turned refreshing on", () => {
    const html = draw(bound());
    expect(text(html)).toContain("Open 12");
    expect(html).not.toContain("sc-card__source");
  });

  it("get a foot line and a Refresh button inside their own frame under a provider", () => {
    const run = vi.fn<CardSourceRunner>();
    const html = draw(bound(), (n) => <CardSourceProvider run={run}>{n}</CardSourceProvider>);
    expect(html).toMatch(/<div class="sc-bound"><div class="sc-card">.*<div class="sc-card__source" data-status="idle">.*As of the reply.*Refresh<\/button><\/div><\/div><\/div>$/);
    expect(run).not.toHaveBeenCalled();
  });

  it("refresh: runs the source, then shows the new data and when it came", async () => {
    const store = new CardSourceStore();
    const run = vi.fn<CardSourceRunner>(async () => ({ state: "done", output: { items: [{ label: "Open", value: 7 }] } }));
    const card = bound({ tool: "readStats", input: { region: "eu" } });
    await bindingOf(card, run, store).refresh();
    expect(run).toHaveBeenCalledWith({ tool: "readStats", input: { region: "eu" } }, { cardId: "c1" });
    const html = draw(card, (n) => <CardSourceProvider run={run} store={store}>{n}</CardSourceProvider>);
    expect(text(html)).toContain("Open 7");
    expect(text(html)).toMatch(/Updated .+, after the reply/);
    // The card's own spec is untouched: the refresh lives beside it, not in the conversation.
    expect((card.spec as { items: { value: number }[] }).items[0]!.value).toBe(12);
  });

  it("keeps the old data and says so when a refresh fails or returns something it cannot draw", async () => {
    for (const outcome of [
      { state: "failed" as const, message: "Upstream is down." },
      { state: "done" as const, output: { items: "seven" } },
    ]) {
      const store = new CardSourceStore();
      const run = vi.fn<CardSourceRunner>(async () => outcome);
      await bindingOf(bound(), run, store).refresh();
      const html = draw(bound(), (n) => <CardSourceProvider run={run} store={store}>{n}</CardSourceProvider>);
      expect(text(html)).toContain("Open 12");
      expect(text(html)).toContain("Couldn’t refresh. Showing the reply’s data.");
      expect(html).toContain('data-status="error"');
      expect(html).toContain("Refresh</button>");
    }
  });

  it("stops offering Refresh once the runner refuses, but not for a press that came too soon", async () => {
    const store = new CardSourceStore();
    const tooSoon = vi.fn<CardSourceRunner>(async () => ({ state: "refused", failure: "rate-limited", message: "Too soon." }));
    await bindingOf(bound(), tooSoon, store).refresh();
    expect(draw(bound(), (n) => <CardSourceProvider run={tooSoon} store={store}>{n}</CardSourceProvider>)).toContain("Refresh</button>");

    const refused = vi.fn<CardSourceRunner>(async () => ({ state: "refused", message: '"readStats" is not permitted here.' }));
    await bindingOf(bound(), refused, store).refresh();
    const html = draw(bound(), (n) => <CardSourceProvider run={refused} store={store}>{n}</CardSourceProvider>);
    expect(text(html)).toContain("Can’t refresh here");
    expect(html).toContain('title="&quot;readStats&quot; is not permitted here."');
    expect(html).not.toContain("Refresh</button>");
  });

  it("asks the host's check before drawing the button", () => {
    const run = vi.fn<CardSourceRunner>();
    const html = draw(bound(), (n) => (
      <CardSourceProvider run={run} check={() => ({ ok: false, reason: "No." })}>
        {n}
      </CardSourceProvider>
    ));
    expect(text(html)).toContain("Can’t refresh here");
    expect(html).not.toContain("Refresh</button>");
  });

  it("run={null} turns refreshing off", () => {
    expect(draw(bound(), (n) => <CardSourceProvider run={null}>{n}</CardSourceProvider>)).not.toContain("sc-card__source");
  });

  it("is never drawn for a card still arriving", () => {
    const html = renderToStaticMarkup(
      <CardSourceProvider run={vi.fn()}>
        <CardRendererProvider renderers={BUILTIN_RENDERERS}>
          <CardRenderer card={bound()} partial />
        </CardRendererProvider>
      </CardSourceProvider>,
    );
    expect(html).not.toContain("sc-card__source");
  });

  it("speaks Traditional Chinese with the zh-TW labels", async () => {
    const store = new CardSourceStore();
    const run = vi.fn<CardSourceRunner>(async () => ({ state: "done", output: { items: [{ label: "Open", value: 7 }] } }));
    const wrap = (n: ReactElement) => (
      <LabelsProvider labels={zhTW}>
        <CardSourceProvider run={run} store={store}>{n}</CardSourceProvider>
      </LabelsProvider>
    );
    expect(text(draw(bound(), wrap))).toContain("回覆當時的資料 重新整理");
    await bindingOf(bound(), run, store).refresh();
    expect(text(draw(bound(), wrap))).toMatch(/已於.+更新（回覆之後）/);
  });
});

describe("bound cards under an AgentClient", () => {
  const transport: Transport = { kind: "custom", credentialSafe: true, fetch: () => Promise.reject(new Error("offline")) };
  const tool = (name: string, side: ToolDefinition["side"]): ToolDefinition => ({
    name,
    description: name,
    inputSchema: { type: "object" },
    side,
    execute: () => ({ items: [{ label: "Open", value: 3 }] }),
  });

  function clientWith(presets: string[], deny?: string[]) {
    const tools = new ToolRegistry();
    tools.register(tool("readStats", "read"), ["observer"]);
    tools.register(tool("writeStats", "write"), ["observer"]);
    tools.register(tool("executorRead", "read"), ["executor"]);
    return new AgentClient({
      provider: createOpenAIProvider({ transport }),
      model: "m",
      contextBuilder: new ContextBuilder({ identity: "Test.", contextWindow: 32_000 }),
      tools,
      toolResolution: { presets, ...(deny ? { deny } : {}) },
    });
  }
  const inClient = (client: AgentClient) => (n: ReactElement) => (
    <AgentProvider client={client}>
      <CardSourceProvider>{n}</CardSourceProvider>
    </AgentProvider>
  );

  it("offers Refresh for a read tool the presets grant", () => {
    expect(draw(bound({ tool: "readStats" }), inClient(clientWith(["observer"])))).toContain("Refresh</button>");
  });

  it("never for a write tool, a tool outside the presets, or a denied one", () => {
    for (const [source, client] of [
      [{ tool: "writeStats" }, clientWith(["observer"])],
      [{ tool: "executorRead" }, clientWith(["observer"])],
      [{ tool: "readStats" }, clientWith(["observer"], ["readStats"])],
    ] as const) {
      const html = draw(bound(source), inClient(client));
      expect(text(html)).toContain("Can’t refresh here");
      expect(html).not.toContain("Refresh</button>");
    }
  });

  it("says how often a timed card refreshes, never faster than the limit", () => {
    const html = draw(bound({ tool: "readStats", refresh: { everyMs: 30_000 } }), inClient(clientWith(["observer"])));
    expect(text(html)).toContain("Refreshes every 30 s");
  });
});
