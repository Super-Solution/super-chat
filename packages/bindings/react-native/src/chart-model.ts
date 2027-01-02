import type { CardValueFormat, ChartAnnotation, ChartCard, ChartSeries } from "@supersolutions/super-harness-core";
import { nativeCardLabels, type NativeCardLabels } from "./native-card-labels.js";

type Candle = NonNullable<ChartCard["candles"]>[number];
type Axis = NonNullable<ChartSeries["axis"]>;
type Kind = NonNullable<ChartSeries["type"]>;
type Reading = { name: string; value: string };
type SeriesPoint = { x: number; value: number; base?: number; top: number };
type Series = { name: string; color?: string; axis: Axis; kind: Kind; points: SeriesPoint[] };
type Range = readonly [number, number];
type Annotation = ChartAnnotation & { position: number; end?: number };
type Label = { label: string; x: number };
type Row = Label & { values: Reading[] };

export type NativeChart = {
  candles: { x: number; candle: Candle }[];
  series: Series[];
  xRange: Range;
  yRange: Partial<Record<Axis, Range>>;
  labels: Label[];
  annotations: Annotation[];
  rows: Row[];
};

const wholeNumber = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 });
const currencyNumber = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 8 });
const dataNumber = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 21 });

function displayReading(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const magnitude = Math.abs(value);
  return magnitude !== 0 && (magnitude < 1e-6 || magnitude >= 1e18) ? String(value) : dataNumber.format(value);
}

export function displayNumber(value: number, format?: CardValueFormat): string {
  if (!Number.isFinite(value)) return "—";
  if (format === "datetime") {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  if (format === "currency") return currencyNumber.format(value);
  const magnitude = Math.abs(value);
  const number = magnitude !== 0 && (magnitude < 1e-6 || magnitude >= 1e12) ? value.toExponential(3) : wholeNumber.format(value);
  return `${number}${format === "percent" ? "%" : format === "bytes" ? " B" : format === "duration" ? " ms" : ""}`;
}

export function fraction(value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) return 0;
  if (!(max > min)) return value === min ? 0.5 : 0;
  if (value <= min) return 0;
  if (value >= max) return 1;
  const span = max - min;
  if (Number.isFinite(span)) return (value - min) / span;
  // Rescale only when opposite finite extremes would overflow subtraction.
  const scale = Math.max(Math.abs(min), Math.abs(max));
  return (value / scale - min / scale) / (max / scale - min / scale);
}

export function evenlySpaced<T>(items: readonly T[], count: number): T[] {
  if (count <= 0 || !items.length) return [];
  if (items.length <= count) return [...items];
  if (count === 1) return [items[0]!];
  return Array.from({ length: count }, (_, index) => items[Math.round(index * (items.length - 1) / (count - 1))]!);
}

/** Keep measured peaks and troughs when reducing line and area marks for a phone. */
export function keepExtrema<T>(items: readonly T[], count: number, value: (item: T) => number): T[] {
  if (items.length <= count) return [...items];
  if (count < 4) return evenlySpaced(items, count);
  const buckets = Math.floor((count - 2) / 2);
  const result = [items[0]!];
  for (let index = 0; index < buckets; index += 1) {
    const start = 1 + Math.floor(index * (items.length - 2) / buckets);
    const end = 1 + Math.floor((index + 1) * (items.length - 2) / buckets);
    let high = start;
    let low = start;
    for (let i = start + 1; i < end; i += 1) {
      if (value(items[i]!) > value(items[high]!)) high = i;
      if (value(items[i]!) < value(items[low]!)) low = i;
    }
    result.push(items[Math.min(high, low)]!);
    if (high !== low) result.push(items[Math.max(high, low)]!);
  }
  result.push(items[items.length - 1]!);
  return result;
}

function domain(values: Iterable<number>): Range {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return min <= max ? [min, max] : [0, 1];
}

