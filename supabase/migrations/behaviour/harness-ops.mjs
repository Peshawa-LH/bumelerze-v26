// Stand-ins for the behaviour tests of the operations warnings, on top of the
// alert harness: Vault, pg_net and pg_cron as small tables, and the real
// warnings (0067), watchdog and admin push (0070) and worker start (0072).
import { readMigration, slice } from "./harness.mjs";
import { alertDatabase } from "./harness-alerts.mjs";

const BASE = `
create schema vault;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text, updated_at timestamptz not null default now());
create schema net;
create table net.sent (id bigserial primary key, url text, headers jsonb);
create table net._http_response (id bigint primary key, status_code integer, headers jsonb, content text, error_msg text, created timestamptz default now());
create function net.http_post(url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer) returns bigint
  language sql as $$ insert into net.sent (url, headers) values (url, headers) returning id $$;
create schema cron;
create table cron.job (jobname text primary key, schedule text, command text);
create function cron.schedule(n text, s text, c text) returns bigint language sql as
  $$ insert into cron.job values (n, s, c); select 1::bigint $$;
create function cron.unschedule(n text) returns boolean language sql as
  $$ delete from cron.job where jobname = n; select true $$;

alter table public.events alter column updated_at set default now();
create table public.shakemap_products (
  product_id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (event_id),
  producer text not null default 'bumelerze'
);
create table public.admin_users (user_id uuid primary key);
create or replace function public.has_permission(p uuid, k text) returns boolean language sql stable as
  $$ select k = 'stats.read' and exists (select 1 from public.admin_users a where a.user_id = p) $$;
`;

export const TOKEN = "test-token-not-real";

export async function opsDatabase() {
  const db = await alertDatabase();
  await db.exec(BASE);
  await db.exec(
    slice(
      "0067_ops_and_hygiene.sql",
      "create table if not exists public.feed_heartbeats (",
      "create or replace function public.ops_check_feeds()",
    ),
  );
  await db.exec(
    slice(
      "0070_feed_watchdog_all_sources.sql",
      "create or replace function public.ops_feed_threshold(",
      "-- 4. What the admin home shows",
    ),
  );
  await db.exec(readMigration("0072_shake_worker_dispatch.sql"));
  return db;
}

/** An admin with one phone. Returns { user, phone }. */
export async function admin(db) {
  const { rows } = await db.query(
    `with u as (insert into auth.users values (gen_random_uuid()) returning id),
          a as (insert into public.admin_users select id from u)
     insert into public.push_subscriptions (user_id, kind, expo_token)
     select id, 'expo', gen_random_uuid()::text from u
     returning user_id as "user", push_subscription_id as phone`,
  );
  return rows[0];
}

/** Lets `hours` pass: every stored time moves back by that much. */
export async function pass(db, hours) {
  const by = `interval '${hours} hours'`;
  await db.exec(`
    update public.ops_alerts set opened_at = opened_at - ${by};
    update public.alert_deliveries set created_at = created_at - ${by};
    update public.worker_dispatch_state set
      last_dispatched_at = last_dispatched_at - ${by}, pending_since = pending_since - ${by},
      token_expires_at = token_expires_at - ${by};
  `);
}
