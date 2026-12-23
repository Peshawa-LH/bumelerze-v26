import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0100. What it DOES is tested on a real database
 * in `behaviour/0100-event-hub-ready.behaviour.mjs` (`npm run test:sql`).
 */
const FILE = "0100_event_hub_ready.sql";
const raw = readMigration(FILE);
const code = readCode(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

describe("migration 0100: the prepared earthquake page", () => {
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

  it.each(["event_hub_summary", "event_felt_towns", "event_felt_timeline"])(
    "works %s out with the body of 0094, unchanged",
    (name) => {
      const before = functionSource(readCode("0094_small_server_findings.sql"), name);
      expect(flat(functionSource(code, `${name}_build`))).toBe(
        flat(before).replace(`public.${name}(`, `public.${name}_build(`),
      );
    },
  );
});
