import { readdirSync } from "fs";
import { join } from "path";

import {
  createdFunctions,
  createdTables,
  functionSource,
  readCode,
  readMigration,
} from "../sql-test-utils";

/**
 * Static checks of migration 0088 (security audit DB-14): a flag counts
 * toward sending an event comment back to review only from an account at
 * least 7 days old (owner, 2026-12-05). Exercised against PGlite when it was
 * written (the real 0052 and 0056 functions and helpers on stand-in tables,
 * then 0088: the file once, then its one-line form twice; 15 checks): before
 * 0088 three accounts made the same day send a comment to review; after it
 * they do not (flag_count still 3), three accounts 8 days old still do, a
 * guest of any age and a guest who became an account yesterday do not count,
 * a guest who became an account 8 days ago counts, without a confirmed email
 * created_at decides, the edge sits at 7 days, a user missing from
 * auth.users does not count, a rank holder's comment stays visible, an
 * unknown reason is still 22023 and the 31st flag in a day still 54000; the
 * final check refuses a database with the 0056 function or a disabled
 * after-insert trigger. These keep it from being edited away.
 */
const FILE = "0088_flag_account_age.sql";
const raw = readMigration(FILE);
const sql = readCode(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const line = flat(sql);

function migrationFiles(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.startsWith("0041_"))
    .sort();
}

/** The last definition of a function in the files before 0088. */
function latestBefore(name: string): { file: string; text: string } {
  let found: { file: string; text: string } | null = null;
  for (const file of migrationFiles().filter((f) => f < FILE)) {
    const code = readCode(file);
    if (code.includes(`function public.${name}(`)) {
      found = { file, text: flat(functionSource(code, name)) };
    }
  }
  if (!found) {
    throw new Error(`${name} not defined before ${FILE}`);
  }
  return found;
}

describe("0088 can be pasted into the SQL editor as one line", () => {
  it("has no transaction statements, only full-line comments, ASCII, no question marks", () => {
    expect(sql).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
    for (const text of sql.split("\n")) {
      expect(text).not.toContain("--");
    }
    expect(raw).not.toMatch(/[^\x00-\x7f]/);
    expect(raw).not.toContain("?");
    expect(raw).not.toContain("/*");
    expect(raw.split("\n")[0]).toMatch(/^-- 0088:/);
  });

  it("is idempotent and touches only the flag trigger function", () => {
    expect(sql).not.toMatch(/create function /i);
    expect(createdFunctions(sql)).toEqual(["comment_flags_before_insert"]);
    expect(createdTables(sql)).toEqual([]);
    expect(sql).not.toMatch(
      /alter table|create (unique )?index|create trigger|drop trigger|create policy|drop policy|cron\.schedule/i,
    );
    expect(sql).not.toMatch(/\b(grant|revoke)\b/i);
  });

  it("ends with a check that fails the whole paste when a part is missing", () => {
    expect(line).toContain("raise exception '0088: not in place: %'");
    for (const part of [
      "'comment_flags_before_insert with the account age'::text",
      "'comment_flags_before_insert trigger (0052)'::text",
      "'comment_flags_after_insert unchanged (0052)'::text",
    ]) {
      expect(line).toContain(part);
    }
    expect(line.lastIndexOf("do $$")).toBeGreaterThan(
      line.indexOf("create or replace function public.comment_flags_before_insert"),
    );
  });
});

describe("comment_flags_before_insert", () => {
  const now = flat(functionSource(sql, "comment_flags_before_insert"));
  const before = latestBefore("comment_flags_before_insert");

  it("is the 0056 function with only the account age added to counts", () => {
    expect(before.file).toBe("0056_social_p1_deletion_reports_guidelines.sql");
    const expected = before.text
      .replace(
        "v_anonymous boolean; v_recent integer;",
        "v_anonymous boolean; v_since timestamptz; v_recent integer;",
      )
      .replace(
        "select coalesce(u.is_anonymous, true) into v_anonymous from auth.users u where u.id = new.user_id; new.counts := not coalesce(v_anonymous, true);",
        "select coalesce(u.is_anonymous, true), greatest(u.created_at, u.email_confirmed_at) into v_anonymous, v_since from auth.users u where u.id = new.user_id; new.counts := not coalesce(v_anonymous, true) and v_since is not null and v_since <= now() - interval '7 days';",
      );
    expect(expected).not.toBe(before.text);
    expect(now).toBe(expected);
  });

  it("[regression] an account counts only from 7 days after it began (the later of created and confirmed)", () => {
    expect(now).toContain("greatest(u.created_at, u.email_confirmed_at)");
    expect(now).toContain("v_since <= now() - interval '7 days'");
    expect(before.text).not.toContain("interval '7 days'");
  });

  it("stays a security definer with a fixed search_path", () => {
    expect(now).toContain(
      "create or replace function public.comment_flags_before_insert() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$",
    );
  });

  it("is still attached by the 0052 trigger, and the 0052 after-insert rule (3 counted flags) is unchanged", () => {
    const sql0052 = flat(readCode("0052_social_p1_security_audit.sql"));
    expect(sql0052).toContain(
      "create trigger comment_flags_before_insert before insert on public.comment_flags for each row execute function public.comment_flags_before_insert();",
    );
    expect(latestBefore("comment_flags_after_insert").file).toBe(
      "0052_social_p1_security_audit.sql",
    );
    expect(latestBefore("comment_flags_after_insert").text).toContain("v_counted >= 3");
  });
});
