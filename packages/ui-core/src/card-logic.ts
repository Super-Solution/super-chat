// What the card views compute, without a framework.

import { formatValue, type FormatOptions } from "./format.js";

/** A table's rows ordered by one column: numbers as numbers, everything else as text, empty cells last. */
export function sortRows<R extends Record<string, unknown>>(rows: readonly R[], sortBy: string | undefined, sortDir: "asc" | "desc"): readonly R[] {
  if (!sortBy) return rows;
  return [...rows].sort((a, b) => {
    const av = a[sortBy];
    const bv = b[sortBy];
    // Numeric when both sides are numeric, lexical otherwise — a mixed column
    // sorted purely as strings puts "10" before "9".
    // A missing or empty cell sorts last in either direction: as a number it would be a 0 and sit among the real zeros.
    const emptyA = av == null || (typeof av === "string" && av.trim() === "");
    const emptyB = bv == null || (typeof bv === "string" && bv.trim() === "");
    if (emptyA || emptyB) return emptyA && emptyB ? 0 : emptyA ? 1 : -1;
    const an = typeof av === "number" ? av : typeof av === "string" ? Number(av) : Number.NaN;
    const bn = typeof bv === "number" ? bv : typeof bv === "string" ? Number(bv) : Number.NaN;
    const cmp =
      Number.isFinite(an) && Number.isFinite(bn)
        ? an - bn
        : (typeof av === "object" ? JSON.stringify(av) : String(av)).localeCompare(typeof bv === "object" ? JSON.stringify(bv) : String(bv));
    return sortDir === "asc" ? cmp : -cmp;
  });
}

/**
 * Which source `cite=` names: an item's own `id`, else its 1-based position. An id wins, so a
 * source called "2" is found before the second source is.
 */
export function citedIndex(items: readonly { id?: string }[], cite: string): number {
  const byId = items.findIndex((item) => item.id === cite);
  if (byId >= 0) return byId;
  return /^[1-9]\d{0,5}$/.test(cite) && Number(cite) <= items.length ? Number(cite) - 1 : -1;
}

/**
 * A date such as `1980-01-01` is a day, not a moment: shown as a datetime it reads "12:00:00 AM",
 * and in a zone west of UTC it would read the day before. A day is formatted as a day, in UTC,
 * and a bare year (`1980`, how a case is cited) stays a year.
 */
export function citedDate(date: string | number, options: FormatOptions | undefined): string {
  if (typeof date === "string" && /^\d{4}$/.test(date)) return date;
  if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const d = new Date(`${date}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return d.toLocaleDateString(options?.locale, { timeZone: "UTC" });
  }
  return formatValue(date, "datetime", options);
}

/** A CJK character is as wide as two Latin ones, so a line of it is "long" at half the count. */
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/g;
const width = (s: string) => s.length + (s.match(WIDE)?.length ?? 0);

let segmenter: Intl.Segmenter | null | undefined;
/**
 * Sentences of one paragraph. `Intl.Segmenter` knows where a sentence ends in every language
 * (the full stop of Chinese and Japanese, abbreviations in English) where a regex over `.!?`
 * knows one; browsers without it get a regex that also knows the CJK terminators.
 */
function sentences(para: string): string[] {
  if (segmenter === undefined) {
    try {
      segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : null;
    } catch {
      segmenter = null;
    }
  }
  if (segmenter) return [...segmenter.segment(para)].map((s) => s.segment);
  return para.match(/[^.!?。！？]+(?:[.!?]+|[。！？]+)(?:\s|$)?|[^.!?。！？]+$/g) ?? [para];
}

/**
 * Split raw reasoning into display lines. Models emit reasoning as prose, so
 * paragraph breaks come first and sentences are the fallback — one long
 * paragraph should still scroll as several lines rather than one clamped blob.
 */
export function thinkingLines(text: string): string[] {
  const paras = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const para of paras) {
    if (width(para) <= 160) {
      out.push(para);
      continue;
    }
    for (const s of sentences(para)) {
      const t = s.trim();
      if (t) out.push(t);
    }
  }
  return out;
}
