// Replacing old, big tool results with a short stub.
//
// A tool loop resends everything it has read with every step. The model used a big result (a document, a search
// page, a file) for the step it was read for, and what it concluded is in its own later messages; the bytes are
// then only cost. Cutting the oldest messages (`trimHistory`) loses a whole step, answer and result alike. A stub
// keeps the step and drops only the bytes: the model still sees that the call happened, how big its result was, the
// first lines of it, and that it may call the tool again if it needs the text.
//
// Opt-in everywhere it is used. Which tools may be stubbed is the host's decision (`tools`): a result a later step
// quotes word for word must not be one of them.

import type { ContentPart, Message } from "../content/types.js";

export type StubOptions = {
  /** Tool results of the last this many assistant steps stay whole. Default 3. */
  keepSteps?: number;
  /** A result shorter than this many characters (as JSON) is not worth a stub. Default 2,500. */
  minChars?: number;
  /** How much of a stubbed result is kept as its first characters. Default 500; 0 keeps none. */
  headChars?: number;
  /** Which results may be stubbed: tool names, or a test. Default every tool. A failed result is never stubbed. */
  tools?: readonly string[] | ((name: string, output: unknown) => boolean);
  /** The words of the stub's `note`. Default says what was removed and how to read it again. */
  note?: (info: { name: string; chars: number }) => string;
};

/** What a stubbed result's `output` looks like. */
export type ToolResultStub = { stub: true; note: string; head: string };

export const DEFAULT_STUB_KEEP_STEPS = 3;
export const DEFAULT_STUB_MIN_CHARS = 2_500;
export const DEFAULT_STUB_HEAD_CHARS = 500;

/** True for an output this module made. */
export function isToolResultStub(output: unknown): output is ToolResultStub {
  return typeof output === "object" && output !== null && !Array.isArray(output) && (output as { stub?: unknown }).stub === true;
}

function sizeOf(v: unknown): number {
  try {
    return typeof v === "string" ? v.length : (JSON.stringify(v)?.length ?? 0);
  } catch {
    return 0;
  }
}

function textOf(v: unknown): string {
  try {
    return typeof v === "string" ? v : (JSON.stringify(v) ?? "");
  } catch {
    return "";
  }
}

const defaultNote = ({ name, chars }: { name: string; chars: number }): string =>
  `The output of this ${name} call (about ${chars.toLocaleString("en-US")} characters) was removed from the context to save space. ` +
  "It was used for the step it was read for, and the later steps already built on it. " +
  `Call ${name} again with the same arguments only if you need to quote it exactly.`;

/**
 * The messages with big, old tool results turned into stubs. The very same array comes back when nothing changed.
 *
 * A "step" is an assistant message: the results that belong to the last `keepSteps` of them, and everything after,
 * stay whole. Messages the input holds are never mutated.
 */
export function stubOldToolResults(messages: readonly Message[], options: StubOptions = {}): readonly Message[] {
  const keepSteps = Math.max(0, Math.floor(options.keepSteps ?? DEFAULT_STUB_KEEP_STEPS));
  const minChars = options.minChars ?? DEFAULT_STUB_MIN_CHARS;
  const headChars = Math.max(0, options.headChars ?? DEFAULT_STUB_HEAD_CHARS);
  const note = options.note ?? defaultNote;
  const allowed = options.tools;
  const may = (name: string, output: unknown): boolean =>
    allowed === undefined ? true : typeof allowed === "function" ? allowed(name, output) : allowed.includes(name);

  const assistants: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === "assistant") assistants.push(i);
  });
  // Everything before this index is old. With `keepSteps` 0 that is the whole history.
  const cutoff = keepSteps === 0 ? messages.length : assistants.length > keepSteps ? assistants[assistants.length - keepSteps]! : 0;
  if (cutoff === 0) return messages;

  let changed = false;
  const out = messages.map((m, i) => {
    if (i >= cutoff || !m.parts.some((p) => p.type === "tool-result")) return m;
    const parts = m.parts.map((p): ContentPart => {
      if (p.type !== "tool-result" || p.failure !== undefined || isToolResultStub(p.output)) return p;
      const chars = sizeOf(p.output);
      if (chars < minChars || !may(p.name, p.output)) return p;
      changed = true;
      const text = textOf(p.output);
      const stub: ToolResultStub = {
        stub: true,
        note: note({ name: p.name, chars }),
        head: headChars === 0 ? "" : text.length > headChars ? `${text.slice(0, headChars)}…` : text,
      };
      return { ...p, output: stub };
    });
    return { ...m, parts };
  });
  return changed ? out : messages;
}
