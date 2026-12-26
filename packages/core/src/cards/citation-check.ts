// Do the citations in an answer point at something?
//
// An answer cites with `[[1]](ref:<card id>?cite=<item>)` into a citations card. A model can write a marker for a
// card or a source that is not there, or put a source on a card that nothing ever looked up. This reads the thread
// and says which is which; what to do about it (tell the reader, send the model back) is the host's.

import type { Message } from "../content/types.js";
import { isFinishNudge } from "../runtime/finish-hook.js";
import { parseCardRef } from "./card-ref.js";
import type { CitationsCard } from "./types.js";

export type CitedSource = CitationsCard["items"][number];

export type CitationCheck = {
  /** Markers that land on a source, in order of first use. */
  cited: { href: string; item: CitedSource }[];
  /** Markers that land on nothing: made up, mistyped or pointing at a card that is gone. */
  invalid: { href: string; reason: "bad-ref" | "no-card" | "no-source" }[];
  /** Sources on this turn's cards, or behind a marker, that `known` did not recognise. */
  unverified: CitedSource[];
};

export type CheckCitationsOptions = {
  /** Was this source really looked up? Compare with what your retrieval or tools returned (url, locator, id). */
  known?: (source: CitedSource) => boolean;
};

// The link form the kit renders. Code is left out first: a marker shown as an example is not a citation.
const MARK = /\]\((ref:[^()\s]{1,3000})\)/g;
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

const record = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** The citations cards a message holds: stored artifacts, and `visualize` calls that drew one. */
function cardsIn(messages: readonly Message[]): { id: string | undefined; items: CitedSource[] }[] {
  const refused = new Set<string>();
  for (const m of messages) for (const p of m.parts) if (p.type === "tool-result" && p.failure) refused.add(p.callId);

  const out: { id: string | undefined; items: CitedSource[] }[] = [];
  const read = (spec: unknown) => {
    const card = record(spec);
    if (!card || !Array.isArray(card["items"])) return;
    out.push({
      id: typeof card["id"] === "string" ? card["id"] : undefined,
      items: card["items"].filter((i): i is CitedSource => typeof record(i)?.["title"] === "string"),
    });
  };
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const p of m.parts) {
      if (p.type === "artifact" && p.kind === "card:citations") read(p.data);
      if (p.type === "tool-call" && p.name === "visualize" && !refused.has(p.callId)) {
        const input = record(p.input);
        if (input?.["kind"] === "citations") read(input["spec"]);
      }
    }
  }
  return out;
}

/** Which source `cite=` names: an item's own id, else its 1-based position. The same rule the card uses. */
function source(items: readonly CitedSource[], cite: string): CitedSource | undefined {
  return items.find((i) => i.id === cite) ?? (/^[1-9]\d{0,5}$/.test(cite) ? items[Number(cite) - 1] : undefined);
}

/**
 * Checks the markers in `answer` against the citations cards in `messages` (the thread, including this turn). Links
 * with no `cite=` belong to other cards and are left alone. It reads structure only: whether a source says what the
 * sentence claims is not something it can tell.
 */
export function checkCitations(answer: string, messages: readonly Message[], options: CheckCitationsOptions = {}): CitationCheck {
  const all = cardsIn(messages);
  // A later card with the same id replaces the earlier one, as on screen.
  const byId = new Map(all.flatMap((c) => (c.id ? [[c.id, c] as const] : [])));
  const check: CitationCheck = { cited: [], invalid: [], unverified: [] };
  const seen = new Set<string>();

  for (const [, href] of answer.replace(CODE, " ").matchAll(MARK)) {
    if (!href || seen.has(href)) continue;
    seen.add(href);
    const parsed = parseCardRef(href);
    if (!parsed.ok) {
      check.invalid.push({ href, reason: "bad-ref" });
      continue;
    }
    const cite = parsed.ref.params["cite"]?.[0];
    if (cite === undefined) continue;
    const card = byId.get(parsed.ref.target);
    const item = card && source(card.items, cite);
    if (item) check.cited.push({ href, item });
    else check.invalid.push({ href, reason: card ? "no-source" : "no-card" });
  }

  if (options.known) {
    let start = messages.length - 1;
    while (start > 0 && !(messages[start]!.role === "user" && !isFinishNudge(messages[start]!))) start--;
    const shown = [...cardsIn(messages.slice(Math.max(start, 0))).flatMap((c) => c.items), ...check.cited.map((c) => c.item)];
    const done = new Set<string>();
    for (const item of shown) {
      const key = JSON.stringify(item);
      if (done.has(key)) continue;
      done.add(key);
      if (!options.known(item)) check.unverified.push(item);
    }
  }
  return check;
}
