"use client";

// The read-only card renderers.

import { useMemo, useState, type SyntheticEvent } from "react";
import type {
  CodeCard,
  DiffCard,
  KeyValueCard,
  MarkdownCard,
  MediaCard,
  ProgressCard,
  StatsCard,
  TableCard,
  TableColumn,
  TimelineCard,
} from "@supersolutions/super-harness-core";
import type { CardRendererProps } from "../renderer-registry.js";
import { CodeBlock } from "../agent/CodeBlock.js";
import { ProseHtml } from "../card-refs.js";
import { useMarkdownOptions } from "../markdown-options.js";
import {
  deltaTone,
  diffLines,
  formatValue,
  newMarkdownStream,
  renderMarkdown,
  renderMarkdownBlocks,
  sortRows,
  tableToTsv,
  toneClass,
} from "@supersolutions/super-chat-ui-core";
import { CardActions } from "./CardActions.js";
import { Card } from "./Card.js";
import { FormattedDelta, FormattedValue } from "./FormattedValue.js";
import { Chevron, StatusMark } from "./icons.js";
import { useLabels } from "../labels.js";

// Rows beyond this render behind a "Show all" toggle — a 200-row agent result
// would otherwise turn the card into the entire scroll surface.
const TABLE_TRUNCATE_AT = 30;

/** Header row + data rows, tab-separated — what Copy/Download hand off for
 * TableCardView. Values go through the same formatValue() the cells render,
 * so the export matches what's on screen rather than raw payload values. The
 * text layout itself is ui-core's `tableToTsv`, shared with the tables in
 * rendered Markdown. */
function cardTableToTsv(columns: TableColumn[], rows: readonly Record<string, unknown>[]): string {
  return tableToTsv(
    columns.map((c) => c.label),
    rows.map((row) => columns.map((c) => formatValue(row[c.key], c.format))),
  );
}

