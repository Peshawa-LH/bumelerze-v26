import { readdirSync } from "fs";
import { join } from "path";

import { readCode, readMigration } from "../sql-test-utils";

/**
 * Static checks of migration 0090 (status check 2026-12-15, S-03 and S-04):
 * every stored photo belongs to a row and is removed with it, and nobody can
 * fill the storage. What the rules DO is tested on a real database in
 * `supabase/migrations/behaviour/0090-storage-limits.behaviour.mjs`
 * (`npm run test:sql`). These checks keep the file pasteable, tie the paths
 * in the SQL to the paths the app writes, and keep a later migration from
 * quietly loosening the limits.
 */
const FILE = "0090_storage_limits.sql";
const raw = readMigration(FILE);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const line = flat(readCode(FILE));
const source = (path: string) => readCode(join("..", "..", path));

function laterMigrations(): string[] {
  return readdirSync(join(__dirname, ".."))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && f > FILE)
    .sort();
}

describe("migration 0090: storage limits", () => {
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

  it("accepts exactly the paths the app uploads to", () => {
    // the three upload calls of the app; a change there must change the SQL
    expect(source("src/features/feedback/supabase-transport.ts")).toContain(
      "`${userId}/${submission.feedbackId}/${photo.photoId}.jpg`",
    );
    expect(source("src/features/felt/supabase-transport.ts")).toContain(
      "`${userId}/${report.feltReportId}.jpg`",
    );
    expect(source("src/features/account/service.ts")).toContain(
      "`${userId}/avatar-${Date.now()}.jpg`",
    );
    expect(line).toContain("left(p_name, 37) = p_uid::text || '/'");
    expect(line).toContain(
      "when 'avatars' then substr(p_name, 38) ~ '^avatar-[0-9]{1,20}[.]jpg$'",
    );
    expect(
      line.match(
        /upload_path_ok\('(felt-photos|feedback-photos|avatars)', name, auth\.uid\(\)\)/g,
      ),
    ).toHaveLength(6);
  });

  it("sets the counts, the file size and the ceilings the owner approved (2026-12-21)", () => {
    expect(line).toContain("public.my_recent_upload_count('feedback-photos') < 40");
    expect(line).toContain("public.my_recent_upload_count('felt-photos') < 20");
    expect(line).toContain("public.my_recent_upload_count('avatars') < 5");
    expect(line).toContain("execute function public.client_daily_write_limit('40')");
    expect(line).toContain(
      "set file_size_limit = 2097152 where id in ('feedback-photos', 'felt-photos')",
    );
    expect(line).toContain(
      "when 'feedback-photos' then 209715200 when 'felt-photos' then 314572800 when 'avatars' then 104857600 else 0",
    );
  });

  it("keeps a guest and a restricted person away from profile pictures (0054)", () => {
    expect(line).toContain(
      "bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false and not public.my_is_restricted()",
    );
  });

  it("sweeps before the purge function runs and ends with its own check", () => {
    expect(line).toContain(
      "perform cron.schedule('queue_orphan_files', '10 4 * * *', $cron$select public.queue_orphan_files();$cron$);",
    );
    expect(line).toContain(
      "revoke all on function public.queue_orphan_files() from public, anon, authenticated;",
    );
    expect(line).toContain("raise exception '0090: not in place: %'");
    expect(line.lastIndexOf("raise exception '0090: not in place")).toBeGreaterThan(
      line.lastIndexOf("create policy"),
    );
  });

  it("is not loosened by a later migration", () => {
    for (const file of laterMigrations()) {
      const later = flat(readCode(file));
      for (const name of [
        "felt_photos_storage_insert_own",
        "feedback_photos_storage_insert_own",
        "avatars_insert_own",
      ]) {
        if (later.includes(`create policy ${name}`)) {
          expect(later).toContain("public.bucket_has_room(");
          expect(later).toContain("public.upload_path_ok(");
        }
      }
    }
  });
});
