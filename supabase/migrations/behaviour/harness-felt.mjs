// Stand-ins for the behaviour tests of the felt-report migrations: the
// `felt_reports` columns the functions under test read and write, with the
// live location check (0003), the insert rule (0073), the rounding trigger
// (0083), owns_felt_report (0079) and the felt_cells_refresh queue (0085)
// taken from the real migration files.
import { freshDatabase, slice } from "./harness.mjs";

const BASE = `
-- As on Supabase: a new function can be run by anon and authenticated until
-- the migration revokes it.
alter default privileges in schema public grant execute on functions to anon, authenticated;

create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create table public.felt_reports (
  report_id uuid primary key default gen_random_uuid(),
  device_id text not null,
  user_id uuid,
  event_id uuid references public.events (event_id),
  cartoon_level smallint not null default 4,
  lat double precision not null check (lat between -90 and 90),
  lon double precision not null check (lon between -180 and 180),
  location_quality text not null default 'gps' check (location_quality in ('gps', 'manual')),
  created_at timestamptz not null default now(),
  submitted_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  excluded_at timestamptz
);
alter table public.felt_reports enable row level security;
grant select, insert on public.felt_reports to authenticated;
create policy test_read_own on public.felt_reports for select to authenticated
  using (user_id = auth.uid());

create table public.felt_cells_refresh (
  event_id uuid primary key references public.events (event_id) on delete cascade,
  requested_at timestamptz not null default now()
);
`;

/** The felt-report rules as they are live before 0093. */
export async function feltDatabase() {
  const db = await freshDatabase();
  await db.exec(BASE);
  await db.exec(
    slice(
      "0073_felt_writes_need_session.sql",
      "drop policy if exists felt_reports_insert on public.felt_reports;",
      "drop policy if exists felt_report_details_insert",
    ),
  );
  await db.exec(
    slice(
      "0083_retention.sql",
      "create or replace function public.felt_reports_round_location()",
      "update public.felt_reports",
    ),
  );
  await db.exec(
    slice(
      "0079_device_handover.sql",
      "create or replace function public.owns_felt_report(p_report_id uuid, p_device_id text)",
      "-- 5. The device-id claim is switched off",
    ),
  );
  return db;
}

/** Runs `run` as a signed-in app session (row level security applies). */
export async function asSession(db, uid, run) {
  await db.exec(
    `set test.uid = '${uid}'; set test.client = 'on'; set role authenticated`,
  );
  try {
    return await run();
  } finally {
    await db.exec("reset role; set test.uid = ''; set test.client = 'off'");
  }
}

/** An earthquake to report on. */
export async function addEvent(db) {
  const result = await db.query(
    "insert into public.events (origin_time, lat, lon, magnitude) values (now(), 36.2, 44.0, 4.5) returning event_id",
  );
  return result.rows[0].event_id;
}

/** A felt report sent by this session, as the app inserts it. */
export async function sendReport(
  db,
  uid,
  { eventId = null, quality, lat = 36.19, lon = 44.01 },
) {
  return asSession(db, uid, async () => {
    const result = await db.query(
      `insert into public.felt_reports (device_id, user_id, event_id, lat, lon, location_quality)
       values ('device-' || $1::text, $1::uuid, $2, $3, $4, $5) returning report_id`,
      [uid, eventId, lat, lon, quality],
    );
    return result.rows[0].report_id;
  });
}
