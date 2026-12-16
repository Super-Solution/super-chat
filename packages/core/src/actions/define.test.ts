import { describe, expect, it, vi } from "vitest";
import { executeToolCall } from "../runtime/execute-tools.js";
import { ToolRegistry } from "../tools/registry.js";
import { createAppActionTools } from "../app-state/app-state.js";
import { defineAction, registerActions } from "./define.js";

const purchase = defineAction<{ vendor: string; amount: number }>({
  name: "requestPurchase",
  description: "Send a purchase request to a vendor.",
  input: {
    type: "object",
    required: ["vendor", "amount"],
    properties: { vendor: { type: "string" }, amount: { type: "number", minimum: 1 } },
    additionalProperties: false,
  },
  side: "confirm",
  presets: ["executor"],
  approval: (input) => ({ title: "Send the request?", summary: [{ label: "Vendor", value: input.vendor }] }),
  run: async (input) => ({ output: { requestId: `r_${input.vendor}` } }),
});

describe("defineAction", () => {
  it("keeps the definition and defaults side to write and presets to none", () => {
    const plain = defineAction({ name: "noop", description: "Nothing.", input: { type: "object" }, run: () => undefined });
    expect(plain.side).toBe("write");
    expect(plain.presets).toEqual([]);
    expect(purchase.presets).toEqual(["executor"]);
    expect(Object.isFrozen(purchase)).toBe(true);
  });

  it("refuses a definition every caller could not use", () => {
    expect(() => defineAction({ name: "", description: "", input: {}, run: () => 1 })).toThrow(/name/);
    expect(() => defineAction({ name: "a/b", description: "", input: {}, run: () => 1 })).toThrow(/cannot contain/);
    expect(() => defineAction({ name: "x", description: "", input: {} } as never)).toThrow(/run/);
  });

  it("turns into a tool with the same name, schema, side and approval wording", () => {
    const tool = purchase.toTool();
    expect(tool).toMatchObject({ name: "requestPurchase", side: "confirm", inputSchema: purchase.input });
    expect(tool.approval?.({ vendor: "Acme", amount: 3 })).toMatchObject({ title: "Send the request?" });
    expect(purchase.toTool()).not.toBe(tool);
  });

  it("checks the input before run, with problems a model can act on", async () => {
    const run = vi.fn(() => ({ ok: true }));
    const action = defineAction({ name: "a", description: "A.", input: purchase.input, run });
    const result = (await action.toTool().execute!({ vendor: "Acme", amount: 0 }, { vars: {}, callId: "c" })) as { failure?: string; output: { error: string } };
    expect(result.failure).toBe("invalid-input");
    expect(result.output.error).toMatch(/amount must be at least 1/);
    expect(run).not.toHaveBeenCalled();
  });

  it("can skip the check, and reads undefined as ok", async () => {
    const action = defineAction({ name: "a", description: "A.", input: purchase.input, validate: false, run: () => undefined });
    expect(await action.toTool().execute!({}, { vars: {}, callId: "c" })).toEqual({ output: { ok: true } });
  });

  it("runs through the shared executor, where confirm still needs a yes", async () => {
    const tools = [purchase.toTool()];
    const refused = await executeToolCall({ callId: "c1", name: "requestPurchase", input: { vendor: "Acme", amount: 3 } }, { tools, vars: {} });
    expect(refused.failure).toBe("denied");
    const approved = await executeToolCall(
      { callId: "c2", name: "requestPurchase", input: { vendor: "Acme", amount: 3 } },
      { tools, vars: {}, requestCard: async () => ({ confirmed: true }) },
    );
    expect(approved).toMatchObject({ output: { requestId: "r_Acme" } });
  });

  it("registers each action under its own presets", () => {
    const read = defineAction({ name: "look", description: "Look.", input: { type: "object" }, side: "read", presets: ["observer"], run: () => 1 });
    const hidden = defineAction({ name: "secret", description: "Skill-gated.", input: { type: "object" }, run: () => 1 });
    const registry = registerActions(new ToolRegistry(), [purchase, read, hidden]);
    expect(registry.resolve({ presets: ["observer"] }).map((t) => t.name)).toEqual(["look"]);
    expect(registry.resolve({ presets: ["observer", "executor"] }).map((t) => t.name)).toEqual(["look", "requestPurchase"]);
    expect(registry.presetsFor("secret")).toEqual([]);
  });
});

describe("createAppActionTools on defineAction", () => {
  it("keeps the old behaviour: no schema check, write by default, output wrapped", async () => {
    const [tool] = createAppActionTools([
      { name: "applyFilter", description: "Filter.", inputSchema: { type: "object", required: ["q"] }, run: (input) => ({ applied: input }) },
    ]);
    expect(tool!.side).toBe("write");
    expect(await tool!.execute!({}, { vars: {}, callId: "c" })).toEqual({ output: { applied: {} } });
  });
});
