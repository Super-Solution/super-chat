import { watchKeyboardViewport, type KeyboardViewport } from "@supersolutions/super-chat-ui-core";
import { useEffect, useState } from "react";

/**
 * What is visible right now and whether an on-screen keyboard is open, for a full-screen chat shell that has to stay
 * above the keys on iOS. `null` until the first reading, and where the browser cannot say. `ChatPanelSheet` uses it.
 */
export function useKeyboardViewport(enabled = true): KeyboardViewport | null {
  const [viewport, setViewport] = useState<KeyboardViewport | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const stop = watchKeyboardViewport(setViewport);
    return () => {
      stop();
      setViewport(null);
    };
  }, [enabled]);
  return viewport;
}
