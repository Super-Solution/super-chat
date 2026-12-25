// Tool-call ids that do not name the vendor.
//
// Providers mint tool-call ids in their own shapes (`toolu_…`, `call_…`, `fc_…`), and the shape says who answered. A
// product that must not show which supplier served a request cannot let those ids reach a stored message, an event
// stream or a log. `withAnonymousCallIds` rewrites the id on every tool call a model call returns, so nothing
// downstream (the run, its events, the thread store) ever holds the original.
//
// The mapping is a function, not a table: the same original always gives the same anonymous id for one `key`, so a
// result still answers its call, a resumed run gives the same ids without storing a map, and two runs with different
// keys give different ids. It is a fast non-cryptographic hash. It hides the SHAPE of an id; it is no security
// boundary, and an original id is no secret.
//
// Providers only require that the ids in one request match each other, so history that holds anonymous ids is sent
// back to them as it is. The exception is a provider-side stored conversation (`useServerHistory`,
// `previousResponseId`): it remembers the ORIGINAL ids, so do not combine the two.

import { wrapProvider } from "./wrap.js";
import type { GenerateResult, Provider, StreamEvent } from "./types.js";

export type CallIdAnonymizerOptions = {
  /** What the mapping depends on. Pass the run id for ids that repeat when the run is resumed. Default: random, so every anonymizer differs. */
  key?: string;
  /** What every id starts with. Letters, digits, `_` and `-`, at most 16. Default `tc_`. */
  prefix?: string;
  /** Characters after the prefix, 1 to 25 (5 bits each). Default 16. */
  length?: number;
};

export type CallIdAnonymizer = ((original: string) => string) & {
  readonly prefix: string;
  /** Whether an id has the shape this anonymizer makes. */
  matches(id: string): boolean;
};

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** 128 bits from a string (cyrb128): four words. */
function hash128(text: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

function randomKey(): string {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto;
  const words = new Uint32Array(4);
  if (c?.getRandomValues) c.getRandomValues(words);
  else for (let i = 0; i < 4; i++) words[i] = Math.floor(Math.random() * 2 ** 32);
  return Array.from(words, (w) => w.toString(16)).join("-");
}

export function createCallIdAnonymizer(options: CallIdAnonymizerOptions = {}): CallIdAnonymizer {
  const prefix = options.prefix ?? "tc_";
  const length = options.length ?? 16;
  if (!/^[A-Za-z0-9_-]{0,16}$/.test(prefix)) throw new RangeError("prefix must be at most 16 letters, digits, `_` or `-`.");
  if (!Number.isInteger(length) || length < 1 || length > 25) throw new RangeError(`length must be a whole number from 1 to 25, not ${String(length)}.`);
  const key = options.key ?? randomKey();
  const cache = new Map<string, string>();
  const make = (original: string): string => {
    const words = hash128(`${key}\u0000${original}`);
    let out = "";
    for (let i = 0; i < length; i++) {
      const bit = i * 5;
      const word = words[bit >> 5] as number;
      const shift = bit & 31;
      let v = (word >>> shift) & 31;
      if (shift > 27) v |= ((words[(bit >> 5) + 1] ?? 0) << (32 - shift)) & 31; // the 5 bits straddle two words
      out += BASE32.charAt(v & 31);
    }
    return prefix + out;
  };
  const anonymize = ((original: string): string => {
    if (!original) throw new Error("withAnonymousCallIds: a tool call has an empty id.");
    let id = cache.get(original);
    if (id === undefined) {
      id = make(original);
      cache.set(original, id);
    }
    return id;
  }) as CallIdAnonymizer;
  const shape = new RegExp(`^${prefix.replace(/[-]/g, "\\-")}[a-z2-7]{${length}}$`);
  Object.defineProperties(anonymize, { prefix: { value: prefix }, matches: { value: (id: string) => shape.test(id) } });
  return anonymize;
}

function rewrite(event: StreamEvent, anonymize: (id: string) => string): StreamEvent {
  switch (event.type) {
    case "tool-call-start":
    case "tool-call-delta":
    case "tool-call-end":
      return { ...event, callId: anonymize(event.callId) };
    default:
      return event;
  }
}

/** A provider whose tool calls come back with anonymous ids (see above). Use one anonymizer per run, or per conversation if ids must not repeat across turns. */
export function withAnonymousCallIds(provider: Provider, anonymizer: ((original: string) => string) | CallIdAnonymizerOptions = {}): Provider {
  const anonymize = typeof anonymizer === "function" ? anonymizer : createCallIdAnonymizer(anonymizer);
  return wrapProvider(provider, {
    async *stream(next, request, options) {
      for await (const event of next(request, options)) yield rewrite(event, anonymize);
    },
    async generate(next, request, options): Promise<GenerateResult> {
      const result = await next(request, options);
      if (!result.parts.some((p) => p.type === "tool-call")) return result;
      return { ...result, parts: result.parts.map((p) => (p.type === "tool-call" ? { ...p, callId: anonymize(p.callId) } : p)) };
    },
  });
}
