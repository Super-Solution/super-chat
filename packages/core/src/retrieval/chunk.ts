// Cutting text into pieces a person can cite.
//
// A chunk carries a *locator* (a page, a heading, a row, a paragraph range) next to its text, so an answer can say
// where it read something. Cuts fall between parts, then after a sentence, and only then where the text stands.

export type ChunkPart = {
  text: string;
  /** Where this part is: a page or row number, a heading path. Default: `¶` and its position. */
  at?: string | number;
};

export type TextChunk = { text: string; locator: string };

export type ChunkTextOptions = {
  /** Longest chunk, in characters (UTF-16 units). Small enough that a hit is precise. Default 1200. */
  maxChars?: number;
  /** The words for a chunk that runs from one part to another. Default: `from`, or `from–to`. */
  locator?: (from: string | number, to: string | number) => string;
};

// After CJK and Latin sentence ends and line breaks; a full stop only before a space, so "3.14" stays whole.
const SENTENCE_END = /(?<=[。！？；!?;\n])|(?<=\.)(?=\s)/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const clean = (text: string) => text.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(CONTROL, "").trim();

/** `text` in pieces of at most `max`, cut after a sentence where there is one. A surrogate pair is never split. */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let current = "";
  const flush = () => {
    if (current.trim()) out.push(current.trim());
    current = "";
  };
  for (let sentence of text.split(SENTENCE_END)) {
    while (sentence.length > max) {
      flush();
      // No sentence end in reach: cut at a space in the second half, else where it stands.
      const space = sentence.lastIndexOf(" ", max);
      const code = sentence.charCodeAt(max - 1);
      const cut = space > max / 2 ? space : code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
      out.push(sentence.slice(0, cut).trim());
      sentence = sentence.slice(cut);
    }
    if (current.length + sentence.length > max) flush();
    current += sentence;
  }
  flush();
  return out.filter(Boolean);
}

/**
 * Text, or parts that already know where they are, as chunks of at most `maxChars`. Neighbouring parts share a chunk
 * while they fit, and its locator names the first and the last. A string is read as blank-line separated paragraphs.
 */
export function chunkText(input: string | readonly ChunkPart[], options: ChunkTextOptions = {}): TextChunk[] {
  const max = options.maxChars ?? 1200;
  // Below 2 a surrogate pair could not fit.
  if (!Number.isInteger(max) || max < 2) throw new RangeError("chunkText: maxChars must be a whole number, 2 or more.");
  const name = options.locator ?? ((from, to) => (from === to ? String(from) : `${from}–${to}`));
  const parts: readonly ChunkPart[] = typeof input === "string" ? clean(input).split(/\n\s*\n/).map((text) => ({ text })) : input;

  const out: TextChunk[] = [];
  let text = "";
  let from: string | number = "";
  let to: string | number = "";
  const flush = () => {
    if (text) out.push({ text, locator: name(from, to) });
    text = "";
  };
  parts.forEach((part, i) => {
    const body = clean(part.text);
    if (!body) return;
    const at = part.at ?? `¶${i + 1}`;
    for (const piece of splitLong(body, max)) {
      if (text && text.length + 2 + piece.length > max) flush();
      if (!text) from = at;
      to = at;
      text = text ? `${text}\n\n${piece}` : piece;
    }
  });
  flush();
  return out;
}
