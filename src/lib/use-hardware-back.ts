import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { BackHandler } from "react-native";

/**
 * Android: while this screen is shown, the phone's Back button (and the back
 * swipe) asks `handler` first. `handler` returns true when it closed
 * something on the screen (a preview, a panel), so Back did its job; false
 * lets Back do what it always does (leave the screen or the tab).
 *
 * Listens only while the screen is focused: a screen pushed on top, or
 * another tab, gets Back as usual. iOS and the web have no Back button; the
 * hook does nothing there.
 */
export function useHardwareBack(handler: () => boolean): void {
  // The latest handler, without listening again on every render.
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  }, [handler]);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () =>
        latest.current(),
      );
      return () => subscription.remove();
    }, []),
  );
}
