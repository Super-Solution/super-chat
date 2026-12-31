// Cards that show content: markdown, code, diff, media, chart, citations.

import type { ChartCard, CitationsCard, CodeCard, DiffCard, MarkdownCard, MediaCard } from "@supersolutions/super-chat-core";
import {
  CHART_LAYOUTS, CHART_MAX_MARKS, CHART_PALETTE, axisLabels, buildChartModel, citedDate, citedIndex, diffLines,
  newMarkdownStream, renderMarkdown, renderMarkdownBlocks, safeHref, thin, type ChartModel,
} from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "../dom.js";
import { body, button, copyText, download, header, root, takeAway, type CardProps } from "../card.js";
import { prose } from "../prose.js";
import type { Env, RefTarget } from "../env.js";

export const markdown = view<CardProps<MarkdownCard>, { stream: ReturnType<typeof newMarkdownStream> }>({
  state: () => ({ stream: newMarkdownStream() }),
  render: ({ env, spec, partial }, state) =>
    root(
      {},
      header(spec.title),
      prose({ env, class: "sc-card__body sc-prose", html: partial ? renderMarkdownBlocks(spec.body, state.stream, env.markdown) : renderMarkdown(spec.body, env.markdown) }),
      partial ? null : takeAway({ env, text: () => spec.body, filename: "note.md", mimeType: "text/markdown" }),
    ),
});

const CODE_EXT: Record<string, string> = {
  javascript: "js", js: "js", jsx: "jsx", typescript: "ts", ts: "ts", tsx: "tsx", python: "py", py: "py",
  json: "json", html: "html", css: "css", scss: "scss", less: "less", markdown: "md", md: "md",
  bash: "sh", shell: "sh", sh: "sh", zsh: "sh", yaml: "yml", yml: "yml", rust: "rs", go: "go", java: "java",
  c: "c", cpp: "cpp", "c++": "cpp", csharp: "cs", "c#": "cs", ruby: "rb", rb: "rb", php: "php", sql: "sql",
  swift: "swift", kotlin: "kt", kt: "kt",
};

const codeName = (spec: CodeCard) => {
  const ext = spec.language && Object.hasOwn(CODE_EXT, spec.language.toLowerCase()) ? CODE_EXT[spec.language.toLowerCase()] : "txt";
  return spec.filename ?? `snippet.${ext}`;
};

const LINES_AT = 500;

export const code = view<CardProps<CodeCard>, { copied: boolean; all: boolean }>({
  state: () => ({ copied: false, all: false }),
  render: ({ env, spec }, state, api) => {
    const lines = spec.code.replace(/\n$/, "").split("\n");
    const numbered = spec.code.trimEnd().includes("\n");
    const name = codeName(spec);
    const visible = state.all ? lines : lines.slice(0, LINES_AT);
    const action = (label: string, spoken: string, onClick: () => void) =>
      h("button", { type: "button", class: "sc-code__copy", onClick, "aria-label": spoken }, h("span", null, label));
    return h(
      "div",
      { class: "sc-code" },
      h(
        "div",
        { class: "sc-code__head" },
        h("span", { class: "sc-code__file" }, h("span", { class: "sc-code__lang" }, spec.filename ?? spec.title ?? spec.language ?? "code")),
        action(state.copied ? env.labels.copied : env.labels.copy, state.copied ? env.labels.copied : env.labels.copyCode, () => {
          void copyText(spec.code).then((ok) => {
            if (!ok) return;
            state.copied = true;
            api.redraw();
            setTimeout(() => {
              state.copied = false;
              api.redraw();
            }, 1200);
          });
        }),
        action(env.labels.downloadShort, env.labels.download(name), () => download(spec.code, name)),
      ),
      h(
        "div",
        { class: numbered ? "sc-code__body" : "sc-code__body sc-code__body--nogutter", tabindex: 0 },
        visible.map((line, i) =>
          h("div", { class: "sc-code__row" }, numbered ? h("span", { class: "sc-code__ln" }, i + 1) : null, h("code", { class: "sc-code__line" }, line || " ")),
        ),
      ),
      lines.length > LINES_AT
        ? button(state.all ? env.labels.showFewerLines : env.labels.showAllLines(lines.length), () => {
            state.all = !state.all;
            api.redraw();
          }, "sc-btn--ghost sc-btn--sm sc-code__more")
        : null,
    );
  },
});

export const diff = ({ spec }: CardProps<DiffCard>): VNode =>
  root(
    {},
    header(spec.title),
    body(
      "sc-diff",
      {},
      diffLines(spec.before.split("\n"), spec.after.split("\n")).map((row) =>
        h(
          "div",
          { class: `sc-diff__line sc-diff__line--${row.kind}` },
          h("span", { class: "sc-diff__sign", "aria-hidden": true }, row.kind === "add" ? "+" : row.kind === "del" ? "−" : " "),
          h("span", null, row.text || " "),
        ),
      ),
    ),
  );

