import { readdirSync } from "fs";
import { join } from "path";

import { readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0089 (status check 2026-12-15, S-01 and S-02):
 * a record sent from an app never adds to, or changes, an earthquake that
 * already exists. What the functions DO is tested on a real database in
 * `supabase/migrations/behaviour/0089-app-match-stores-nothing.behaviour.mjs`
 * (`npm run test:sql`): both attacks succeed on the 0077 and 0085 functions
 * and do nothing after 0089. These checks keep the file pasteable and keep a
 * later migration from quietly taking the rule away.
 */
const FILE = "0089_app_match_stores_nothing.sql";
const raw = readMigration(FILE);
const sql = readCode(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const line = flat(sql);

function laterMigrations(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && f > FILE)
    .sort();
}

describe("migration 0089: an app's match stores nothing", () => {
  it("can be pasted as one line", () => {
    expect(/^[\x00-\x7F]*$/.test(raw)).toBe(true);
    expect(raw).not.toContain("?");
    for (const text of raw.split("\n")) {
      const code = text.trimStart();
      if (!code.startsWith("--")) {
        expect(code).not.toContain("--");
      }
    }
    expect(line).not.toMatch(/\b(begin|commit|rollback)\s*;/i);
  });

  it("answers an app's match before any record is stored", () => {
    const answer = line.indexOf("return coalesce(v_kept_event_id, v_match_event_id);");
    const store = line.indexOf("v_match_event_id, p_provider, p_provider_event_id");
    expect(answer).toBeGreaterThan(0);
    expect(store).toBeGreaterThan(answer);
    expect(line).toContain("if v_match_event_id is not null then if v_client then");
  });

  it("lists verified, non-rejected provider ids only", () => {
    expect(line).toContain(
      "and s.verified_at is not null and s.review_status <> 'deleted'",
    );
    expect(line).toContain(
      "revoke all on function public.event_provider_ids(uuid) from public, anon, authenticated;",
    );
  });

  it("keeps the grants of 0077 and ends with its own check", () => {
    expect(line).toContain(
      "double precision, numeric, numeric, text, text) from public, anon;",
    );
    expect(line).toContain(
      "numeric, numeric, text, text) to authenticated, service_role;",
    );
    expect(line).toContain("raise exception '0089: not in place: %'");
  });

  it("keeps its rules in every later definition of both functions", () => {
    // 0092 redefines upsert_event_from_client (a rejected record is
    // re-opened for an app); it must keep 0089's answer before any record
    // is stored, and the match that prefers an earthquake that is not hidden.
    for (const file of laterMigrations()) {
      const later = flat(readCode(file));
      if (/function public\.upsert_event_from_client\s*\(/.test(later)) {
        expect(later).toContain("return coalesce(v_kept_event_id, v_match_event_id);");
        expect(later).toContain(
          "order by (v_client and exists (select 1 from public.hidden_events h where h.event_id = e.event_id)) asc",
        );
        expect(
          later.indexOf("return coalesce(v_kept_event_id, v_match_event_id);"),
        ).toBeLessThan(
          later.indexOf("v_match_event_id, p_provider, p_provider_event_id"),
        );
      }
      if (/function public\.event_provider_ids\s*\(/.test(later)) {
        expect(later).toContain(
          "and s.verified_at is not null and s.review_status <> 'deleted'",
        );
      }
    }
  });
});
