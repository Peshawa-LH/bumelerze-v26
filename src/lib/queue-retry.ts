import { onlineManager } from "@tanstack/react-query";
import { AppState } from "react-native";

export const QUEUE_RETRY_EVERY_MS = 30_000;

/**
 * Calls `retry` every 30 seconds while the app is open, in front and online.
 * A send that failed gets a time for its next try; without this, nothing
 * looked at that time until the person left the app and came back (review
 * finding FR-6). Every queue skips a call when nothing is due.
 */
export function keepRetrying(retry: () => void): () => void {
  const timer = setInterval(() => {
    if (AppState.currentState === "active" && onlineManager.isOnline()) {
      retry();
    }
  }, QUEUE_RETRY_EVERY_MS);
  return () => clearInterval(timer);
}
