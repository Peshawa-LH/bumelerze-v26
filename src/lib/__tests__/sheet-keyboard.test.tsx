/**
 * A2-4 (Android parity sweep 2026-12-03): the share sheet stayed where it was
 * when the keyboard opened on Android, and the keyboard covered the end of
 * the caption and all four buttons. Android draws the app edge to edge, so
 * the keyboard no longer shrinks the window; a bottom sheet has to pad
 * itself up, as it already did on iOS. The admin sheets are built the same
 * way (a `Modal` with the keyboard wrapper at its root).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Platform } from "react-native";

import { sheetKeyboardBehavior } from "../sheet-keyboard";

const ROOT = join(__dirname, "..", "..", "..");
const SHEETS = [
  "src/features/share/ShareSheet.tsx",
  "src/features/admin/people/components/Sheet.tsx",
  "src/features/restrictions/components/LimitAccountSheet.tsx",
  "src/features/restrictions/components/ReviewSheet.tsx",
];

describe("sheetKeyboardBehavior", () => {
  const original = Platform.OS;
  afterEach(() => {
    Platform.OS = original;
  });

  it.each(["android", "ios"] as const)(
    "%s: a bottom sheet pads itself above the keyboard",
    (os) => {
      Platform.OS = os;
      expect(sheetKeyboardBehavior()).toBe("padding");
    },
  );

  it("the web leaves it to the browser", () => {
    Platform.OS = "web";
    expect(sheetKeyboardBehavior()).toBeUndefined();
  });

  it.each(SHEETS)(
    "[regression] %s lifts on Android too (no iOS-only keyboard behaviour)",
    (file) => {
      const source = readFileSync(join(ROOT, file), "utf8");
      expect(source).not.toMatch(/Platform\.OS === "ios" \? "padding" : undefined/);
      expect(source).toMatch(/behavior=\{sheetKeyboardBehavior\(\)\}/);
    },
  );
});
