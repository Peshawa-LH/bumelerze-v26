import { readdirSync } from "fs";
import { join } from "path";

import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0092 (status check 2026-12-15: the part of S-01
 * that 0089 left, S-07, S-08). What the functions DO is tested on a real
 * database in `supabase/migrations/behaviour/0092-registry-and-limits.behaviour.mjs`
 * (`npm run test:sql`). These checks keep the file pasteable and keep a later
 * migration from quietly undoing the three rules.
 */
const FILE = "0092_registry_and_limits.sql";
const raw = readMigration(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const code = readCode(FILE);
const line = flat(code);

function laterMigrations(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && f > FILE)
    .sort();
}

describe("migration 0092: registry and limits", () => {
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

  it("lets a rejected record answer only server calls, and re-opens it for an app", () => {
    const fn = flat(functionSource(code, "upsert_event_from_client"));
    expect(fn).toContain(
      "if v_event_id is not null and not (v_client and v_record_status = 'deleted') then",
    );
    expect(fn).toContain("and (not v_client or e.review_status <> 'deleted')");
    const reopen = fn.indexOf("if v_client and v_record_id is not null then");
    const create = fn.indexOf("v_bml_id := public.allocate_bumelerze_id(");
    expect(reopen).toBeGreaterThan(fn.indexOf("origin_time out of sane range"));
    expect(create).toBeGreaterThan(reopen);
    const part = fn.slice(reopen, create);
    expect(part).toContain("perform public.take_event_registration();");
    expect(part).toContain(
      "review_status = 'automatic', verified_at = null, fetched_at = now(), created_at = now()",
    );
    expect(part).toContain("status = 'unconfirmed', review_status = 'automatic'");
    // still answers an app's match before storing anything (0089)
    expect(fn).toContain("return coalesce(v_kept_event_id, v_match_event_id);");
  });

  it("gives one session 30 registrations an hour and keeps the app-wide 300", () => {
    const budget = flat(functionSource(code, "take_event_registration"));
    expect(budget).toContain("'event_registration:u:' || md5(v_uid::text), 20, 30)");
    expect(budget).toContain("'event_registration:all', 30, 300)");
    expect(flat(functionSource(code, "event_registration_rate_limit"))).toContain(
      "perform public.take_event_registration(); return new;",
    );
    expect(line).toContain(
      "revoke all on function public.take_event_registration() from public, anon, authenticated;",
    );
  });

  it("switches busy time on for people on published earthquakes only", () => {
    const surge = flat(functionSource(code, "surge_state"));
    const people = "count(distinct coalesce(fr.user_id::text, fr.device_id))";
    expect(surge).toContain(`having ${people} >= 50`);
    expect(surge).toContain(
      "and e.status = 'published' and e.review_status <> 'deleted' and fr.withdrawn_at is null",
    );
    expect(surge).not.toContain("having count(*)");
  });

  it("is not undone by a later migration", () => {
    for (const file of laterMigrations()) {
      const later = flat(readCode(file));
      if (later.includes("create or replace function public.upsert_event_from_client(")) {
        expect(later).toContain("not (v_client and v_record_status = 'deleted')");
      }
      if (later.includes("create or replace function public.take_event_registration()")) {
        expect(later).toContain("md5(v_uid::text), 20, 30)");
      }
      if (later.includes("create or replace function public.surge_state()")) {
        expect(later).toContain(
          "count(distinct coalesce(fr.user_id::text, fr.device_id)) >= 50",
        );
      }
    }
  });
});
