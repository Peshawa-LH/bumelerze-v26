/**
 * A write the server refused because this session has not given the 6-digit
 * code (migration 0091). An account with two-step sign-in on can read
 * everything with the password alone, but it cannot comment, post, change
 * its profile or picture, or delete itself until the code was entered on
 * this device; the server's message then carries `two_step_needed`.
 *
 * Each transport that maps a server error calls `noteTwoStepNeeded`; the
 * code gate (`use-two-step-gate.ts`) listens and opens "Enter your code".
 * No module state beyond the listeners, no imports: every error mapper may
 * use it without an import cycle.
 */
const TOKEN = "two_step_needed";

type Listener = () => void;
const listeners = new Set<Listener>();

/** True for an error whose message carries the server's token. */
export function isTwoStepNeededError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && message.includes(TOKEN);
}

/** Tells the listeners that a code is needed now. */
export function signalTwoStepNeeded(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

/** Signals when `error` is the server's "code needed" refusal; says whether it was. */
export function noteTwoStepNeeded(error: unknown): boolean {
  if (!isTwoStepNeededError(error)) {
    return false;
  }
  signalTwoStepNeeded();
  return true;
}

/** Calls `listener` on every signal until the returned function is called. */
export function onTwoStepNeeded(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
