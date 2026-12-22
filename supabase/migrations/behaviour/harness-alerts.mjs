// Stand-ins for the behaviour tests of the alert planner, on top of the
// registry harness: the real alert tables and helpers (0062), the live bodies
// of the queue trigger and the planner (0085), the intensity equation (0034)
// and the map rule (0072), all taken from the migration files.
import { slice } from "./harness.mjs";
import { registryDatabase } from "./harness-registry.mjs";

const BASE = `
alter table public.events add column created_at timestamptz not null default now();
create table auth.users (id uuid primary key);
create function public.has_permission(p uuid, k text) returns boolean language sql stable as $$ select false $$;
create table public.notification_subscriptions (
  user_id uuid primary key references auth.users (id),
  near_me_tier text not null default 'off', near_me_lat double precision, near_me_lon double precision,
  homebase_tier text not null default 'off', homebase_lat double precision, homebase_lon double precision,
  language text
);
`;

export async function alertDatabase() {
  const db = await registryDatabase();
  await db.exec(BASE);
  const parts = [
    ["0062_alert_sender.sql", "-- 2. Tables ---", "-- 3. Permissions ---"],
    [
      "0034_crowd_detection_v2.sql",
      "create or replace function public.ipe_aww2012_mmi(",
      "$$;\n",
    ],
    ["0062_alert_sender.sql", "-- 4. Rules and small helpers ---", "-- 5. Queue trigger"],
    [
      "0085_hidden_earthquakes.sql",
      "create or replace function public.events_alert_enqueue()",
      "-- 19. Busy time",
    ],
    [
      "0062_alert_sender.sql",
      "create or replace function public.alert_plan_summaries(",
      "create or replace function public.alert_work_pending(",
    ],
    [
      "0072_shake_worker_dispatch.sql",
      "create or replace function public.shake_worker_wanted(",
      "-- Marks a start as wanted.",
    ],
  ];
  for (const [file, start, end] of parts) {
    await db.exec(slice(file, start, end) + (end === "$$;\n" ? end : ""));
  }
  await db.exec(
    "create trigger events_alert_enqueue after insert or update on public.events for each row execute function public.events_alert_enqueue()",
  );
  return db;
}

/** A tester with one phone and one place. Returns the phone's id. */
export async function person(db, { tier, lat, lon }) {
  const { rows } = await db.query(
    `with u as (insert into auth.users values (gen_random_uuid()) returning id),
          t as (insert into public.alert_testers (user_id) select id from u),
          n as (insert into public.notification_subscriptions (user_id, homebase_tier, homebase_lat, homebase_lon)
                select id, $1, $2, $3 from u)
     insert into public.push_subscriptions (user_id, kind, expo_token)
     select id, 'expo', gen_random_uuid()::text from u returning push_subscription_id as id`,
    [tier, lat, lon],
  );
  return rows[0].id;
}
