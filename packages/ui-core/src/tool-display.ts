// What a tool call says about itself on its row, from the tool's own `display`.
//
// The functions belong to the tool's author and run on whatever the model sent and the tool
// returned, so each result is held to being a short plain string, and a function that throws or
// answers with something else is as if it were absent: the row falls back to the tool's name.

import type { ToolDefinition } from "@supersolutions/super-harness-core";

/** A row is one line; past this a label is a paragraph. */
const MAX = 140;

const clean = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > MAX ? `${text.slice(0, MAX - 1)}…` : text;
};

const attempt = (fn: (() => unknown) | undefined): string | undefined => {
  if (!fn) return undefined;
  try {
    return clean(fn());
  } catch {
    return undefined;
  }
};

export function describeCall(
  tool: Pick<ToolDefinition, "display"> | undefined,
  input: unknown,
  output: unknown,
  finished: boolean,
): { label?: string; summary?: string } {
  const display = tool?.display;
  if (!display) return {};
  return {
    label: attempt(display.label && (() => display.label!(input))),
    summary: finished ? attempt(display.summary && (() => display.summary!(output))) : undefined,
  };
}

/**
 * A tool's input or output as the text shown when its row is opened.
 *
 * Both are whatever the model sent and the tool returned, so plain `JSON.stringify` is not safe on
 * them: a circular structure and a bigint throw, and `undefined` (a tool that returns nothing)
 * comes back as `undefined` instead of a string. Any of those thrown from a render takes the whole
 * thread down with it. This always answers with a string.
 */
export function previewJson(value: unknown, space = 2): string {
  const ancestors: unknown[] = [];
  try {
    const text = JSON.stringify(
      value,
      function (this: unknown, _key, v: unknown) {
        if (typeof v === "bigint") return `${v}n`;
        if (typeof v !== "object" || v === null) return v;
        // `this` is the object being walked: anything above it on the path has been left.
        while (ancestors.length && ancestors[ancestors.length - 1] !== this) ancestors.pop();
        if (ancestors.includes(v)) return "[Circular]";
        ancestors.push(v);
        return v;
      },
      space,
    );
    return text ?? String(value);
  } catch {
    return "[could not be shown]";
  }
}
