import { createElement, type ComponentType } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CardRegistry, BUILTIN_CARDS, ToolRegistry, executeToolCall, type ToolDefinition } from "@supersolutions/super-harness-core";
import { EDITOR_CARD_KIND, editorCardKind, type CardMountHandle, type ChatPlugin } from "@supersolutions/super-protocol";
import { MountController, PluginCardFallback, PluginInstallError, installChatPlugin, pluginRenderers } from "./index.js";

const manifest = {
  manifestVersion: 0 as const,
  name: "@supersolutions/super-editor-chat-plugin",
  version: "0.1.0",
  license: "GPL-3.0-or-later",
  capabilities: [{ id: "editor.document", surface: "card" as const, cardKind: EDITOR_CARD_KIND }],
};
const handle = (): CardMountHandle & { update: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> } => ({ update: vi.fn(), destroy: vi.fn() });
const plugin = (mount = () => handle()): ChatPlugin => ({ manifest, cardKinds: [editorCardKind], mounts: { [EDITOR_CARD_KIND]: mount } });
const container = {} as HTMLElement;
const ctx = { theme: "light" as const };

describe("installChatPlugin", () => {
  it("registers the plugin's card kinds and validates through the registry", () => {
    const registry = new CardRegistry(BUILTIN_CARDS);
    installChatPlugin(registry, plugin());
    expect(registry.has(EDITOR_CARD_KIND)).toBe(true);
    expect(registry.validate({ kind: EDITOR_CARD_KIND, service: { baseUrl: "https://e.example.com", documentId: "d" } })).toEqual({ ok: true });
    expect(registry.validate({ kind: EDITOR_CARD_KIND }).ok).toBe(false);
    expect(registry.describe()).toContain(EDITOR_CARD_KIND);
  });
  it("refuses a plugin whose manifest is not fully implemented", () => {
    const registry = new CardRegistry(BUILTIN_CARDS);
    expect(() => installChatPlugin(registry, { manifest })).toThrow(PluginInstallError);
    expect(registry.has(EDITOR_CARD_KIND)).toBe(false);
  });
  it("never replaces an existing kind", () => {
    const registry = new CardRegistry(BUILTIN_CARDS);
    installChatPlugin(registry, plugin());
    expect(() => installChatPlugin(registry, plugin())).toThrow(/already registered/);
    const hijack: ChatPlugin = { manifest: { ...manifest, capabilities: [{ id: "x.table", surface: "card", cardKind: "table" }] }, cardKinds: [{ ...editorCardKind, kind: "table" }], mounts: { table: () => handle() } };
    expect(() => installChatPlugin(registry, hijack)).toThrow(/"table" is already registered/);
  });
  it("enforces the types a plugin kind's schema declares, after the plugin's own validator", () => {
    // A validator that only checks the spec is an object, as a lax plugin might write.
    const rowsKind = {
      kind: "x.rows",
      summary: "Rows of labelled values.",
      schema: { type: "object", properties: { title: { type: "string" }, rows: { type: "array", items: { type: "object", properties: { label: { type: "string" } } } } }, required: ["rows"] },
      validate: (spec: unknown) => (typeof spec === "object" && spec !== null ? { ok: true as const } : { ok: false as const, error: "x.rows needs an object." }),
    };
    const rowsPlugin: ChatPlugin = { manifest: { ...manifest, capabilities: [{ id: "x.rows", surface: "card", cardKind: "x.rows" }] }, cardKinds: [rowsKind], mounts: { "x.rows": () => handle() } };
    const registry = new CardRegistry(BUILTIN_CARDS);
    installChatPlugin(registry, rowsPlugin);
    expect(registry.validate({ kind: "x.rows", rows: [null] })).toEqual({ ok: false, error: "x.rows.rows[0] must be an object (got null).", expected: "the types in the card's schema" });
    expect(registry.validate({ kind: "x.rows", rows: [{ label: 3 }] })).toMatchObject({ ok: false, error: "x.rows.rows[0].label must be a string (got number)." });
    expect(registry.validate({ kind: "x.rows", title: 7, rows: [] })).toMatchObject({ ok: false, error: "x.rows.title must be a string (got number)." });
    expect(registry.validate({ kind: "x.rows", title: "Ok", rows: [{ label: "a" }] })).toEqual({ ok: true });
    expect(registry.validate({ kind: "x.rows", title: null, rows: [] })).toEqual({ ok: true }); // an optional field may be null
    // The plugin's own validator still runs, and its error wins.
    expect(registry.get("x.rows")!.validate(null)).toEqual({ ok: false, error: "x.rows needs an object." });
  });
});

