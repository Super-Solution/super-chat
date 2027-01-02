import { Text, View } from "react-native";
import type { FunnelCard, GaugeCard } from "@supersolutions/super-harness-core";
import type { ChatTheme } from "./theme.js";
import type { NativeCardLabels } from "./native-card-labels.js";
import { fraction, displayNumber } from "./chart-model.js";

export function Funnel({ spec, theme, labels }: { spec: FunnelCard; theme: ChatTheme; labels: NativeCardLabels }) {
  const peak = spec.stages.reduce((max, stage) => Math.max(max, stage.value), 0);
  const rates = spec.stages.map((stage, index) => {
    const before = spec.stages[index - 1]?.value ?? 0;
    const rate = stage.value / before;
    return before > 0 && Number.isFinite(rate) ? rate : null;
  });
  const steepest = rates.reduce<number>((drop, rate) => rate == null ? drop : Math.min(drop, rate), 1);

  return <View style={{ gap: 10 }}>
    {spec.stages.map((stage, index) => {
      const rate = rates[index] ?? null;
      return <View key={index} style={{ gap: 3 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, justifyContent: "space-between" }}>
          <Text style={{ color: theme.text }}>{stage.label}</Text>
          <Text selectable style={{ color: theme.text, fontVariant: ["tabular-nums"] }}>
            {displayNumber(stage.value, spec.format)}
          </Text>
        </View>
        <View aria-hidden style={{ backgroundColor: theme.border, height: 5, borderRadius: 3, overflow: "hidden" }}>
          <View style={{ width: `${(peak > 0 ? fraction(stage.value, 0, peak) : 0) * 100}%`, height: "100%", backgroundColor: theme.accent }} />
        </View>
        {rate != null ? <Text style={{ color: rate === steepest && rate < 1 ? theme.danger : theme.muted }}>
          {labels.funnelConversion(displayNumber(rate * 100, "percent"))}
        </Text> : null}
        {stage.note ? <Text style={{ color: theme.muted }}>{stage.note}</Text> : null}
      </View>;
    })}
  </View>;
}

export function Gauge({ spec, theme, labels }: { spec: GaugeCard; theme: ChatTheme; labels: NativeCardLabels }) {
  const min = spec.min ?? 0;
  const max = spec.max ?? 100;
  const reading = Math.max(min, Math.min(max, spec.value));
  const active = spec.bands?.find(band => reading >= band.from && reading <= band.to);
  const label = spec.label ?? active?.label;
  return <View style={{ gap: 8 }}>
    <Text selectable style={{ color: theme.text, fontSize: 22, fontVariant: ["tabular-nums"] }}>
      {displayNumber(spec.value, spec.format)}
    </Text>
    {label ? <Text style={{ color: theme.muted }}>{label}</Text> : null}
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={spec.title || label || labels.gauge}
      accessibilityValue={{ text: `${displayNumber(spec.value, spec.format)}, ${displayNumber(min, spec.format)}–${displayNumber(max, spec.format)}` }}
      style={{ height: 12, borderRadius: 5, backgroundColor: theme.border, overflow: "hidden" }}
    >
      {spec.bands?.map((band, index) => {
        const left = fraction(band.from, min, max);
        const width = Math.max(0, fraction(band.to, min, max) - left);
        return <View key={index} style={{ position: "absolute", left: `${left * 100}%`, width: `${width * 100}%`, height: "100%",
          opacity: band === active ? 1 : 0.35, backgroundColor: band.tone === "negative" ? theme.danger : theme.accent }} />;
      })}
      <View style={{ position: "absolute", left: `${1 + fraction(reading, min, max) * 98}%`, marginLeft: -2, width: 4, height: "100%", backgroundColor: theme.text }} />
    </View>
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ color: theme.muted }}>{displayNumber(min, spec.format)}</Text>
      <Text style={{ color: theme.muted }}>{displayNumber(max, spec.format)}</Text>
    </View>
    {spec.bands?.map((band, index) => <Text key={index} style={{ color: band === active ? theme.text : theme.muted }}>
      {band.label} · {displayNumber(band.from, spec.format)}–{displayNumber(band.to, spec.format)}
    </Text>)}
  </View>;
}
