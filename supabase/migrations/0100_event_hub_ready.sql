-- 0100: the earthquake page's felt numbers are prepared once.
--
-- Everyone who opens an earthquake asks for its summary, the towns that felt
-- it and the reports over time. Each was worked out from all its reports
-- again. With 5,000 reports (local test, 2026-12-23) that was 5, 54 and 9 ms
-- for every person; live is about three times slower.
--
-- 1. The three *_build() functions are the bodies of 0094, unchanged.
-- 2. event_hub_ready holds the three answers of a busy earthquake: 100
--    reports or more sent in the last 48 hours.
-- 3. event_hub_refresh() prepares them every minute and drops the others.
-- 4. The app's three functions hand out the prepared answer. They work it out
--    as before for every other earthquake, and when it is older than 5
--    minutes (the job stopped). A hidden earthquake and "featured" are read
--    at that moment, so they take effect at once.
-- 5. A last block checks the result.
--
-- For a busy earthquake a new report or comment counts up to a minute later.
-- Needs 0094. No app change. Safe to run again.

-- 1. The answers, worked out ------------------------------------------------------------------------
create or replace function public.event_hub_summary_build(p_event_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with live as (
    select coalesce(r.user_id::text, r.device_id) as reporter,
           r.cartoon_level,
           r.created_at,
           r.report_id
      from public.felt_reports r
     where r.event_id = p_event_id and r.withdrawn_at is null and r.excluded_at is null
       and not (p_event_id = any (public.removed_event_ids()))
  ),
  latest as (
    select distinct on (live.reporter) live.reporter, live.cartoon_level
      from live
     order by live.reporter, live.created_at desc, live.report_id desc
  )
  select jsonb_build_object(
    'reports', (select count(distinct live.reporter) from live),
    'people', (select count(distinct live.reporter) from live),
    'levels', coalesce((
      select jsonb_object_agg(cartoon_level::text, n) from (
        select latest.cartoon_level, count(*) as n from latest group by latest.cartoon_level
      ) l
    ), '{}'::jsonb),
    'first_report_at', (select min(live.created_at) from live),
    'comments', (select count(*) from public.event_comments c
                  where c.event_id = p_event_id and c.status = 'visible'
                    and c.account_deleted_at is null
                    and not (p_event_id = any (public.removed_event_ids()))
                    and not public.is_suspended(c.user_id)),
    'featured', coalesce((select hub_featured from public.events where event_id = p_event_id
                           and not (p_event_id = any (public.removed_event_ids()))), false)
  )
$$;
revoke all on function public.event_hub_summary_build(uuid) from public, anon, authenticated;

create or replace function public.event_felt_towns_build(p_event_id uuid)
returns table (town_id text, reports integer, level smallint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with live as (
    select distinct on (coalesce(r.user_id::text, r.device_id))
           coalesce(r.user_id::text, r.device_id) as reporter,
           r.lat, r.lon, r.cartoon_level
      from public.felt_reports r
     where r.event_id = p_event_id
       and r.withdrawn_at is null
       and r.excluded_at is null
       and not (p_event_id = any (public.removed_event_ids()))
     order by coalesce(r.user_id::text, r.device_id), r.created_at desc, r.report_id desc
  ),
  placed as (
    select n.town_id as town, live.reporter, live.cartoon_level as lvl
      from live
      cross join lateral (
        select t.town_id,
               111.195 * sqrt(
                 power(live.lat - t.lat, 2)
                 + power((live.lon - t.lon) * cos(radians((live.lat + t.lat) / 2)), 2)
               ) as km
          from public.felt_towns t
         order by km, t.town_id
         limit 1
      ) n
     where n.km <= 100
  ),
  towns as (
    select p.town,
           count(distinct p.reporter)::integer as n,
           case when count(distinct p.reporter) >= 3
                then (percentile_disc(0.5) within group (order by p.lvl))::smallint
           end as typical
      from placed p
     group by p.town
  )
  select towns.town, towns.n, towns.typical
    from towns
   order by towns.typical desc nulls last, towns.n desc, towns.town
   limit 12
$$;
revoke all on function public.event_felt_towns_build(uuid) from public, anon, authenticated;

create or replace function public.event_felt_timeline_build(p_event_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with ev as (
    select e.origin_time as t0 from public.events e where e.event_id = p_event_id
       and not (p_event_id = any (public.removed_event_ids()))
  ),
  live as (
    select coalesce(r.user_id::text, r.device_id) as reporter, r.created_at
      from public.felt_reports r
     where r.event_id = p_event_id
       and r.withdrawn_at is null
       and r.excluded_at is null
  ),
  early as (
    select greatest(0, floor(extract(epoch from (live.created_at - ev.t0)) / 3600))::integer as h,
           live.reporter,
           live.created_at
      from live
      cross join ev
     where live.created_at >= ev.t0 - interval '10 minutes'
       and live.created_at < ev.t0 + interval '24 hours'
  )
  select case when not exists (select 1 from ev) then null else jsonb_build_object(
    'origin_time', (select ev.t0 from ev),
    'total', (select count(distinct live.reporter) from live),
    'first_day', (select count(distinct early.reporter) from early),
    'first_hour', (select count(distinct early.reporter) from early where early.h = 0),
    'minutes_to_first', (
      select case when count(*) = 0 then null
                  else greatest(0, round(extract(epoch from (min(early.created_at) - (select ev.t0 from ev))) / 60))::integer
             end
        from early
    ),
    'hours', (
      select jsonb_agg(coalesce(c.n, 0) order by g.h)
        from generate_series(0, 23) as g(h)
        left join (
          select early.h, count(distinct early.reporter)::integer as n from early group by early.h
        ) c on c.h = g.h
    )
  ) end
$$;
revoke all on function public.event_felt_timeline_build(uuid) from public, anon, authenticated;

-- 2. The answers, prepared --------------------------------------------------------------------------
create table if not exists public.event_hub_ready (
  event_id uuid primary key references public.events (event_id) on delete cascade,
  summary jsonb not null,
  towns jsonb not null,
  timeline jsonb,
  built_at timestamptz not null
);
alter table public.event_hub_ready enable row level security;
revoke all on public.event_hub_ready from public, anon, authenticated;

-- 3. Preparing them ---------------------------------------------------------------------------------
create or replace function public.event_hub_refresh()
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_busy uuid[];
  v_event uuid;
  v_done integer := 0;
begin
  select coalesce(array_agg(b.event_id), '{}'::uuid[]) into v_busy
    from (
      select r.event_id
        from public.felt_reports r
       where r.submitted_at > now() - interval '48 hours'
         and r.event_id is not null
       group by r.event_id
      having count(*) >= 100
    ) b;
  delete from public.event_hub_ready r where r.event_id <> all (v_busy);
  foreach v_event in array v_busy loop
    begin
      insert into public.event_hub_ready as r (event_id, summary, towns, timeline, built_at)
      values (
        v_event,
        public.event_hub_summary_build(v_event),
        coalesce((select jsonb_agg(jsonb_build_object('town_id', t.town_id, 'reports', t.reports, 'level', t.level) order by t.n)
                    from public.event_felt_towns_build(v_event) with ordinality as t (town_id, reports, level, n)), '[]'::jsonb),
        public.event_felt_timeline_build(v_event),
        now())
      on conflict (event_id) do update
        set summary = excluded.summary, towns = excluded.towns, timeline = excluded.timeline, built_at = excluded.built_at;
      v_done := v_done + 1;
    exception when others then
      raise warning 'event_hub_refresh: % for %', sqlerrm, v_event;
    end;
  end loop;
  return v_done;
end
$$;
revoke all on function public.event_hub_refresh() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where cron.job.jobname = 'event_hub_refresh') then
    perform cron.unschedule('event_hub_refresh');
  end if;
  perform cron.schedule('event_hub_refresh', '* * * * *', $cron$select public.event_hub_refresh();$cron$);
end
$$;
select public.event_hub_refresh();

-- 4. What the app asks ------------------------------------------------------------------------------
create or replace function public.event_hub_summary(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_answer jsonb;
begin
  select r.summary || jsonb_build_object('featured', coalesce(e.hub_featured, false)) into v_answer
    from public.event_hub_ready r
    join public.events e on e.event_id = r.event_id
   where r.event_id = p_event_id
     and r.built_at > now() - interval '5 minutes'
     and not (p_event_id = any (public.removed_event_ids()));
  if v_answer is null then
    v_answer := public.event_hub_summary_build(p_event_id);
  end if;
  return v_answer;
end
$$;

create or replace function public.event_felt_towns(p_event_id uuid)
returns table (town_id text, reports integer, level smallint)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_answer jsonb;
begin
  select r.towns into v_answer
    from public.event_hub_ready r
   where r.event_id = p_event_id
     and r.built_at > now() - interval '5 minutes'
     and not (p_event_id = any (public.removed_event_ids()));
  if v_answer is null then
    return query select b.town_id, b.reports, b.level from public.event_felt_towns_build(p_event_id) b;
  else
    return query
      select t.item ->> 'town_id', (t.item ->> 'reports')::integer, (t.item ->> 'level')::smallint
        from jsonb_array_elements(v_answer) with ordinality as t (item, n)
       order by t.n;
  end if;
end
$$;

create or replace function public.event_felt_timeline(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_answer jsonb;
begin
  select r.timeline into v_answer
    from public.event_hub_ready r
   where r.event_id = p_event_id
     and r.built_at > now() - interval '5 minutes'
     and not (p_event_id = any (public.removed_event_ids()));
  if v_answer is null then
    v_answer := public.event_felt_timeline_build(p_event_id);
  end if;
  return v_answer;
end
$$;

revoke all on function public.event_hub_summary(uuid) from public;
revoke all on function public.event_felt_towns(uuid) from public;
revoke all on function public.event_felt_timeline(uuid) from public;
grant execute on function public.event_hub_summary(uuid) to anon, authenticated;
grant execute on function public.event_felt_towns(uuid) to anon, authenticated;
grant execute on function public.event_felt_timeline(uuid) to anon, authenticated;

-- 5. Self-check -------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}';
  v_name text;
begin
  if not exists (select 1 from cron.job where cron.job.jobname = 'event_hub_refresh') then
    v_missing := v_missing || 'cron event_hub_refresh'::text;
  end if;
  if has_table_privilege('anon', 'public.event_hub_ready', 'select')
     or has_table_privilege('authenticated', 'public.event_hub_ready', 'select') then
    v_missing := v_missing || 'event_hub_ready is closed to the app'::text;
  end if;
  foreach v_name in array array['event_hub_summary(uuid)', 'event_felt_towns(uuid)', 'event_felt_timeline(uuid)'] loop
    if not has_function_privilege('anon', 'public.' || v_name, 'execute')
       or not has_function_privilege('authenticated', 'public.' || v_name, 'execute') then
      v_missing := v_missing || (v_name || ' is open to the app');
    end if;
  end loop;
  foreach v_name in array array['event_hub_summary_build(uuid)', 'event_felt_towns_build(uuid)', 'event_felt_timeline_build(uuid)', 'event_hub_refresh()'] loop
    if has_function_privilege('anon', 'public.' || v_name, 'execute')
       or has_function_privilege('authenticated', 'public.' || v_name, 'execute') then
      v_missing := v_missing || (v_name || ' is closed to the app');
    end if;
  end loop;
  if array_length(v_missing, 1) > 0 then
    raise exception '0100: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
