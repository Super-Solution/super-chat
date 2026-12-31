// The context inspector: what was actually sent to the model, and what was left out.

import type { ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { useAgentClient, useAgentState } from "@supersolutions/super-chat-react";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

export function ContextInspector({ theme }: { theme?: ChatTheme }) {
  const client = useAgentClient();
  const trace = useAgentState((state) => state.run.trace);
  const recorded = useAgentState((state) => state.run.toolNames);
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const config = client.getConfig();
  const skills = config.contextBuilder.skillRegistry?.list() ?? [];

  const muted = (text: string, key?: string) => <Text key={key} style={{ color: colors.muted, fontSize: 13 }}>{text}</Text>;
  const tokens = (value: number) => `${value.toLocaleString()} tok`;
  const section = (title: string | undefined, children: ReactNode) => <View style={{ gap: 6 }}>
    {title ? <Text accessibilityRole="header" style={{ color: colors.muted, fontSize: 12, fontWeight: "600" }}>{title}</Text> : null}
    {children}
  </View>;
  const row = (label: string, value: string, key?: string, danger = false) => <View key={key} style={{ flexDirection: "row", gap: 8 }}>
    <Text style={{ color: colors.text, flex: 1 }}>{label}</Text>
    <Text style={{ color: danger ? colors.danger : colors.text, fontVariant: ["tabular-nums"] }}>{value}</Text>
  </View>;
  const chips = (names: readonly string[], empty: string) => <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
    {names.map((name) => <Text key={name} style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>{name}</Text>)}
    {names.length ? null : muted(empty)}
  </View>;
  const frame = (children: ReactNode) => <ScrollView style={{ backgroundColor: colors.surface }} contentContainerStyle={{ gap: 16, padding: layout.gutter }}>
    <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 18, fontWeight: "700" }}>Context</Text>
    {children}
  </ScrollView>;

  if (!trace) {
    return frame(<>
      {muted("Send a message to see exactly what gets assembled and sent.")}
      {section("Registered skills", skills.length ? skills.map((skill) => row(skill.id, skill.mode, skill.id)) : muted("None registered."))}
    </>);
  }

  const bar = (label: string, value: number) => <View style={{ gap: 3 }}>
    {row(label, tokens(value))}
    <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border }}>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.accent, width: `${trace.budget.contextWindow > 0 ? Math.min(100, (value / trace.budget.contextWindow) * 100) : 0}%` }} />
    </View>
  </View>;
  const detail = trace.entries.find((entry) => entry.id === "skills")?.detail ?? "";
  const matched = detail === "none matched" ? [] : detail.split(",").map((part) => part.trim().replace(/\(.*\)$/, "")).filter(Boolean);
  const resolution = config.toolResolution;
  const active = config.tools && resolution ? config.tools.resolve(recorded?.length ? { ...resolution, allow: recorded } : resolution).map((tool) => tool.name) : [];
  const presets = resolution?.presets ?? [];

  return frame(<>
    {section(undefined, <>
      {bar("System (identity + skills)", trace.totals.system)}
      {bar("History", trace.totals.history)}
      {row("Reserved for reply", tokens(trace.budget.shares.output))}
      {row("Headroom", tokens(trace.headroom), undefined, trace.headroom < 0)}
    </>)}
    {trace.warnings.length ? section(undefined, trace.warnings.map((warning, index) => <Text key={index} style={{ color: colors.danger }}>{warning}</Text>)) : null}
    {section("What went in", trace.entries.map((entry, index) => <View key={`${entry.id}-${index}`}>
      {row(entry.id, entry.originalTokens && entry.originalTokens !== entry.tokens ? `${entry.originalTokens} → ${entry.tokens}` : String(entry.tokens))}
      {muted([entry.status, entry.detail].filter(Boolean).join(" · "))}
    </View>))}
    {section("Skills loaded this turn", chips(matched, "None matched — only always-on skills applied."))}
    {section(`Tools exposed (${presets.join(", ") || "no presets"}${recorded?.length ? " + skill unlocks" : ""})`, chips(active, "None."))}
  </>);
}
