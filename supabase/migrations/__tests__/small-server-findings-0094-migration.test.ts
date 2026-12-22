import { readdirSync } from "fs";
import { join } from "path";

import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0094 (status check 2026-12-15: S-06, S-10,
 * S-11). What it DOES is tested on a real database in
 * `behaviour/0094-small-server-findings.behaviour.mjs` (`npm run test:sql`).
 * These checks keep the file pasteable, keep the replaced functions equal to
 * their 0086 bodies apart from the new parts, and keep a later migration from
 * quietly dropping a rule.
 */
const FILE = "0094_small_server_findings.sql";
const raw = readMigration(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const code = readCode(FILE);
const line = flat(code);
const before = readCode("0086_felt_report_review.sql");

function laterMigrations(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && f > FILE)
    .sort();
}

describe("migration 0094: small server findings", () => {
  it("can be pasted as one line", () => {
    expect(/^[\x00-\x7F]*$/.test(raw)).toBe(true);
    expect(raw).not.toContain("?");
    for (const text of raw.split("\n")) {
      const part = text.trimStart();
      if (!part.startsWith("--")) {
        expect(part).not.toContain("--");
      }
    }
    expect(line).not.toMatch(/\b(begin|commit|rollback)\s*;/i);
  });

  it.each(["event_hub_summary", "event_felt_towns", "event_felt_timeline"])(
    "%s is its 0086 body plus the removed-earthquake condition",
    (name) => {
      const now = flat(functionSource(code, name));
      const condition = " and not (p_event_id = any (public.removed_event_ids()))";
      expect(now).toContain(condition);
      expect(now.split(condition).join("")).toBe(flat(functionSource(before, name)));
    },
  );

  it("reads the list once per query, in every read rule, and leaves duplicates readable", () => {
    const rule = "not (event_id = any ((select public.removed_event_ids())::uuid[]))";
    expect(line.split(rule)).toHaveLength(5);
    expect(flat(functionSource(code, "removed_event_ids"))).toContain(
      "where h.reason <> 'duplicate'",
    );
  });

  it("is not undone by a later migration", () => {
    for (const later of laterMigrations()) {
      const text = readCode(later);
      for (const table of ["events", "event_source_records", "shakemap_products", "felt_cells"]) {
        if (text.includes(`create policy ${table}_public_select`)) {
          expect(flat(text)).toContain("removed_event_ids()");
        }
      }
      for (const name of ["event_hub_summary", "event_felt_towns", "event_felt_timeline"]) {
        if (new RegExp(`create or replace function public\\.${name}\\s*\\(`).test(text)) {
          expect(functionSource(text, name)).toContain("removed_event_ids()");
        }
      }
      if (/create or replace function public\.felt_review_set\s*\(/.test(text)) {
        expect(functionSource(text, "felt_review_set")).toContain("same_person");
      }
    }
  });
});
