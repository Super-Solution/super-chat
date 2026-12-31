// A slider that is dragged. React Native has none of its own, so this is a track under the finger.

import { useRef, useState } from "react";
import { PanResponder, View, type GestureResponderEvent } from "react-native";
import { NO_SELECT, useChatLayout, type ChatTheme } from "./theme.js";

export type SliderTrackProps = {
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  theme: ChatTheme;
  onChange: (value: number) => void;
};

/** The value at `at` px along a track `width` px wide, on a step. */
export function sliderValue(at: number, width: number, min: number, max: number, step: number): number {
  const share = width > 0 ? Math.min(1, Math.max(0, at / width)) : 0;
  const raw = min + share * (max - min);
  // The last step may be short of a full one: the far end still reaches `max`.
  const snapped = share === 1 ? max : min + Math.round((raw - min) / step) * step;
  return Number(Math.min(max, Math.max(min, snapped)).toFixed(6));
}

export function SliderTrack({ value, min, max, step, disabled, theme, onChange }: SliderTrackProps) {
  const { touchTarget } = useChatLayout();
  const [width, setWidth] = useState(0);
  const latest = useRef({ width, min, max, step, disabled, onChange, value });
  latest.current = { width, min, max, step, disabled, onChange, value };
  const start = useRef(0);
  const put = (at: number) => {
    const now = latest.current;
    const next = sliderValue(at, now.width, now.min, now.max, now.step);
    if (next !== now.value) {
      now.value = next;
      now.onChange(next);
    }
  };
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => !latest.current.disabled,
    onMoveShouldSetPanResponder: () => !latest.current.disabled,
    // A drag that began on the track stays the track's, so the thread does not scroll away under it.
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (event: GestureResponderEvent) => {
      start.current = event.nativeEvent.locationX;
      put(start.current);
    },
    onPanResponderMove: (_event, gesture) => put(start.current + gesture.dx),
  })).current;
  const share = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  return <View {...pan.panHandlers} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    style={[{ height: touchTarget, justifyContent: "center", opacity: disabled ? 0.5 : 1 }, NO_SELECT]}>
    {/* The touch is read against the track itself, so nothing inside takes it. */}
    <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: theme.border }}>
      <View style={{ height: 4, borderRadius: 2, width: `${share * 100}%`, backgroundColor: theme.accent }} />
      <View style={{ position: "absolute", left: `${share * 100}%`, top: -8, marginLeft: -10, width: 20, height: 20, borderRadius: 10, backgroundColor: theme.accent }} />
    </View>
  </View>;
}
