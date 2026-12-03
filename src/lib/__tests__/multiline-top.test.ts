/**
 * Android centres the text of a multi-line text box vertically unless told
 * otherwise, so a note box showed its first line in the middle of an empty
 * box (Android readiness review, 2026-10-22: the admin person notes and the
 * limit-account note). Every file with a multi-line text box sets
 * `textAlignVertical: "top"` (iOS and the web ignore it).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..", "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "__tests__" || name === "node_modules") return [];
    if (statSync(full).isDirectory()) return sources(full);
    return /\.tsx$/.test(name) ? [full] : [];
  });
}

const WITH_MULTILINE_BOX = [
  ...sources(join(ROOT, "src")),
  ...sources(join(ROOT, "app")),
].filter((file) => {
  const source = readFileSync(file, "utf8");
  return source.includes("<TextInput") && /^\s*multiline(\s|=\{true\}|$)/m.test(source);
});

describe("multi-line text boxes start at the top on Android", () => {
  it("finds the multi-line boxes", () => {
    expect(WITH_MULTILINE_BOX.length).toBeGreaterThan(5);
  });

  it.each(WITH_MULTILINE_BOX.map((file) => relative(ROOT, file)))("%s", (file) => {
    expect(readFileSync(join(ROOT, file), "utf8")).toMatch(
      /textAlignVertical(:\s*|=)"top"/,
    );
  });
});
