/** Longer than the gap inside a double tap, shorter than reading a window. */
export const TAP_GUARD_MS = 400;

export type TakeTap = (now?: number) => boolean;

/** Answers true for a tap that counts, false for one that follows the last
 * counted tap too closely. */
export function createTapGuard(): TakeTap {
  let last: number | null = null;
  return (now = Date.now()) => {
    const since = last === null ? null : now - last;
    if (since !== null && since >= 0 && since < TAP_GUARD_MS) {
      return false;
    }
    last = now;
    return true;
  };
}

/**
 * One guard for the whole felt report: every window opens at a tap on the one
 * before it, so the second tap of a double tap (shaking hands) would land on
 * whatever is under the finger in the next window (review finding FR-4).
 */
export const takeFlowTap: TakeTap = createTapGuard();
