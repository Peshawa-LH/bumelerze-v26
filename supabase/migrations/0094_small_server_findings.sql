-- 0094: three small server findings (status check 2026-12-15: S-06, S-10, S-11; owner 2026-12-22).
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- 1. S-06. An earthquake the team removed ("not a real earthquake" or
--    "other", 0085) was left out by the current app only; the API still
--    served it. removed_event_ids() lists them (the same ids are public in
--    home_extras()); the read rules of events, event_source_records,
--    shakemap_products and felt_cells leave them out (the two public views
--    run with the reader's rights and follow), and event_hub_summary,
--    event_felt_towns and event_felt_timeline answer as for an unknown
--    earthquake. A hidden duplicate stays readable: the link to the card
--    that stays needs its row. Admin screens, the feed and the SHAKEmap
--    worker use server rights and are not affected; Show again deletes the
--    hidden row and everything returns. Comments and posts already written
--    there stay stored and readable (0085).
--    The list is read once per query (a scalar subquery), not once per row.
-- 2. S-10. The felt comment was also kept inside
--    felt_report_details.raw_answers, which stays when an account is
--    deleted. A trigger drops that key before a row is stored, so installed
--    app copies are covered too. The comment itself lives in felt_comments
--    (deleted with the account). Stored rows lose the key as well.
-- 3. S-11. The review's repeat warning counted by the device id, which the
--    client chooses. It now looks at the same phone or the same person (the
--    session or account); the rules stay (three in 24 hours, or two for one
--    earthquake). Same signature, so admin_felt_reports and
--    admin_tool_counts are unchanged. p_devices still names the phones of a
--    list page; the people on those phones are read with all their reports.
-- 4. A check at the end fails the whole paste when a part is missing.
--
-- Not changed: S-09 (the photo path holds the account id) is accepted until
-- a second person gets a rank that may moderate photos or review reports.
--
-- Needs 0064 (felt_cell_is_latest), 0077, 0085, 0086 as applied live. The
-- replaced functions are their 0086 bodies plus the parts above.

-- 1. Removed earthquakes leave the public reads -----------------------------------------------------
create or replace function public.removed_event_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(h.event_id), '{}'::uuid[])
    from public.hidden_events h
   where h.reason <> 'duplicate'
$$;
revoke all on function public.removed_event_ids() from public;
grant execute on function public.removed_event_ids() to anon, authenticated;

drop policy if exists events_public_select on public.events;
create policy events_public_select on public.events
  for select to anon, authenticated
  using (status <> 'unconfirmed' and not (event_id = any ((select public.removed_event_ids())::uuid[])));

drop policy if exists event_source_records_public_select on public.event_source_records;
create policy event_source_records_public_select on public.event_source_records
  for select to anon, authenticated
  using (review_status <> 'deleted' and not (event_id = any ((select public.removed_event_ids())::uuid[])));

drop policy if exists shakemap_products_public_select on public.shakemap_products;
create policy shakemap_products_public_select on public.shakemap_products
  for select to anon, authenticated
  using (not (event_id = any ((select public.removed_event_ids())::uuid[])));

drop policy if exists felt_cells_public_select on public.felt_cells;
create policy felt_cells_public_select on public.felt_cells
  for select to anon, authenticated
  using (n_reports >= 3
         and not (event_id = any ((select public.removed_event_ids())::uuid[]))
         and public.felt_cell_is_latest(event_id, geohash, version));

create or replace function public.event_hub_summary(p_event_id uuid)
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

create or replace function public.event_felt_towns(p_event_id uuid)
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

create or replace function public.event_felt_timeline(p_event_id uuid)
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

-- 2. The comment is not kept inside the answers -----------------------------------------------------
create or replace function public.felt_details_drop_comment()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if jsonb_typeof(new.raw_answers) = 'object' then
    new.raw_answers := new.raw_answers - 'comment';
  end if;
  return new;
end
$$;
revoke all on function public.felt_details_drop_comment() from public, anon, authenticated;
drop trigger if exists felt_report_details_drop_comment on public.felt_report_details;
create trigger felt_report_details_drop_comment
  before insert or update of raw_answers on public.felt_report_details
  for each row execute function public.felt_details_drop_comment();

