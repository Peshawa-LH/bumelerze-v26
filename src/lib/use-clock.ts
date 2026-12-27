import { useCallback, useSyncExternalStore } from "react";

/**
 * The time in Unix ms, rounded down to `stepMs`, re-rendering at every step
 * while `running`. For ages on screen ("12 s ago") that must keep counting
 * when no new data arrive.
 */
export function useClock(stepMs: number, running: boolean): number {
  const subscribe = useCallback(
    (onTick: () => void) => {
      if (!running) return () => undefined;
      const id = setInterval(onTick, stepMs);
      return () => clearInterval(id);
    },
    [stepMs, running],
  );
  const read = () => Math.floor(Date.now() / stepMs) * stepMs;
  return useSyncExternalStore(subscribe, read, read);
}
