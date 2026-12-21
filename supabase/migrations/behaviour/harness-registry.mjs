// Stand-ins for the behaviour tests of the registry migrations, on top of
// the base harness (events, source records, hidden earthquakes, PostGIS):
// the columns the feed function fills, `auth.uid()`, busy time's settings and
// felt reports. Real SQL taken from the migrations: the rate counters and the
// registration trigger (0071), the engine's verdict and the server's verified
// stamp (0033), publishing a confirmed earthquake (0077), and busy time (0086).
import { freshDatabase, slice } from "./harness.mjs";

const BASE = `
alter table public.events add column updated_at timestamptz;
alter table public.event_source_records
  add column author_agency text,
  add column magnitude_author text,
  add column provider_updated_at timestamptz;

create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create table public.moderation_settings (key text primary key, value jsonb);
create table public.felt_reports (
  report_id uuid primary key default gen_random_uuid(),
  event_id uuid references public.events (event_id),
  user_id uuid,
  device_id text,
  withdrawn_at timestamptz,
  excluded_at timestamptz,
  created_at timestamptz not null default now()
);
`;

export async function registryDatabase() {
  const db = await freshDatabase();
  await db.exec(BASE);
  await db.exec(
    slice(
      "0071_anonymous_write_limits.sql",
      "create table if not exists public.write_rate_counters (",
      "-- 2. The felt flow",
    ),
  );
  await db.exec(
    slice(
      "0071_anonymous_write_limits.sql",
      "create or replace function public.event_registration_rate_limit()",
      "-- 4. Purge, hourly",
    ),
  );
  await db.exec(
    slice(
      "0033_security_hardening.sql",
      "create or replace function public.source_records_stamp_verified()",
      "-- 4. Canonical re-election",
    ),
  );
  await db.exec(
    slice(
      "0033_security_hardening.sql",
      "create or replace function public.apply_source_verification(",
      "revoke all on function public.request_is_client()",
    ),
  );
  await db.exec(
    slice(
      "0077_events_and_public_data.sql",
      "create or replace function public.source_records_publish_event()",
      "-- A2. Unconfirmed events are not public",
    ),
  );
  await db.exec(
    slice(
      "0089_app_match_stores_nothing.sql",
      "create or replace function public.upsert_event_from_client(",
      "-- 2. The provider ids",
    ),
  );
  await db.exec(
    slice(
      "0086_felt_report_review.sql",
      "create or replace function public.surge_state()",
      "-- ",
    ),
  );
  return db;
}

/** Runs `run` as an app session of this person (the registration's caller). */
export async function asSession(db, uid, run) {
  await db.exec(`set test.uid = '${uid}'; set test.client = 'on'`);
  try {
    return await run();
  } finally {
    await db.exec("set test.uid = ''; set test.client = 'off'");
  }
}

/** Starts a fresh minute for the rate counters while the hour goes on, as if
 * a minute had passed inside the same hour. */
export async function nextMinute(db) {
  await db.query(
    "update public.write_rate_counters set window_start = window_start - interval '1 minute' where window_kind = 'minute'",
  );
}