update public.felt_report_details
   set raw_answers = raw_answers - 'comment'
 where jsonb_typeof(raw_answers) = 'object'
   and jsonb_exists(raw_answers, 'comment');

-- 3. The repeat warning: same phone or same person --------------------------------------------------
create or replace function public.felt_review_set(p_devices text[] default null)
returns table (
  report_id uuid,
  submitted_at timestamptz,
  device_id text,
  event_id uuid,
  excluded_at timestamptz,
  warnings text[]
)
language sql
stable
security definer
set search_path = public, pg_temp
set work_mem = '32MB'
as $$
  with people as (
    select coalesce(array_agg(distinct fr.user_id), '{}'::uuid[]) as ids
      from public.felt_reports fr
     where p_devices is not null
       and fr.device_id = any (p_devices)
       and fr.user_id is not null
  ),
  scope as (
    select fr.report_id, fr.device_id, fr.user_id, fr.event_id, fr.submitted_at, fr.withdrawn_at, fr.excluded_at,
           fr.cartoon_level, fr.lat, fr.lon
      from public.felt_reports fr
     where p_devices is null
       and fr.submitted_at > now() - interval '31 days'
    union all
    select fr.report_id, fr.device_id, fr.user_id, fr.event_id, fr.submitted_at, fr.withdrawn_at, fr.excluded_at,
           fr.cartoon_level, fr.lat, fr.lon
      from public.felt_reports fr
     where p_devices is not null
       and (fr.device_id = any (p_devices) or fr.user_id = any ((select people.ids from people)::uuid[]))
       and fr.submitted_at > now() - interval '31 days'
  ),
  base as (
    select x.*,
           lag(x.submitted_at, 1) over w as lag1,
           lag(x.submitted_at, 2) over w as lag2,
           lead(x.submitted_at, 1) over w as lead1,
           lead(x.submitted_at, 2) over w as lead2,
           lag(x.submitted_at, 1) over p as plag1,
           lag(x.submitted_at, 2) over p as plag2,
           lead(x.submitted_at, 1) over p as plead1,
           lead(x.submitted_at, 2) over p as plead2
      from scope x
    window w as (partition by x.device_id order by x.submitted_at, x.report_id),
           p as (partition by x.user_id, case when x.user_id is null then x.device_id end
                 order by x.submitted_at, x.report_id)
  ),
  same as (
    select o.device_id, o.event_id
      from public.felt_reports o
     where o.event_id in (
             select x.event_id from public.felt_reports x
              where x.event_id is not null
                and x.withdrawn_at is null
                and x.submitted_at > now() - interval '30 days'
                and (p_devices is null or x.device_id = any (p_devices)))
       and (p_devices is null or o.device_id = any (p_devices))
     group by o.device_id, o.event_id
    having count(*) >= 2
  ),
  same_person as (
    select o.user_id, o.event_id
      from public.felt_reports o
     where o.user_id is not null
       and o.event_id in (
             select x.event_id from public.felt_reports x
              where x.event_id is not null
                and x.withdrawn_at is null
                and x.submitted_at > now() - interval '30 days'
                and (p_devices is null or x.device_id = any (p_devices)))
       and (p_devices is null or o.user_id = any ((select people.ids from people)::uuid[]))
     group by o.user_id, o.event_id
    having count(*) >= 2
  )
  select r.report_id, r.submitted_at, r.device_id, r.event_id, r.excluded_at,
         array_remove(array[
           case when r.cartoon_level >= 2
                 and e.magnitude is not null
                 and d.km > 100
                 and (2.085 + 1.428 * h.p_mag
                      - 1.402 * ln(sqrt(greatest(h.p_rhyp_km, 0.1) ^ 2 + (-0.209 + 2.042 * exp(h.p_mag - 5)) ^ 2))
                      + case when h.p_rhyp_km > 50 then 0.078 * ln(h.p_rhyp_km / 50) else 0 end) < 2.0
                then 'far' end,
           case when m.device_id is not null
                  or mp.user_id is not null
                  or r.submitted_at - r.lag2 <= interval '24 hours'
                  or r.lead2 - r.submitted_at <= interval '24 hours'
                  or r.lead1 - r.lag1 <= interval '24 hours'
                  or r.submitted_at - r.plag2 <= interval '24 hours'
                  or r.plead2 - r.submitted_at <= interval '24 hours'
                  or r.plead1 - r.plag1 <= interval '24 hours'
                then 'repeat' end
         ], null)
    from base r
    left join same m on m.device_id = r.device_id and m.event_id = r.event_id
    left join same_person mp on mp.user_id = r.user_id and mp.event_id = r.event_id
    left join public.events e on e.event_id = r.event_id and r.cartoon_level >= 2
    cross join lateral (
      select v.p_lat1, v.p_lon1, v.p_lat2, v.p_lon2,
             case when e.magnitude is null then null
                  when abs(v.p_lat1 - v.p_lat2) + abs(v.p_lon1 - v.p_lon2) <= 0.89 then 0
                  else 2 * 6371.0088 * asin(least(1, sqrt(
    power(sin(radians(v.p_lat2 - v.p_lat1) / 2), 2)
    + cos(radians(v.p_lat1)) * cos(radians(v.p_lat2)) * power(sin(radians(v.p_lon2 - v.p_lon1) / 2), 2)
  ))) end as km
        from (select r.lat::double precision as p_lat1, r.lon::double precision as p_lon1,
                     e.lat::double precision as p_lat2, e.lon::double precision as p_lon2) v
    ) d
    cross join lateral (
      select e.magnitude::double precision as p_mag,
             sqrt(power(d.km, 2) + power(coalesce(e.depth_km, 10)::double precision, 2)) as p_rhyp_km
    ) h
   where r.withdrawn_at is null
     and r.submitted_at > now() - interval '30 days'
