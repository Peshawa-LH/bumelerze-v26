import { readFileSync, readdirSync } from "fs";
import { join } from "path";

import {
  createdFunctions,
  createdTables,
  functionSource,
  readCode,
  readMigration,
} from "../sql-test-utils";

/**
 * Static checks of migration 0087: a felt comment goes only on the
 * commenter's own felt report (felt_comments_insert also asks
 * can_comment_on_felt_report). Exercised against PGlite when it was written
 * (live order 0001-0075, 0077-0083, 0076, 0084, 0085, then 0086 and 0087:
 * the file once, then its one-line form twice; 59 checks): before 0087
 * another account's comment on somebody's report lands; after it the
 * report's own session (guest or account, user_id sent or filled) is
 * accepted, another guest or account, a missing report id, a withdrawn
 * report, a report without an owner, a caller without a user and anon get
 * 42501; a report marked not counted is accepted (its comment stays hidden
 * until counted again); Undo of a withdraw allows the comment again; a
 * queued comment sent after sign-in and claim_device_handover is accepted
 * and the old guest session is refused; a resend of a comment already there
 * still answers 23505; one function is added and nothing else changes (other
 * policies, grants, column grants, triggers, cron jobs). The 0073, 0074,
 * 0076, 0077, 0078, 0079, 0083, 0084, 0085 and 0086 suites gave the same
 * results on a chain ending in 0087 as on one ending in 0086. These keep it
 * from being edited away.
 */
const FILE = "0087_felt_comment_owner.sql";
const raw = readMigration(FILE);
const sql = readCode(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const line = flat(sql);
const helper = flat(functionSource(sql, "can_comment_on_felt_report"));

function migrationFiles(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.startsWith("0041_"))
    .sort();
}

/** The text of `create policy <name> on <table> ... ;` in a migration. */
function policyText(code: string, name: string): string {
  const start = code.indexOf(`create policy ${name} on `);
  if (start < 0) {
    throw new Error(`policy ${name} not found`);
  }
  const rest = code.slice(start);
  return flat(rest.slice(0, rest.indexOf(";") + 1));
}

/** The last definition of a policy in the files before 0087. */
function latestPolicyBefore(name: string): { file: string; text: string } {
  let found: { file: string; text: string } | null = null;
  for (const file of migrationFiles().filter((f) => f < FILE)) {
    const code = readCode(file);
    if (code.includes(`create policy ${name} on `)) {
      found = { file, text: policyText(code, name) };
    }
  }
  if (!found) {
    throw new Error(`policy ${name} not defined before ${FILE}`);
  }
  return found;
}

describe("0087 can be pasted into the SQL editor as one line", () => {
  it("has no transaction statements, only full-line comments, ASCII, no question marks", () => {
    expect(sql).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
    for (const text of sql.split("\n")) {
      expect(text).not.toContain("--");
    }
    expect(raw).not.toMatch(/[^\x00-\x7f]/);
    expect(raw).not.toContain("?");
    expect(raw).not.toContain("/*");
    expect(raw.split("\n")[0]).toMatch(/^-- 0087:/);
  });

  it("is idempotent: create or replace, the policy dropped before it is made", () => {
    expect(sql).not.toMatch(/create function /i);
    expect(line).toContain(
      "drop policy if exists felt_comments_insert on public.felt_comments; create policy felt_comments_insert on public.felt_comments",
    );
    expect(sql.match(/create policy /gi)).toHaveLength(1);
    expect(sql.match(/drop policy /gi)).toHaveLength(1);
  });

  it("touches only the comment insert policy and its new helper", () => {
    expect(createdFunctions(sql)).toEqual(["can_comment_on_felt_report"]);
    expect(createdTables(sql)).toEqual([]);
    expect(sql).not.toMatch(
      /alter table|create (unique )?index|create trigger|cron\.schedule/i,
    );
    expect(sql).not.toMatch(/(grant|revoke) [a-z, ]+ on (table )?public\./i);
    expect(sql).not.toMatch(
      /(create|drop|alter) policy (if exists )?felt_comments_select_approved/i,
    );
  });

  it("ends with a check that fails the whole paste when a part is missing", () => {
    expect(line).toContain("raise exception '0087: not in place: %'");
    for (const part of [
      "'can_comment_on_felt_report'::text",
      "'can_comment_on_felt_report for authenticated only'::text",
      "'felt_comments_insert with the owner check'::text",
      "'one insert policy on felt_comments'::text",
      "'felt_comments_select_approved kept'::text",
      "'felt_comments rls and insert grants (0073)'::text",
    ]) {
      expect(line).toContain(part);
    }
    expect(line.lastIndexOf("do $$")).toBeGreaterThan(
      line.indexOf("create policy felt_comments_insert"),
    );
  });
});

