-- 0095: phone alerts for strong earthquakes just outside the home box.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why: an earthquake could only cause an alert when its epicentre lay inside
-- the home box (events.region_flag: 33 to 38.5 N, 41 to 48.5 E). The M5.8
-- near Van on 2026-12-19 (38.91 N) could never alert anyone, however close to
-- the edge and however early it was registered. The SHAKEmap worker already
-- has the wider rule: all of Iraq, or a footprint that reaches the home box
-- (shake_worker_wanted, 0072).
--
-- What changes: the three places that asked for region_flag now accept
-- region_flag or shake_worker_wanted():
--   1. events_alert_enqueue(): the earthquake enters the alert queue.
--   2. alert_plan_run(): it is still eligible when the queue is read.
--   3. alert_plan_event(): it counts as the mainshock, so its aftershocks are
--      held back as they are inside the box.
-- What does not change: region_flag itself and everything else that reads it;
-- who is alerted (each person's own minimum magnitude, and within 100 km or
-- an expected intensity of at least 2 at their place); the 60-minute limit;
-- the rate cap; the testers mode.
--
-- The three bodies are those of 0085 with only that condition changed.

-- 1. Into the queue ----------------------------------------------------------------------------------
create or replace function public.events_alert_enqueue()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'published'
     and new.merged_into is null
     and new.review_status <> 'deleted'
     and new.magnitude is not null
     and (new.region_flag or public.shake_worker_wanted(new.lat, new.lon, new.magnitude))
     and new.origin_time > now() - interval '6 hours'
     and not exists (select 1 from public.hidden_events h where h.event_id = new.event_id)
     and (
       tg_op = 'INSERT'
       or new.magnitude is distinct from old.magnitude
       or new.lat is distinct from old.lat
       or new.lon is distinct from old.lon
       or new.depth_km is distinct from old.depth_km
       or new.status is distinct from old.status
       or new.review_status is distinct from old.review_status
       or new.region_flag is distinct from old.region_flag
     ) then
    begin
      insert into public.alert_queue (kind, event_id) values ('event', new.event_id)
      on conflict do nothing;
    exception when others then
      raise warning 'events_alert_enqueue: % (event %)', sqlerrm, new.event_id;
    end;
  end if;
  return null;
end
$$;
revoke all on function public.events_alert_enqueue() from public, anon, authenticated;