describe("MountController", () => {
  it("mounts once, forwards updates and destroys exactly once", () => {
    const h = handle();
    const mount = vi.fn(() => h);
    const c = new MountController(mount);
    c.attach(container, { a: 1 }, ctx);
    c.update({ a: 2 }, { theme: "dark" });
    c.detach();
    c.detach();
    expect(mount).toHaveBeenCalledOnce();
    expect(h.update).toHaveBeenCalledWith({ a: 2 }, { theme: "dark" });
    expect(h.destroy).toHaveBeenCalledOnce();
    expect(c.attached).toBe(false);
  });
  it("destroys the previous mount when re-attached", () => {
    const handles: ReturnType<typeof handle>[] = [];
    const c = new MountController(() => { const h = handle(); handles.push(h); return h; });
    c.attach(container, {}, ctx);
    c.attach(container, {}, ctx);
    expect(handles[0]!.destroy).toHaveBeenCalledOnce();
    expect(handles[1]!.destroy).not.toHaveBeenCalled();
  });
  it("contains errors from mount, update and destroy", () => {
    const errors: unknown[] = [];
    const bad = new MountController(() => { throw new Error("mount"); }, (e) => errors.push(e));
    bad.attach(container, {}, ctx);
    bad.update({}, ctx);
    const h = handle();
    h.update.mockImplementation(() => { throw new Error("update"); });
    h.destroy.mockImplementation(() => { throw new Error("destroy"); });
    const c = new MountController(() => h, (e) => errors.push(e));
    c.attach(container, {}, ctx);
    c.update({}, ctx);
    c.detach();
    expect(errors.map((e) => (e as Error).message)).toEqual(["mount", "update", "destroy"]);
  });
});

describe("pluginRenderers", () => {
  it("creates a renderer per mounted card kind that renders a mount container", () => {
    const renderers = pluginRenderers([plugin()]);
    expect(Object.keys(renderers)).toEqual([EDITOR_CARD_KIND]);
    const Renderer = renderers[EDITOR_CARD_KIND]! as unknown as ComponentType<Record<string, unknown>>;
    const spec = { kind: EDITOR_CARD_KIND, service: { baseUrl: "https://e.example.com", documentId: "d" } };
    const html = renderToString(createElement(Renderer, { spec, card: { id: "c", spec } }));
    expect(html).toContain('class="sc-plugin-card"');
  });
  it("tells the mount where it is drawn", () => {
    const Renderer = pluginRenderers([plugin()])[EDITOR_CARD_KIND]! as unknown as ComponentType<Record<string, unknown>>;
    const spec = { kind: EDITOR_CARD_KIND, service: { baseUrl: "https://e.example.com", documentId: "d" } };
    expect(renderToString(createElement(Renderer, { spec, card: { id: "c", spec } }))).toContain('data-placement="inline"');
    expect(renderToString(createElement(Renderer, { spec, card: { id: "c", spec }, placement: "panel" }))).toContain('data-placement="panel"');
  });
  it("still accepts a plain plugin list, and takes an error handler", () => {
    const onCardError = vi.fn();
    const renderers = pluginRenderers([plugin()], { onCardError });
    expect(Object.keys(renderers)).toEqual([EDITOR_CARD_KIND]);
  });
});

describe("PluginCardFallback", () => {
  it("shows the card's own text description, never the error", () => {
    const html = renderToString(
      createElement(PluginCardFallback, { spec: { kind: "super.plot", title: "Weekly signups", alt: "Signups rose from 120 to 310 over six weeks." } }),
    );
    expect(html).toContain("Weekly signups");
    expect(html).toContain("Signups rose from 120 to 310 over six weeks.");
    expect(html).not.toContain("sc-card--error");
    expect(html).not.toContain('role="alert"');
    expect(html).not.toMatch(/Error|mount|spec\./);
  });
  it("says the card is missing when there is no description", () => {
    expect(renderToString(createElement(PluginCardFallback, { spec: { kind: "x.card", alt: "  " } }))).toContain("This card couldn’t load.");
    expect(renderToString(createElement(PluginCardFallback, { spec: { kind: "x.card", title: "Map" } }))).toContain("“Map” couldn’t load.");
  });
});

