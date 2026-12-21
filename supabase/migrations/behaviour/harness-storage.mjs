// Stand-ins for the behaviour tests of the storage migrations: a
// `storage.objects` table with row level security (the Storage API writes it
// as the caller), `storage.buckets`, the auth helpers, pg_cron's job table,
// and the three tables a stored photo can belong to. The functions, policies
// and triggers under test are the real SQL of the migration files.
import { PGlite } from "@electric-sql/pglite";

import { slice } from "./harness.mjs";

const BASE = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;

create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as
  $$ select coalesce(nullif(current_setting('test.jwt', true), ''), '{}')::jsonb $$;

create schema storage;
create table storage.buckets (id text primary key, file_size_limit bigint);
insert into storage.buckets values
  ('avatars', 1048576), ('felt-photos', 5242880), ('feedback-photos', 5242880), ('home-photos', 3145728);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null references storage.buckets (id),
  name text not null,
  metadata jsonb,
  created_at timestamptz not null default now(),
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as
  $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;

create schema cron;
create table cron.job (jobname text primary key, schedule text not null, command text not null);
create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as
  $$ insert into cron.job values (p_name, p_schedule, p_command) returning 1::bigint $$;
create function cron.unschedule(p_name text) returns boolean language sql as
  $$ delete from cron.job where jobname = p_name returning true $$;

create table public.feedback (feedback_id uuid primary key default gen_random_uuid());
create table public.telemetry_pings (ping_id uuid primary key default gen_random_uuid());
create table public.feedback_photos (
  photo_id uuid primary key default gen_random_uuid(),
  feedback_id uuid,
  storage_path text not null
);
create table public.felt_photos (
  photo_id uuid primary key default gen_random_uuid(),
  report_id uuid,
  storage_path text not null
);
create table public.profiles (user_id uuid primary key, avatar_path text);

create function public.request_is_client() returns boolean language sql stable as
  $$ select coalesce(current_setting('test.client', true), 'off') = 'on' $$;
create function public.my_is_restricted() returns boolean language sql stable as
  $$ select coalesce(current_setting('test.restricted', true), 'off') = 'on' $$;
create table public.test_rate (key text primary key, n integer not null);
create function public.write_rate_take_day(p_key text, p_limit integer) returns boolean
  language plpgsql as $$
declare v_n integer;
begin
  insert into public.test_rate values (p_key, 1)
  on conflict (key) do update set n = public.test_rate.n + 1
  returning n into v_n;
  return v_n <= p_limit;
end $$;

grant usage on schema public, storage, auth to authenticated, anon, service_role;
grant select, insert, update, delete on storage.objects to authenticated;
grant insert, select on public.feedback_photos, public.felt_photos to authenticated;

-- The update policies as 0016, 0020 and 0054 left them, and 0054's avatar
-- insert policy (0090 replaces all four).
create policy felt_photos_storage_update_own on storage.objects for update to authenticated
  using (bucket_id = 'felt-photos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'felt-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy feedback_photos_storage_update_own on storage.objects for update to authenticated
  using (bucket_id = 'feedback-photos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'feedback-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy avatars_insert_own on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
    and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    and not public.my_is_restricted()
  );
create policy avatars_update_own on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
    and not public.my_is_restricted()
  );
-- The caller reads its own files (the tests look at what an update did).
create policy test_read_own on storage.objects for select to authenticated
  using ((storage.foldername(name))[1] = auth.uid()::text);
`;

/** The storage rules as they were live before 0090: the purge queue and the
 * photo-row triggers of 0083, the limits and insert policies of 0078. */
export const STORAGE_BEFORE_0090 =
  slice(
    "0083_retention.sql",
    "create table if not exists public.storage_purge (",
    "-- 4. Felt report locations at about 100 m",
  ) +
  slice(
    "0078_guest_write_limits.sql",
    "create or replace function public.client_daily_write_limit()",
    "-- 4. Size caps on the jsonb columns the app writes",
  );

export async function storageDatabase() {
  const db = new PGlite();
  await db.exec(BASE);
  await db.exec(STORAGE_BEFORE_0090);
  return db;
}

/** Runs `run` as a signed-in app session: the `authenticated` role with this
 * user id, so row level security applies. */
export async function asUser(db, uid, run, { anonymous = false } = {}) {
  await db.exec(
    `set test.uid = '${uid}'; set test.jwt = '${JSON.stringify({ is_anonymous: anonymous })}'; set test.client = 'on'; set role authenticated`,
  );
  try {
    return await run();
  } finally {
    await db.exec(
      "reset role; set test.uid = ''; set test.jwt = ''; set test.client = 'off'",
    );
  }
}

/** The database's message when the statement is refused, else null. */
export async function refusal(run) {
  try {
    await run();
    return null;
  } catch (error) {
    return String(error?.message ?? error);
  }
}
