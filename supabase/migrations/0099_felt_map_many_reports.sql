-- 0099: the felt map with many reports.
--
-- Tested on 2026-12-23 with invented reports: aggregate-felt-cells failed for
-- an earthquake from about 700 reports on, and nobody was told. The function
-- now reads in pages; this file gives it what it needs for that:
--   1. felt_map_state: how its last runs ended.
--   2. felt_map_events, felt_map_due(), felt_map_done(): only earthquakes
--      whose reports changed are worked out again. Before, every earthquake
--      with a report in the last 24 hours was read in full every 5 minutes.
--   3. felt_cells_latest(): the newest version of every cell.
--   4. ops_check_felt_map(): one warning when no run ended well for 20
--      minutes, whether it failed or never answered.
--   5. assign_unassigned_felt_reports(): the 0086 body with one condition
--      more, which the others already imply, so the index on origin_time can be
--      used from both sides. Same matches; 5,000 reports in a sudden burst
--      took 2.8 s in the test and 0.4 s with it.
--
-- Needs 0070 (ops_notify_admins), 0086 and 0093. Safe to run again.

-- 1. How the last runs ended ------------------------------------------------------------------------
create table if not exists public.felt_map_state (
  id smallint primary key default 1 check (id = 1),
  last_run_at timestamptz,
  last_ok_at timestamptz,
  failed_events integer not null default 0,
  last_error text,
  created_at timestamptz not null default now()
);
alter table public.felt_map_state enable row level security;
revoke all on public.felt_map_state from public, anon, authenticated;
insert into public.felt_map_state (id) values (1) on conflict (id) do nothing;