type MediaItem = MediaCard["items"][number];

const mediaItem = view<{ env: Env; item: MediaItem }, { status: "loading" | "ready" | "error" }>({
  state: () => ({ status: "loading" }),
  render: ({ env, item }, state, api) => {
    const type = item.mediaType?.toLowerCase() ?? "image/*";
    const audio = type.startsWith("audio/");
    const video = type.startsWith("video/");
    const label = item.alt ?? item.caption ?? (audio ? env.labels.generatedAudio : video ? env.labels.generatedVideo : env.labels.generatedImage);
    const to = (status: "ready" | "error") => () => {
      state.status = status;
      api.redraw();
    };
    const player = { src: item.url, controls: true, preload: "metadata", "aria-label": label, onLoadedMetadata: to("ready"), onError: to("error") };
    return h(
      "figure",
      { class: `sc-media__item sc-media__item--${state.status}` },
      h(
        "div",
        { class: audio ? "sc-media__viewport sc-media__viewport--audio" : "sc-media__viewport", style: item.width && item.height ? { aspectRatio: `${item.width} / ${item.height}` } : undefined },
        state.status === "loading"
          ? h("div", { key: "loading", class: "sc-media__decode sc-skeleton__surface", role: "status", "aria-live": "polite" }, h("span", { class: "sc-sr-only" }, "Loading generated media…"))
          : null,
        state.status === "error" ? h("div", { key: "error", class: "sc-media__error", role: "alert" }, "Media could not be loaded.") : null,
        audio ? h("audio", { key: "media", ...player })
        : video ? h("video", { key: "media", ...player })
        : h("img", { key: "media", src: item.url, alt: item.alt ?? item.caption ?? "", loading: "lazy", onLoad: to("ready"), onError: to("error") }),
      ),
      item.caption ? h("figcaption", { class: "sc-muted" }, item.caption) : null,
    );
  },
});

export const media = ({ env, spec }: CardProps<MediaCard>): VNode =>
  root(
    {},
    header(spec.title),
    body(spec.layout === "single" ? "sc-media sc-media--single" : "sc-media", {}, spec.items.map((item, i) => mediaItem({ env, item, key: `${item.url}:${i}` }))),
  );

