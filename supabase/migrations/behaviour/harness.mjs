// Behaviour tests for migrations: the real SQL of a migration file runs on an
// in-memory Postgres (PGlite, a dev dependency). Tables and helper functions
// the migration only calls are small stand-ins; PostGIS is replaced by a
// great-circle distance on points. Run with `npm run test:sql`.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..");

export function readMigration(file) {
  return readFileSync(join(MIGRATIONS, file), "utf8");
}

/** The file as it is pasted into the SQL editor: full-line comments dropped,
 * whitespace collapsed to one line. */
export function oneLine(sql) {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
}

/** The text of `file` from `start` up to (not including) `end`. */
export function slice(file, start, end) {
  const sql = readMigration(file);
  const from = sql.indexOf(start);
  const to = sql.indexOf(end, from + start.length);
  if (from < 0 || to < 0) {
    throw new Error(`slice: markers not found in ${file}`);
  }
  return sql.slice(from, to);
}

const BASE = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;

create table public.events (
  event_id uuid primary key default gen_random_uuid(),
  origin_time timestamptz not null,
  lat double precision not null,
  lon double precision not null,
  depth_km numeric,
  magnitude numeric,
  mag_type text,
  place text,
  region_flag boolean not null default false,
  bumelerze_id text,
  status text not null default 'published',
  review_status text not null default 'automatic',
  merged_into uuid,
  origin_time_source_id uuid,
  location_source_id uuid,
  depth_source_id uuid,
  magnitude_source_id uuid
);
create table public.event_source_records (
  source_record_id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (event_id),
  provider text not null,
  provider_event_id text not null,
  raw_payload jsonb,
  parsed_origin_time timestamptz,
  parsed_lat double precision,
  parsed_lon double precision,
  parsed_depth_km numeric,
  parsed_magnitude numeric,
  parsed_mag_type text,
  parsed_place text,
  verified_at timestamptz,
  review_status text not null default 'automatic',
  fetched_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (provider, provider_event_id)
);
create table public.hidden_events (
  event_id uuid primary key references public.events (event_id),
  reason text not null,
  kept_event_id uuid references public.events (event_id)
);
create table public.election_log (event_id uuid not null);

create function public.request_is_client() returns boolean language sql stable as
  $$ select coalesce(current_setting('test.client', true), 'off') = 'on' $$;
create function public.text_has_link(p text) returns boolean language sql immutable as
  $$ select p ~* 'https?://' $$;
create function public.reelect_event_canonical(p uuid) returns void language sql as
  $$ insert into public.election_log values (p) $$;
create function public.reconcile_possible_event(p uuid) returns void language sql as
  $$ select $$;
create sequence public.test_bml_seq;
create function public.allocate_bumelerze_id(p_year integer) returns text language sql as
  $$ select 'bml' || p_year || '-' || nextval('public.test_bml_seq') $$;

create function public.ST_MakePoint(x double precision, y double precision) returns point
  language sql immutable as $$ select point(x, y) $$;
create function public.ST_SetSRID(p point, srid integer) returns point
  language sql immutable as $$ select p $$;
create function public.geography(p point) returns point
  language sql immutable as $$ select p $$;
create function public.ST_DWithin(a point, b point, metres double precision) returns boolean
  language sql immutable as $$
    select 2 * 6371000 * asin(sqrt(
      power(sin(radians(b[1] - a[1]) / 2), 2)
      + cos(radians(a[1])) * cos(radians(b[1])) * power(sin(radians(b[0] - a[0]) / 2), 2)
    )) <= metres
  $$;
`;

/** A fresh database with the stand-ins. */
export async function freshDatabase() {
  const db = new PGlite();
  await db.exec(BASE);
  return db;
}

export async function asApp(db, run) {
  await db.exec("set test.client = 'on'");
  try {
    return await run();
  } finally {
    await db.exec("set test.client = 'off'");
  }
}

export async function one(db, sql, params = []) {
  const result = await db.query(sql, params);
  return result.rows[0];
}
