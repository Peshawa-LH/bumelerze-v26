import { readdirSync } from "fs";
import { join } from "path";

import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0093 (first-visitor walk 2026-12-21, F-1 option
 * A). What the function DOES is tested on a real database in
 * `supabase/migrations/behaviour/0093-felt-default-location.behaviour.mjs`
 * (`npm run test:sql`). These checks keep the file pasteable and keep a later
 * migration from quietly dropping the third quality.
 */
const FILE = "0093_felt_default_location.sql";
const raw = readMigration(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const code = readCode(FILE);
const line = flat(code);

function laterMigrations(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && f > FILE)
    .sort();
}

describe("migration 0093: felt reports without a location", () => {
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

  it("accepts the default quality next to gps and manual", () => {
    expect(line).toContain(
      "add constraint felt_reports_location_quality_check check (location_quality in ('gps', 'manual', 'default'));",
    );
  });

  it("lets only the report's own session name the town, once and within a day", () => {
    const fn = flat(functionSource(code, "set_felt_report_place"));
    expect(fn).toContain("security definer");
    expect(fn).toContain("not public.owns_felt_report(p_report_id, null)");
    expect(fn).toContain("if v_row.location_quality <> 'default' then");
    expect(fn).toContain(
      "if v_row.withdrawn_at is not null or v_row.excluded_at is not null then",
    );
    expect(fn).toContain("if v_row.submitted_at < now() - interval '1 day' then");
    expect(fn).toContain("set lat = p_lat, lon = p_lon, location_quality = 'manual'");
    expect(fn).toContain(
      "insert into public.felt_cells_refresh (event_id, requested_at)",
    );
    expect(line).toContain(
      "revoke all on function public.set_felt_report_place(uuid, double precision, double precision) from public, anon;",
    );
    expect(line).toContain(
      "grant execute on function public.set_felt_report_place(uuid, double precision, double precision) to authenticated;",
    );
  });

  it("is not undone by a later migration", () => {
    for (const later of laterMigrations()) {
      const text = flat(readCode(later));
      if (text.includes("felt_reports_location_quality_check")) {
        expect(text).toContain("'default'");
      }
    }
  });
});