export function TableCardView({ spec, partial }: CardRendererProps<TableCard>) {
  const labels = useLabels();
  const [sortBy, setSortBy] = useState(spec.sortBy);
  const [sortDir, setSortDir] = useState<"asc" | "desc">(spec.sortDir ?? "desc");
  const [showAll, setShowAll] = useState(false);

  const rows = useMemo(() => sortRows(spec.rows, sortBy, sortDir), [spec.rows, sortBy, sortDir]);

  // A stable key per row: the row's own `id` when the payload carries one,
  // otherwise its position in spec.rows *before* sorting. Sorting reorders the
  // `rows` array on every column click — keying off the sorted array's index
  // would rekey (and remount) every row each time the user re-sorts.
  const originalIndex = useMemo(() => {
    const m = new Map<Record<string, unknown>, number>();
    spec.rows.forEach((row, i) => m.set(row, i));
    return m;
  }, [spec.rows]);
  const rowKey = (row: Record<string, unknown>): string | number => {
    const id = row["id"];
    if (typeof id === "string" || typeof id === "number") return id;
    return originalIndex.get(row) ?? -1;
  };

  // Truncation reads off the sorted array, not spec.rows — the user asked to
  // see the top 30 of *this* ordering, not the top 30 of whatever order the
  // agent originally sent.
  const truncated = rows.length > TABLE_TRUNCATE_AT;
  const visibleRows = showAll ? rows : rows.slice(0, TABLE_TRUNCATE_AT);

  const toggle = (key: string) => {
    if (sortBy === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(key);
      setSortDir("desc");
    }
  };

  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <Card.Body className="sc-table-wrap" tabIndex={0}>
        <table className="sc-table">
          <thead>
            <tr>
              {spec.columns.map((c) => (
                <th
                  key={c.key}
                  style={{ textAlign: c.align ?? "left" }}
                  aria-sort={sortBy === c.key ? (sortDir === "asc" ? "ascending" : "descending") : undefined}
                >
                  {/* Sorting a table that is still filling would reshuffle it
                      on every row; it unlocks when the validated card lands. */}
                  <button type="button" className="sc-th-btn" onClick={() => toggle(c.key)} disabled={partial}>
                    {c.label}
                    {sortBy === c.key ? <Chevron up={sortDir === "asc"} /> : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 && !partial ? (
              <tr>
                <td colSpan={spec.columns.length} className="sc-muted">
                  No rows.
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => (
                <tr key={rowKey(row)}>
                  {spec.columns.map((c) => (
                    <td key={c.key} style={{ textAlign: c.align ?? "left" }}>
                      {c.pill ? (
                        <span className="sc-pill"><FormattedValue value={row[c.key]} format={c.format} /></span>
                      ) : (
                        <FormattedValue value={row[c.key]} format={c.format} />
                      )}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Card.Body>
      {truncated ? (
        <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm sc-table__more" onClick={() => setShowAll((v) => !v)}>
          {showAll ? labels.showLess : labels.showAll(rows.length)}
        </button>
      ) : null}
      {spec.caption ? <Card.Caption>{spec.caption}</Card.Caption> : null}
      {partial ? null : (
        <CardActions getText={() => cardTableToTsv(spec.columns, rows)} filename="table.tsv" mimeType="text/tab-separated-values" />
      )}
    </Card.Root>
  );
}

export function StatsCardView({ spec }: CardRendererProps<StatsCard>) {
  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <Card.Body className="sc-stats">
        {spec.items.map((item, i) => (
          <div key={i} className="sc-stat">
            <div className="sc-stat__label">{item.label}</div>
            <div className={`sc-stat__value${toneClass(item.tone)}`}><FormattedValue value={item.value} format={item.format} /></div>
            {item.delta != null ? (
              <div className={`sc-stat__delta sc-tone--${deltaTone(item.delta)}`}>
                <FormattedDelta delta={item.delta} format={item.deltaFormat ?? "percent"} />
              </div>
            ) : null}
            {item.hint ? <div className="sc-muted sc-stat__hint">{item.hint}</div> : null}
          </div>
        ))}
      </Card.Body>
    </Card.Root>
  );
}

export function KeyValueCardView({ spec }: CardRendererProps<KeyValueCard>) {
  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <Card.Body as="dl" className="sc-kv">
        {spec.items.map((item, i) => (
          <div key={i} className="sc-kv__row">
            <dt>{item.label}</dt>
            <dd className={`${item.mono ? "sc-mono" : ""}${toneClass(item.tone)}`}><FormattedValue value={item.value} format={item.format} /></dd>
          </div>
        ))}
      </Card.Body>
    </Card.Root>
  );
}

export function TimelineCardView({ spec }: CardRendererProps<TimelineCard>) {
  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <Card.Body as="ol" className="sc-timeline">
        {spec.events.map((e, i) => (
          <li key={i} className={`sc-timeline__item${toneClass(e.tone)}`}>
            <span className="sc-timeline__dot" aria-hidden />
            <div>
              <div className="sc-timeline__label">{e.label}</div>
              <div className="sc-muted sc-timeline__at"><FormattedValue value={e.at} format="datetime" /></div>
              {e.detail ? <div className="sc-timeline__detail">{e.detail}</div> : null}
            </div>
          </li>
        ))}
      </Card.Body>
    </Card.Root>
  );
}

export function ProgressCardView({ spec }: CardRendererProps<ProgressCard>) {
  const labels = useLabels();
  const done = spec.steps.filter((s) => s.status === "done").length;
  const fraction = spec.fraction ?? (spec.steps.length ? done / spec.steps.length : 0);

  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <div
        className="sc-progress"
        role="progressbar"
        aria-label={spec.title ?? labels.progress}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="sc-progress__bar" style={{ width: `${Math.min(100, fraction * 100)}%` }} />
      </div>
      <Card.Body as="ul" className="sc-steps">
        {spec.steps.map((s, i) => (
          <li key={i} className={`sc-step sc-step--${s.status}`}>
            <span className="sc-step__icon">
              <StatusMark kind={s.status} />
            </span>
            <span className="sc-step__label">{s.label}</span>
            {s.detail ? <span className="sc-muted sc-step__detail">{s.detail}</span> : null}
          </li>
        ))}
      </Card.Body>
    </Card.Root>
  );
}

type MediaItem = MediaCard["items"][number];

function MediaItemView({ item }: { item: MediaItem }) {
  const labels = useLabels();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const type = item.mediaType?.toLowerCase() ?? "image/*";
  const label = item.alt ?? item.caption ?? (type.startsWith("audio/") ? labels.generatedAudio : type.startsWith("video/") ? labels.generatedVideo : labels.generatedImage);
  const ratio = item.width && item.height ? `${item.width} / ${item.height}` : undefined;

  const imageReady = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    if (typeof image.decode === "function") {
      void image.decode().catch(() => undefined).then(() => setState("ready"));
    } else {
      setState("ready");
    }
  };

  return (
    <figure className={`sc-media__item sc-media__item--${state}`}>
      <div
        className={`sc-media__viewport${type.startsWith("audio/") ? " sc-media__viewport--audio" : ""}`}
        style={ratio ? { aspectRatio: ratio } : undefined}
      >
        {state === "loading" ? (
          <div className="sc-media__decode sc-skeleton__surface" role="status" aria-live="polite">
            <span className="sc-sr-only">Loading generated media…</span>
          </div>
        ) : null}
        {state === "error" ? <div className="sc-media__error" role="alert">Media could not be loaded.</div> : null}
        {type.startsWith("audio/") ? (
          <audio
            src={item.url}
            controls
            preload="metadata"
            aria-label={label}
            onLoadedMetadata={() => setState("ready")}
            onError={() => setState("error")}
          />
        ) : type.startsWith("video/") ? (
          <video
            src={item.url}
            controls
            preload="metadata"
            aria-label={label}
            onLoadedMetadata={() => setState("ready")}
            onError={() => setState("error")}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.url} alt={item.alt ?? item.caption ?? ""} loading="lazy" onLoad={imageReady} onError={() => setState("error")} />
        )}
      </div>
      {item.caption ? <figcaption className="sc-muted">{item.caption}</figcaption> : null}
    </figure>
  );
}

export function MediaCardView({ spec }: CardRendererProps<MediaCard>) {
  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <Card.Body className={spec.layout === "single" ? "sc-media sc-media--single" : "sc-media"}>
        {spec.items.map((item, i) => <MediaItemView key={`${item.url}:${i}`} item={item} />)}
      </Card.Body>
    </Card.Root>
  );
}

export function MarkdownCardView({ spec, partial }: CardRendererProps<MarkdownCard>) {
  // A body that is still growing re-renders only its open tail per update —
  // the same output renderMarkdown gives, without re-parsing settled blocks.
  const [stream] = useState(newMarkdownStream);
  const options = useMarkdownOptions();
  const html = useMemo(
    () => (partial ? renderMarkdownBlocks(spec.body, stream, options) : renderMarkdown(spec.body, options)),
    [spec.body, partial, stream, options],
  );
  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <ProseHtml className="sc-card__body sc-prose" html={html} />
      {partial ? null : <CardActions getText={() => spec.body} filename="note.md" mimeType="text/markdown" />}
    </Card.Root>
  );
}

