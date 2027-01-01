import { useEffect, useState, type ReactElement } from "react";
import { Animated, Text, View, useAnimatedValue } from "react-native";
import type { MediaCard } from "@supersolutions/super-harness-core";
import { SUPERCHAT_MOBILE_AGENT_LOADING } from "@supersolutions/super-chat-ui/mobile-agent";
import type { ChatTheme } from "./theme.js";
import type { NativeCardLabels } from "./native-card-labels.js";
import { inlineImageUri, mediaAspectRatio } from "./media-source.js";
import { useReducedMotion } from "./reduced-motion.js";

type Item = MediaCard["items"][number];
export type RenderCardMedia = (item: Item) => ReactElement | null | undefined;

function InlineImage({ uri, label, reducedMotion, onError }: {
  uri: string;
  label: string;
  reducedMotion: boolean;
  onError: () => void;
}) {
  const [loadedUri, setLoadedUri] = useState<string>();
  const opacity = useAnimatedValue(0);
  const ready = loadedUri === uri;

  useEffect(() => {
    if (!ready || reducedMotion) {
      opacity.setValue(ready ? 1 : 0);
      return;
    }
    const reveal = Animated.timing(opacity, {
      toValue: 1, duration: SUPERCHAT_MOBILE_AGENT_LOADING.mediaDecodeFadeMs, useNativeDriver: true, isInteraction: false,
    });
    reveal.start();
    return () => reveal.stop();
  }, [opacity, ready, reducedMotion]);

  return <Animated.Image
    source={{ uri }}
    resizeMethod="resize"
    resizeMode="contain"
    fadeDuration={0}
    accessible={ready}
    accessibilityElementsHidden={!ready}
    importantForAccessibility={ready ? "auto" : "no"}
    accessibilityLabel={label}
    onLoad={() => setLoadedUri(uri)}
    onError={onError}
    style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", opacity: !ready ? 0 : reducedMotion ? 1 : opacity }}
  />;
}

function MediaItem({ item, theme, labels, reducedMotion, renderMedia }: {
  item: Item;
  theme: ChatTheme;
  labels: NativeCardLabels;
  reducedMotion: boolean;
  renderMedia?: RenderCardMedia;
}) {
  const [failedUri, setFailedUri] = useState<string>();
  const label = item.alt || item.caption
    || (item.mediaType?.startsWith("audio/") ? labels.audio : item.mediaType?.startsWith("video/") ? labels.video : labels.image);
  const uri = inlineImageUri(item.url);
  const failed = !!uri && failedUri === uri;
  const custom = renderMedia?.(item);
  const hasCustomMedia = custom != null;
  const fallback = <View style={{ padding: 10, gap: 3 }}>
    <Text selectable style={{ color: theme.text }}>{label}</Text>
    <Text style={{ color: theme.muted }}>{failed ? labels.failedMedia : labels.unavailableMedia}</Text>
  </View>;
  return <View style={{ gap: 5 }}>
    {hasCustomMedia ? custom : <View style={{
      width: "100%", backgroundColor: theme.userMessage, borderRadius: 8, overflow: "hidden",
      aspectRatio: uri ? mediaAspectRatio(item.width, item.height) : undefined,
      justifyContent: "center",
    }}>
      {uri && !failed ? <InlineImage uri={uri} label={label} reducedMotion={reducedMotion} onError={() => setFailedUri(uri)} /> : fallback}
    </View>}
    {item.caption && ((uri && !failed) || hasCustomMedia || item.caption !== label)
      ? <Text selectable style={{ color: theme.muted }}>{item.caption}</Text> : null}
  </View>;
}

export function Media({ spec, theme, labels, renderMedia }: { spec: MediaCard; theme: ChatTheme; labels: NativeCardLabels; renderMedia?: RenderCardMedia }) {
  const [wide, setWide] = useState(false);
  const reducedMotion = useReducedMotion();
  const grid = spec.layout === "grid" && wide;
  return <View
    onLayout={({ nativeEvent }) => setWide(nativeEvent.layout.width >= 340)}
    style={{ flexDirection: grid ? "row" : "column", flexWrap: grid ? "wrap" : "nowrap", gap: 8 }}
  >
    {spec.items.map((item, index) => <View key={index} style={grid ? { width: "48%" } : undefined}>
      <MediaItem item={item} theme={theme} labels={labels} reducedMotion={reducedMotion} renderMedia={renderMedia} />
    </View>)}
  </View>;
}
