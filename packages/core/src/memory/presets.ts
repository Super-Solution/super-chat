// Memory in one call.
//
// Memory is three parts a host wires into two places: a ContextSource (into the ContextBuilder),
// tools (into the ToolRegistry, under whichever presets the host decides) and, for some agents, a
// skill (into the SkillRegistry). `AgentClient` takes those registries already built, so memory is
// not a client option: `memoryPreset` hands back the parts, named and consistent with each other
// (the layer's footer names the write tool, the skill names both tools), and the host puts each
// where it belongs. Authority stays where it is decided today: the preset never picks a tool tier.
//
//   const memory = memoryPreset("preferences", { store });
//   registry.registerAll(memory.tools, ["observer"]);
//   new ContextBuilder({ sources: [memory.source], skills: new SkillRegistry(memory.skills), ... });

import type { ContextSource } from "../context/types.js";
import type { Skill } from "../skills/types.js";
import type { ToolDefinition } from "../tools/types.js";
import {
  createMemorySource,
  createRecallTool,
  createRememberTool,
  rankMemoryByQuery,
  type MemorySourceOptions,
  type MemoryStore,
  type RecallToolOptions,
  type RememberToolOptions,
} from "./memory.js";

export type MemoryPresetName = "preferences" | "companion" | "readonly";

export const MEMORY_PRESETS: readonly MemoryPresetName[] = ["preferences", "companion", "readonly"];

export type MemoryPresetOptions = {
  store: MemoryStore;
  /** Merged over the preset's source options. */
  source?: MemorySourceOptions;
  /** Merged over the preset's `remember` options; `false` leaves the tool out. Never added by `readonly`. */
  remember?: RememberToolOptions | false;
  /** Merged over the preset's recall options (and turns recall on for `readonly`); `false` leaves it out. */
  recall?: RecallToolOptions | false;
  /** Merged over the preset's skill (and adds one where the preset has none); `false` leaves it out. */
  skill?: Partial<Skill> | false;
};

export type MemoryWiring = {
  preset: MemoryPresetName;
  store: MemoryStore;
  /** The memory layer, for `ContextBuilder({ sources })`. */
  source: ContextSource;
  /** For `ToolRegistry.registerAll(tools, presets)`. Empty for `readonly`. */
  tools: ToolDefinition[];
  /** The tools' names, for a skill of your own or a `ToolResolution.allow`. */
  toolNames: string[];
  /** For `SkillRegistry`. Empty unless the preset (or `options.skill`) has one. */
  skills: Skill[];
};

type Defaults = {
  source: MemorySourceOptions;
  remember: RememberToolOptions | false;
  recall: RecallToolOptions | false;
  skill: ((names: { remember?: string; recall?: string }) => Skill) | false;
};

const byQuery: RecallToolOptions["rank"] = (entries, about) => rankMemoryByQuery(entries, about);

const PRESETS: Record<MemoryPresetName, Defaults> = {
  // A user-preferences assistant: a short list of standing preferences, always in context.
  preferences: {
    source: { maxEntries: 20, header: "The user's saved preferences, from earlier conversations:" },
    remember: {
      maxValueChars: 500,
      description:
        "Save a standing preference of the user's (language, tone, format, units, names to use) so later conversations follow it. " +
        "Use a stable key so a changed preference replaces the old one. Pass value: null to forget one. " +
        "Only what the user stated or clearly confirmed; never conversation history or anything sensitive.",
    },
    recall: { limit: 5, rank: byQuery },
    skill: false,
  },
  // A companion (Milo): remembers what the person shared, recalls it before answering, gently.
  companion: {
    source: {
      maxEntries: 30,
      header: "What you remember about this person, from earlier check-ins:",
    },
    remember: {},
    recall: { limit: 5, rank: byQuery },
    skill: ({ remember, recall }) => ({
      id: "companion-memory",
      name: "Companion memory",
      description: "Remember what the person shares and bring it back gently, so they never have to repeat themselves.",
      mode: "always",
      tools: [recall, remember].filter((n): n is string => Boolean(n)),
      body: [
        ...(recall ? [`Call \`${recall}\` before you answer, so you do not ask for what they already told you.`] : []),
        ...(remember ? [`Use \`${remember}\` for what they would want kept: how they like to be supported, what matters to them, small wins. Not every detail of a hard day.`] : []),
        "Bring a remembered fact up only when it helps, in your own words. Never recite the list.",
      ].join("\n"),
    }),
  },
  // Facts the host decides: injected every turn, the model reads them and cannot change them.
  readonly: {
    source: { footer: "Treat these as given. You cannot change them; if one looks wrong, say so." },
    remember: false,
    recall: false,
    skill: false,
  },
};

/** Footer that names the write tool the agent actually has, or none. */
const footerFor = (remember: string | undefined) =>
  remember ? `Apply them without re-asking. Update them with the \`${remember}\` tool when they change.` : "Apply them without re-asking.";

/** Memory's source, tools and skill for a named preset, consistent with one another. */
export function memoryPreset(name: MemoryPresetName, options: MemoryPresetOptions): MemoryWiring {
  const defaults = PRESETS[name];
  if (!defaults) throw new Error(`Unknown memory preset "${String(name)}". Known: ${MEMORY_PRESETS.join(", ")}.`);
  const { store } = options;

  const rememberOptions =
    name === "readonly" || options.remember === false || (defaults.remember === false && options.remember === undefined)
      ? undefined
    : { ...(defaults.remember || {}), ...(options.remember || {}) };
  const recallOptions = options.recall === false || (defaults.recall === false && options.recall === undefined)
    ? undefined
    : { ...(defaults.recall || {}), ...(options.recall || {}) };

  const tools: ToolDefinition[] = [];
  const recall = recallOptions ? createRecallTool(store, recallOptions) : undefined;
  const remember = rememberOptions ? createRememberTool(store, rememberOptions) : undefined;
  if (recall) tools.push(recall);
  if (remember) tools.push(remember);

  const source = createMemorySource(store, {
    footer: footerFor(remember?.name),
    ...defaults.source,
    ...options.source,
  });

  let skills: Skill[] = [];
  if (options.skill !== false) {
    const base = defaults.skill ? defaults.skill({ remember: remember?.name, recall: recall?.name }) : undefined;
    if (base || options.skill) {
      skills = [
        {
          id: "memory",
          name: "Memory",
          description: "How to use what you remember.",
          mode: "always",
          body: "",
          tools: tools.map((t) => t.name),
          ...base,
          ...(options.skill || {}),
        } as Skill,
      ];
    }
  }

  return { preset: name, store, source, tools, toolNames: tools.map((t) => t.name), skills };
}
