import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0099. What it DOES is tested on a real database
 * in `behaviour/0099-felt-map-many-reports.behaviour.mjs` (`npm run test:sql`).
 */
const FILE = "0099_felt_map_many_reports.sql";
const raw = readMigration(FILE);
const code = readCode(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

describe("migration 0099: the felt map with many reports", () => {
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

  it("matches reports with the body of 0086 and one condition more", () => {
    const name = "assign_unassigned_felt_reports";
    const before = flat(functionSource(readCode("0086_felt_report_review.sql"), name));
    const added = "and e.origin_time >= fr.created_at - interval '30 minutes' ";
    const after = flat(functionSource(code, name));
    expect(after).toContain(added);
    expect(after.replace(added, "")).toBe(before);
  });

  it("keeps nothing about a person in the new tables", () => {
    const tables = code.slice(0, code.indexOf("create or replace function public.felt_map_due"));
    expect(tables).not.toMatch(/device_id|user_id|\blat\b|\blon\b/);
  });
});
