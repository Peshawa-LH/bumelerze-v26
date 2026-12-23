import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0098. What it DOES is tested on a real database
 * in `behaviour/0098-home-extras-ready.behaviour.mjs` (`npm run test:sql`).
 */
const FILE = "0098_home_extras_ready.sql";
const raw = readMigration(FILE);
const code = readCode(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

describe("migration 0098: the prepared Home answer", () => {
  it("can be pasted as one line", () => {
    expect(/^[\x00-\x7F]*$/.test(raw)).toBe(true);
    expect(raw).not.toContain("?");
    for (const text of raw.split("\n")) {
      const part = text.trimStart();
      if (!part.startsWith("--")) {
        expect(part).not.toContain("--");
      }
    }
    expect(flat(code)).not.toMatch(/\b(begin|commit|rollback)\s*;/i);
  });

  it("works the answer out with the body of 0085, unchanged", () => {
    const before = functionSource(readCode("0085_hidden_earthquakes.sql"), "home_extras");
    expect(flat(functionSource(code, "home_extras_build"))).toBe(
      flat(before).replace("public.home_extras()", "public.home_extras_build()"),
    );
  });

  it("takes the row before it reads the tables, so no change is lost", () => {
    const refresh = functionSource(code, "home_extras_refresh");
    expect(refresh).toContain("volatile");
    expect(refresh.indexOf("for update")).toBeGreaterThan(0);
    expect(refresh.indexOf("for update")).toBeLessThan(
      refresh.indexOf("home_extras_build()"),
    );
  });
});
