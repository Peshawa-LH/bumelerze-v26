import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";

/**
 * Whether the screen this component is on is the one being looked at. Tabs
 * stay mounted when another tab is opened, so anything that keeps
 * downloading has to ask. Starts `true`: what is being drawn for the first
 * time is on screen.
 */
export function useScreenFocused(): boolean {
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused;
}
