// Counsel: contract review over a synthetic Vertex MSA.
//
// The agreement and its findings live here, not in the page: the page renders
// the paper, and the findings pane fills only from what `flagClauses` returned
// in this run. The scripted model calls the tools in the order a reviewer
// would (read, trace, cite), and the citations card is built from the tool
// output, so it can only cite what the tool found.

import type { Skill, ToolDefinition } from "@supersolutions/super-harness-core";
import type { DemoScript, DemoStep } from "../demo-transport";
import { createExperienceAgent, wait, type ExperienceAgent, type ExperienceAgentOptions } from "./agent";

export type RiskId = "liability" | "indemnity" | "renewal";

export type ContractFinding = {
  id: RiskId;
  section: string;
  page: number;
  title: string;
  severity: "High" | "Medium";
  signal: string;
  current: string;
  fallback: string;
  rationale: string;
  citation: string;
};

export const CONTRACT = {
  docId: "vertex-msa",
  title: "Vertex MSA (v2.3)",
  revision: 1,
  effective: "2026-09-01",
} as const;

/** The flagged clauses, as the review tool knows them. The page draws the same wording on the paper. */
export const CONTRACT_FINDINGS: readonly ContractFinding[] = [
  {
    id: "liability",
    section: "§ 10.1",
    page: 7,
    title: "Asymmetric liability cap",
    severity: "High",
    signal: "Vendor remedies are capped while Customer exposure is not.",
    current:
      "Vertex's aggregate liability will not exceed fees paid in the preceding three months. Customer's payment, indemnity, and confidentiality obligations are uncapped.",
    fallback:
      "Each party's aggregate liability will not exceed fees paid or payable in the preceding twelve months, subject to mutually applicable exclusions.",
    rationale:
      "A three-month cap is materially below the commercial value of the term, while the carve-outs place nearly all residual exposure on Customer.",
    citation: "Vertex MSA § 10.1, lines 171–178",
  },
  {
    id: "indemnity",
    section: "§ 8.2",
    page: 6,
    title: "Unbounded indemnity",
    severity: "High",
    signal: "No causation limit and no exclusion for indirect loss.",
    current:
      "Customer will indemnify Vertex from any and all claims, losses, damages, costs, and expenses arising from or relating to Customer's use of the Services.",
    fallback:
      "Customer will indemnify Vertex from third-party claims to the extent directly caused by Customer's material breach of this Agreement or unlawful use of the Services.",
    rationale:
      "The current clause reaches first-party and remote losses without tying recovery to breach, fault, or a third-party claim.",
    citation: "Vertex MSA § 8.2, lines 142–147",
  },
  {
    id: "renewal",
    section: "§ 13.3",
    page: 9,
    title: "Narrow non-renewal window",
    severity: "Medium",
    signal: "Notice must be delivered 90 days before renewal.",
    current:
      "The Order renews automatically for successive one-year terms unless either party gives at least ninety days' prior written notice.",
    fallback:
      "The Order renews only with written confirmation from both parties, or may be declined on thirty days' written notice before the end of the then-current term.",
    rationale:
      "The long notice window can lock the business into another annual term before budget and performance review are complete.",
    citation: "Vertex MSA § 13.3, lines 224–229",
  },
];

/** The paper's blocks, in order. Block indices are what a quote from the page anchors to. */
export const CONTRACT_BLOCKS: readonly { id: string; label?: string; text: string; finding?: RiskId }[] = [
  { id: "recital", text: "This Master Services Agreement governs Customer's access to and use of the hosted software and related professional services described in an Order Form." },
  { id: "8.1", label: "8.1 Vendor indemnity.", text: "Vertex will defend Customer against a third-party claim alleging that the Services directly infringe a United States patent or copyright." },
  { id: "8.2", label: "8.2 Customer indemnity.", text: CONTRACT_FINDINGS[1]!.current, finding: "indemnity" },
  { id: "10.1", label: "10.1 Aggregate liability.", text: CONTRACT_FINDINGS[0]!.current, finding: "liability" },
  { id: "10.2", label: "10.2 Excluded damages.", text: "Neither party will be liable for lost profits or consequential damages, except for Customer obligations identified above." },
  { id: "13.3", label: "13.3 Renewal.", text: CONTRACT_FINDINGS[2]!.current, finding: "renewal" },
];

const SECTIONS = [
  { section: "§ 8", heading: "Indemnification", blocks: ["8.1", "8.2"] },
  { section: "§ 10", heading: "Limitation of Liability", blocks: ["10.1", "10.2"] },
  { section: "§ 13", heading: "Term and Renewal", blocks: ["13.3"] },
];