describe("plugin tools", () => {
  const tool = (name: string, extra: Record<string, unknown> = {}) => ({ name, description: `Runs ${name}`, inputSchema: { type: "object" }, run: vi.fn(async () => ({ ran: name })), ...extra });
  const withTools = (tools: ReturnType<typeof tool>[], declared = tools.map((t) => t.name)): ChatPlugin =>
    ({
      manifest: { ...manifest, capabilities: [manifest.capabilities[0]!, ...declared.map((n, i) => ({ id: `x.tool-${i}`, surface: "tool" as const, toolName: n }))] },
      cardKinds: [editorCardKind],
      mounts: { [EDITOR_CARD_KIND]: () => handle() },
      tools,
    }) as unknown as ChatPlugin;
  const install = (plugin: ChatPlugin) => {
    const tools = new ToolRegistry();
    return { tools, report: installChatPlugin(new CardRegistry(BUILTIN_CARDS), plugin, { tools }) };
  };
  const run = (def: ToolDefinition, requestCard?: (spec: unknown) => Promise<unknown>) =>
    executeToolCall({ callId: "c1", name: def.name, input: { a: 1 } }, { tools: [def], vars: {}, ...(requestCard ? { requestCard: (_id: string, spec: unknown) => requestCard(spec) } : {}) } as never);

  it("puts each authority only in the presets that allow it", () => {
    const { tools, report } = install(withTools([tool("r", { authority: "read" }), tool("d", { authority: "draft" }), tool("a", { authority: "act" })]));
    expect(report.tools).toEqual(["r", "d", "a"]);
    expect(report.refusedTools).toEqual([]);
    expect(tools.namesInPreset("observer")).toEqual(["r"]);
    expect(tools.namesInPreset("draft")).toEqual(["d", "r"]);
    expect(tools.namesInPreset("executor")).toEqual(["a", "d", "r"]);
    expect(tools.get("r")?.side).toBe("read");
    expect(tools.get("a")?.side).toBe("write");
  });

  it.each([
    ["no authority", {}, "undeclared-authority"],
    ["an unknown authority", { authority: "admin" }, "undeclared-authority"],
    ["an inherited property name", { authority: "toString" }, "undeclared-authority"],
    ["a non-string authority", { authority: 1 }, "undeclared-authority"],
    ["a non-boolean confirm", { authority: "read", confirm: "yes" }, "invalid-confirm"],
    ["a non-object schema", { authority: "read", inputSchema: { type: "string" } }, "invalid-schema"],
  ])("keeps a tool with %s out of every preset", (_label, extra, reason) => {
    const { tools, report } = install(withTools([tool("t", extra)]));
    expect(report.refusedTools).toEqual([{ name: "t", reason }]);
    expect(tools.has("t")).toBe(false);
    expect(tools.resolve({ presets: ["observer", "draft", "executor"], allow: ["t"] })).toEqual([]);
  });

  it("refuses a tool the manifest does not declare, and an invalid name", () => {
    expect(install(withTools([tool("t", { authority: "read" })], [])).report.refusedTools).toEqual([{ name: "t", reason: "not-in-manifest" }]);
    expect(install(withTools([tool("a b", { authority: "read" })])).report.refusedTools).toEqual([{ name: "a b", reason: "invalid-name" }]);
  });

  it("refuses a tool whose description is not text or that has nothing to run", () => {
    expect(install(withTools([tool("t", { authority: "read", description: 5 })])).report.refusedTools).toEqual([{ name: "t", reason: "invalid-description" }]);
    expect(install(withTools([tool("t", { authority: "read", description: undefined })])).report.refusedTools).toEqual([{ name: "t", reason: "invalid-description" }]);
    expect(install(withTools([tool("t", { authority: "read", run: undefined })])).report.refusedTools).toEqual([{ name: "t", reason: "invalid-run" }]);
    expect(install(withTools([tool("t", { authority: "read", run: "x" })])).report.refusedTools).toEqual([{ name: "t", reason: "invalid-run" }]);
  });

  it("refuses entries that are not tools, and lists that are not lists, without a TypeError", () => {
    const good = tool("ok", { authority: "read" });
    const hostile = (extra: object) => ({ ...withTools([good]), ...extra }) as unknown as ChatPlugin;
    const { report, tools } = install(hostile({ tools: [null, 5, "x", [], good] }));
    expect(report.tools).toEqual(["ok"]);
    expect(report.refusedTools.map((r) => r.reason)).toEqual(["invalid-name", "invalid-name", "invalid-name", "invalid-name"]);
    expect(tools.has("ok")).toBe(true);
    const bare = installChatPlugin(new CardRegistry(BUILTIN_CARDS), { ...withTools([]), tools: [null] } as unknown as ChatPlugin, { tools: new ToolRegistry() });
    expect(bare.refusedTools).toEqual([{ name: "null", reason: "invalid-name" }]);
    for (const extra of [{ tools: {} }, { tools: "abc" }, { cardKinds: null }, { cardKinds: [null] }, { cardKinds: [5] }, { cardKinds: [{ kind: 3 }] }]) {
      expect(() => installChatPlugin(new CardRegistry(BUILTIN_CARDS), hostile(extra))).toThrow(PluginInstallError);
    }
  });

  it("installs cards but no tools when no tool registry is given", () => {
    const cards = new CardRegistry(BUILTIN_CARDS);
    const report = installChatPlugin(cards, withTools([tool("t", { authority: "read" })]));
    expect(cards.has(EDITOR_CARD_KIND)).toBe(true);
    expect(report.tools).toEqual([]);
    expect(report.refusedTools).toEqual([{ name: "t", reason: "no-tool-registry" }]);
  });

  it("never replaces a tool, and a collision installs nothing", () => {
    const tools = new ToolRegistry();
    const existing = { name: "t", description: "host", inputSchema: { type: "object" } } as ToolDefinition;
    tools.register(existing, ["observer"]);
    const cards = new CardRegistry(BUILTIN_CARDS);
    expect(() => installChatPlugin(cards, withTools([tool("t", { authority: "read" })]), { tools })).toThrow(/tool "t" is already registered/);
    expect(tools.get("t")).toBe(existing);
    expect(cards.has(EDITOR_CARD_KIND)).toBe(false);
  });

  it("runs a tool and passes the abort signal without claiming confirmation", async () => {
    const t = tool("r", { authority: "read" });
    const { tools } = install(withTools([t]));
    expect((await run(tools.get("r")!)).output).toEqual({ ran: "r" });
    expect(t.run.mock.calls[0]).toEqual([{ a: 1 }, {}]);
  });

  it("reports a tool that throws as a failed call", async () => {
    const { tools } = install(withTools([tool("r", { authority: "read", run: async () => { throw new Error("no chart"); } })]));
    const outcome = await run(tools.get("r")!);
    expect(outcome.failure).toBe("execution-error");
    expect(outcome.output).toMatchObject({ error: "no chart" });
  });

  describe("confirm", () => {
    const setup = () => {
      const t = tool("a", { authority: "act", confirm: true });
      return { t, def: install(withTools([t])).tools.get("a")! };
    };
    it("asks first and tells the plugin the user agreed", async () => {
      const { t, def } = setup();
      const ask = vi.fn(async () => ({ confirmed: true }));
      expect(def.side).toBe("confirm");
      expect((await run(def, ask)).output).toEqual({ ran: "a" });
      // Once: the plugin host asks, and the runtime's own check must not ask again.
      expect(ask).toHaveBeenCalledOnce();
      expect((ask.mock.calls[0] as unknown[])[0]).toMatchObject({ kind: "confirm", title: "Allow this?", danger: true });
      expect(t.run.mock.calls[0]).toEqual([{ a: 1 }, { confirmed: true }]);
    });
    it("shows the plugin's own approval wording", async () => {
      const t = tool("editor_set_title", {
        authority: "act",
        confirm: true,
        description: "Set the document title shown in the header, exports and revision history.",
        approval: (input: { title: string }) => ({
          description: `Your report will be titled “${input.title}”. The new title shows in the header, in exports, and in the revision history.`,
          title: "Rename the report?",
          confirmLabel: "Rename",
          danger: false,
        }),
      });
      const def = install(withTools([t])).tools.get("editor_set_title")!;
      const ask = vi.fn(async (_spec: unknown) => ({ confirmed: true }));
      await executeToolCall({ callId: "c1", name: "editor_set_title", input: { documentId: "launch-report", title: "Launch readiness report" } }, { tools: [def], vars: {}, requestCard: (_id, spec) => ask(spec) });
      expect(ask.mock.calls[0]![0]).toEqual({
        kind: "confirm",
        title: "Rename the report?",
        description: "Your report will be titled “Launch readiness report”. The new title shows in the header, in exports, and in the revision history.",
        summary: [],
        confirmLabel: "Rename",
        cancelLabel: "Not now",
      });
      expect(t.run).toHaveBeenCalledOnce();
    });
    it("words the approval for the person, without the plugin, tool name or raw input", async () => {
      const t = tool("editor_set_title", {
        authority: "draft",
        confirm: true,
        description: "Set the document title shown in the header, exports and revision history. Returns the new revision.",
      });
      const def = install(withTools([t])).tools.get("editor_set_title")!;
      const ask = vi.fn(async (_spec: unknown) => ({ confirmed: true }));
      await executeToolCall({ callId: "c1", name: "editor_set_title", input: { documentId: "launch-report", title: "Launch readiness report" } }, { tools: [def], vars: {}, requestCard: (_id, spec) => ask(spec) });
      const spec = (ask.mock.calls[0] as unknown[])[0] as { title: string; description: string; summary: { label: string; value: string }[] };
      expect(spec).toEqual({
        kind: "confirm",
        title: "Allow this?",
        description: "Set the document title shown in the header, exports and revision history.",
        summary: [
          { label: "Document", value: "launch-report" },
          { label: "Title", value: "Launch readiness report" },
        ],
        confirmLabel: "Allow",
        cancelLabel: "Not now",
      });
      const shown = [spec.title, spec.description, ...spec.summary.flatMap((row: { label: string; value: string }) => [row.label, row.value])].join("\n");
      expect(shown).not.toMatch(/editor_set_title|super-editor-chat-plugin|[{}"]/);
    });
    it.each([
      ["declines", { cancelled: true, reason: "The user declined." }],
      ["answers without agreeing", { confirmed: false }],
      ["answers nothing", undefined],
      ["answers with a truthy non-boolean", { confirmed: "true" }],
    ])("does not run when the user %s", async (_label, answer) => {
      const { t, def } = setup();
      const outcome = await run(def, async () => answer);
      expect(outcome.failure).toBe("denied");
      expect(t.run).not.toHaveBeenCalled();
    });
    it("does not run when the host cannot ask", async () => {
      const { t, def } = setup();
      expect((await run(def)).failure).toBe("denied");
      expect(t.run).not.toHaveBeenCalled();
    });
  });

  it("reports the surfaces this host does not render", () => {
    const plugin = withTools([]);
    plugin.manifest.capabilities.push({ id: "x.side", surface: "panel" }, { id: "x.board", surface: "canvas" });
    expect(install(plugin).report.unsupportedSurfaces).toEqual([{ id: "x.side", surface: "panel" }, { id: "x.board", surface: "canvas" }]);
  });

  it("lists the card kinds a plugin made for the side panel", () => {
    const plugin = withTools([]);
    plugin.manifest.capabilities.push({ id: "x.side", surface: "panel", cardKind: EDITOR_CARD_KIND });
    const { report } = install(plugin);
    expect(report.panelKinds).toEqual([EDITOR_CARD_KIND]);
    expect(report.unsupportedSurfaces).toEqual([]);
  });
});

describe("MountController with a mount that returns no handle", () => {
  it("reports it once at attach and stays detached, instead of failing on every update", async () => {
    for (const bad of [null, undefined, 5, {}, { update() {} }, Promise.resolve({ update() {}, destroy() {} })]) {
      const errors: unknown[] = [];
      const c = new MountController((() => bad) as never, (e) => errors.push(e));
      c.attach(container, {}, ctx);
      c.update({}, ctx);
      c.detach();
      expect(c.attached).toBe(false);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(TypeError);
    }
    const c = new MountController((() => Promise.resolve(handle())) as never, () => {});
    c.attach(container, {}, ctx);
  });
});
