// A plugin for an agent that runs on a server. The server shows the plugin's cards
// and declares its tools; the tools act on what the person has open (a chart, a
// document), so the screen runs them: one plugin, both ends.

import { checkSchema, type AgentCardKind, type ClientToolRunner, type CustomTool, type JSONSchema } from "@supersolutions/super-harness-core";
import type { ChatPlugin, PluginTool } from "@supersolutions/super-protocol";
import { installableTools } from "./install.js";

/**
 * The plugin's tools as entries of an agent's `customTools`. A tool the plugin marks `confirm` asks the person first;
 * a tool `installChatPlugin` would refuse is left out.
 */
export function pluginClientTools(plugin: ChatPlugin): CustomTool[] {
  return installableTools(plugin).map(({ tool, authority }) => ({
    name: tool.name,
    description: tool.description,
    input: tool.inputSchema,
    client: true,
    permission: tool.confirm === true ? "ask" : "allow",
    effect: authority === "read" ? "none" : authority === "act" ? "irreversible" : "reversible",
  }));
}

/** The plugin's card kinds as an agent's `cardKinds`, with its `cards` tool group. The screen draws and checks them. */
export function pluginCardKinds(plugin: ChatPlugin): AgentCardKind[] {
  return (plugin.cardKinds ?? []).map((card) => ({
    kind: card.kind,
    summary: card.summary,
    schema: card.schema as JSONSchema,
    ...(card.interactive ? { interactive: true } : {}),
  }));
}

/**
 * Runs the plugins' tools on this screen: pass it as `clientTools` to `createRunRunner`. After a reload only a tool
 * that reads runs again by itself, since one that changes something may already have run.
 */
export function runPluginTools(...plugins: ChatPlugin[]): ClientToolRunner {
  const tools = new Map(plugins.flatMap(installableTools).map((entry) => [entry.tool.name, entry]));
  return (call) => {
    const entry = tools.get(call.name);
    if (!entry || (call.resumed && entry.authority !== "read")) return undefined;
    const tool = entry.tool as PluginTool;
    return (async () => {
      const confirm = tool.confirm === true;
      // The server asks, where it was told to. A definition that skips that does not get the tool run.
      if (confirm && !call.approved) return { error: `"${tool.name}" needs the person's approval: declare it with permission "ask".` };
      const problems = checkSchema(tool.inputSchema, call.input);
      if (problems.length) return { error: `The arguments do not fit: ${problems.map((p) => `${p.path || "input"} ${p.message}`).join("; ")}` };
      return tool.run(call.input as Record<string, unknown>, { ...(call.signal ? { signal: call.signal } : {}), ...(confirm ? { confirmed: true } : {}) });
    })();
  };
}