-- 2. Who is told, and which earthquake is the mainshock ----------------------------------------------
create or replace function public.alert_plan_event(p_event uuid, p_mode text, p_run uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ev record;
  s record;
  v_band smallint;
  v_age interval;
  v_main numeric;
  v_new_main boolean;
  v_prev smallint;
  v_prev_mag numeric;
  v_kind text;
  v_supp text;
  v_recent integer;
  v_floor numeric;
  v_n integer := 0;
begin
  select e.event_id, e.origin_time, e.lat, e.lon, e.depth_km, e.magnitude
    into ev
    from public.events e
   where e.event_id = p_event;
  if not found then
    return 0;
  end if;
  v_band := public.alert_band(ev.magnitude);
  v_age := now() - ev.origin_time;
  if v_age > interval '6 hours' then
    return 0;
  end if;

  select max(m.magnitude) into v_main
    from public.events m
   where m.event_id <> ev.event_id
     and m.status = 'published'
     and m.merged_into is null
     and m.review_status <> 'deleted'
     and (m.region_flag or public.shake_worker_wanted(m.lat, m.lon, m.magnitude))
     and m.magnitude >= 5.0
     and m.origin_time < ev.origin_time
     and m.origin_time >= ev.origin_time - interval '72 hours'
     and public.alert_distance_km(m.lat, m.lon, ev.lat, ev.lon) <= 100
     and not exists (select 1 from public.hidden_events h where h.event_id = m.event_id);
  v_new_main := ev.magnitude >= 5.0 and (v_main is null or ev.magnitude >= v_main);

  for s in
    select q.push_subscription_id, q.near_min, q.other_min
      from (
        select ps.push_subscription_id,
               public.alert_context_min(ns.near_me_tier, ns.near_me_lat, ns.near_me_lon,
                                        ev.lat, ev.lon, ev.depth_km, ev.magnitude) as near_min,
               public.alert_context_min(ns.homebase_tier, ns.homebase_lat, ns.homebase_lon,
                                        ev.lat, ev.lon, ev.depth_km, ev.magnitude) as other_min
          from public.push_subscriptions ps
          join public.notification_subscriptions ns on ns.user_id = ps.user_id
         where ps.disabled_at is null
           and public.alert_user_eligible(ps.user_id, p_mode)
      ) q
     where q.near_min is not null or q.other_min is not null
     order by q.push_subscription_id
  loop
    select d.mag_band, d.magnitude into v_prev, v_prev_mag
      from public.alert_deliveries d
     where d.push_subscription_id = s.push_subscription_id
       and d.kind in ('alert', 'upgrade')
       and d.status not in ('suppressed', 'skipped')
       and (d.event_id = ev.event_id
            or d.event_id in (select x.event_id from public.events x where x.merged_into = ev.event_id))
     order by d.mag_band desc, d.created_at desc
     limit 1;
    if not found then
      v_prev := null;
      v_prev_mag := null;
    end if;
    if v_prev is not null and v_band <= v_prev then
      continue;
    end if;
    v_kind := case when v_prev is null then 'alert' else 'upgrade' end;
    if v_kind = 'alert' and v_age > interval '60 minutes' then
      continue;
    end if;

    if exists (
      select 1
        from public.alert_deliveries d
        join public.events e2 on e2.event_id = d.event_id
       where d.push_subscription_id = s.push_subscription_id
         and d.kind in ('alert', 'upgrade')
         and d.status not in ('suppressed', 'skipped')
         and e2.event_id <> ev.event_id
         and e2.merged_into is distinct from ev.event_id
         and abs(extract(epoch from (e2.origin_time - ev.origin_time))) <= 16
         and public.alert_distance_km(e2.lat, e2.lon, ev.lat, ev.lon) <= 100
    ) then
      continue;
    end if;

    v_supp := null;
    v_floor := least(coalesce(s.near_min, 99), coalesce(s.other_min, 99));
    if v_main is not null
       and ev.magnitude < v_main
       and ev.magnitude < greatest(v_main - 0.5, v_floor + 1.0) then
      v_supp := 'aftershock';
    elsif not v_new_main then
      select count(*) into v_recent
        from public.alert_deliveries d
       where d.push_subscription_id = s.push_subscription_id
         and d.kind in ('alert', 'upgrade', 'summary')
         and d.status in ('pending', 'sending', 'sent', 'retry')
         and d.created_at > now() - interval '1 hour';
      if v_recent >= 3 then
        v_supp := 'rate_cap';
      end if;
    end if;

    insert into public.alert_deliveries (
      push_subscription_id, kind, event_id, mag_band, magnitude, previous_magnitude,
      context, status, suppressed_reason, run_id
    )
    values (
      s.push_subscription_id, v_kind, ev.event_id, v_band, ev.magnitude, v_prev_mag,
      case when s.near_min is not null then 'near_me' else 'another_place' end,
      case when v_supp is null then 'pending' else 'suppressed' end,
      v_supp, p_run
    )
    on conflict do nothing;
    if found then
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$$;
revoke all on function public.alert_plan_event(uuid, text, uuid) from public, anon, authenticated;

-- 3. Reading the queue -------------------------------------------------------------------------------
create or replace function public.alert_plan_run(p_limit integer default 200)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_mode text := public.alert_mode();
  v_run uuid := gen_random_uuid();
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 500);
  q record;
  v_events integer := 0;
  v_planned integer := 0;
  v_supp integer := 0;
  v_claimed integer := 0;
  v_n integer;
  v_items jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('bumelerze_alert_plan_run'));
  insert into public.alert_runs (run_id, mode) values (v_run, v_mode);

  for q in
    select aq.queue_id, aq.event_id, aq.queued_at
      from public.alert_queue aq
     where aq.processed_at is null and aq.kind = 'event'
     order by aq.queued_at
     limit 100
  loop
    if v_mode = 'off' then
      update public.alert_queue set processed_at = now(), outcome = 'off' where queue_id = q.queue_id;
      v_events := v_events + 1;
      continue;
    end if;
    if not exists (
      select 1 from public.events e
       where e.event_id = q.event_id
         and e.status = 'published' and e.merged_into is null
         and e.review_status <> 'deleted' and e.magnitude is not null and (e.region_flag or public.shake_worker_wanted(e.lat, e.lon, e.magnitude))
         and not exists (select 1 from public.hidden_events h where h.event_id = e.event_id)
    ) then
      update public.alert_queue set processed_at = now(), outcome = 'not_eligible' where queue_id = q.queue_id;
      v_events := v_events + 1;
      continue;
    end if;
    if exists (select 1 from public.events e where e.event_id = q.event_id and e.origin_time < now() - interval '6 hours') then
      update public.alert_queue set processed_at = now(), outcome = 'stale' where queue_id = q.queue_id;
      v_events := v_events + 1;
      continue;
    end if;
    if not public.alert_event_confirmed(q.event_id) then
      if q.queued_at < now() - interval '60 minutes' then
        update public.alert_queue set processed_at = now(), outcome = 'unconfirmed' where queue_id = q.queue_id;
        v_events := v_events + 1;
      end if;
      continue;
    end if;
    v_n := public.alert_plan_event(q.event_id, v_mode, v_run);
    v_planned := v_planned + v_n;
    update public.alert_queue set processed_at = now(), outcome = 'planned' where queue_id = q.queue_id;
    v_events := v_events + 1;
  end loop;

  for q in
    select aq.queue_id, aq.user_id
      from public.alert_queue aq
     where aq.processed_at is null and aq.kind = 'test'
     order by aq.queued_at
     limit 100
  loop
    insert into public.alert_deliveries (push_subscription_id, kind, status, run_id)
    select ps.push_subscription_id, 'test', 'pending', v_run
      from public.push_subscriptions ps
     where ps.user_id = q.user_id and ps.disabled_at is null;
    get diagnostics v_n = row_count;
    v_planned := v_planned + v_n;
    update public.alert_queue set processed_at = now(), outcome = 'tested' where queue_id = q.queue_id;
  end loop;

  update public.alert_deliveries d
     set status = 'skipped'
   where d.kind in ('alert', 'upgrade')
     and (d.status in ('pending', 'retry') or (d.status = 'suppressed' and d.summarized_by is null))
     and exists (select 1 from public.hidden_events h where h.event_id = d.event_id);

  if v_mode <> 'off' then
    v_planned := v_planned + public.alert_plan_summaries(v_mode, v_run);
  end if;

  select count(*) into v_supp from public.alert_deliveries d where d.run_id = v_run and d.status = 'suppressed';

  update public.alert_deliveries d
     set status = 'skipped'
   where d.status in ('pending', 'retry')
     and d.kind <> 'test'
     and exists (
       select 1 from public.push_subscriptions ps
        where ps.push_subscription_id = d.push_subscription_id
          and not public.alert_user_eligible(ps.user_id, v_mode)
     );
  update public.alert_deliveries d
     set status = 'skipped'
   where d.status in ('pending', 'retry', 'sending')
     and d.created_at < now() - interval '30 minutes';
  update public.alert_deliveries d
     set status = 'failed', last_error = coalesce(d.last_error, 'no answer from the sender')
   where d.status = 'sending'
     and d.claimed_at < now() - interval '5 minutes'
     and d.attempts >= 3;

  with c as (
    select d.delivery_id
      from public.alert_deliveries d
      join public.push_subscriptions ps on ps.push_subscription_id = d.push_subscription_id
     where ps.disabled_at is null
       and (d.status = 'pending'
            or (d.status = 'retry' and d.next_attempt_at <= now())
            or (d.status = 'sending' and d.claimed_at < now() - interval '5 minutes'))
     order by d.created_at
     limit v_limit
     for update of d skip locked
  )
  update public.alert_deliveries d
     set status = 'sending', claimed_at = now(), attempts = d.attempts + 1, run_id = v_run
    from c
   where d.delivery_id = c.delivery_id;
  get diagnostics v_claimed = row_count;

  if v_events = 0 and v_planned = 0 and v_claimed = 0 then
    delete from public.alert_runs where run_id = v_run;
    return jsonb_build_object('run_id', null, 'mode', v_mode, 'deliveries', '[]'::jsonb);
  end if;

  update public.alert_runs
     set events = v_events, planned = v_planned, suppressed = v_supp, claimed = v_claimed
   where run_id = v_run;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', d.delivery_id,
           'kind', d.kind,
           'locale', coalesce(ps.locale, ns.language, 'en'),
           'context', d.context,
           'target', case ps.kind
             when 'web' then jsonb_build_object('kind', 'web', 'endpoint', ps.endpoint, 'p256dh', ps.p256dh, 'auth', ps.auth)
             else jsonb_build_object('kind', 'expo', 'token', ps.expo_token)
           end,
           'event', case when e.event_id is null then null else jsonb_build_object(
             'id', e.bumelerze_id,
             'magnitude', d.magnitude,
             'origin_time', e.origin_time,
             'lat', e.lat,
             'lon', e.lon,
             'depth_km', e.depth_km
           ) end,
           'previous_magnitude', d.previous_magnitude,
           'summary_count', d.summary_count,
           'attempt', d.attempts
         ) order by d.created_at), '[]'::jsonb)
    into v_items
    from public.alert_deliveries d
    join public.push_subscriptions ps on ps.push_subscription_id = d.push_subscription_id
    left join public.notification_subscriptions ns on ns.user_id = ps.user_id
    left join public.events e on e.event_id = d.event_id
   where d.run_id = v_run and d.status = 'sending';

  return jsonb_build_object('run_id', v_run, 'mode', v_mode, 'deliveries', v_items);
end
$$;
revoke all on function public.alert_plan_run(integer) from public, anon, authenticated;
grant execute on function public.alert_plan_run(integer) to service_role;

-- Self-check ---------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}';
  v_name text;
begin
  if not public.shake_worker_wanted(38.91, 43.7259, 5.8) then
    v_missing := v_missing || 'shake_worker_wanted() accepts the M5.8 near Van'::text;
  end if;
  foreach v_name in array array['events_alert_enqueue', 'alert_plan_event', 'alert_plan_run'] loop
    if not exists (
      select 1
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname = v_name
         and p.prosecdef
         and p.prosrc like '%region_flag or public.shake_worker_wanted(%'
    ) then
      v_missing := v_missing || v_name;
    end if;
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
    raise exception '0095: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
