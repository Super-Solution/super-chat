// Token estimation without a tokenizer.
//
// Shipping tiktoken to the browser costs ~1MB of WASM plus a rank table, to
// answer a question we only need approximately: "will this fit in the budget".
// A byte-aware heuristic gets within roughly ±15% on ordinary prose and is
// deliberately biased to OVER-estimate, because the failure mode of
// over-estimating is dropping one extra history turn, while the failure mode of
// under-estimating is a 400 from the provider mid-conversation.
//
// Hosts that need exactness inject their own counter through `TokenCounter`.

export type TokenCounter = (text: string) => number;

const LATIN_CHARS_PER_TOKEN = 3.7; // GPT-family BPE on English prose
const CJK_CHARS_PER_TOKEN = 1.1; // CJK is close to one token per character
const MARGIN = 1.05;

/**
 * The knobs of the built-in estimate. Every default is the value `estimateTokens` has always used, so
 * `createTokenCounter()` counts exactly as `estimateTokens` does.
 */
export type TokenCounterOptions = {
  /** Characters of Chinese, Japanese or Korean per token. Default 1.1; a smaller number counts them as more tokens. */
  cjkCharsPerToken?: number;
  /** Characters of everything else (Latin, digits, punctuation) per token. Default 3.7. */
  otherCharsPerToken?: number;
  /** Multiplier on the total, for JSON and code that tokenize worse than prose. Default 1.05. */
  margin?: number;
  /**
   * Count the CJK punctuation and fullwidth forms (U+3000-303F, U+FF00-FFEF) and the radical blocks
   * (U+2E80-2FDF) with the CJK characters instead of with the rest. Default false.
   */
  fullwidth?: boolean;
};

function positive(name: string, value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive number, not ${String(value)}.`);
  }
  return value;
}

function isCjk(code: number, fullwidth: boolean): boolean {
  if (
    (code >= 0x3040 && code <= 0x30ff) || // kana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK ext A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK unified
    (code >= 0xac00 && code <= 0xd7af) || // hangul
    (code >= 0xf900 && code <= 0xfaff)
  ) {
    return true;
  }
  return fullwidth && ((code >= 0x2e80 && code <= 0x2fdf) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef));
}

/**
 * A token estimate with its ratios set by the host.
 *
 * The defaults suit English-heavy text. They are known to run LOW on Chinese for some model services: one
 * measurement of a Chinese system prompt and tool block (Super Router, 2026-12) was 16,785 input tokens
 * where the default said 11,543, which is about 1.5 tokens per Chinese character (`cjkCharsPerToken: 0.67`)
 * and about 3.3 characters per token for the rest. That is ONE data point and it is not the default here:
 * compare the counter with the `inputTokens` a run reports, for your model, before relying on a number.
 * Pass the result as `ContextBuilder`'s `counter`.
 */
export function createTokenCounter(options: TokenCounterOptions = {}): TokenCounter {
  const cjkRatio = positive("cjkCharsPerToken", options.cjkCharsPerToken, CJK_CHARS_PER_TOKEN);
  const otherRatio = positive("otherCharsPerToken", options.otherCharsPerToken, LATIN_CHARS_PER_TOKEN);
  const margin = positive("margin", options.margin, MARGIN);
  const fullwidth = options.fullwidth === true;
  return (text: string): number => {
    if (!text) return 0;
    let cjk = 0;
    let other = 0;
    for (const ch of text) {
      if (isCjk(ch.codePointAt(0)!, fullwidth)) cjk += 1;
      else other += 1;
    }
    // Structural overhead: JSON punctuation and whitespace tokenize poorly and
    // are common in tool payloads, so add a small margin rather than under-count.
    return Math.ceil((cjk / cjkRatio + other / otherRatio) * margin);
  };
}

/**
 * Estimate tokens for a string. Splits CJK from Latin because a single ratio is
 * wrong by 3x on Chinese/Japanese text — which matters here, since this
 * framework is being built by someone who writes prompts in both.
 *
 * Fixed ratios. For others, `createTokenCounter`.
 */
export const estimateTokens: TokenCounter = /* @__PURE__ */ createTokenCounter();

/** JSON payloads (tool args/results) tokenize worse than prose — count the serialized form. */
export function estimateJsonTokens(value: unknown): number {
  if (value == null) return 1;
  if (typeof value === "string") return estimateTokens(value);
  try {
    return estimateTokens(JSON.stringify(value));
  } catch {
    return estimateTokens(String(value));
  }
}

/** Fixed per-message overhead the provider adds for role markers and separators. */
export const MESSAGE_OVERHEAD_TOKENS = 4;
