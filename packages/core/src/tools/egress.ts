// An egress guard: what a piece of text passes before it leaves for a service the product does not run.
//
// A tool that searches the web, queries a vendor's database or calls a third-party API sends the model's words
// to someone else, and those words were written from the user's conversation. This is the small, pluggable
// filter between the two: it refuses text that is too long, refuses outright what must never leave, removes
// what identifies a person, and refuses again when nothing meaningful is left.
//
// What counts as identifying is the host's. The kit ships no list of names, ID formats or phone numbers
// because they differ by country, language and trade: the host passes `rules`, each a pattern and an action.
// `egressRules` holds the few that are the same everywhere.
//
// **This is a heuristic filter, not a promise.** It catches the shapes its rules describe and nothing else; a
// bare name in prose passes. It reduces what leaves. It does not make a query safe to send if the caller put
// confidential facts in it, and a host should pin its misses in tests, as `egress.test.ts` does for these rules.
// The text of a query is never logged or returned in a refusal: a result names the KINDS removed and how many.

import type { ToolDefinition, ToolResult } from "./types.js";

/** `[start, end)` in UTF-16 units of the text that was searched. */
export type EgressMatch = readonly [start: number, end: number];

export type EgressRule = {
  /** What the rule finds, as a stable word (`email`, `phone`): it is what a result and an audit line say. */
  kind: string;
  /** `redact` removes each match and goes on; `refuse` stops the whole text from leaving. */
  action: "redact" | "refuse";
  /** A pattern (every match counts; the `g` flag is added when missing) or a function that returns the ranges. */
  find: RegExp | ((text: string) => readonly EgressMatch[]);
};

export type EgressRemoval = { kind: string; count: number };

export type EgressRefusalReason =
  /** Nothing but whitespace. */
  | "empty"
  /** Longer than `maxChars`. Refused, not cut: a cut query asks something else. */
  | "too_long"
  /** A `refuse` rule matched; `kinds` names them. */
  | "blocked"
  /** Less than `minRemaining` letters or digits left after removal. */
  | "nothing_left";

export type EgressResult =
  | {
      ok: true;
      /** The text that may leave: width-folded, matches removed, spaces tidied. */
      text: string;
      /** Whether anything was removed. */
      changed: boolean;
      /** What was removed, by kind, in rule order. */
      removed: EgressRemoval[];
    }
  | { ok: false; reason: EgressRefusalReason; /** The kinds of the `refuse` rules that matched (only for `blocked`). */ kinds: string[] };

export type EgressGuard = (text: string) => EgressResult;

export type EgressGuardOptions = {
  rules: readonly EgressRule[];
  /** The longest text that may leave, in characters (code points). Default: no limit. */
  maxChars?: number;
  /** Letters and digits that must remain after removal. Default 1. */
  minRemaining?: number;
  /**
   * Applied before the rules, and what leaves is the folded text. Default `foldFullWidth`; `false` for none.
   * Rules therefore see ASCII digits and letters whichever width the person typed.
   */
  fold?: false | ((text: string) => string);
};

/**
 * Full-width letters, digits and a few symbols become ASCII, so `Ａ１２３` and `A123` are one thing to a rule. CJK
 * punctuation is left alone: the query keeps reading as the person wrote it.
 */
export function foldFullWidth(text: string): string {
  let out = "";
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0xff10 && c <= 0xff19) || (c >= 0xff21 && c <= 0xff3a) || (c >= 0xff41 && c <= 0xff5a)) out += String.fromCodePoint(c - 0xfee0);
    else out += SYMBOLS[ch] ?? ch;
  }
  return out;
}
const SYMBOLS: Record<string, string> = { "＠": "@", "．": ".", "－": "-", "＄": "$", "：": ":", "／": "/", "　": " " };

