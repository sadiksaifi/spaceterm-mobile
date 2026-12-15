import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** Whether the person has asked the system to reduce motion, as of now. */
export function useReduceMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let asked = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (asked) setReduced(on);
    });
    const changes = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      asked = false;
      changes.remove();
    };
  }, []);
  return reduced;
}
