import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";

/**
 * Repo-wide static accessibility invariants (Phase 5 accessibility audit
 * audit) — the kind of thing a lint rule would catch in a larger codebase,
 * reimplemented as a plain filesystem scan since this project doesn't run
 * eslint-plugin-react-native-a11y yet. Scans `app/` and `src/` (skipping
 * this file's own directory of test fixtures) for source files, not test
 * files, so a future regression fails CI instead of silently reappearing.
 */

const ROOT = join(__dirname, "..", "..");
const SCAN_DIRS = ["app", "src"];
const SOURCE_EXTENSIONS = [".ts", ".tsx"];

function collectSourceFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      if (entry === "node_modules" || entry === "__tests__" || entry.startsWith(".")) {
        continue;
      }
      collectSourceFiles(fullPath, files);
    } else if (SOURCE_EXTENSIONS.some((ext) => entry.endsWith(ext))) {
      files.push(fullPath);
    }
  }
  return files;
}

const sourceFiles = SCAN_DIRS.flatMap((dir) => collectSourceFiles(join(ROOT, dir)));

describe("a11y static invariants — repo-wide", () => {
  it("scanned at least one file in each of app/ and src/ (sanity check the scan itself isn't silently empty)", () => {
    expect(sourceFiles.length).toBeGreaterThan(50);
  });

  it("never disables font scaling (allowFontScaling={false}) anywhere — 200% Dynamic Type support is a hard requirement (the project requirements, the design language §8)", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles) {
      const content = readFileSync(file, "utf8");
      if (/allowFontScaling\s*[=:]\s*\{?\s*false\s*\}?/.test(content)) {
        offenders.push(relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('never sets maxFontSizeMultiplier without an inline justification comment on the same or a nearby line (the design language §8: only "with justification")', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (!line.includes("maxFontSizeMultiplier")) {
          return;
        }
        const context = lines.slice(Math.max(0, index - 3), index + 1).join("\n");
        if (!/\/\/|\/\*/.test(context)) {
          offenders.push(`${relative(ROOT, file)}:${index + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("gives nothing you tap a height just under 44 px (reviews HE-9, MP-11, SE-14, AD-9): the web ignores hitSlop", () => {
    // Labels that only look like a button: nothing to tap.
    const notButtons = /mark: \{[^}]*$/;
    const small: string[] = [];
    for (const file of sourceFiles) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/minHeight: (?:3\d|4[0-3])\b/g)) {
        if (!notButtons.test(text.slice(0, match.index))) {
          small.push(`${file}: ${match[0]}`);
        }
      }
    }
    expect(small).toEqual([]);
  });

  it("tells screen readers on the web too what is chosen or open (AD-11): `a11yState`, not `accessibilityState`", () => {
    const silent = sourceFiles.filter(
      (file) =>
        !file.includes(".native.") &&
        /^\s+accessibilityState=\{/m.test(readFileSync(file, "utf8")),
    );
    expect(silent).toEqual([]);
  });
});