describe("can_comment_on_felt_report", () => {
  it("is new in 0087", () => {
    for (const file of migrationFiles().filter((f) => f < FILE)) {
      expect(readCode(file)).not.toMatch(
        /function public\.can_comment_on_felt_report\s*\(/i,
      );
    }
  });

  it("is a stable security definer with a fixed search_path (pattern of felt_report_is_live)", () => {
    expect(helper).toContain(
      "create or replace function public.can_comment_on_felt_report(p_report_id uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$",
    );
  });

  it("is true only for the session's own report that is not withdrawn; not counted is allowed", () => {
    expect(helper).toContain(
      "select exists ( select 1 from public.felt_reports r where r.report_id = p_report_id and auth.uid() is not null and r.user_id = auth.uid() and r.withdrawn_at is null )",
    );
    expect(helper).not.toContain("excluded_at");
    expect(helper).not.toContain("device_id");
  });

  it("can be executed by authenticated only (the role of the insert policy)", () => {
    expect(line).toContain(
      "revoke all on function public.can_comment_on_felt_report(uuid) from public, anon; grant execute on function public.can_comment_on_felt_report(uuid) to authenticated;",
    );
    expect(sql).not.toMatch(
      /grant execute on function public\.can_comment_on_felt_report\(uuid\) to [^;]*\banon\b/,
    );
  });
});

describe("felt_comments_insert", () => {
  const now = policyText(sql, "felt_comments_insert");

  it("is the 0073 policy plus the owner check on the comment's report", () => {
    const before = latestPolicyBefore("felt_comments_insert");
    expect(before.file).toBe("0073_felt_writes_need_session.sql");
    expect(before.text).toBe(
      "create policy felt_comments_insert on public.felt_comments for insert to authenticated with check ( moderation_status = 'pending' and moderated_at is null and moderated_by is null and user_id = auth.uid() );",
    );
    expect(now).toBe(
      before.text.replace(
        "and user_id = auth.uid() );",
        "and user_id = auth.uid() and public.can_comment_on_felt_report(report_id) );",
      ),
    );
  });

  it("stays for authenticated only", () => {
    expect(now).toContain("for insert to authenticated with check");
    expect(now).not.toMatch(/\banon\b/);
  });
});

describe("the app reaches the comment only after the owner-checked details call", () => {
  const transport = readFileSync(
    join(__dirname, "../../../src/features/felt/supabase-transport.ts"),
    "utf8",
  );

  it("sends submit_felt_report_details before the felt_comments insert, and stops on its error", () => {
    const details = transport.indexOf('client.rpc("submit_felt_report_details"');
    const comment = transport.indexOf('.from("felt_comments")');
    expect(details).toBeGreaterThan(0);
    expect(comment).toBeGreaterThan(details);
    const between = transport.slice(details, comment);
    expect(between).toContain("if (error) {");
    expect(between).toContain('return { outcome: "failed"');
  });

  it("sends the comment for the report it belongs to, as the session", () => {
    expect(transport).toContain("report_id: report.feltReportId,");
    expect(transport).toContain(
      "const commentInsert = buildFeltCommentInsert(report, userId);",
    );
  });
});
