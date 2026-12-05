import { SHORT_JOIN_URL } from "@/config/urls";

/** Values here mirror `supabase/migrations/0037_home_tags.sql` exactly. */

export const HOME_PHOTOS_BUCKET = "home-photos";
/** Bucket limit: 3 MB. */
export const HOME_PHOTO_MAX_BYTES = 3_145_728;
/** Photos per home, suggested slots and extras together (a protective cap;
 * `home_photo_count` in migration 0042 enforces it on the server). */
export const HOME_PHOTO_MAX_COUNT = 30;
/** A short caption on an extra photo (`home_photos.caption`, migration 0042). */
export const PHOTO_CAPTION_MAX = 80;
/** `home_tags.label` check: at most 60 characters. */
export const LABEL_MAX = 60;
/** `home_tags.unit_label` check: at most 40 characters. */
export const UNIT_LABEL_MAX = 40;
/** The join link carries the code and the key and nothing else (never the
 * location): the app's own `/home/join` route on the app host. */
export const JOIN_LINK_BASE = SHORT_JOIN_URL;
/** `create_home_tag` refuses a sixth active home per account. */
export const MAX_HOMES_PER_ACCOUNT = 5;
/** `request_join_home` allows this many tries per hour. */
export const JOIN_ATTEMPTS_PER_HOUR = 5;

/** Code `BMH-` + 6 Crockford base32 characters (no I, L, O, U). */
export const CODE_PATTERN = /^BMH-[0-9A-HJKMNP-TV-Z]{6}$/;
/** Join key: 8 Crockford base32 characters. */
export const KEY_PATTERN = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** Crockford reads O as 0 and I/L as 1; people type those by mistake. */
export function cleanCrockford(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

/** What a person typed into the code field, as the code the server expects. */
export function normalizeCode(value: string): string {
  const all = cleanCrockford(value);
  const body = all.length > 6 && all.startsWith("BMH") ? all.slice(3) : all;
  return `BMH-${body}`;
}

export function normalizeKey(value: string): string {
  return cleanCrockford(value);
}

export function isValidCode(value: string): boolean {
  return CODE_PATTERN.test(normalizeCode(value));
}

export function isValidKey(value: string): boolean {
  return KEY_PATTERN.test(normalizeKey(value));
}

/** The link the family QR code carries: the home code and the join key, which
 * is what a person would otherwise type. Never the location. The key goes
 * after `#` (security audit APP-05): browsers never send that part to a
 * server, so the key stays out of the host's request logs and of the
 * address another site sees as the referrer. */
export function buildJoinLink(code: string, key: string): string {
  return `${JOIN_LINK_BASE}?code=${encodeURIComponent(code)}#key=${encodeURIComponent(key)}`;
}

/** A join address: a path ending in `/join`, then an optional query and `#…`. */
const JOIN_ADDRESS = /^([^?#]*\/join\/?)(?:\?([^#]*))?(?:#(.*))?$/;

function decodePart(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/** `a=1&b=2` as name/value pairs. By hand: React Native's URL classes are
 * incomplete. */
function readPairs(part: string | undefined): [string, string][] {
  return (part ?? "")
    .split("&")
    .filter((pair) => pair !== "")
    .map((pair) => {
      const at = pair.indexOf("=");
      return at < 0
        ? [decodePart(pair), ""]
        : [decodePart(pair.slice(0, at)), decodePart(pair.slice(at + 1))];
    });
}

function valueOf(pairs: [string, string][], name: string): string {
  return pairs.find(([key]) => key === name)?.[1] ?? "";
}

/** An invite link taken apart (texts as written, not normalized). */
export interface JoinLinkParts {
  code: string;
  /** From after `#` (links since 2026-12), else from the query (older links
   * and printed QR codes); "" when there is none. */
  key: string;
  /** The same address without the key: the query keeps everything else, the
   * `#…` part is dropped. */
  withoutKey: string;
}

/** Null when `text` is not a join address (any host, the app scheme, or a
 * path alone). */
export function joinLinkParts(text: string): JoinLinkParts | null {
  const match = JOIN_ADDRESS.exec(text.trim());
  if (!match) {
    return null;
  }
  const [, path = "", query, fragment] = match;
  const queryPairs = readPairs(query);
  const kept = (query ?? "")
    .split("&")
    .filter((pair) => pair !== "" && decodePart(pair.split("=")[0] ?? "") !== "key");
  return {
    code: valueOf(queryPairs, "code"),
    key: valueOf(readPairs(fragment), "key") || valueOf(queryPairs, "key"),
    withoutKey: kept.length > 0 ? `${path}?${kept.join("&")}` : path,
  };
}

/** Reads a scanned QR text (or a pasted link) back into a code and key.
 * Accepts the app's route (`…/home/join?`), the website's short link
 * (`…/join?`, on QR codes printed before the app host) and the app-scheme
 * link, with the key after `#` or, on older links, in the query; null for
 * anything else or when the code or key has the wrong shape. */
export function parseJoinLink(text: string): { code: string; key: string } | null {
  const parts = joinLinkParts(text);
  if (!parts) {
    return null;
  }
  const code = normalizeCode(parts.code);
  const key = normalizeKey(parts.key);
  return CODE_PATTERN.test(code) && KEY_PATTERN.test(key) ? { code, key } : null;
}
