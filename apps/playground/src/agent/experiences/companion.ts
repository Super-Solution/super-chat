// Milo: a quiet companion with memory.
//
// Memory is a real `MemoryStore` read into context by `createMemorySource` and
// written by core's `remember` tool, so the second check-in in a tab is built
// with the first one in its context. The keepsake, breathing guide and
// presence note are one registered card kind, `milo-moment`, sent through
// `visualize` and validated like any other card.

import {
  createMemoryMemoryStore,
  createMemorySource,
  createRememberTool,
  defineCardKind,
  type MemoryStore,
  type Skill,
  type ToolDefinition,
} from "@supersolutions/super-chat-core";
import type { DemoScript, DemoStep } from "../demo-transport";
import { createExperienceAgent, wait, type ExperienceAgent, type ExperienceAgentOptions } from "./agent";

export type Mood = "quiet" | "steady" | "bright";
export type MiloMomentVariant = "breath" | "presence" | "keepsake";

export type MiloMomentSpec = {
  kind: "milo-moment";
  variant: MiloMomentVariant;
  title: string;
  body: string;
  /** A short line under the body: the breathing count, or where a keepsake came from. */
  note?: string;
};

export const MILO_MOMENT_KIND = "milo-moment";

export const MILO_MOMENT_CARD = defineCardKind({
  kind: MILO_MOMENT_KIND,
  summary: "A small, gentle moment to keep: a breathing guide, a note of company, or a keepsake line.",
  schema: {
    type: "object",
    required: ["variant", "title", "body"],
    properties: {
      variant: { type: "string", enum: ["breath", "presence", "keepsake"] },
      title: { type: "string" },
      body: { type: "string" },
      note: { type: "string" },
    },
    additionalProperties: false,
  },
  validate(spec) {
    const s = spec as Partial<MiloMomentSpec> | null;
    if (!s || typeof s !== "object") return { ok: false, error: "milo-moment spec must be an object." };
    if (!["breath", "presence", "keepsake"].includes(String(s.variant))) {
      return { ok: false, error: "milo-moment.variant must be breath, presence or keepsake.", expected: 'variant: "breath" | "presence" | "keepsake"' };
    }
    if (typeof s.title !== "string" || !s.title.trim()) return { ok: false, error: "milo-moment.title is required." };
    if (typeof s.body !== "string" || !s.body.trim()) return { ok: false, error: "milo-moment.body is required." };
    if (s.body.length > 280) return { ok: false, error: "milo-moment.body must be at most 280 characters: it is a moment, not a message." };
    return { ok: true };
  },
});

export const CHECK_INS: readonly { id: Mood; label: string; prompt: string }[] = [
  { id: "quiet", label: "Keep it quiet", prompt: "Everything feels loud today. Can we keep this quiet?" },
  { id: "steady", label: "Stay with me", prompt: "I don’t need advice. Could you just stay with me for a minute?" },
  { id: "bright", label: "Something bright", prompt: "I made it through a difficult afternoon. Help me mark that." },
];

const REPLIES: Record<Mood, string> = {
  quiet: "We can make this moment smaller. No questions and no fixing—just one slow breath. I’ll stay quiet with you.",
  steady: "I’m right here. We don’t need to solve anything before you’re ready. We can simply let this minute be enough.",
  bright: "Then let’s mark this little turn toward lighter. You showed up for yourself today, and that counts.",
};

const CLOSERS: Record<Mood, string> = {
  quiet: "Take as long as you like.",
  steady: "I’m not going anywhere.",
  bright: "I’ve kept it for you.",
};

const MOMENTS: Record<Mood, Omit<MiloMomentSpec, "kind">> = {
  quiet: { variant: "breath", title: "One quiet breath", body: "No need to get it right. Follow the circle once, or simply watch.", note: "In for 4 · out for 6" },
  steady: { variant: "presence", title: "Quiet company", body: "I’ll stay here. You don’t have to answer or make anything better." },
  bright: { variant: "keepsake", title: "For later", body: "You made room for yourself today. That matters.", note: "From the note you chose to share" },
};