// Best-effort language → extension map for the download filename when the
// card has no explicit `filename`. Deliberately not exhaustive — "txt" is a
// safe fallback, not a bug, for anything not listed.
const CODE_EXT: Record<string, string> = {
  javascript: "js", js: "js", jsx: "jsx",
  typescript: "ts", ts: "ts", tsx: "tsx",
  python: "py", py: "py",
  json: "json", html: "html", css: "css", scss: "scss", less: "less",
  markdown: "md", md: "md",
  bash: "sh", shell: "sh", sh: "sh", zsh: "sh",
  yaml: "yml", yml: "yml",
  rust: "rs", go: "go", java: "java",
  c: "c", cpp: "cpp", "c++": "cpp", csharp: "cs", "c#": "cs",
  ruby: "rb", rb: "rb", php: "php", sql: "sql",
  swift: "swift", kotlin: "kt", kt: "kt",
};

function codeFilename(spec: CodeCard): string {
  if (spec.filename) return spec.filename;
  const ext = (spec.language && Object.hasOwn(CODE_EXT, spec.language.toLowerCase()) && CODE_EXT[spec.language.toLowerCase()]) || "txt";
  return `snippet.${ext}`;
}

export function CodeCardView({ spec }: CardRendererProps<CodeCard>) {
  // No surrounding sc-card shell: CodeBlock already carries its own header,
  // border and actions. It takes the download filename rather than pairing
  // with CardActions, so the card offers one action row instead of two Copy
  // buttons that behave slightly differently.
  return (
    <CodeBlock
      code={spec.code}
      lang={spec.language}
      filename={spec.filename ?? spec.title}
      downloadName={codeFilename(spec)}
      // A single line needs no gutter; numbering it is just noise.
      lineNumbers={spec.code.trimEnd().includes("\n")}
    />
  );
}

export function DiffCardView({ spec }: CardRendererProps<DiffCard>) {
  // Line-level diff via longest-common-subsequence. Enough for a card; a real
  // review surface should use a proper diff view.
  const rows = useMemo(() => diffLines(spec.before.split("\n"), spec.after.split("\n")), [spec.before, spec.after]);

  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <Card.Body className="sc-diff">
        {rows.map((row, i) => (
          <div key={i} className={`sc-diff__line sc-diff__line--${row.kind}`}>
            <span className="sc-diff__sign" aria-hidden>
              {row.kind === "add" ? "+" : row.kind === "del" ? "−" : " "}
            </span>
            <span>{row.text || " "}</span>
          </div>
        ))}
      </Card.Body>
    </Card.Root>
  );
}

export { diffLines } from "@supersolutions/super-chat-ui-core";
