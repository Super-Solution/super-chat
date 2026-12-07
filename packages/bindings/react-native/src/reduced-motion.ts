import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

export function useReducedMotion(): boolean {
  // Reveal without a transition while the platform preference is unknown.
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let active = true;
    let readInitialValue = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", value => {
      readInitialValue = false;
      if (active) setReduced(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (active && readInitialValue) setReduced(value);
    }).catch(() => {});
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}
