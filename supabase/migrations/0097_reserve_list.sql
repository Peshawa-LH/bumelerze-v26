-- 0097: a reserve copy of the regional earthquake list.
--
-- Phones ask USGS, EMSC and GEOFON directly. When an agency refuses or does
-- not answer, a phone reads that agency's part from one public file instead:
-- storage bucket public-lists, region.json. ingest-events writes it from the
-- agency records it keeps anyway (no extra request to any agency), when a
-- record changed and otherwise every 10 minutes.
--
-- Only agency data is in the file: no reports, no people, no places of people.
-- Safe to run again.

-- 1. The bucket: anyone may read the file by its address; no policy on
-- storage.objects names the bucket, so only the server can write or list.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('public-lists', 'public-lists', true, 524288, array['application/json'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 2. When the file was last written, and from which moment's records.
create table if not exists public.reserve_list_state (
  id smallint primary key default 1 check (id = 1),
  built_at timestamptz,
  written_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.reserve_list_state enable row level security;
revoke all on public.reserve_list_state from public, anon, authenticated;
grant select, insert, update on public.reserve_list_state to service_role;
insert into public.reserve_list_state (id) values (1) on conflict (id) do nothing;

-- 3. The list, or null when the file is still good. Box and window are the
-- app's own (src/features/events/config.ts). Each row: id, time (ms), lat,
-- lon, depth, magnitude, magnitude type, place, agency's last change (ms).
create or replace function public.reserve_list_build()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_built timestamptz;
  v_written timestamptz;
begin
  select s.built_at, s.written_at into v_built, v_written
    from public.reserve_list_state s where s.id = 1;
  if v_built is not null
     and v_written > v_now - interval '10 minutes'
     and not exists (
       select 1 from public.event_source_records r
        where r.provider in ('usgs', 'emsc', 'geofon')
          and r.updated_at > v_built) then
    return null;
  end if;
  return jsonb_build_object(
    'v', 1,
    'builtAt', floor(extract(epoch from v_now) * 1000)::bigint,
    'parts', (
      select jsonb_object_agg(p.provider, jsonb_build_object(
               'checkedAt', (
                 select floor(extract(epoch from h.last_ok_at) * 1000)::bigint
                   from public.feed_heartbeats h where h.provider = p.provider),
               'rows', coalesce((
                 select jsonb_agg(jsonb_build_array(
                          r.provider_event_id,
                          floor(extract(epoch from r.parsed_origin_time) * 1000)::bigint,
                          r.parsed_lat, r.parsed_lon, r.parsed_depth_km,
                          r.parsed_magnitude, r.parsed_mag_type, r.parsed_place,
                          floor(extract(epoch from r.provider_updated_at) * 1000)::bigint)
                        order by r.parsed_origin_time desc, r.provider_event_id)
                   from public.event_source_records r
                  where r.provider = p.provider
                    and r.verified_at is not null
                    and r.review_status <> 'deleted'
                    and r.parsed_magnitude is not null
                    and r.parsed_origin_time > v_now - interval '180 days'
                    and r.parsed_lat between 33.0 and 38.5
                    and r.parsed_lon between 41.0 and 48.5), '[]'::jsonb)))
        from (values ('usgs'), ('emsc'), ('geofon')) as p(provider)));
end
$$;
revoke all on function public.reserve_list_build() from public, anon, authenticated;
grant execute on function public.reserve_list_build() to service_role;

-- 4. Called after a successful upload, with the file's own builtAt: a change
-- that arrived while it was being written makes the next run write again.
create or replace function public.reserve_list_written(p_built_at bigint)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.reserve_list_state (id, built_at, written_at)
  values (1, to_timestamp(p_built_at / 1000.0), now())
  on conflict (id) do update
    set built_at = excluded.built_at, written_at = excluded.written_at
$$;
revoke all on function public.reserve_list_written(bigint) from public, anon, authenticated;
grant execute on function public.reserve_list_written(bigint) to service_role;

-- 5. The watchdog: no new file for an hour opens one warning (admin home and
-- a push); the next file closes it. ops_check_warnings() (0096) repeats the
-- push for whatever stays open.
create or replace function public.ops_check_reserve_list()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_last timestamptz;
  v_late boolean;
  v_open uuid;
  v_pushed integer := 0;
begin
  select coalesce(s.written_at, s.created_at) into v_last
    from public.reserve_list_state s where s.id = 1;
  v_late := v_last is null or v_last < now() - interval '60 minutes';
  select a.alert_id into v_open
    from public.ops_alerts a
   where a.kind = 'reserve_list' and a.closed_at is null;
  if not v_late then
    update public.ops_alerts set closed_at = now() where alert_id = v_open;
  elsif v_open is null then
    insert into public.ops_alerts (kind, message, details)
    values (
      'reserve_list',
      'The reserve copy of the earthquake list has not been written since '
        || coalesce(to_char(v_last at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC', 'it was set up') || '.',
      jsonb_build_object('provider', 'reserve_list', 'written_at', v_last));
    begin
      v_pushed := public.ops_notify_admins();
    exception when others then
      v_pushed := -1;
    end;
  end if;
  return jsonb_build_object('late', v_late, 'pushed', v_pushed);
end
$$;
revoke all on function public.ops_check_reserve_list() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where cron.job.jobname = 'ops_check_reserve_list') then
    perform cron.unschedule('ops_check_reserve_list');
  end if;
  perform cron.schedule('ops_check_reserve_list', '11,26,41,56 * * * *', $cron$select public.ops_check_reserve_list();$cron$);
end
$$;

-- 6. Self-check.
do $$
declare
  v_missing text[] := '{}';
  v_name text;
begin
  if not exists (select 1 from storage.buckets where id = 'public-lists' and public) then
    v_missing := v_missing || 'bucket public-lists'::text;
  end if;
  if not exists (select 1 from cron.job where cron.job.jobname = 'ops_check_reserve_list') then
    v_missing := v_missing || 'cron ops_check_reserve_list'::text;
  end if;
  foreach v_name in array array['reserve_list_build', 'reserve_list_written', 'ops_check_reserve_list'] loop
    if exists (
      select 1
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname = v_name
         and (has_function_privilege('anon', p.oid, 'execute')
              or has_function_privilege('authenticated', p.oid, 'execute'))
    ) then
      v_missing := v_missing || (v_name || ' is closed to the app');
    end if;
  end loop;
  if array_length(v_missing, 1) > 0 then
    raise exception '0097: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
