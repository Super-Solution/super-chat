import { describe, expect, it } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import { userMessage } from "../content/parts.js";
import { SkillRegistry, type SkillRegistryOptions } from "./registry.js";
import type { Skill, SkillMode } from "./types.js";

const packs = (mode: SkillMode): Skill[] => [
  { id: "core", name: "Core", description: "Base.", mode: "always", body: "Be exact.", priority: 2 },
  { id: "research", name: "Research", description: "Looking up.", mode, body: "Cite it.", tools: ["search"], priority: 1 },
  { id: "drafting", name: "Drafting", description: "Writing.", mode, body: "Keep their words.", tools: ["save"] },
  { id: "extra", name: "Extra", description: "On demand.", mode: "manual", body: "More." },
];

const build = (mode: SkillMode, options: SkillRegistryOptions = {}, query = "hello", forceSkillIds?: string[]) =>
  new ContextBuilder({ identity: "You help.", skills: new SkillRegistry(packs(mode), options) }).build({
    messages: [userMessage(query)],
    forceSkillIds,
  });

describe("routed skills", () => {
  it("loads everything, as the same text as always-on skills, with no route or an unsure one", async () => {
    const before = await build("always");
    for (const options of [{}, { route: () => undefined }]) {
      const after = await build("routed", options);
      expect(after.system).toBe(before.system);
      expect(after.toolNames).toEqual(before.toolNames);
    }
  });

  it("loads only what the route names, with only those tools", async () => {
    const built = await build("routed", { route: () => ["drafting"] });
    expect(built.system).toContain("Keep their words.");
    expect(built.system).not.toContain("Cite it.");
    expect(built.toolNames).toEqual(["save"]);
    const none = await build("routed", { route: async () => [] });
    expect(none.skills.map((s) => s.id)).toEqual(["core"]);
    expect(none.toolNames).toEqual([]);
  });

  it("does not offer a routed skill in the loadSkill index, and lets a forced one in", async () => {
    const built = await build("routed", { route: () => [] }, "hello", ["research"]);
    expect(built.system).toContain("Cite it.");
    expect(built.system).toContain("- extra: On demand.");
    expect(built.system).not.toContain("- drafting:");
  });

  it("gives the route the question and the conversation", async () => {
    const seen: unknown[] = [];
    await build("routed", { route: (ctx) => void seen.push(ctx.query, ctx.messages?.length) }, "as a table");
    expect(seen).toEqual(["as a table", 1]);
  });

  it("loads everything and says so when the route throws or names an unknown id", async () => {
    for (const route of [
      () => {
        throw new Error("broken");
      },
      () => ["drafting", "reserch"],
    ]) {
      const errors: unknown[] = [];
      const built = await build("routed", { route, onRouteError: (e) => errors.push(e) });
      expect(built.skills.map((s) => s.id)).toEqual(["core", "research", "drafting"]);
      expect(errors).toHaveLength(1);
    }
  });
});
