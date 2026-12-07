import { describe, expect, it } from "vitest";
import { evenlySpaced, fraction, keepExtrema, modelChart } from "./chart-model.js";
import { inlineImageUri, mediaAspectRatio } from "./media-source.js";
import { nativeCardLabels } from "./native-card-labels.js";

describe("native chart model", () => {
  it("aligns categories across missing and reordered points", () => {
    const model = modelChart({
      kind: "chart",
      series: [
        { name: "First", points: [["Mon", 2], ["Tue", 3], ["Wed", 4]] },
        { name: "Second", points: [["Wed", 1], ["Mon", 7]] },
      ],
    });
    expect(model.series[1]?.points.map(point => point.x)).toEqual([0, 2]);
    expect(model.rows.map(row => row.values.length)).toEqual([2, 1, 2]);
  });

  it("uses separate stacks above and below zero and per axis", () => {
    const model = modelChart({
      kind: "chart", stacked: true, series: [
        { name: "A", type: "bar", points: [["A", 4]] },
        { name: "B", type: "bar", points: [["A", -6]] },
        { name: "C", type: "bar", points: [["A", 7]] },
        { name: "D", type: "bar", points: [["A", -8]] },
        { name: "E", axis: "right", type: "bar", points: [["A", 20]] },
      ],
    });
    expect(model.series.map(series => series.points.map(point => [point.base, point.top]))).toEqual([
      [[0, 4]], [[0, -6]], [[4, 11]], [[-6, -14]], [[0, 20]],
    ]);
    expect(model.yRange).toEqual({ left: [-14, 11], right: [0, 20] });
  });

  it("places ISO timestamps by elapsed time", () => {
    const model = modelChart({
      kind: "chart", xType: "time",
      series: [{ name: "Price", points: [["2026-01-01", 15], ["2026-01-02", 18], ["2026-01-05", 22]] }],
      annotations: [{ type: "vline", value: "2026-01-02" }],
    });
    expect(fraction(model.annotations[0]!.position, ...model.xRange)).toBe(0.25);
  });

  it("keeps index labels for non-date candles and displays their volume", () => {
    const model = modelChart({
      kind: "chart", variant: "candlestick",
      candles: [{ t: "First", o: 2, h: 8, l: 1, c: 3, v: 12 }, { t: "Second", o: 3, h: 7, l: 2, c: 5 }],
    });
    expect(model.rows.map(row => row.label)).toEqual(["First", "Second"]);
    expect(model.rows[0]?.values.at(-1)?.name).toBe("Volume");
    expect(model.yRange.left).toEqual([1, 8]);
  });

  it("uses Traditional Chinese candle readings when the mobile host requests zh-TW", () => {
    const labels = nativeCardLabels(" zh-TW ");
    const model = modelChart({
      kind: "chart", variant: "candlestick",
      candles: [{ t: "2026-11-30", o: 2, h: 8, l: 1, c: 3, v: 12 }],
    }, labels);
    expect(model.rows[0]?.values.map(({ name }) => name)).toEqual(["開盤", "最高", "最低", "收盤", "成交量"]);
    expect(nativeCardLabels("zh-Hant-HK").failed).toBe(labels.failed);
    expect(nativeCardLabels("en").failed).toBe("This card could not be displayed.");
  });

  it("preserves precision in the data readings when the chart is sampled", () => {
    const price = 0.1234567890123;
    const model = modelChart({ kind: "chart", series: [{ name: "Price", points: [[1, price], [2, 1.23456e-12]] }] });
    expect(model.rows[0]?.values[0]?.value).toBe(new Intl.NumberFormat(undefined, { maximumSignificantDigits: 21 }).format(price));
    expect(model.rows[1]?.values[0]?.value).toBe("1.23456e-12");
  });

  it("keeps axes finite and caps drawn marks without losing extrema", () => {
    expect(fraction(0, -1e308, 1e308)).toBe(0.5);
    expect(fraction(1, 1, 1)).toBe(0.5);
    const series = [0, 1, 12, 3, -9, 2, 0.5];
    expect(evenlySpaced(series, 3)).toEqual([0, 3, 0.5]);
    expect(keepExtrema(series, 4, point => point)).toEqual([0, 12, -9, 0.5]);
  });
});

describe("native media source", () => {
  it("reserves a bounded frame before image metadata or decoder errors arrive", () => {
    expect(mediaAspectRatio(1600, 900)).toBe(16 / 9);
    expect(mediaAspectRatio(0, 0)).toBe(1.5);
    expect(mediaAspectRatio(Infinity, 900)).toBe(1.5);
    expect(mediaAspectRatio(1, 5000)).toBe(2 / 3);
    expect(mediaAspectRatio(5000, 1)).toBe(4);
  });

  it("admits only bounded local raster payloads", () => {
    const raster = "data:image/png;base64,AAAA";
    expect(inlineImageUri(raster)).toBe(raster);
    for (const source of [
      "https://example.org/image.png", "file:///image.png", "data:image/svg+xml;base64,AAAA",
      raster + "A".repeat(8 * 1024 * 1024), null,
    ]) expect(inlineImageUri(source)).toBeUndefined();
  });
});
