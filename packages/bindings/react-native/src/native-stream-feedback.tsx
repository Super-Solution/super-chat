import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Text, View, type ViewStyle } from "react-native";
import type { ToolLoadingHint } from "@supersolutions/super-harness-core";
import { SUPERCHAT_MOBILE_AGENT_LOADING } from "@supersolutions/super-chat-ui/mobile-agent";
import { resolveSuperChatMobileAgentRNSkeleton, type SuperChatMobileAgentRNSkeletonRecipe } from "@supersolutions/super-chat-ui/mobile-agent/react-native";
import { schedulePendingPlaceholder, scheduleQuietCursor } from "./stream-feedback.js";
import { useReducedMotion } from "./reduced-motion.js";
import { useChatLayout, type ChatTheme } from "./theme.js";

const decorative = { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const;

function SkeletonShape({ recipe, color }: { recipe: SuperChatMobileAgentRNSkeletonRecipe; color: string }) {
  const block: ViewStyle = { backgroundColor: color, borderRadius: 5 };
  switch (recipe.kind) {
    case "media":
      return <View {...decorative} style={{ flexDirection: "row", gap: 8 }}>
        {Array.from({ length: recipe.columns }, (_, index) =>
          <View key={index} style={[block, { flex: 1, aspectRatio: recipe.aspectRatio }]} />)}
      </View>;
    case "chart":
      return <View {...decorative} style={[block, { height: recipe.chartHeight }]} />;
    case "table":
      return <View {...decorative} style={{ gap: 7 }}>
        {[0, 1, 2].map(row => <View key={row} style={{ flexDirection: "row", gap: 6 }}>
          {[0, 1, 2].map(column => <View key={column} style={[block, { flex: 1, height: 14 }]} />)}
        </View>)}
      </View>;
    default:
      return <View {...decorative} style={{ gap: 7 }}>
        {Array.from({ length: recipe.lineCount }, (_, index) => <View key={index} style={[
          block, { height: 9, width: index === recipe.lineCount - 1 ? "50%" : "82%" },
        ]} />)}
      </View>;
  }
}

export function PendingPlaceholder({ theme, hint, label, padded, announced }: {
  theme: ChatTheme;
  hint?: ToolLoadingHint;
  label?: string;
  padded?: boolean;
  announced: { current: boolean };
}) {
  const layout = useChatLayout();
  const hintLabel = typeof hint?.label === "string" ? hint.label.trim() : undefined;
  const aspectRatio = typeof hint?.aspectRatio === "string" ? hint.aspectRatio : undefined;
  // The geometry is the same with reduced motion. The skeleton itself is static.
  const recipe = resolveSuperChatMobileAgentRNSkeleton({ ...hint, label: hintLabel || label, aspectRatio }, layout, true);
  const waitingLabel = recipe.label;
  const [visible, setVisible] = useState(false);
  useEffect(() => schedulePendingPlaceholder(() => setVisible(true), recipe.delayMs), [recipe.delayMs]);
  useEffect(() => {
    if (!visible || announced.current) return;
    announced.current = true;
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibilityWithOptions(waitingLabel, { queue: true });
    else AccessibilityInfo.announceForAccessibility(waitingLabel);
  }, [announced, visible, waitingLabel]);
  if (!visible) return null;
  return <View accessible accessibilityRole={recipe.accessibilityRole} accessibilityLabel={waitingLabel}
    accessibilityState={{ busy: true }} style={{ gap: 8, padding: padded ? 12 : undefined }}>
    <Text {...decorative} style={{ color: theme.muted }}>{waitingLabel}</Text>
    <SkeletonShape color={theme.border} recipe={recipe} />
  </View>;
}

export function StreamCursor({ text, color }: { text: string; color: string }) {
  const reducedMotion = useReducedMotion();
  const [clock] = useState(() => new Animated.Value(0));
  const opacity = useMemo(() => clock.interpolate({
    inputRange: [0, 0.499, 0.5, 0.999, 1], outputRange: [1, 1, 0, 0, 1],
  }), [clock]);
  const lastDeltaAt = useRef(0);
  useLayoutEffect(() => { lastDeltaAt.current = Date.now(); }, [text]);
  useLayoutEffect(() => {
    clock.setValue(0);
    let animation: Animated.CompositeAnimation | undefined;
    const cancel = scheduleQuietCursor(lastDeltaAt.current, reducedMotion, () => {
      animation = Animated.loop(Animated.timing(clock, {
        toValue: 1, duration: SUPERCHAT_MOBILE_AGENT_LOADING.caretBlinkDurationMs,
        easing: Easing.linear, isInteraction: false, useNativeDriver: true,
      }));
      animation.start();
    });
    return () => {
      cancel();
      animation?.stop();
    };
  }, [clock, text, reducedMotion]);
  return <Animated.View {...decorative} pointerEvents="none" style={{ backgroundColor: color,
    alignSelf: "flex-start", borderRadius: 1, width: 3, height: 14, opacity, marginTop: -4 }} />;
}
