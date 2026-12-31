// The small animated glyph for "the agent is doing something", in the same shapes as the Web's.

import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, Platform, Text, View } from "react-native";
import { ORB_TASKS, type OrbVariant } from "@supersolutions/super-chat-ui-core";
import { ORB_STAGE_SIZE, orbMotion, type OrbDot } from "./orb-motion.js";
import { useReducedMotion } from "./reduced-motion.js";
import { useChatTheme, type ChatTheme } from "./theme.js";

/** How many moments of a loop are worked out; the native driver draws the ones between. */
const SAMPLES = 80;
const STEPS = Array.from({ length: SAMPLES + 1 }, (_, i) => i / SAMPLES);
const native = Platform.OS !== "web";

/** A value that runs 0 to 1 every `duration` ms, or stays at 0 when the device asks for less motion. */
function useLoop(duration: number | undefined, still: boolean) {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    value.setValue(0);
    if (still || !duration) return;
    const loop = Animated.loop(Animated.timing(value, { toValue: 1, duration, easing: Easing.linear, useNativeDriver: native }));
    loop.start();
    return () => loop.stop();
  }, [duration, still, value]);
  return value;
}

function Dot({ dot, color, still }: { dot: OrbDot; color: string; still: boolean }) {
  const time = useLoop(dot.duration, still);
  const track = useMemo(() => {
    const poses = STEPS.map(dot.at);
    return { x: poses.map((p) => p.x), y: poses.map((p) => p.y), opacity: poses.map((p) => p.opacity), scale: poses.map((p) => p.scale) };
  }, [dot]);
  const over = (outputRange: number[]) => time.interpolate({ inputRange: STEPS, outputRange });
  const offset = (ORB_STAGE_SIZE - dot.size) / 2;
  return <Animated.View style={{
    position: "absolute", left: offset, top: offset, width: dot.size, height: dot.size, borderRadius: dot.size / 2,
    backgroundColor: color, opacity: over(track.opacity),
    transform: [{ translateX: over(track.x) }, { translateY: over(track.y) }, { scale: over(track.scale) }],
  }} />;
}

export function Orb({ variant = "S1", size = 20, label, pill, theme: given }: {
  variant?: OrbVariant;
  /** Edge length. */
  size?: number;
  /** What a screen reader says, and the words beside it when `pill` is set. */
  label?: string;
  /** Wrap the glyph and its label in a status pill. */
  pill?: boolean;
  theme?: ChatTheme;
}) {
  const theme = useChatTheme(given);
  const still = useReducedMotion();
  const motion = useMemo(() => orbMotion(variant), [variant]);
  const turn = useLoop(motion.turn, still);
  const words = label ?? `${ORB_TASKS[variant]}…`;
  const scale = size / ORB_STAGE_SIZE;
  const glyph = <View accessible={!pill} accessibilityRole={pill ? undefined : "progressbar"} accessibilityLabel={pill ? undefined : words}
    style={{ width: size, height: size, overflow: "hidden" }}>
    <Animated.View style={{
      position: "absolute", width: ORB_STAGE_SIZE, height: ORB_STAGE_SIZE,
      left: (size - ORB_STAGE_SIZE) / 2, top: (size - ORB_STAGE_SIZE) / 2,
      transform: [{ scale }, { rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }],
    }}>
      {motion.dots.map((dot) => <Dot key={`${variant}:${dot.key}`} dot={dot} color={theme.accent} still={still} />)}
    </Animated.View>
  </View>;
  if (!pill) return glyph;
  return <View accessible accessibilityRole="progressbar" accessibilityLabel={words} style={{ flexDirection: "row", alignItems: "center", gap: 7, height: 30 }}>
    {glyph}
    <Text style={{ color: theme.muted, fontSize: 13 }}>{words}</Text>
  </View>;
}
