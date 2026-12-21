// Stand-ins for the behaviour tests of the account migrations, on top of the
// storage stand-ins (the avatar policies live on `storage.objects`): the
// four tables an account writes in public, Supabase Auth's users and
// factors, and the tables the real `delete_my_account` (0083) touches. Row
// level security is not what these tests are about; the guard under test is
// a trigger and applies to every writer.
import { oneLine, readMigration, slice } from "./harness.mjs";
import { storageDatabase } from "./harness-storage.mjs";

const BASE = `
create table auth.users (id uuid primary key);
create table auth.mfa_factors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  status text not null
);

create table public.event_comments (
  comment_id uuid primary key default gen_random_uuid(),
  user_id uuid,
  body text not null default '',
  area_geohash text,
  status text not null default 'visible',
  hidden_reason text,
  helpful_count integer not null default 0,
  flag_count integer not null default 0,
  author_deleted_at timestamptz,
  author_deleted_prev_status text,
  author_deleted_prev_reason text,
  account_deleted_at timestamptz,
  updated_at timestamptz
);
create table public.profile_posts (
  post_id uuid primary key default gen_random_uuid(),
  user_id uuid,
  body text not null default ''
);
create table public.post_comments (
  comment_id uuid primary key default gen_random_uuid(),
  user_id uuid,
  body text not null default ''
);
alter table public.profiles add column display_name text, add column bio text;
create table public.user_roles (user_id uuid not null, role text not null, org_name text);

create table public.home_tags (tag_id uuid primary key default gen_random_uuid(), owner_user_id uuid, complex_id uuid);
create table public.home_members (tag_id uuid, user_id uuid, role text);
create table public.building_complexes (complex_id uuid primary key);
create table public.comment_flags (comment_id uuid, user_id uuid, settled boolean not null default false);
create table public.account_restrictions (
  user_id uuid, lifted_at timestamptz, starts_at timestamptz, ends_at timestamptz,
  level text, appeal_requested_at timestamptz
);
create table public.moderation_evidence (author_id uuid);
create table public.moderation_log (target_user_id uuid, action text, snapshot jsonb);
create table public.felt_reports (
  report_id uuid primary key default gen_random_uuid(), user_id uuid, device_id text,
  lat double precision, lon double precision
);
alter table public.feedback add column user_id uuid, add column contact text, add column device_id text;
create table public.felt_comments (user_id uuid);
create table public.comment_reactions (user_id uuid);
create table public.notification_subscriptions (user_id uuid);
create table public.profile_private (user_id uuid);

grant select, insert, update, delete on
  public.event_comments, public.profile_posts, public.post_comments, public.profiles
  to authenticated;

-- A function that writes for the caller, like share_event_to_profile and
-- add_post_comment: the guard has to cover this path too.
create function public.test_share(p_body text) returns uuid
language sql security definer set search_path = public, pg_temp as
  $$ insert into public.profile_posts (user_id, body) values (auth.uid(), p_body) returning post_id $$;
-- A counter another person's action moves on somebody's comment.
create function public.test_mark_helpful(p_comment uuid) returns void
language sql security definer set search_path = public, pg_temp as
  $$ update public.event_comments set helpful_count = helpful_count + 1 where comment_id = p_comment $$;
`;

/** The account rules as they were live before 0091: 0090 applied, and the
 * `delete_my_account` of 0083. */
export async function accountsDatabase() {
  const db = await storageDatabase();
  await db.exec(oneLine(readMigration("0090_storage_limits.sql")));
  await db.exec(BASE);
  await db.exec(
    slice(
      "0083_retention.sql",
      "create or replace function public.delete_my_account()",
      "-- 5. Nightly retention",
    ),
  );
  await db.exec("grant execute on function public.delete_my_account() to authenticated");
  return db;
}

/** A signed-in account: `factor` = it turned two-step sign-in on. */
export async function addAccount(db, uid, { factor = null, name = "Someone" } = {}) {
  await db.query("insert into auth.users values ($1)", [uid]);
  await db.query("insert into public.profiles (user_id, display_name) values ($1, $2)", [
    uid,
    name,
  ]);
  if (factor) {
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, $2)", [
      uid,
      factor,
    ]);
  }
}

/** Runs `run` as an app session of this account. `code` = the session
 * entered the 6-digit code (aal2); without it the password alone (aal1). */
export async function asAccount(db, uid, run, { code = false } = {}) {
  const jwt = JSON.stringify({ is_anonymous: false, aal: code ? "aal2" : "aal1" });
  await db.exec(
    `set test.uid = '${uid}'; set test.jwt = '${jwt}'; set test.client = 'on'; set role authenticated`,
  );
  try {
    return await run();
  } finally {
    await db.exec(
      "reset role; set test.uid = ''; set test.jwt = ''; set test.client = 'off'",
    );
  }
}
