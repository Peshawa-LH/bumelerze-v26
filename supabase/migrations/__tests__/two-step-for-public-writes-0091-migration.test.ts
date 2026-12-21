import { readdirSync } from "fs";
import { join } from "path";

import { functionSource, readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0091 (status check 2026-12-15, S-05): an
 * account with two-step sign-in does nothing in public until the code was
 * entered. What the guard DOES is tested on a real database in
 * `supabase/migrations/behaviour/0091-two-step-for-public-writes.behaviour.mjs`
 * (`npm run test:sql`). These checks keep the file pasteable and keep a
 * later migration from quietly taking the guard away.
 */
const FILE = "0091_two_step_for_public_writes.sql";
const raw = readMigration(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const line = flat(readCode(FILE));
const GUARDED = ["event_comments", "profile_posts", "post_comments", "profiles"];

function laterMigrations(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && f > FILE)
    .sort();
}

describe("migration 0091: two-step sign-in for public writes", () => {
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

  it("asks for the code only from an account that has a verified factor", () => {
    const check = flat(functionSource(readCode(FILE), "session_two_step_ok"));
    expect(check).toContain("coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'");
    expect(check).toContain(
      "or not exists ( select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status::text = 'verified' )",
    );
  });

  it("guards the four tables an account writes in public, before anything else runs", () => {
    for (const table of GUARDED) {
      expect(line).toContain(
        `create trigger a0_two_step_guard before insert or update or delete on public.${table} for each row execute function public.two_step_guard();`,
      );
    }
    const guard = flat(functionSource(readCode(FILE), "two_step_guard"));
    // app sessions only, the caller's own rows only
    expect(guard).toContain("if v_uid is not null and public.request_is_client() then");
    expect(guard).toContain("v_own := old.user_id = v_uid or new.user_id = v_uid;");
    expect(guard).toContain("using errcode = '42501'");
  });

  it("keeps 0090's limits on the avatar policies it replaces", () => {
    expect(
      line.match(
        /and public\.session_two_step_ok\(\) and public\.upload_path_ok\('avatars', name, auth\.uid\(\)\)/g,
      ),
    ).toHaveLength(2);
    expect(line).toContain(
      "and public.my_recent_upload_count('avatars') < 5 and public.bucket_has_room('avatars')",
    );
    expect(line).toContain(
      "coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false",
    );
  });

  it("checks the session before delete_my_account touches anything", () => {
    const fn = flat(functionSource(readCode(FILE), "delete_my_account"));
    const check = fn.indexOf("if not public.session_two_step_ok() then");
    expect(check).toBeGreaterThan(fn.indexOf("delete_my_account: no account to delete"));
    for (const first of [
      "delete from",
      "update public.",
      "perform public.queue_storage_purge",
    ]) {
      expect(fn.indexOf(first)).toBeGreaterThan(check);
    }
    expect(line).toContain(
      "revoke all on function public.delete_my_account() from public, anon;",
    );
  });

  it("gives the caller's own badges to signed-in sessions only", () => {
    const roles = flat(functionSource(readCode(FILE), "my_roles"));
    expect(roles).toContain("where ur.user_id = auth.uid()");
    expect(line).toContain("revoke all on function public.my_roles() from public, anon;");
    expect(line).toContain(
      "grant execute on function public.my_roles() to authenticated;",
    );
  });

  it("is not taken away by a later migration", () => {
    for (const file of laterMigrations()) {
      const later = flat(readCode(file));
      expect(later).not.toMatch(/drop trigger (if exists )?a0_two_step_guard/);
      if (later.includes("create or replace function public.delete_my_account()")) {
        expect(later).toContain("delete_my_account: two_step_needed");
      }
      for (const name of ["avatars_insert_own", "avatars_update_own"]) {
        if (later.includes(`create policy ${name}`)) {
          expect(later).toContain("public.session_two_step_ok()");
        }
      }
    }
  });
});
