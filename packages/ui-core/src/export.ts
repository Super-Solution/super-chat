// Thread export.
//
// Markdown rather than JSON: the point of exporting a conversation is to read it
// somewhere else or paste it into a ticket, and JSON serves neither. Cards are
// rendered as their data, not as their markup — a table exported as HTML is
// useless in a text file, but as a markdown table it survives.
//
// Sharing (a hosted link) is deliberately NOT here: it needs a backend the kit
// does not have, and faking it with a data: URL would produce links that break
// the moment they leave the browser.

import type { Card, ContentPart, Message } from "@supersolutions/super-harness-core";

/** A code fence that the text inside cannot close: longer than any run of backticks in it. */
function fence(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

function fenced(info: string, text: string): string {
  const f = fence(text);
  return `${f}${info}\n${text}\n${f}`;
}

/** One table cell: a `|` or a line break inside it would end the cell or the row. */
function cell(value: unknown): string {
  let text: string;
  if (value === null || value === undefined) text = "";
  else if (typeof value === "object") {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  } else text = String(value);
  return text.replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, "<br>");
}

function cardToMarkdown(spec: Record<string, unknown>): string {
  const kind = String(spec.kind ?? "unknown");
  const title = spec.title ? `**${spec.title}**\n\n` : "";

  if (kind === "table" && Array.isArray(spec.columns) && Array.isArray(spec.rows)) {
    const cols = (spec.columns as unknown[]).filter((c): c is { key: string; label: string } => typeof c === "object" && c !== null);
    const rows = (spec.rows as unknown[]).filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null);
    const head = `| ${cols.map((c) => cell(c.label)).join(" | ")} |`;
    const rule = `| ${cols.map(() => "---").join(" | ")} |`;
    const body = rows.map((r) => `| ${cols.map((c) => cell(r[c.key])).join(" | ")} |`).join("\n");
    return `${title}${head}\n${rule}\n${body}`;
  }

  if (kind === "markdown" && typeof spec.body === "string") return `${title}${spec.body}`;
  if (kind === "code" && typeof spec.code === "string") {
    return `${title}${fenced(typeof spec.language === "string" ? spec.language : "", spec.code)}`;
  }
  if (kind === "callout" && typeof spec.body === "string") return `> ${title}${spec.body}`;

  // Everything else keeps its data rather than being dropped — an export that
  // silently omits a card is worse than one that is a little verbose.
  let json: string;
  try {
    json = JSON.stringify(spec, null, 2) ?? "null";
  } catch {
    json = "(data that cannot be shown as JSON)";
  }
  return `${title}${fenced("json", json)}`;
}

function partToMarkdown(part: ContentPart): string | null {
  switch (part.type) {
    case "text":
      return part.text;
    case "reasoning":
      return `<details><summary>Reasoning</summary>\n\n${part.text}\n\n</details>`;
    case "tool-call":
      {
        let args: string;
        try {
          args = JSON.stringify(part.input ?? {}) ?? "{}";
        } catch {
          args = "…";
        }
        return `- \`${part.name}(${args})\``;
      }
    case "tool-result":
      return part.failure ? `- \`${part.name}\` failed: ${part.failure}` : null;
    case "image":
      return "_(image)_";
    case "file":
      return `_(file: ${part.filename ?? "attachment"})_`;
    case "artifact":
      if (!part.kind.startsWith("card:")) return null;
      {
        const data = part.data as { spec?: Card["spec"] } | null | undefined;
        const spec = (data?.spec ?? data) as unknown;
        return typeof spec === "object" && spec !== null && !Array.isArray(spec) ? cardToMarkdown(spec as Record<string, unknown>) : null;
      }
    default:
      return null;
  }
}

/** Render a thread as markdown. `title` becomes the H1 when given. */
export function threadToMarkdown(messages: readonly Message[], title?: string): string {
  const out: string[] = title ? [`# ${title}`, ""] : [];

  for (const m of messages) {
    if (m.role === "system") continue;
    const body = m.parts.map(partToMarkdown).filter(Boolean).join("\n\n");
    if (!body) continue;
    const who = m.role === "user" ? "You" : m.role === "tool" ? "Tools" : "Assistant";
    // A stored `createdAt` that is not a time (a hand edit, a string, 1e21) would make `toISOString` throw a RangeError.
    const at = typeof m.createdAt === "number" ? new Date(m.createdAt) : undefined;
    const when = at && Number.isFinite(at.getTime()) ? ` · ${at.toISOString().slice(0, 16).replace("T", " ")}` : "";
    out.push(`## ${who}${when}`, "", body, "");
  }

  return out.join("\n").trimEnd() + "\n";
}

/** Trigger a download of the thread as a `.md` file. */
export function downloadThread(messages: readonly Message[], filename = "conversation.md", title?: string): void {
  const blob = new Blob([threadToMarkdown(messages, title)], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  // Revoking immediately can race the download in some browsers; one frame is
  // enough for the click to have been consumed.
  requestAnimationFrame(() => URL.revokeObjectURL(url));
}