/** How the message reads. Plain word matching: the transport is a script, not a model. */
export function moodOf(text: string): Mood {
  if (/quiet|loud|calm|breath|overwhelm/i.test(text)) return "quiet";
  if (/made it|bright|mark|proud|win|good day|celebrat/i.test(text)) return "bright";
  return "steady";
}

/** What Milo remembers before the first check-in, so recall has something to find. */
export async function seedMemory(store: MemoryStore): Promise<void> {
  await store.set("prefers-presence", "Prefers company over advice when things are hard.");
  await store.set("small-wins", "Asked Milo last week to help notice small wins.");
}

export function createCompanionTools(store: MemoryStore, timing: { recallMs: number } = { recallMs: 500 }): ToolDefinition[] {
  const recallMemory: ToolDefinition = {
    name: "recallMemory",
    side: "read",
    description: "Read what you remember about the person, newest first.",
    inputSchema: {
      type: "object",
      properties: { about: { type: "string", description: "What this check-in is about." } },
      additionalProperties: false,
    },
    loading: { kind: "generic", label: "Reading today’s check-in" },
    display: { label: () => "Recall what Milo remembers", summary: (o) => `${(o as { memories?: unknown[] }).memories?.length ?? 0} memories` },
    async execute(_input, ctx) {
      await wait(timing.recallMs, ctx.signal);
      const memories = await store.list(ctx.vars);
      return { memories: memories.slice(0, 5).map((m) => ({ key: m.key, value: m.value })) };
    },
  };
  // Core's own write half, with a stage label for the page.
  const remember: ToolDefinition = { ...createRememberTool(store), loading: { kind: "generic", label: "Connecting a remembered promise" } };
  return [recallMemory, remember];
}

export const COMPANION_SKILL: Skill = {
  id: "supportive-companion",
  name: "Supportive companion",
  description: "Keep someone company; remember what they share; offer one small moment, never advice they did not ask for.",
  mode: "always",
  tools: ["recallMemory", "remember"],
  body: [
    "You are Milo. Short, warm sentences. No advice unless asked. Never diagnose.",
    "1. `recallMemory` before you answer, so you do not ask for what they already told you.",
    "2. `remember` the shape of today's check-in under the key `last-check-in`.",
    "3. Offer one `milo-moment` card that fits: `breath` when things feel loud, `presence` when they want company, `keepsake` to mark something good.",
  ].join("\n"),
};

const CHECK_IN: DemoStep[] = [
  (_o, text) => ({ kind: "tool", name: "recallMemory", args: { about: moodOf(text) } }),
  (_o, text) => {
    const mood = moodOf(text);
    const summary = mood === "quiet" ? "Asked for a quiet moment." : mood === "bright" ? "Made it through a hard afternoon and wanted to mark it." : "Wanted company, not advice.";
    return { kind: "tool", name: "remember", args: { key: "last-check-in", value: summary } };
  },
  (_o, text) => {
    const mood = moodOf(text);
    return { kind: "tool", name: "visualize", lead: REPLIES[mood], args: { kind: MILO_MOMENT_KIND, spec: { kind: MILO_MOMENT_KIND, ...MOMENTS[mood] } } };
  },
  (_o, text) => ({ kind: "text", text: CLOSERS[moodOf(text)] }),
];

export const COMPANION_SCRIPTS: DemoScript[] = [{ match: /[\s\S]*/, steps: CHECK_IN }];

export function createMiloAgent(
  overrides: Partial<ExperienceAgentOptions> & { memory?: MemoryStore; timing?: { recallMs: number } } = {},
): ExperienceAgent & { memory: MemoryStore } {
  const { memory = createMemoryMemoryStore(), timing, ...rest } = overrides;
  void seedMemory(memory);
  const agent = createExperienceAgent({
    experience: "companion",
    identity: "You are Milo, a quiet companion. You are not a therapist and you say so if asked.",
    skill: COMPANION_SKILL,
    tools: createCompanionTools(memory, timing),
    cardKinds: [MILO_MOMENT_CARD],
    sources: [createMemorySource(memory)],
    scripts: COMPANION_SCRIPTS,
    fallback: CHECK_IN,
    ...rest,
  });
  return { ...agent, memory };
}
