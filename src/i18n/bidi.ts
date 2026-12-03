import type { TextDirection } from "./index";

// Letters only: digits (also Eastern Arabic-Indic ones), punctuation and
// marks never decide.
const LETTER = /\p{L}/u;
// The right-to-left blocks: Hebrew, Arabic (with the Sorani and Persian
// letters), Syriac, Thaana, NKo and the Arabic presentation forms. Any
// other letter (Latin with Kurmanji's ê î û ç ş, Greek, Cyrillic) is left
// to right.
const RTL_BLOCK = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefe]/u;
// Text inside directional isolates (U+2066-2068 ... U+2069) and @usernames
// (shown inside an isolate as links) do not decide a paragraph's
// direction, as in the Unicode bidi algorithm's rule P2.
const ISOLATED = /[\u2066-\u2068][^\u2069]*\u2069?|@[\p{L}\p{N}_.]+/gu;

/**
 * The direction a paragraph takes from its first strong letter, the way a
 * browser resolves `dir="auto"` / `unicode-bidi: plaintext`. Null when the
 * text has no letter at all (digits, emoji, punctuation): the caller keeps
 * the app language's direction then.
 */
export function firstStrongDirection(text: string): TextDirection | null {
  for (const character of text.replace(ISOLATED, "")) {
    if (LETTER.test(character)) {
      return RTL_BLOCK.test(character) ? "rtl" : "ltr";
    }
  }
  return null;
}

/** U+200F RIGHT-TO-LEFT MARK: an invisible right-to-left letter. */
export const RIGHT_TO_LEFT_MARK = "‏";

/**
 * Puts a right-to-left mark in front of a sentence that contains right-to-left
 * words but opens with a Latin one ("PGA ی دیزاین", "Sa لە T = ١.٠ چرکە",
 * "USGS ئەم ڕووداوە …"), so the paragraph is laid out right to left.
 *
 * Android ignores `writingDirection`: a paragraph takes its direction from its
 * first letter (React Native's text layout uses `FIRSTSTRONG_LTR`), and such a
 * Sorani or Arabic line came out left to right with its words in the wrong
 * order (A2-1, Android parity sweep 2026-12-03). Text that already opens right
 * to left, and text with no right-to-left letter at all (a code, an address,
 * an English sentence), is returned unchanged.
 */
export function leadWithRtlMark(text: string): string {
  if (text.startsWith(RIGHT_TO_LEFT_MARK) || firstStrongDirection(text) !== "ltr") {
    return text;
  }
  return hasRightToLeftLetter(text) ? RIGHT_TO_LEFT_MARK + text : text;
}

/** True when the text has at least one right-to-left letter (Sorani, Arabic). */
export function hasRightToLeftLetter(text: string): boolean {
  for (const character of text) {
    if (LETTER.test(character) && RTL_BLOCK.test(character)) {
      return true;
    }
  }
  return false;
}