$$;
revoke all on function public.felt_review_set(text[]) from public, anon, authenticated;

-- 4. Check ------------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := array[]::text[];
  v_table text;
  v_fn text;
begin
  foreach v_table in array array['events', 'event_source_records', 'shakemap_products', 'felt_cells'] loop
    if (select count(*) from pg_policies q
         where q.schemaname = 'public' and q.tablename = v_table and q.cmd = 'SELECT') <> 1
       or not exists (
         select 1 from pg_policies q
          where q.schemaname = 'public' and q.tablename = v_table
            and q.policyname = v_table || '_public_select'
            and position('removed_event_ids()' in q.qual) > 0
       ) then
      v_missing := v_missing || ('read rule of ' || v_table)::text;
    end if;
  end loop;
  if not has_function_privilege('anon', 'public.removed_event_ids()', 'execute')
     or not has_function_privilege('authenticated', 'public.removed_event_ids()', 'execute') then
    v_missing := v_missing || 'removed_event_ids grants'::text;
  end if;
  foreach v_fn in array array['event_hub_summary(uuid)', 'event_felt_towns(uuid)', 'event_felt_timeline(uuid)'] loop
    if not exists (
         select 1 from pg_proc p
          where p.oid = to_regprocedure('public.' || v_fn)
            and p.prosecdef
            and position('removed_event_ids()' in p.prosrc) > 0
            and position('r.excluded_at is null' in p.prosrc) > 0)
       or not has_function_privilege('anon', 'public.' || v_fn, 'execute') then
      v_missing := v_missing || v_fn::text;
    end if;
  end loop;
  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.felt_report_details'::regclass
       and t.tgname = 'felt_report_details_drop_comment'
       and t.tgfoid = to_regprocedure('public.felt_details_drop_comment()')
       and t.tgenabled = 'O'
       and (t.tgtype & 2) = 2
       and (t.tgtype & 20) = 20
  ) then
    v_missing := v_missing || 'comment trigger'::text;
  end if;
  if exists (select 1 from public.felt_report_details d
              where jsonb_typeof(d.raw_answers) = 'object' and jsonb_exists(d.raw_answers, 'comment')) then
    v_missing := v_missing || 'stored comment keys'::text;
  end if;
  if not exists (
       select 1 from pg_proc p
        where p.oid = to_regprocedure('public.felt_review_set(text[])')
          and p.prosecdef
          and position('same_person' in p.prosrc) > 0
          and position('partition by x.user_id' in p.prosrc) > 0)
     or has_function_privilege('anon', 'public.felt_review_set(text[])', 'execute')
     or has_function_privilege('authenticated', 'public.felt_review_set(text[])', 'execute') then
    v_missing := v_missing || 'felt_review_set'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0094: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
