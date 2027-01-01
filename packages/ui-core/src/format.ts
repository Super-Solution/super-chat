// Value formatting shared by every card renderer.
//
// Centralised because a table cell and a stat tile showing the same number in
// different formats is the fastest way to make an interface look untrustworthy.

import type { CardValueFormat } from "@supersolutions/super-harness-core";

export type FormatOptions = {
  /** BCP 47 locale. Omitted means the viewer's own. */
  locale?: string;
  /** IANA time zone for `datetime` values. Omitted means the viewer's own. */
  timeZone?: string;
};

/**
 * Fixed settings for HTML rendered ahead of the browser. A build server and a
 * viewer rarely share a locale or time zone, so server output and the first
 * client render must both use these or hydration fails.
 */
export const STABLE_FORMAT: FormatOptions = { locale: "en-US", timeZone: "UTC" };

function createNumberFormats(locale?: string) {
  return {
    compact: new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 2 }),
    plain: new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }),
    pctWide: new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }),
    pctNarrow: new Intl.NumberFormat(locale, { maximumFractionDigits: 2, useGrouping: false }),
  };
}

const numberFormats = new Map<string, ReturnType<typeof createNumberFormats>>();

function numbersFor(locale?: string) {
  const key = locale ?? "";
  let formats = numberFormats.get(key);
  if (!formats) {
    formats = createNumberFormats(locale);
    numberFormats.set(key, formats);
  }
  return formats;
}

/**
 * A value as a number, or NaN. `Number("")` is 0, `Number(true)` is 1 and `Number([5])` is 5: an empty cell, a flag or a list is
 * not a count, and showing it as "0" or "$0.00" tells the reader something the data does not.
 */
function numeric(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

/** What to show for a value that is not the kind the format needs: the text of it, never `[object Object]`. */
function plain(value: unknown): string {
  if (typeof value === "string" && value.trim() === "") return "—";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** A number that rounds to nothing carries no sign: "0", never "-0" or "$-0.00". */
function unsignedZero(n: number, format: (n: number) => string): string {
  const text = format(n);
  return n <= 0 && text === format(-0) ? format(0) : text;
}

export function formatValue(value: unknown, format: CardValueFormat = "text", options: FormatOptions = {}): string {
  if (value == null) return "—";
  const { locale, timeZone } = options;
  const numbers = numbersFor(locale);

  switch (format) {
    case "number": {
      const n = numeric(value);
      if (!Number.isFinite(n)) return plain(value);
      // Compact only above 5 digits: "12.3K" is helpful, "1.2K" hides precision
      // people expect to see on small counts.
      return Math.abs(n) >= 100_000 ? numbers.compact.format(n) : unsignedZero(n, (v) => numbers.plain.format(v));
    }
    case "currency": {
      const n = numeric(value);
      if (!Number.isFinite(n)) return plain(value);
      const abs = Math.abs(n);
      // Sub-cent values are common in crypto; fixed 2dp would render them as $0.00.
      const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 8;
      // A whole amount in the thousands reads as "$48,200". Forcing ".00" onto
      // it is the machine-printed look; amounts with cents keep them.
      const min = abs >= 1000 && Number.isInteger(n) ? 0 : 2;
      const fraction = { minimumFractionDigits: min, maximumFractionDigits: Math.max(min, digits) };
      return `$${unsignedZero(n, (v) => v.toLocaleString(locale, fraction))}`;
    }
    case "percent": {
      const n = numeric(value);
      if (!Number.isFinite(n)) return plain(value);
      // One decimal at most ("8.2%", "12%"), two only below 1% where the
      // second digit is the signal ("0.04%"). A fixed "8.20%" is false precision.
      const percent = Math.abs(n) < 1 ? numbers.pctNarrow : numbers.pctWide;
      return `${unsignedZero(n, (v) => percent.format(v))}%`;
    }
    case "bytes": {
      const n = numeric(value);
      if (!Number.isFinite(n)) return plain(value);
      const units = ["B", "KB", "MB", "GB", "TB"];
      let i = 0;
      let v = n;
      while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i += 1;
      }
      return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
    }
    case "duration": {
      const ms = numeric(value);
      if (!Number.isFinite(ms)) return plain(value);
      if (ms < 1000) return `${Math.round(ms)}ms`;
      if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
      if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
      return `${(ms / 3_600_000).toFixed(1)}h`;
    }
    case "datetime": {
      const d = typeof value === "number" ? new Date(value) : typeof value === "string" ? new Date(value) : new Date(Number.NaN);
      if (Number.isNaN(d.getTime())) return plain(value);
      return d.toLocaleString(locale, timeZone ? { timeZone, timeZoneName: "short" } : undefined);
    }
    case "code":
    case "text":
    default:
      return typeof value === "object" ? plain(value) : String(value);
  }
}

export function formatDelta(delta: number, format: CardValueFormat = "number", options: FormatOptions = {}): string {
  // A true minus sign: the hyphen-minus is narrower and misaligns a column of
  // signed deltas against the plus signs above it.
  const size = formatValue(Math.abs(delta), format, options);
  // A change too small to show reads as no change: "0%", not "+0%".
  const sign = size === formatValue(0, format, options) ? "" : delta > 0 ? "+" : delta < 0 ? "−" : "";
  return `${sign}${size}`;
}

export const toneClass = (tone?: string): string => (tone && tone !== "neutral" ? ` sc-tone--${tone}` : "");

/** Positive is not always good — but for a delta with no stated tone it is the useful default. */
export const deltaTone = (delta: number): "positive" | "negative" | "neutral" =>
  delta > 0 ? "positive" : delta < 0 ? "negative" : "neutral";

/**
 * A URL that came from a model or a tool, made safe to put in an `href`: only http(s) links
 * pass, anything else (`javascript:`, `data:`, `vbscript:`, a relative path that could be read
 * as a scheme after whitespace tricks) comes back as `undefined` and the caller renders plain
 * text. React 19 refuses `javascript:` hrefs itself, but this package supports React 18, which
 * only warns and then navigates.
 */
export function safeHref(url: string | undefined | null): string | undefined {
  if (typeof url !== "string") return undefined;
  const trimmed = url.trim();
  // Browsers strip tab and newline characters inside a URL before parsing it, so
  // `java\tscript:` is a javascript: URL; reject anything with control characters outright.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  return /^https?:\/\/[^\s]+$/i.test(trimmed) ? trimmed : undefined;
}