create or replace function public.felt_map_ran(p_failed integer, p_error text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.felt_map_state
     set last_run_at = now(),
         last_ok_at = case when p_failed = 0 then now() else last_ok_at end,
         failed_events = p_failed,
         last_error = left(p_error, 200)
   where id = 1
$$;

-- 2. Which earthquakes changed ----------------------------------------------------------------------
create table if not exists public.felt_map_events (
  event_id uuid primary key references public.events (event_id) on delete cascade,
  signature text not null,
  done_at timestamptz not null default now()
);
alter table public.felt_map_events enable row level security;
revoke all on public.felt_map_events from public, anon, authenticated;

-- The signature covers every value the map is made of: the counted reports
-- with a place, and their detailed answers. Nothing about a person is kept.
create or replace function public.felt_map_due(p_since_hours numeric)
returns table (event_id uuid, signature text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with recent as (
    select distinct r.event_id
      from public.felt_reports r
     where r.event_id is not null
       and greatest(r.submitted_at, r.withdrawn_at, r.restored_at, r.excluded_at)
             >= now() - p_since_hours * interval '1 hour'
  ),
  state as (
    select c.event_id,
           (select count(*) || ':' || coalesce(bit_xor(hashtextextended(concat_ws('|',
                     r.report_id, r.device_id, r.user_id, r.created_at, r.cartoon_level,
                     r.lat, r.lon, r.geohash_p5, d.felt_report_id is not null, d::text), 0)), 0)
              from public.felt_reports r
              left join public.felt_report_details d on d.felt_report_id = r.report_id
             where r.event_id = c.event_id
               and r.withdrawn_at is null
               and r.excluded_at is null
               and r.location_quality <> 'default') as signature
      from recent c
  )
  select s.event_id, s.signature
    from state s
    left join public.felt_map_events m on m.event_id = s.event_id
   where m.signature is distinct from s.signature
   order by s.event_id
$$;

create or replace function public.felt_map_done(p_event_id uuid, p_signature text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.felt_map_events (event_id, signature)
  values (p_event_id, p_signature)
  on conflict (event_id) do update
    set signature = excluded.signature, done_at = now()
$$;

-- 3. The newest version of every cell ---------------------------------------------------------------
create or replace function public.felt_cells_latest(p_event_id uuid)
returns setof public.felt_cells
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct on (c.geohash) c.*
    from public.felt_cells c
   where c.event_id = p_event_id
   order by c.geohash, c.version desc
$$;

-- 4. The watchdog -----------------------------------------------------------------------------------
create or replace function public.ops_check_felt_map()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_last timestamptz;
  v_error text;
  v_late boolean;
  v_open uuid;
  v_pushed integer := 0;
begin
  select coalesce(s.last_ok_at, s.created_at), s.last_error into v_last, v_error
    from public.felt_map_state s where s.id = 1;
  v_late := v_last is null or v_last < now() - interval '20 minutes';
  select a.alert_id into v_open
    from public.ops_alerts a
   where a.kind = 'felt_map' and a.closed_at is null;
  if not v_late then
    update public.ops_alerts set closed_at = now() where alert_id = v_open;
  elsif v_open is null then
    insert into public.ops_alerts (kind, message, details)
    values (
      'felt_map',
      'The felt map has not been worked out without errors since '
        || coalesce(to_char(v_last at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC', 'it was set up') || '.'
        || coalesce(' Last error: ' || v_error, ' No answer from the function.'),
      jsonb_build_object('provider', 'felt_map', 'last_ok_at', v_last));
    begin
      v_pushed := public.ops_notify_admins();
    exception when others then
      v_pushed := -1;
    end;
  end if;
  return jsonb_build_object('late', v_late, 'pushed', v_pushed);
end
$$;

revoke all on function public.felt_map_ran(integer, text) from public, anon, authenticated;
revoke all on function public.felt_map_due(numeric) from public, anon, authenticated;
revoke all on function public.felt_map_done(uuid, text) from public, anon, authenticated;
revoke all on function public.felt_cells_latest(uuid) from public, anon, authenticated;
revoke all on function public.ops_check_felt_map() from public, anon, authenticated;
grant execute on function public.felt_map_ran(integer, text) to service_role;
grant execute on function public.felt_map_due(numeric) to service_role;
grant execute on function public.felt_map_done(uuid, text) to service_role;
grant execute on function public.felt_cells_latest(uuid) to service_role;

do $$
begin
  if exists (select 1 from cron.job where cron.job.jobname = 'ops_check_felt_map') then
    perform cron.unschedule('ops_check_felt_map');
  end if;
  perform cron.schedule('ops_check_felt_map', '3,13,23,33,43,53 * * * *', $cron$select public.ops_check_felt_map();$cron$);
end
$$;

-- 5. Matching: the 0086 body and the condition on e.origin_time ---------------------------------------
create or replace function public.assign_unassigned_felt_reports()
returns integer
language sql
security definer
set search_path = public, extensions
as $$
  with candidates as (
    select
      fr.report_id,
      fr.device_id,
      e.event_id,
      row_number() over (
        partition by fr.report_id
        order by abs(extract(epoch from (fr.created_at - e.origin_time)))
      ) as rn
    from public.felt_reports fr
    join public.events e
      on e.merged_into is null
     and e.status in ('published', 'possible')
     and e.review_status <> 'deleted'
     and not exists (select 1 from public.hidden_events h where h.event_id = e.event_id)
     and (
       e.status = 'possible'
       or exists (
         select 1 from public.event_source_records esr
         where esr.event_id = e.event_id and esr.review_status <> 'deleted' and esr.verified_at is not null
       )
     )
     and e.origin_time >= fr.created_at - interval '30 minutes'
     and fr.created_at >= e.origin_time
     and fr.created_at <= e.origin_time + interval '30 minutes'
     and ST_DWithin(
           geography(ST_SetSRID(ST_MakePoint(e.lon, e.lat), 4326)),
           geography(ST_SetSRID(ST_MakePoint(fr.lon, fr.lat), 4326)),
           300000
         )
    where fr.event_id is null
      and fr.withdrawn_at is null
      and fr.excluded_at is null
      and fr.created_at >= now() - interval '48 hours'
      and not exists (
        select 1
        from public.felt_reports fr2
        where fr2.device_id = fr.device_id
          and fr2.event_id = e.event_id
          and fr2.withdrawn_at is null
      )
  ),
  nearest as (
    select report_id, device_id, event_id from candidates where rn = 1
  ),
  chosen as (
    select report_id, event_id
    from (
      select report_id, event_id,
        row_number() over (partition by device_id, event_id order by report_id) as device_event_rn
      from nearest
    ) deduped
    where device_event_rn = 1
  ),
  updated as (
    update public.felt_reports fr
    set event_id = chosen.event_id
    from chosen
    where fr.report_id = chosen.report_id
    returning fr.report_id
  )
  select count(*)::integer from updated;
$$;

revoke all on function public.assign_unassigned_felt_reports() from public, anon, authenticated;
grant execute on function public.assign_unassigned_felt_reports() to service_role;

-- 6. Self-check ------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}';
  v_name text;
begin
  if not exists (select 1 from public.felt_map_state) then
    v_missing := v_missing || 'felt_map_state row'::text;
  end if;
  if not exists (select 1 from cron.job where cron.job.jobname = 'ops_check_felt_map') then
    v_missing := v_missing || 'cron ops_check_felt_map'::text;
  end if;
  foreach v_name in array array['felt_map_ran', 'felt_map_due', 'felt_map_done', 'felt_cells_latest',
                                'ops_check_felt_map', 'assign_unassigned_felt_reports'] loop
    if not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = v_name
    ) then
      v_missing := v_missing || v_name;
    elsif exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = v_name
         and (has_function_privilege('anon', p.oid, 'execute')
              or has_function_privilege('authenticated', p.oid, 'execute'))
    ) then
      v_missing := v_missing || (v_name || ' is closed to the app');
    end if;
  end loop;
  if array_length(v_missing, 1) > 0 then
    raise exception '0099: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
