-- 0093: a felt report sent without any location stays off the felt map until its town is named.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why (first-visitor walk 2026-12-21, finding F-1, owner option A). The
-- one-tap felt report never waits for a location. Without location access
-- and without a town the person chose, the app used the silent fallback
-- town (Hawler) and sent the report as manual, so the felt map counted it
-- at the Hawler point as if the person had named it. On 2026-12-21 all 4
-- live manual reports sat on that point; they cannot be told apart and stay
-- as they are.
--
-- 1. location_quality may also be default: the app sends it when there is
--    no location fix, the person never chose a place and the place is the
--    untouched fallback. Such a report is counted everywhere people are
--    counted (event hub, surge, review); the felt map and its shaking
--    estimate leave it out (aggregate-felt-cells, redeployed with this).
--    Crowd detection already counts gps reports only.
-- 2. set_felt_report_place(report, lat, lon): the report's own account
--    names the town later, from the screen after sending. Only a default
--    report, only once (it becomes manual), not withdrawn or excluded, and
--    within a day of sending. The 0083 trigger rounds the point as on
--    insert; the event's felt cells are queued for a refresh (0085).
-- 3. A check at the end fails the whole paste when a part is missing.
--
-- Needs 0064 (withdrawn_at), 0079 (owns_felt_report), 0083 (rounding
-- trigger), 0085 (felt_cells_refresh), 0086 (excluded_at) as applied live.

-- 1. The third quality ------------------------------------------------------------------------------
alter table public.felt_reports drop constraint if exists felt_reports_location_quality_check;
alter table public.felt_reports add constraint felt_reports_location_quality_check
  check (location_quality in ('gps', 'manual', 'default'));

comment on column public.felt_reports.location_quality is
  'gps: a device fix (rounded to about 100 m). manual: a place the person chose, or the town of an earlier fix. default: no fix and no choice, the fallback town only (counted, never mapped, 0093).';

-- 2. Naming the town later --------------------------------------------------------------------------
create or replace function public.set_felt_report_place(p_report_id uuid, p_lat double precision, p_lon double precision)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row record;
begin
  if p_report_id is null or not public.owns_felt_report(p_report_id, null) then
    raise exception 'set_felt_report_place: not_found' using errcode = 'P0002';
  end if;
  if p_lat is null or p_lon is null or p_lat = 'NaN'::double precision or p_lon = 'NaN'::double precision
     or p_lat < -90 or p_lat > 90 or p_lon < -180 or p_lon > 180 then
    raise exception 'set_felt_report_place: invalid' using errcode = '22023';
  end if;

  select r.report_id, r.event_id, r.location_quality, r.withdrawn_at, r.excluded_at, r.submitted_at
    into v_row
    from public.felt_reports r
   where r.report_id = p_report_id
   for update;

  if v_row.location_quality <> 'default' then
    raise exception 'set_felt_report_place: not_default' using errcode = '22023';
  end if;
  if v_row.withdrawn_at is not null or v_row.excluded_at is not null then
    raise exception 'set_felt_report_place: not_open' using errcode = '22023';
  end if;
  if v_row.submitted_at < now() - interval '1 day' then
    raise exception 'set_felt_report_place: too_late' using errcode = '22023';
  end if;

  update public.felt_reports
     set lat = p_lat, lon = p_lon, location_quality = 'manual'
   where report_id = p_report_id;

  if v_row.event_id is not null then
    insert into public.felt_cells_refresh (event_id, requested_at)
    values (v_row.event_id, now())
    on conflict (event_id) do update set requested_at = excluded.requested_at;
  end if;

  return jsonb_build_object('report_id', p_report_id, 'location_quality', 'manual');
end
$$;

revoke all on function public.set_felt_report_place(uuid, double precision, double precision) from public, anon;
grant execute on function public.set_felt_report_place(uuid, double precision, double precision) to authenticated;

comment on function public.set_felt_report_place(uuid, double precision, double precision) is
  'The report''s own account names the town of a default felt report (once, within a day; it becomes manual and is mapped). 0093.';

-- 3. Check ------------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := array[]::text[];
begin
  if not exists (
    select 1 from pg_constraint c
     where c.conrelid = 'public.felt_reports'::regclass
       and c.conname = 'felt_reports_location_quality_check'
       and position('''default''' in pg_get_constraintdef(c.oid)) > 0
       and position('''manual''' in pg_get_constraintdef(c.oid)) > 0
       and position('''gps''' in pg_get_constraintdef(c.oid)) > 0
  ) then
    v_missing := v_missing || 'quality check'::text;
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.set_felt_report_place(uuid, double precision, double precision)')
       and p.prosecdef
       and position('owns_felt_report(p_report_id, null)' in p.prosrc) > 0
       and position('location_quality <> ''default''' in p.prosrc) > 0
       and position('interval ''1 day''' in p.prosrc) > 0
       and position('felt_cells_refresh' in p.prosrc) > 0
  ) then
    v_missing := v_missing || 'set_felt_report_place'::text;
  end if;
  if has_function_privilege('anon', 'public.set_felt_report_place(uuid, double precision, double precision)', 'execute')
     or not has_function_privilege('authenticated', 'public.set_felt_report_place(uuid, double precision, double precision)', 'execute') then
    v_missing := v_missing || 'grants'::text;
  end if;
  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.felt_reports'::regclass
       and t.tgname = 'felt_reports_round_location'
       and t.tgenabled = 'O'
  ) then
    v_missing := v_missing || 'rounding trigger'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0093: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
