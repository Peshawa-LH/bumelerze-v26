-- 0101: a changed answer replaces the first one.
--
-- Review of the felt report, 2026-12-24: a phone has one live report per
-- earthquake (felt_reports_device_event_live_uq, 0064), so a second answer
-- was refused while the phone showed it as sent. The first tap counted, a
-- correction never did. Now the newest answer counts:
--   1. felt_reports_server_times(): the 0086 body plus one step at the end.
--      The older live report of the same phone AND the same account for the
--      earthquake is withdrawn (kept, not counted). An older answer that
--      arrives late, after a newer one, is stored as withdrawn itself. A
--      report the review took out stays out: the mark moves to the new one.
--      Another account cannot do this by naming the phone.
--   2. assign_unassigned_felt_reports(): the 0099 body; of several reports
--      sent before the earthquake was known, the newest is linked (before:
--      the one with the smallest random id).
--
-- Needs 0064, 0086 and 0099. Safe to run again.

-- 1. The newest answer counts -----------------------------------------------------------------------
create or replace function public.felt_reports_server_times()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_target uuid;
  v_status text;
  v_review text;
  v_magnitude numeric;
  v_merged_into uuid;
  v_origin timestamptz;
  v_hidden_reason text;
  v_kept uuid;
  v_old record;
begin
  new.submitted_at := now();
  new.excluded_at := null;
  new.excluded_by := null;
  new.excluded_reason := null;
  new.excluded_note := null;
  new.withdrawn_at := null;
  new.withdrawn_by := null;
  new.restored_at := null;
  if new.created_at is null or new.created_at > now() then
    new.created_at := now();
  elsif new.created_at < now() - interval '2 days' then
    new.created_at := now() - interval '2 days';
  end if;
  if new.user_id is null and v_uid is not null then
    new.user_id := v_uid;
  end if;
  if new.event_id is not null then
    select e.event_id, e.status, e.review_status, e.magnitude, e.merged_into, e.origin_time
      into v_target, v_status, v_review, v_magnitude, v_merged_into, v_origin
      from public.events e
     where e.event_id = new.event_id;
    if v_target is not null and v_merged_into is not null then
      select e.event_id, e.status, e.review_status, e.magnitude, e.origin_time
        into v_target, v_status, v_review, v_magnitude, v_origin
        from public.events e
       where e.event_id = v_merged_into;
    end if;
    for v_hop in 1..3 loop
      exit when v_target is null;
      select h.reason, h.kept_event_id into v_hidden_reason, v_kept
        from public.hidden_events h
       where h.event_id = v_target;
      exit when not found;
      if v_hidden_reason = 'duplicate' and v_hop < 3 then
        select e.event_id, e.status, e.review_status, e.magnitude, e.merged_into, e.origin_time
          into v_target, v_status, v_review, v_magnitude, v_merged_into, v_origin
          from public.events e
         where e.event_id = v_kept;
        if v_target is not null and v_merged_into is not null then
          select e.event_id, e.status, e.review_status, e.magnitude, e.origin_time
            into v_target, v_status, v_review, v_magnitude, v_origin
            from public.events e
           where e.event_id = v_merged_into;
        end if;
        if v_review = 'deleted' then
          v_target := null;
        end if;
      else
        v_target := null;
      end if;
    end loop;
    if v_target is null
       or coalesce(v_status, '') not in ('published', 'possible', 'unconfirmed')
       or (v_status = 'unconfirmed' and (v_review = 'deleted' or v_magnitude is null))
       or v_origin is null
       or new.created_at < v_origin - interval '10 minutes' then
      new.event_id := null;
    else
      new.event_id := v_target;
    end if;
  end if;
  if new.event_id is not null and new.user_id is not null then
    select r.report_id, r.created_at, r.excluded_at, r.excluded_by, r.excluded_reason, r.excluded_note
      into v_old
      from public.felt_reports r
     where r.device_id = new.device_id
       and r.event_id = new.event_id
       and r.user_id = new.user_id
       and r.withdrawn_at is null
       and r.report_id <> new.report_id
     for update;
    if found then
      if v_old.created_at > new.created_at then
        new.withdrawn_at := now();
        new.withdrawn_by := new.user_id;
      else
        new.excluded_at := v_old.excluded_at;
        new.excluded_by := v_old.excluded_by;
        new.excluded_reason := v_old.excluded_reason;
        new.excluded_note := v_old.excluded_note;
        update public.felt_reports
           set withdrawn_at = now(), withdrawn_by = new.user_id
         where report_id = v_old.report_id;
      end if;
    end if;
  end if;
  return new;
end
$$;

-- 2. Reports sent before the earthquake was known ---------------------------------------------------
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
      fr.created_at,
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
    select report_id, device_id, event_id, created_at from candidates where rn = 1
  ),
  chosen as (
    select report_id, event_id
    from (
      select report_id, event_id,
        row_number() over (
          partition by device_id, event_id order by created_at desc, report_id desc
        ) as device_event_rn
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

revoke all on function public.felt_reports_server_times() from public, anon, authenticated;
revoke all on function public.assign_unassigned_felt_reports() from public, anon, authenticated;
grant execute on function public.assign_unassigned_felt_reports() to service_role;

-- 3. Self-check ------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}';
begin
  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.felt_reports'::regclass
       and t.tgname = 'felt_reports_server_times' and t.tgenabled <> 'D'
  ) then
    v_missing := v_missing || 'trigger felt_reports_server_times'::text;
  end if;
  if to_regclass('public.felt_reports_device_event_live_uq') is null then
    v_missing := v_missing || 'one live report per phone and earthquake'::text;
  end if;
  if has_function_privilege('anon', 'public.assign_unassigned_felt_reports()', 'execute')
     or has_function_privilege('authenticated', 'public.assign_unassigned_felt_reports()', 'execute') then
    v_missing := v_missing || 'assign_unassigned_felt_reports is closed to the app'::text;
  end if;
  if array_length(v_missing, 1) > 0 then
    raise exception '0101: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