function xAxis(spec: ChartCard) {
  const categorical = spec.xType === "category"
    || (!spec.xType && (
      spec.variant === "candlestick"
        ? spec.candles?.some(candle => typeof candle.t === "string" && !Number.isFinite(Date.parse(candle.t)))
        : spec.series?.some(series => series.points.some(point => typeof point?.[0] === "string"))
    ));
  const temporal = spec.xType === "time" || (!spec.xType && spec.variant === "candlestick");
  const categories = new Map<string, number>();
  const labels = new Map<number, string>();

  function point(value: string | number, add: boolean): number {
    if (typeof value !== "string" && typeof value !== "number") return NaN;
    if (categorical) {
      const name = String(value);
      if (!categories.has(name) && add) categories.set(name, categories.size);
      const position = categories.get(name);
      if (position == null) return NaN;
      if (add) labels.set(position, name);
      return position;
    }
    const number = typeof value === "number" ? value : temporal ? Date.parse(value) : value.trim() ? Number(value) : NaN;
    if (!Number.isFinite(number)) return NaN;
    if (add) {
      const date = temporal ? new Date(number) : null;
      labels.set(number, date && Number.isFinite(date.getTime()) ? date.toISOString() : displayNumber(number));
    }
    return number;
  }

  return { add: (value: string | number) => point(value, true), locate: (value: string | number) => point(value, false), labels };
}

export function modelChart(spec: ChartCard, copy: NativeCardLabels = nativeCardLabels()): NativeChart {
  const axis = xAxis(spec);
  const rows = new Map<number, Reading[]>();
  const yValues: Record<Axis, number[]> = { left: [], right: [] };
  const candles: NativeChart["candles"] = [];
  const series: Series[] = [];
  const stacks: Record<Axis, [Map<number, number>, Map<number, number>]> = {
    left: [new Map(), new Map()], right: [new Map(), new Map()],
  };
  if (spec.variant === "candlestick") {
    for (const candle of spec.candles ?? []) {
      if (![candle.o, candle.h, candle.l, candle.c].every(Number.isFinite)) continue;
      const x = axis.add(candle.t);
      if (!Number.isFinite(x)) continue;
      candles.push({ x, candle });
      yValues.left.push(candle.l, candle.h, candle.o, candle.c);
      rows.set(x, [
        { name: copy.open, value: displayReading(candle.o) },
        { name: copy.high, value: displayReading(candle.h) },
        { name: copy.low, value: displayReading(candle.l) },
        { name: copy.close, value: displayReading(candle.c) },
        ...(candle.v != null ? [{ name: copy.volume, value: displayReading(candle.v) }] : []),
      ]);
    }
    candles.sort((a, b) => a.x - b.x);
  } else {
    for (const s of spec.series ?? []) {
      const side = s.axis === "right" ? "right" : "left";
      const kind = s.type ?? "line";
      const points: SeriesPoint[] = [];
      for (const point of s.points) {
        if (!Array.isArray(point) || !Number.isFinite(point[1])) continue;
        const [label, value] = point;
        const x = axis.add(label);
        if (!Number.isFinite(x)) continue;
        const stack = spec.stacked && kind === "bar" ? stacks[side][value < 0 ? 1 : 0] : undefined;
        const base = stack?.get(x) ?? 0;
        const top = base + value;
        if (!Number.isFinite(top)) continue;
        stack?.set(x, top);
        points.push({ x, value, ...(kind === "bar" || kind === "area" ? { base } : {}), top });
        yValues[side].push(top);
        if (kind === "bar" || kind === "area") yValues[side].push(base);
        const row = rows.get(x) ?? [];
        row.push({ name: s.name, value: displayReading(value) });
        rows.set(x, row);
      }
      if (points.length) {
        points.sort((a, b) => a.x - b.x);
        series.push({ name: s.name, color: s.color, axis: side, kind, points });
      }
    }
  }

  const labels = [...axis.labels].map(([x, label]) => ({ x, label })).sort((a, b) => a.x - b.x);
  const yRange: NativeChart["yRange"] = {};
  if (yValues.left.length) yRange.left = domain(yValues.left);
  if (yValues.right.length) yRange.right = domain(yValues.right);
  return {
    candles, series, labels, yRange,
    xRange: domain(axis.labels.keys()),
    annotations: (spec.annotations ?? []).flatMap(annotation => {
      if (!annotation || annotation.value == null) return [];
      const x = annotation.type === "vline" || annotation.type === "marker";
      const position = x ? axis.locate(annotation.value) : Number(annotation.value);
      const end = annotation.type === "band" && annotation.to != null ? Number(annotation.to) : undefined;
      return Number.isFinite(position) ? [{ ...annotation, position, end }] : [];
    }),
    rows: labels.flatMap(({ x, label }) => rows.has(x) ? [{ x, label, values: rows.get(x)! }] : []),
  };
}