/** Tool latency, so the reading and tracing stages are visible. Tests pass 0. */
export type LegalTiming = { readMs: number; traceMs: number };

export function createLegalTools(timing: LegalTiming = { readMs: 700, traceMs: 900 }): ToolDefinition[] {
  const readContract: ToolDefinition = {
    name: "readContract",
    side: "read",
    description: "Read the agreement open in the workspace: its sections and clause numbers.",
    inputSchema: {
      type: "object",
      required: ["document"],
      properties: { document: { type: "string", description: "Name of the agreement." } },
      additionalProperties: false,
    },
    loading: { kind: "document", label: "Reading Vertex MSA" },
    display: { label: () => "Read the agreement", summary: (o) => `${(o as { sections?: unknown[] }).sections?.length ?? 0} sections` },
    async execute(input, ctx) {
      await wait(timing.readMs, ctx.signal);
      const { document } = (input ?? {}) as { document?: string };
      return {
        document: document ?? CONTRACT.title,
        effective: CONTRACT.effective,
        sections: SECTIONS.map((s) => ({ section: s.section, heading: s.heading, clauses: s.blocks })),
      };
    },
  };

  const flagClauses: ToolDefinition = {
    name: "flagClauses",
    side: "read",
    description:
      "Test the agreement's clauses against counsel's negotiation policy. Returns each clause that fails, with severity, the current wording, counsel's fallback wording and the source location.",
    inputSchema: {
      type: "object",
      required: ["document"],
      properties: {
        document: { type: "string" },
        focus: { type: "string", description: "Optional: liability, indemnity or renewal." },
      },
      additionalProperties: false,
    },
    loading: { kind: "generic", label: "Tracing liability clauses" },
    display: { label: () => "Test clauses against policy", summary: (o) => `${(o as { findings?: unknown[] }).findings?.length ?? 0} findings` },
    async execute(input, ctx) {
      await wait(timing.traceMs, ctx.signal);
      const { focus } = (input ?? {}) as { focus?: string };
      const f = focus?.toLowerCase();
      const findings = f ? CONTRACT_FINDINGS.filter((x) => x.id.includes(f) || x.title.toLowerCase().includes(f) || x.section.includes(f)) : CONTRACT_FINDINGS;
      return { document: CONTRACT.title, findings };
    },
  };

  const explainClause: ToolDefinition = {
    name: "explainClause",
    side: "read",
    description: "Look up the clause a passage comes from and whether counsel's policy flags it.",
    inputSchema: {
      type: "object",
      required: ["passage"],
      properties: { passage: { type: "string", description: "Words quoted from the agreement, or a clause number." } },
      additionalProperties: false,
    },
    loading: { kind: "generic", label: "Finding the clause" },
    display: { label: () => "Look up the quoted clause" },
    async execute(input, ctx) {
      await wait(Math.min(timing.traceMs, 500), ctx.signal);
      const passage = String((input as { passage?: unknown } | undefined)?.passage ?? "").trim();
      const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ");
      const needle = norm(passage);
      const block = CONTRACT_BLOCKS.find((b) => needle && (norm(b.text).includes(needle) || needle.includes(norm(b.text)) || needle.includes(b.id)));
      if (!block) return { output: { found: false, passage: passage.slice(0, 200) }, failure: "not-found" as const };
      const finding = CONTRACT_FINDINGS.find((x) => x.id === block.finding);
      return { clause: block.id, label: block.label ?? "Recital", flagged: Boolean(finding), ...(finding ? { finding } : {}) };
    },
  };

  return [readContract, flagClauses, explainClause];
}

export const LEGAL_SKILL: Skill = {
  id: "contract-review",
  name: "Contract review",
  description: "Review the open agreement for negotiation risk and answer questions about its clauses.",
  mode: "always",
  tools: ["readContract", "flagClauses", "explainClause"],
  body: [
    "Review the agreement open in the workspace.",
    "1. `readContract`, then `flagClauses`. Never describe a clause you have not read.",
    "2. Cite every finding with a `citations` card whose items are the clauses `flagClauses` returned.",
    "3. When the person quotes a passage, call `explainClause` with it before answering.",
    "Not legal advice: say so when asked for a conclusion.",
  ].join("\n"),
};

type FlagOutput = { findings?: ContractFinding[] };
type ExplainOutput = { found?: false; clause?: string; label?: string; flagged?: boolean; finding?: ContractFinding };

