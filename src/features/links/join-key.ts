import { Platform } from "react-native";

import {
  joinLinkParts,
  normalizeCode,
  normalizeKey,
} from "@/features/building/constants";

/**
 * The key of a family invite link, kept out of every address and every
 * stored link (security audit APP-05).
 *
 * Invite links carry the key after `#` (`/home/join?code=BMH-…#key=…`,
 * `buildJoinLink`); QR codes printed before December 2026 carry it in the
 * query (`…&key=…`), which keeps working. Either way the key is taken out of
 * the address as soon as the link arrives, before Expo Router reads it:
 * - Web: from the page's own address when the app loads, and the address
 *   bar is rewritten without it at once (`takeJoinKeyFromWebAddress`).
 * - iOS/Android: from the address the phone hands over
 *   (app/+native-intent.tsx, `takeJoinKeyFrom`).
 * So the route, the browser's history entry and the link kept for after
 * the welcome steps (`pending-link.ts`, stored on the device) hold the code
 * only.
 *
 * The key itself is held here until the join form reads it
 * (`heldJoinKey`): in memory, and on the web also in `sessionStorage` (this
 * tab only, gone when the tab closes), because choosing Sorani during the
 * welcome steps reloads the page. Cleared after a sent request and at
 * sign-out.
 */

const SESSION_NAME = "bumelerze.join-key";

interface HeldKey {
  code: string;
  key: string;
}

let held: HeldKey | null = null;

function webSession(): Storage | null {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return null;
  }
  try {
    return window.sessionStorage ?? null;
  } catch {
    // Storage blocked by the browser: memory only.
    return null;
  }
}

/** Holds the key of the invite for `code`, replacing any earlier one. */
export function holdJoinKey(code: string, key: string): void {
  const entry: HeldKey = { code: normalizeCode(code), key: normalizeKey(key) };
  if (entry.key === "") {
    return;
  }
  held = entry;
  try {
    webSession()?.setItem(SESSION_NAME, JSON.stringify(entry));
  } catch {
    // Memory still has it.
  }
}

/** The held key, if it belongs to this home code. */
export function heldJoinKey(code: string): string | null {
  let entry = held;
  if (entry === null) {
    try {
      const raw = webSession()?.getItem(SESSION_NAME);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        typeof (parsed as HeldKey).code === "string" &&
        typeof (parsed as HeldKey).key === "string"
      ) {
        entry = parsed as HeldKey;
      }
    } catch {
      entry = null;
    }
  }
  return entry !== null && entry.code === normalizeCode(code) ? entry.key : null;
}

/** Drops the held key (a request was sent, or the person signed out). */
export function forgetJoinKey(): void {
  held = null;
  try {
    webSession()?.removeItem(SESSION_NAME);
  } catch {
    // Nothing more to clear.
  }
}

/**
 * For an invite link with a key: holds the key and returns the same address
 * without it. Any other address comes back unchanged.
 */
export function takeJoinKeyFrom(address: string): string {
  const parts = joinLinkParts(address);
  if (parts === null || parts.key === "") {
    return address;
  }
  holdJoinKey(parts.code, parts.key);
  return parts.withoutKey;
}

/**
 * Web: takes the key out of the address the page was loaded with and
 * rewrites the address bar (and this history entry) without it. Runs once,
 * when the root layout loads, before Expo Router reads the address.
 */
export function takeJoinKeyFromWebAddress(): void {
  if (
    Platform.OS !== "web" ||
    typeof window === "undefined" ||
    !window.location ||
    !window.history
  ) {
    return;
  }
  const { pathname, search, hash } = window.location;
  const address = `${pathname}${search}${hash}`;
  const cleaned = takeJoinKeyFrom(address);
  if (cleaned === address) {
    return;
  }
  try {
    window.history.replaceState(window.history.state, "", cleaned);
  } catch {
    // The address bar keeps the key; the key is still held for the form.
  }
}
