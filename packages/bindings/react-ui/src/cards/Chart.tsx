"use client";

// A dependency-free SVG chart.
//
// Charting libraries are 100–300KB and every one of them wants to own layout.
// A card only needs line/area/bar/scatter plus candlesticks, all of which are a
// path and a scale — so this is hand-drawn, renders on the server, and inherits
// theme colours instead of fighting them.

import { useId, useMemo } from "react";
import type { ChartCard } from "@supersolutions/super-harness-core";
import type { CardRendererProps } from "../renderer-registry.js";
import { CHART_LAYOUTS, CHART_MAX_MARKS, CHART_PALETTE, axisLabels, buildChartModel, thin, type ChartModel } from "@supersolutions/super-chat-ui-core";
import { useFormatOptions } from "./FormattedValue.js";
import { Card } from "./Card.js";


export function ChartCardView({ spec }: CardRendererProps<ChartCard>) {
  const gradientId = useId();
  const formatOptions = useFormatOptions();
  const wide = useMemo(() => buildChartModel(spec, CHART_LAYOUTS.wide, formatOptions), [spec, formatOptions]);
  const narrow = useMemo(() => buildChartModel(spec, CHART_LAYOUTS.narrow, formatOptions), [spec, formatOptions]);

  return (
    <Card.Root>
      <Card.Header title={spec.title} />
      <Card.Body className="sc-chart">
        <Plot model={wide} spec={spec} gradientId={`${gradientId}w`} className="sc-chart__plot sc-chart__plot--wide" />
        <Plot model={narrow} spec={spec} gradientId={`${gradientId}n`} className="sc-chart__plot sc-chart__plot--narrow" />
      </Card.Body>

      {wide.kind === "series" && wide.series.length > 1 ? (
        <div className="sc-legend">
          {wide.series.map((s, i) => (
            <span key={s.name} className="sc-legend__item">
              <span className="sc-legend__swatch" style={{ background: s.color ?? CHART_PALETTE[i % CHART_PALETTE.length] }} />
              {s.name}
            </span>
          ))}
        </div>
      ) : null}
    </Card.Root>
  );
}

function Plot({ model, spec, gradientId, className }: { model: ChartModel; spec: ChartCard; gradientId: string; className: string }) {
  const { W, H, pad: PAD } = model.layout;
  // Fixed on the server and during hydration, the visitor's own locale after.
  const locale = useFormatOptions()?.locale;
  const yLabels = axisLabels(model.yTicks, locale);
  return (
    <svg className={className} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={spec.title ?? "chart"} preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--sc-series-1)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--sc-series-1)" stopOpacity="0" />
        </linearGradient>
      </defs>

      {model.yTicks.map((t, i) => (
        <g key={`y${t}`}>
          <line x1={PAD.left} x2={W - PAD.right} y1={model.y(t)} y2={model.y(t)} className="sc-chart__grid" />
          <text x={PAD.left - 8} y={model.y(t)} className="sc-chart__label" textAnchor="end" dominantBaseline="middle">
            {yLabels[i]}
          </text>
        </g>
      ))}

      {model.kind === "candles"
        ? model.candles.map((c, i) => {
            const up = c.c >= c.o;
            const cx = model.x(i);
            const top = model.y(Math.max(c.o, c.c));
            const bottom = model.y(Math.min(c.o, c.c));
            return (
              <g key={i} className={up ? "sc-candle sc-candle--up" : "sc-candle sc-candle--down"}>
                <line x1={cx} x2={cx} y1={model.y(c.h)} y2={model.y(c.l)} />
                <rect
                  x={cx - model.width / 2}
                  y={top}
                  width={model.width}
                  // A doji has zero body height and would vanish; floor at 1px.
                  height={Math.max(1, bottom - top)}
                />
              </g>
            );
          })
        : model.series.map((s, si) => {
            const color = s.color ?? CHART_PALETTE[si % CHART_PALETTE.length];
            const pts = s.points.map((p, i) => [model.x(model.categorical ? i : Number(p[0])), model.y(p[1])] as const);
            if (!pts.length) return null;

            if (s.type === "bar") {
              const bw = Math.max(2, ((W - PAD.left - PAD.right) / Math.max(1, pts.length)) * 0.6);
              const marks = pts.length > CHART_MAX_MARKS ? thin(pts, CHART_MAX_MARKS) : pts;
              return marks.map(([px, py], i) => (
                <rect key={`${si}-${i}`} x={px - bw / 2} y={py} width={bw} height={Math.max(0, model.y(0) - py)} fill={color} rx={2} />
              ));
            }
            if (s.type === "scatter") {
              const marks = pts.length > CHART_MAX_MARKS ? thin(pts, CHART_MAX_MARKS) : pts;
              return marks.map(([px, py], i) => <circle key={`${si}-${i}`} cx={px} cy={py} r={3} fill={color} />);
            }

            const d = pts.map(([px, py], i) => `${i === 0 ? "M" : "L"}${px.toFixed(2)},${py.toFixed(2)}`).join(" ");
            const area = `${d} L${pts[pts.length - 1]![0].toFixed(2)},${model.y(0).toFixed(2)} L${pts[0]![0].toFixed(2)},${model.y(0).toFixed(2)} Z`;
            return (
              <g key={si}>
                {s.type === "area" ? <path d={area} fill={`url(#${gradientId})`} /> : null}
                <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              </g>
            );
          })}

      {(spec.annotations ?? []).map((a, i) => {
        if (a.type !== "hline") return null;
        const yy = model.y(Number(a.value));
        return (
          <g key={`a${i}`}>
            <line x1={PAD.left} x2={W - PAD.right} y1={yy} y2={yy} className={`sc-chart__annotation sc-tone--${a.tone ?? "info"}`} />
            {a.label ? (
              <text x={W - PAD.right + 4} y={yy} className="sc-chart__label" dominantBaseline="middle">
                {a.label}
              </text>
            ) : null}
          </g>
        );
      })}

      <line x1={PAD.left} x2={W - PAD.right} y1={H - PAD.bottom} y2={H - PAD.bottom} className="sc-chart__axis" />

      {model.xTicks.map((t, i) => (
        <text key={`x${i}`} x={t.at} y={H - PAD.bottom + 14} className="sc-chart__label" textAnchor="middle">
          {t.label}
        </text>
      ))}
    </svg>
  );
}
