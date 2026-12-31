import { Platform, useColorScheme, useWindowDimensions, type ViewStyle } from "react-native";
import { resolveSuperChatMobileAgentRNLayout } from "@supersolutions/super-chat-ui/mobile-agent/react-native";

export type ChatTheme = Readonly<{
  surface: string;
  text: string;
  muted: string;
  border: string;
  userMessage: string;
  accent: string;
  onAccent: string;
  danger: string;
}>;

export const LIGHT_THEME: ChatTheme = {
  surface: "#ffffff", text: "#182032", muted: "#515e70", border: "#d2d8e2",
  userMessage: "#eff1fb", accent: "#4042a2", onAccent: "#ffffff", danger: "#a22532",
};

export const DARK_THEME: ChatTheme = {
  surface: "#171923", text: "#edf0fb", muted: "#b1b9cc", border: "#444b61",
  userMessage: "#242842", accent: "#a9aaff", onAccent: "#171932", danger: "#ffa5ac",
};

export function useChatTheme(theme?: ChatTheme) {
  const scheme = useColorScheme();
  return theme ?? (scheme === "dark" ? DARK_THEME : LIGHT_THEME);
}

export function useChatLayout() {
  const { width, height, fontScale } = useWindowDimensions();
  return resolveSuperChatMobileAgentRNLayout({
    width, height, fontScale, platform: Platform.OS === "ios" ? "ios" : "android",
  });
}

/** For a part that is dragged: on react-native-web a text selection would take the touch away mid-drag. */
export const NO_SELECT = { userSelect: "none" } as unknown as ViewStyle;