/** The rules that are the same in every country. A host adds its own to these. */
export const egressRules = {
  /** An email address anywhere: refused outright (a mail address cannot be told apart from the person it names). */
  email: {
    kind: "email",
    action: "refuse",
    find: /[A-Za-z0-9._%+-]+\s*@\s*[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g,
  },
  /** A URL, `www.` host or bare domain on a common suffix: refused outright (it can carry a token or name a private page). */
  url: {
    kind: "url",
    action: "refuse",
    find: /(?:https?:\/\/|ftp:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|io|dev|app|ai|edu|gov)(?:\/\S*)?\b/gi,
  },
  /** Eight or more digits, with hyphens or spaces inside: account, card, ID and registration numbers. Removed. */
  longNumber: {
    kind: "long_number",
    action: "redact",
    find: /\d(?:[\d\- ]{6,}\d)/g,
  },
} as const satisfies Record<string, EgressRule>;

const KINDS = /^[a-z][a-z0-9_]{0,31}$/;

function ranges(rule: EgressRule, text: string): EgressMatch[] {
  const found: EgressMatch[] = [];
  if (typeof rule.find === "function") {
    for (const [s, e] of rule.find(text)) if (Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e > s && e <= text.length) found.push([s, e]);
  } else {
    const re = rule.find.global ? new RegExp(rule.find.source, rule.find.flags) : new RegExp(rule.find.source, `${rule.find.flags}g`);
    for (const m of text.matchAll(re)) if (m[0].length > 0) found.push([m.index!, m.index! + m[0].length]);
  }
  // Overlaps become one match: a range inside another is the same thing found twice.
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const [s, e] of found) {
    const last = merged[merged.length - 1];
    if (last && s < last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

/**
 * Build a guard. Order of work: fold; refuse an empty or too long text; run every `refuse` rule (any match refuses, and
 * names every kind that matched); run the `redact` rules in order, each on what the one before left; tidy spaces; refuse
 * if too little is left. Pure and synchronous: the same text gives the same answer, and nothing is logged.
 */
export function createEgressGuard(options: EgressGuardOptions): EgressGuard {
  const { maxChars, fold = foldFullWidth } = options;
  const minRemaining = options.minRemaining ?? 1;
  const seen = new Set<string>();
  for (const rule of options.rules) {
    if (!KINDS.test(rule.kind)) throw new Error(`egress rule kind "${rule.kind}" must be 1 to 32 lowercase letters, digits or underscores, starting with a letter.`);
    if (rule.action !== "redact" && rule.action !== "refuse") throw new Error(`egress rule "${rule.kind}": action must be "redact" or "refuse".`);
    if (seen.has(rule.kind)) throw new Error(`Two egress rules share the kind "${rule.kind}".`);
    seen.add(rule.kind);
  }
  const refuse = options.rules.filter((r) => r.action === "refuse");
  const redact = options.rules.filter((r) => r.action === "redact");

  return (input) => {
    let text = fold ? fold(input) : input;
    if (text.trim() === "") return { ok: false, reason: "empty", kinds: [] };
    if (maxChars !== undefined && Array.from(text).length > maxChars) return { ok: false, reason: "too_long", kinds: [] };
    const blocked = refuse.filter((r) => ranges(r, text).length > 0).map((r) => r.kind);
    if (blocked.length > 0) return { ok: false, reason: "blocked", kinds: blocked };

    const removed: EgressRemoval[] = [];
    for (const rule of redact) {
      const found = ranges(rule, text);
      if (found.length === 0) continue;
      let out = "";
      let at = 0;
      for (const [s, e] of found) {
        out += `${text.slice(at, s)} `;
        at = e;
      }
      text = out + text.slice(at);
      removed.push({ kind: rule.kind, count: found.length });
    }
    text = text.replace(/\s+/g, " ").trim();
    const left = (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
    if (left < minRemaining) return { ok: false, reason: "nothing_left", kinds: [] };
    return { ok: true, text, changed: removed.length > 0, removed };
  };
}

// ---- in front of a tool ---------------------------------------------------------------------------------------

/** What the guard did to one field of one call. Never contains the text. */
export type EgressEvent = {
  tool: string;
  callId: string;
  field: string;
  ok: boolean;
  reason?: EgressRefusalReason;
  kinds?: string[];
  removed?: EgressRemoval[];
};

export type EgressToolOptions = {
  guard: EgressGuard;
  /** The tool's top-level input fields that leave the process. Each may be a string or an array of strings. */
  fields: readonly string[];
  /** Called once per checked field, for an audit line or a metric. It gets kinds and counts, never the text. */
  onCheck?: (event: EgressEvent) => void;
};

const SENTENCES: Record<EgressRefusalReason, string> = {
  empty: "is empty",
  too_long: "is too long to send",
  blocked: "contains something that must not leave (an email address or a link)",
  nothing_left: "has nothing left once identifying details are removed",
};

/**
 * The same tool with its outbound text checked first. Each named field goes through `guard`; a field that passes is
 * replaced by the cleaned text before `execute` runs, and one that is refused stops the call: `execute` does not run and
 * the model reads a `denied` result saying which field, why, and to rewrite it without identifying details. The tool
 * must have an `execute`: a tool the host runs itself (no `execute`) cannot be guarded from here and is refused.
 */
export function withEgressGuard<T extends ToolDefinition>(tool: T, options: EgressToolOptions): T {
  const run = tool.execute;
  if (!run) throw new Error(`withEgressGuard: tool "${tool.name}" has no execute; a tool the host runs cannot be guarded here.`);
  return {
    ...tool,
    async execute(input, ctx) {
      if (typeof input !== "object" || input === null || Array.isArray(input)) return run(input, ctx);
      const next: Record<string, unknown> = { ...(input as Record<string, unknown>) };
      for (const field of options.fields) {
        const value = next[field];
        if (value === undefined) continue;
        const items = Array.isArray(value) ? value : [value];
        if (!items.every((v) => typeof v === "string")) continue; // not text: the tool's own input check says so
        const cleaned: string[] = [];
        const removed: EgressRemoval[] = [];
        for (const item of items as string[]) {
          const result = options.guard(item);
          if (!result.ok) {
            options.onCheck?.({ tool: tool.name, callId: ctx.callId, field, ok: false, reason: result.reason, kinds: result.kinds });
            return {
              output: { error: `\`${field}\` ${SENTENCES[result.reason]}. Nothing was sent. Rewrite it as a general question without names, numbers or contact details, then try again.`, reason: result.reason },
              failure: "denied",
            } satisfies ToolResult;
          }
          cleaned.push(result.text);
          for (const r of result.removed) {
            const have = removed.find((x) => x.kind === r.kind);
            if (have) have.count += r.count;
            else removed.push({ ...r });
          }
        }
        options.onCheck?.({ tool: tool.name, callId: ctx.callId, field, ok: true, ...(removed.length > 0 ? { removed } : {}) });
        next[field] = Array.isArray(value) ? cleaned : cleaned[0];
      }
      return run(next, ctx);
    },
  } as T;
}