const isQuoted = (text: string) => /Quoted from "/.test(text);
/** The quoted words, out of the fenced block the client wrote into the message. */
function quotedPassage(text: string): string {
  const m = text.match(/```+markdown\n([\s\S]*?)\n```+/);
  return (m?.[1] ?? text).trim().slice(0, 400);
}
const sectionAsked = (text: string): RiskId | undefined =>
  /indemn|8\.2/i.test(text) ? "indemnity" : /renew|13\.3/i.test(text) ? "renewal" : /liabil|cap\b|10\.1/i.test(text) ? "liability" : undefined;

const citationsStep = (outputs: unknown[]) => {
  const findings = (outputs.at(-1) as FlagOutput | undefined)?.findings ?? [];
  return {
    kind: "tool" as const,
    name: "visualize",
    args: {
      kind: "citations",
      spec: {
        kind: "citations",
        id: "vertex-findings",
        title: "Where each finding sits",
        items: findings.map((f) => ({
          id: f.id,
          title: `${f.section} ${f.title}`,
          source: CONTRACT.title,
          locator: f.citation,
          snippet: f.current,
          relevance: f.severity === "High" ? "high" : "medium",
        })),
      },
    },
  };
};

function reviewSummary(outputs: unknown[]): string {
  const findings = (outputs.find((o) => Array.isArray((o as FlagOutput | null)?.findings)) as FlagOutput | undefined)?.findings ?? [];
  const high = findings.filter((f) => f.severity === "High");
  if (!findings.length) return "No clause in the sections I read fails counsel's policy.";
  return (
    `${findings.length} findings, ${high.length} of them high. ` +
    `${high.map((f) => `${f.section} (${f.title.toLowerCase()})`).join(" and ")} are the ones to negotiate first. ` +
    "Select a finding to read counsel's fallback, or quote any passage and ask about it. Not legal advice."
  );
}

/** The full review: read → trace → cite → summarise. */
const REVIEW: DemoStep[] = [
  { kind: "tool", name: "readContract", args: { document: CONTRACT.title } },
  { kind: "tool", name: "flagClauses", args: { document: CONTRACT.title } },
  citationsStep,
  (outputs) => ({ kind: "text", text: reviewSummary(outputs) }),
];

/** A question about one passage or clause: look it up, then answer from what came back. */
const EXPLAIN: DemoStep[] = [
  (_outputs, text) => {
    const asked = sectionAsked(text);
    const passage = isQuoted(text) ? quotedPassage(text) : CONTRACT_BLOCKS.find((b) => b.finding === asked)?.id ?? text;
    return { kind: "tool", name: "explainClause", args: { passage } };
  },
  (outputs) => {
    const out = outputs.at(-1) as ExplainOutput | { error?: string } | undefined;
    const found = out && "clause" in out ? out : undefined;
    if (!found) return { kind: "text", text: "I could not match that passage to a clause in the Vertex MSA. Quote the words exactly as they appear on the page." };
    if (!found.finding) return { kind: "text", text: `That is ${found.label?.replace(/\.$/, "") ?? `clause ${found.clause}`}. Counsel's policy does not flag it.` };
    const f = found.finding;
    return {
      kind: "text",
      text: `That passage is ${f.section}, ${f.title.toLowerCase()} (${f.severity.toLowerCase()}). ${f.rationale}\n\nCounsel's fallback: “${f.fallback}”\n\nNot legal advice.`,
    };
  },
];

export const LEGAL_SCRIPTS: DemoScript[] = [
  // A quote, or a question naming a flagged clause, is about one passage.
  { match: /Quoted from "|\b(8\.2|10\.1|13\.3)\b|indemn|renewal|liability cap|this clause/i, steps: EXPLAIN },
  { match: /[\s\S]*/, steps: REVIEW },
];

export const LEGAL_PROMPT = "Review the Vertex MSA for negotiation risk.";

export function createCounselAgent(overrides: Partial<ExperienceAgentOptions> & { timing?: LegalTiming } = {}): ExperienceAgent {
  const { timing, ...rest } = overrides;
  return createExperienceAgent({
    experience: "legal",
    identity: "You are Counsel, a contract reviewer working inside a legal workspace. The agreement is synthetic.",
    skill: LEGAL_SKILL,
    tools: createLegalTools(timing),
    scripts: LEGAL_SCRIPTS,
    fallback: REVIEW,
    ...rest,
  });
}