function plot(env: Env, model: ChartModel, spec: ChartCard, gradient: string, name: string): VNode {
  const { W, H, pad } = model.layout;
  const yLabels = axisLabels(model.yTicks, env.format?.locale);
  const line = (x1: number, x2: number, y1: number, y2: number, extra: Record<string, unknown> = {}) => h("line", { x1, x2, y1, y2, ...extra });
  const text = (x: number, y: number, label: string, extra: Record<string, unknown>) => h("text", { x, y, class: "sc-chart__label", ...extra }, label);

  const marks =
    model.kind === "candles"
      ? model.candles.map((c, i) => {
          const cx = model.x(i);
          const top = model.y(Math.max(c.o, c.c));
          const bottom = model.y(Math.min(c.o, c.c));
          return h(
            "g",
            { class: c.c >= c.o ? "sc-candle sc-candle--up" : "sc-candle sc-candle--down" },
            line(cx, cx, model.y(c.h), model.y(c.l)),
            h("rect", { x: cx - model.width / 2, y: top, width: model.width, height: Math.max(1, bottom - top) }),
          );
        })
      : model.series.map((s, si) => {
          const color = s.color ?? CHART_PALETTE[si % CHART_PALETTE.length];
          const points = s.points.map((p, i) => [model.x(model.categorical ? i : Number(p[0])), model.y(p[1])] as const);
          if (!points.length) return null;
          const capped = points.length > CHART_MAX_MARKS ? thin(points, CHART_MAX_MARKS) : points;
          if (s.type === "bar") {
            const width = Math.max(2, ((W - pad.left - pad.right) / Math.max(1, points.length)) * 0.6);
            return h("g", null, capped.map(([x, y]) => h("rect", { x: x - width / 2, y, width, height: Math.max(0, model.y(0) - y), fill: color, rx: 2 })));
          }
          if (s.type === "scatter") return h("g", null, capped.map(([x, y]) => h("circle", { cx: x, cy: y, r: 3, fill: color })));
          const d = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
          const zero = model.y(0).toFixed(2);
          return h(
            "g",
            null,
            s.type === "area" ? h("path", { d: `${d} L${points[points.length - 1]![0].toFixed(2)},${zero} L${points[0]![0].toFixed(2)},${zero} Z`, fill: `url(#${gradient})` }) : null,
            h("path", { d, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }),
          );
        });

  return h(
    "svg",
    { class: name, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": spec.title ?? "chart", preserveAspectRatio: "xMidYMid meet" },
    h(
      "defs",
      null,
      h(
        "linearGradient",
        { id: gradient, x1: 0, y1: 0, x2: 0, y2: 1 },
        h("stop", { offset: "0%", "stop-color": "var(--sc-series-1)", "stop-opacity": 0.28 }),
        h("stop", { offset: "100%", "stop-color": "var(--sc-series-1)", "stop-opacity": 0 }),
      ),
    ),
    model.yTicks.map((t, i) =>
      h("g", null, line(pad.left, W - pad.right, model.y(t), model.y(t), { class: "sc-chart__grid" }), text(pad.left - 8, model.y(t), yLabels[i]!, { "text-anchor": "end", "dominant-baseline": "middle" })),
    ),
    marks,
    (spec.annotations ?? []).map((a) => {
      if (a.type !== "hline") return null;
      const y = model.y(Number(a.value));
      return h("g", null, line(pad.left, W - pad.right, y, y, { class: `sc-chart__annotation sc-tone--${a.tone ?? "info"}` }), a.label ? text(W - pad.right + 4, y, a.label, { "dominant-baseline": "middle" }) : null);
    }),
    line(pad.left, W - pad.right, H - pad.bottom, H - pad.bottom, { class: "sc-chart__axis" }),
    model.xTicks.map((t) => text(t.at, H - pad.bottom + 14, t.label, { "text-anchor": "middle" })),
  );
}

export const chart = view<CardProps<ChartCard>, null>({
  state: () => null,
  memo: ({ env, spec }) => [spec, env.format],
  render: ({ env, spec }, _state, api) => {
    const wide = buildChartModel(spec, CHART_LAYOUTS.wide, env.format);
    const narrow = buildChartModel(spec, CHART_LAYOUTS.narrow, env.format);
    return root(
      {},
      header(spec.title),
      body("sc-chart", {}, plot(env, wide, spec, `${api.id}w`, "sc-chart__plot sc-chart__plot--wide"), plot(env, narrow, spec, `${api.id}n`, "sc-chart__plot sc-chart__plot--narrow")),
      wide.kind === "series" && wide.series.length > 1
        ? h(
            "div",
            { class: "sc-legend" },
            wide.series.map((s, i) => h("span", { class: "sc-legend__item" }, h("span", { class: "sc-legend__swatch", style: { background: s.color ?? CHART_PALETTE[i % CHART_PALETTE.length] } }), s.name)),
          )
        : null,
    );
  },
});

/** Citation cards on screen register here, so a `#card:<id>?cite=` link can point at one source. */
export const citations = view<CardProps<CitationsCard>, { pointed: number | null; release?: () => void }>({
  state: () => ({ pointed: null }),
  render: ({ env, spec }, state) =>
    root(
      { "data-card-id": spec.id },
      header(spec.title ?? env.labels.sources),
      body(
        "sc-cites",
        { tag: "ol" },
        spec.items.map((item, i) =>
          h(
            "li",
            { class: "sc-cite", tabindex: -1, "data-cite": item.id ?? String(i + 1), "data-pointed": state.pointed === i ? "" : undefined },
            h("span", { class: "sc-cite__n", "aria-hidden": true }, i + 1),
            h(
              "div",
              { class: "sc-cite__body" },
              h(
                "div",
                { class: "sc-cite__head" },
                safeHref(item.url) ? h("a", { href: safeHref(item.url), target: "_blank", rel: "noopener noreferrer nofollow" }, item.title) : h("span", { class: "sc-cite__title" }, item.title),
                item.relevance ? h("span", { class: "sc-pill" }, item.relevance) : null,
              ),
              h("div", { class: "sc-muted sc-cite__meta" }, [item.source, item.locator, item.date ? citedDate(item.date, env.format) : null].filter(Boolean).join(" · ")),
              item.snippet ? h("blockquote", { class: "sc-cite__snippet" }, item.snippet) : null,
            ),
          ),
        ),
      ),
    ),
  effect: (el, { env, spec }, state, api) => {
    if (state.release || !spec.id) return;
    const id = spec.id;
    const targets = env.targets;
    const handler: RefTarget = (ref, event) => {
      const point = (index: number | null) => {
        state.pointed = index;
        api.redraw();
      };
      if (ref === null) {
        point(null);
        return { ok: true };
      }
      const cite = ref.params["cite"]?.[0];
      if (cite === undefined) return { ok: false, code: "ref_no_cite", reason: "a citation link names its source with cite=." };
      const index = citedIndex(spec.items, cite);
      if (index < 0) return { ok: false, code: "ref_no_source", reason: `this card has no source "${cite}".` };
      const item = spec.items[index]!;
      point(event === "leave" ? null : index);
      if (event === "activate") {
        const row = el.querySelectorAll<HTMLElement>(".sc-cite")[index];
        row?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        row?.focus({ preventScroll: true });
      }
      return { ok: true, label: [item.title, item.locator].filter(Boolean).join(", ") };
    };
    targets.set(id, handler);
    state.release = () => {
      if (targets.get(id) === handler) targets.delete(id);
    };
  },
  destroy: (state) => state.release?.(),
});
