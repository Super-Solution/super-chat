import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ChartCard } from "@supersolutions/super-harness-core";
import { displayNumber, evenlySpaced, fraction, keepExtrema, modelChart, type NativeChart } from "./chart-model.js";
import { useChatLayout, type ChatTheme } from "./theme.js";
import type { NativeCardLabels } from "./native-card-labels.js";

const HEIGHT = 148;
const MAX_SERIES = 10;
const MARK_BUDGET = 192;
const LEGEND = ["#5b78df", "#af54ae", "#1a8a79", "#c07731", "#a96663"];
const PER_PAGE = 6;

function Rectangle({ x, y, width, height, color, opacity }: {
  x: number; y: number; width: number; height: number; color: string; opacity?: number;
}) {
  return <View style={{ position: "absolute", left: x, top: y, width, height, backgroundColor: color, opacity }} />;
}

function Segment({ from, to, color }: { from: [number, number]; to: [number, number]; color: string }) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const width = Math.hypot(dx, dy);
  if (width === 0) return null;
  return <View style={{
    position: "absolute", left: (to[0] + from[0] - width) / 2, top: (to[1] + from[1]) / 2 - 1,
    width, height: 2, backgroundColor: color, borderRadius: 1, transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }],
  }} />;
}

const seriesColor = (series: NativeChart["series"][number], index: number, theme: ChatTheme) =>
  (series.color && /^#[a-f0-9]{3}(?:[a-f0-9]{3})?$/i.test(series.color) ? series.color : undefined)
  ?? (index === 0 ? theme.accent : LEGEND[(index - 1) % LEGEND.length]!);

function Plot({ model, spec, width, theme }: { model: NativeChart; spec: ChartCard; width: number; theme: ChatTheme }) {
  const displayed = model.series.slice(0, MAX_SERIES);
  const barSeries = displayed.filter(series => series.kind === "bar");
  const minBand = Math.max(0, ...barSeries.map(series => series.points.length), model.candles.length);
  const band = minBand ? Math.min(18, width * 0.6 / minBand) : 0;
  const inset = Math.max(3, band);
  const plotWidth = Math.max(1, width - inset * 2);
  const x = (value: number) => inset + plotWidth * fraction(value, ...model.xRange);
  const axisY = (value: number, side: "left" | "right" = "left") =>
    4 + (HEIGHT - 8) * (1 - fraction(value, ...(model.yRange[side] ?? model.yRange.left ?? model.yRange.right ?? [0, 1])));
  const mainY = model.yRange.left ?? model.yRange.right ?? [0, 1];

  return <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
    style={{ position: "relative", height: HEIGHT, overflow: "hidden", borderRadius: 8, backgroundColor: theme.userMessage }}>
    {[4, HEIGHT / 2, HEIGHT - 4].map(y => <Rectangle key={y} x={0} y={y} width={width} height={1} color={theme.border} />)}
    {model.annotations.slice(0, 64).map((annotation, index) => {
      const color = annotation.tone === "negative" ? theme.danger : theme.accent;
      if (annotation.type === "vline" || annotation.type === "marker") {
        if (annotation.position < model.xRange[0] || annotation.position > model.xRange[1]) return null;
        return <Rectangle key={index} x={x(annotation.position)} y={0} width={annotation.type === "marker" ? 2 : 1}
          height={HEIGHT} color={color} opacity={0.45} />;
      }
      if (annotation.type === "band" && annotation.end != null) {
        const first = axisY(annotation.position);
        const last = axisY(annotation.end);
        return <Rectangle key={index} x={0} y={Math.min(first, last)} width={width}
          height={Math.abs(last - first)} color={color} opacity={0.14} />;
      }
      if (annotation.type !== "hline" || annotation.position < mainY[0] || annotation.position > mainY[1]) return null;
      return <Rectangle key={index} x={0} y={axisY(annotation.position)} width={width} height={1} color={color} opacity={0.55} />;
    })}
    {keepExtrema(model.candles, MARK_BUDGET / 2, point => point.candle.c).map(({ x: time, candle }, index) => {
      const cx = x(time);
      const high = axisY(Math.max(candle.h, candle.o, candle.c));
      const low = axisY(Math.min(candle.l, candle.o, candle.c));
      const open = axisY(candle.o);
      const close = axisY(candle.c);
      const color = candle.c < candle.o ? theme.danger : theme.accent;
      const body = Math.max(1.5, band);
      return <View key={index} style={{ position: "absolute", left: cx - body / 2, top: 0, width: body, height: HEIGHT }}>
        <Rectangle x={body / 2 - 0.5} y={high} width={1} height={Math.max(1, low - high)} color={color} />
        <Rectangle x={0} y={Math.min(open, close)} width={body} height={Math.max(1.5, Math.abs(close - open))} color={color} />
      </View>;
    })}
    {displayed.map((series, index) => {
      const limit = Math.floor(MARK_BUDGET / displayed.length / (series.kind === "area" ? 2 : 1));
      const sampled = series.kind === "scatter" || series.kind === "bar"
        ? evenlySpaced(series.points, limit)
        : keepExtrema(series.points, limit, point => point.top);
      const color = seriesColor(series, index, theme);
      const ys = (value: number) => axisY(value, series.axis);
      if (series.kind === "bar") {
        const count = spec.stacked ? 1 : barSeries.length;
        const offset = spec.stacked ? 0 : barSeries.indexOf(series);
        const barWidth = Math.max(1, band / count);
        return <View key={index} style={{ position: "absolute", width, height: HEIGHT }}>
          {sampled.map((point, i) => {
            const top = ys(point.top);
            const base = ys(point.base ?? 0);
            return <Rectangle key={i} x={x(point.x) - band / 2 + offset * barWidth} y={Math.min(top, base)}
              width={barWidth} height={Math.abs(base - top)} color={color} />;
          })}
        </View>;
      }
      const points = sampled.map(point => [x(point.x), ys(point.top)] as [number, number]);
      if (series.kind === "scatter" || points.length === 1) {
        return <View key={index} style={{ position: "absolute", width, height: HEIGHT }}>
          {points.map(([px, py], i) => <View key={i} style={{
            position: "absolute", left: px - 2.5, top: py - 2.5, width: 5, height: 5, borderRadius: 3, backgroundColor: color,
          }} />)}
        </View>;
      }
      const baseline = ys(0);
      return <View key={index} style={{ position: "absolute", width, height: HEIGHT }}>
        {series.kind === "area" ? points.slice(1).map(([px, py], i) => {
          const prev = points[i]!;
          const center = (prev[1] + py) / 2;
          return <Rectangle key={i} x={prev[0]} y={Math.min(center, baseline)} width={px - prev[0]}
            height={Math.abs(center - baseline)} color={color} opacity={0.2} />;
        }) : null}
        {points.slice(1).map((point, i) => <Segment key={i} from={points[i]!} to={point} color={color} />)}
      </View>;
    })}
  </View>;
}

export function Chart({ spec, theme, labels }: { spec: ChartCard; theme: ChatTheme; labels: NativeCardLabels }) {
  const model = useMemo(() => modelChart(spec, labels), [spec, labels]);
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const { touchTarget } = useChatLayout();
  const pageCount = Math.ceil(model.rows.length / PER_PAGE);
  const current = Math.max(0, Math.min(page, pageCount - 1));
  const visible = model.rows.slice(current * PER_PAGE, (current + 1) * PER_PAGE);
  const [firstTick, lastTick] = [model.labels[0], model.labels.at(-1)];
  const centerTick = width >= 270 ? model.labels[Math.floor(model.labels.length / 2)] : undefined;
  const centerFraction = centerTick ? fraction(centerTick.x, ...model.xRange) : 0;
  const showCenterTick = centerTick && centerTick !== firstTick && centerTick !== lastTick
    && centerFraction >= 0.35 && centerFraction <= 0.65;
  const intraday = model.xRange[1] > model.xRange[0] && model.xRange[1] - model.xRange[0] < 86_400_000;
  const formatTick = (label: string) =>
    /^\d{4}-\d{2}-\d{2}T/.test(label) ? (intraday ? label.slice(11, 16) : label.slice(0, 10)) : label;
  const yBounds = model.yRange.left ?? model.yRange.right;
  const secondaryBounds = model.yRange.left ? model.yRange.right : undefined;
  if (!model.rows.length) return <Text selectable style={{ color: theme.muted }}>{labels.noChartData}</Text>;
  const button = { minHeight: touchTarget, minWidth: touchTarget, justifyContent: "center", alignItems: "center" } as const;
  return <View style={{ gap: 7 }} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
      {yBounds ? <Text style={{ color: theme.muted }}>
        {spec.yLabel ? `${spec.yLabel} · ` : ""}{displayNumber(yBounds[0])}–{displayNumber(yBounds[1])}
      </Text> : null}
      {secondaryBounds ? <Text style={{ color: theme.muted }}>
        {labels.rightAxis} · {displayNumber(secondaryBounds[0])}–{displayNumber(secondaryBounds[1])}
      </Text> : null}
    </View>
    {width > 0 ? <Plot model={model} spec={spec} width={width} theme={theme} /> : <View style={{ height: HEIGHT }} />}
    {firstTick === lastTick && firstTick ? <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 12, textAlign: "center" }}>
      {formatTick(firstTick.label)}
    </Text> : <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 6 }}>
      {firstTick ? <Text numberOfLines={1} style={{ color: theme.muted, width: "27%", fontSize: 12 }}>{formatTick(firstTick.label)}</Text> : null}
      {showCenterTick ? <Text numberOfLines={1} style={{
        color: theme.muted, position: "absolute", left: (centerFraction - 0.135) * width, width: "27%", fontSize: 12, textAlign: "center",
      }}>{formatTick(centerTick.label)}</Text> : null}
      {lastTick ? <Text numberOfLines={1} style={{ color: theme.muted, width: "27%", fontSize: 12, textAlign: "right" }}>
        {formatTick(lastTick.label)}
      </Text> : null}
    </View>}
    {spec.xLabel ? <Text style={{ color: theme.muted, textAlign: "center" }}>{spec.xLabel}</Text> : null}
    {model.series.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 9 }}>
      {model.series.slice(0, MAX_SERIES).map((series, index) => <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <View aria-hidden style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: seriesColor(series, index, theme) }} />
        <Text style={{ color: theme.text }}>{series.name}{series.axis === "right" ? ` · ${labels.rightAxis}` : ""}</Text>
      </View>)}
      {model.series.length > MAX_SERIES ? <Text style={{ color: theme.muted }}>
        {labels.additionalSeries(model.series.length - MAX_SERIES)}
      </Text> : null}
    </View> : <Text style={{ color: theme.muted }}>{labels.candleSummary}</Text>}
    {model.annotations.filter(annotation => !!annotation.label).map((annotation, index) => <Text key={index} style={{ color: theme.muted }}>
      {annotation.label} · {annotation.value}{annotation.to != null ? `–${annotation.to}` : ""}
    </Text>)}
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)}
      style={{ ...button, alignSelf: "flex-start" }}>
      <Text style={{ color: theme.accent, fontWeight: "600" }}>{open ? labels.hideChartData : labels.showChartData}</Text>
    </Pressable>
    {open ? <View style={{ gap: 5 }}>
      {visible.map(({ x, label, values }) => <View key={x} style={{ borderTopWidth: 1, borderColor: theme.border, paddingTop: 5 }}>
        <Text selectable style={{ color: theme.text, fontWeight: "600" }}>{label}</Text>
        {values.map(({ name, value }, index) => <Text key={index} selectable style={{ color: theme.text }}>
          {name} · {value}
        </Text>)}
      </View>)}
      {pageCount > 1 ? <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: current === 0 }} disabled={current === 0}
          onPress={() => setPage(current - 1)} style={button}>
          <Text style={{ color: current === 0 ? theme.muted : theme.accent }}>{labels.previous}</Text>
        </Pressable>
        <Text accessibilityLiveRegion="polite" style={{ color: theme.muted }}>{current + 1} / {pageCount}</Text>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: current + 1 === pageCount }} disabled={current + 1 === pageCount}
          onPress={() => setPage(current + 1)} style={button}>
          <Text style={{ color: current + 1 === pageCount ? theme.muted : theme.accent }}>{labels.next}</Text>
        </Pressable>
      </View> : null}
    </View> : null}
  </View>;
}
