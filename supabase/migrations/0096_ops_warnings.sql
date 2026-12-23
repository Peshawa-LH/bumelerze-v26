-- 0096: warnings about the SHAKEmap worker that are hard to miss.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why: on 2026-12-20 the GitHub token expired. The warning opened and one
-- push was sent, once, with a six-hour life; starts then waited up to six
-- hours after the new token was saved. Nothing would warn if starts worked
-- and maps stopped coming.
--
-- What it does:
--   1. The end date of the token is read from GitHub's answer to every
--      successful start and stored: the date only, never the token.
--   2. ops_check_warnings(), cron every 15 minutes:
--      a. github_token: a warning from 30 days before the end, with a push at
--         30, 7 and 1 days. It closes when a token with a later end date has
--         answered.
--      b. maps_missing: an earthquake that should have a map has none 2 hours
--         after it was registered or last changed. 620 of 620 had one within
--         47 minutes in the 30 days before this file.
--      c. Repeat: while a warning is open, a push every 12 hours (the token
--         reminder only in its last day). send-alerts lets it wait 12 hours
--         for a phone that is off.
--   3. A new token in Vault (its updated_at changed) is tried within a
--      minute, whatever the failures before it, and refreshes the end date.
--   4. admin_source_status() also returns the end date and the number of
--      overdue maps.
--
-- dispatch_shake_worker() and admin_source_status() are the 0072 bodies with
-- those parts added; every other rule of 0070 and 0072 is unchanged.
--
-- Needs 0067, 0070, 0072 and 0085 (hidden_events).

-- 1. State -------------------------------------------------------------------------------------------
alter table public.worker_dispatch_state add column if not exists token_expires_at timestamptz;
alter table public.worker_dispatch_state add column if not exists token_saved_at timestamptz;

-- GitHub writes 2027-12-20 23:00:00 UTC. Anything unreadable counts as unknown.
create or replace function public.github_token_expiry(p_text text)
returns timestamptz
language plpgsql
stable
set search_path = public, pg_temp
as $$
begin
  return nullif(btrim(p_text), '')::timestamptz;
exception when others then
  return null;
end
$$;
revoke all on function public.github_token_expiry(text) from public, anon, authenticated;

-- 2. Maps that are overdue ------------------------------------------------------------------------------
-- The worker's own selection (registry_catchup.py): published, not merged,
-- not deleted, not hidden, inside the map rule. updated_at counts too, so an
-- earthquake that only became one we map a moment ago is not late already.
create or replace function public.shake_maps_overdue()
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::integer
    from public.events e
   where e.status = 'published'
     and e.merged_into is null
     and e.review_status <> 'deleted'
     and e.magnitude is not null
     and e.origin_time > now() - interval '14 days'
     and greatest(e.created_at, e.updated_at) < now() - interval '2 hours'
     and public.shake_worker_wanted(e.lat, e.lon, e.magnitude)
     and not exists (select 1 from public.hidden_events h where h.event_id = e.event_id)
     and not exists (
       select 1 from public.shakemap_products p
        where p.event_id = e.event_id and p.producer = 'bumelerze')
$$;
revoke all on function public.shake_maps_overdue() from public, anon, authenticated;

-- 3. The checks -------------------------------------------------------------------------------------------
-- One push at the end, at most one per device and hour (0070): it says that
-- something needs attention, the admin home says what. A failure to queue it
-- never undoes the warning; a reminder that was not queued is tried again.
create or replace function public.ops_check_warnings()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_expires timestamptz;
  v_stage integer;
  v_told integer;
  v_open uuid;
  v_overdue integer;
  v_token_due boolean := false;
  v_due boolean := false;
  v_pushed integer := 0;
begin
  select s.token_expires_at into v_expires from public.worker_dispatch_state s where s.id = 1;
  v_stage := case
               when v_expires is null then null
               when v_expires <= now() + interval '1 day' then 1
               when v_expires <= now() + interval '7 days' then 7
               when v_expires <= now() + interval '30 days' then 30
             end;
  select a.alert_id, (a.details ->> 'told_stage')::integer into v_open, v_told
    from public.ops_alerts a
   where a.kind = 'github_token' and a.closed_at is null;
  if v_stage is null then
    update public.ops_alerts set closed_at = now() where alert_id = v_open;
  else
    if v_open is null then
      insert into public.ops_alerts (kind, message, details)
      values (
        'github_token',
        'The GitHub token that starts the SHAKEmap worker ends on '
          || to_char(v_expires at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC.',
        jsonb_build_object('provider', 'github', 'expires_at', v_expires))
      returning alert_id into v_open;
    end if;
    update public.ops_alerts
       set details = details || jsonb_build_object('stage', v_stage)
     where alert_id = v_open;
    v_token_due := v_told is null or v_stage < v_told;
  end if;

  v_overdue := public.shake_maps_overdue();
  v_open := null;
  select a.alert_id into v_open
    from public.ops_alerts a
   where a.kind = 'maps_missing' and a.closed_at is null;
  if v_overdue = 0 then
    update public.ops_alerts set closed_at = now() where alert_id = v_open;
  elsif v_open is null then
    insert into public.ops_alerts (kind, message, details)
    values (
      'maps_missing',
      'Earthquakes without a SHAKEmap after more than 2 hours: ' || v_overdue || '.',
      jsonb_build_object('provider', 'shake_worker', 'count', v_overdue));
    v_due := true;
  else
    update public.ops_alerts
       set details = details || jsonb_build_object('count', v_overdue)
     where alert_id = v_open
       and details ->> 'count' is distinct from v_overdue::text;
  end if;

  if exists (
       select 1 from public.ops_alerts a
        where a.closed_at is null
          and a.opened_at <= now() - interval '12 hours'
          and (a.kind <> 'github_token' or a.details ->> 'stage' = '1'))
     and not exists (
       select 1 from public.alert_deliveries d
        where d.kind = 'ops' and d.created_at > now() - interval '12 hours') then
    v_due := true;
  end if;

  if v_due or v_token_due then
    begin
      v_pushed := public.ops_notify_admins();
      if v_token_due and v_pushed > 0 then
        update public.ops_alerts
           set details = details || jsonb_build_object('told_stage', v_stage)
         where kind = 'github_token' and closed_at is null;
      end if;
    exception when others then
      v_pushed := -1;
    end;
  end if;
  return jsonb_build_object('token_stage', v_stage, 'maps_overdue', v_overdue, 'pushed', v_pushed);
end
$$;
revoke all on function public.ops_check_warnings() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where cron.job.jobname = 'ops_check_warnings') then
    perform cron.unschedule('ops_check_warnings');
  end if;
  perform cron.schedule('ops_check_warnings', '7,22,37,52 * * * *', $cron$select public.ops_check_warnings();$cron$);
end
$$;

-- 4. The dispatcher: end date and new token (0072 body) ----------------------------------------------------
create or replace function public.dispatch_shake_worker()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s public.worker_dispatch_state;
  v_found boolean := false;
  v_status integer;
  v_body text;
  v_error text;
  v_token text;
  v_request bigint;
  v_wait interval;
  v_expires text;
  v_saved_at timestamptz;
begin
  select * into s from public.worker_dispatch_state where id = 1 for update;
  if not found then
    return 'no state row';
  end if;

  if s.last_outcome = 'sent' and s.last_request_id is not null then
    select r.status_code, left(coalesce(r.content, r.error_msg, ''), 200),
           (select h.value from jsonb_each_text(coalesce(r.headers, '{}'::jsonb)) h
             where lower(h.key) = 'github-authentication-token-expiration' limit 1)
      into v_status, v_body, v_expires
      from net._http_response r
     where r.id = s.last_request_id;
    v_found := found;
    if v_found and v_status between 200 and 299 then
      update public.worker_dispatch_state
         set last_status = v_status, last_outcome = 'ok', last_error = null,
             failures = 0, last_answer_at = now(), updated_at = now(),
             token_expires_at = public.github_token_expiry(v_expires)
       where id = 1
      returning * into s;
      update public.ops_alerts
         set closed_at = now(),
             details = details || jsonb_build_object('recovered_at', now())
       where kind = 'shake_dispatch'
         and closed_at is null;
    elsif v_found or s.last_dispatched_at < now() - interval '10 minutes' then
      v_error := case
                   when not v_found then 'No answer from GitHub recorded'
                   when v_status is null then 'No answer from GitHub: ' || v_body
                   else 'GitHub ' || v_status::text || ': ' || v_body
                 end;
      update public.worker_dispatch_state
         set last_status = v_status, last_outcome = 'failed', last_error = left(v_error, 300),
             failures = failures + 1, last_answer_at = now(),
             pending = true, pending_since = coalesce(pending_since, now()),
             pending_reason = coalesce(pending_reason, last_reason, 'retry'),
             updated_at = now()
       where id = 1
      returning * into s;
      if s.failures >= 2 and not exists (
        select 1 from public.ops_alerts a
         where a.kind = 'shake_dispatch' and a.closed_at is null
      ) then
        insert into public.ops_alerts (kind, message, details)
        values (
          'shake_dispatch',
          'Starting the SHAKEmap worker failed ' || s.failures || ' times in a row. ' || left(v_error, 200),
          jsonb_build_object('provider', 'github', 'last_status', v_status, 'failures', s.failures));
        begin
          perform public.ops_notify_admins();
        exception when others then
          null;
        end;
      end if;
    end if;
  end if;

  if s.last_outcome = 'sent' then
    return case when s.pending then 'waiting for the answer' else 'idle' end;
  end if;
  begin
    select ds.updated_at into v_saved_at
      from vault.decrypted_secrets ds
     where ds.name = 'github_dispatch_token'
       and coalesce(btrim(ds.decrypted_secret), '') <> ''
     limit 1;
  exception when others then
    v_saved_at := null;
  end;
  if v_saved_at is not null and v_saved_at is distinct from s.token_saved_at then
    update public.worker_dispatch_state
       set token_saved_at = v_saved_at,
           failures = 0,
           last_dispatched_at = null,
           pending = true,
           pending_since = coalesce(pending_since, now()),
           pending_reason = coalesce(pending_reason, 'new token'),
           updated_at = now()
     where id = 1
    returning * into s;
  end if;

  if not s.pending then
    return 'idle';
  end if;
  v_wait := case
              when s.failures = 0 then interval '3 minutes'
              else least(interval '3 minutes' * power(2, least(s.failures, 10) - 1)::integer, interval '6 hours')
            end;
  if s.last_dispatched_at is not null and s.last_dispatched_at > now() - v_wait then
    return 'throttled';
  end if;

  v_token := null;
  begin
    select btrim(ds.decrypted_secret) into v_token
      from vault.decrypted_secrets ds
     where ds.name = 'github_dispatch_token'
     limit 1;
  exception when others then
    v_token := null;
  end;
  if v_token is null or v_token = '' then
    if s.last_outcome is distinct from 'no_token' then
      update public.worker_dispatch_state
         set last_outcome = 'no_token',
             last_error = 'No github_dispatch_token in Vault: nothing is started from here until the owner adds it.',
             updated_at = now()
       where id = 1;
    end if;
    return 'no token';
  end if;

  select net.http_post(
    url := 'https://api.github.com/repos/Peshawa-LH/bumelerze-atlas/actions/workflows/shake-worker.yml/dispatches',
    body := jsonb_build_object('ref', 'main'),
    params := '{}'::jsonb,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'bumelerze-registry',
      'Content-Type', 'application/json'),
    timeout_milliseconds := 10000
  ) into v_request;

  update public.worker_dispatch_state
     set pending = false,
         pending_since = null,
         last_reason = pending_reason,
         pending_reason = null,
         last_dispatched_at = now(),
         last_request_id = v_request,
         last_outcome = 'sent',
         dispatch_count = dispatch_count + 1,
         updated_at = now()
   where id = 1;
  return 'dispatched';
end
$$;
revoke all on function public.dispatch_shake_worker() from public, anon, authenticated;

-- 5. The admin home: end date and overdue maps (0072 body) --------------------------------------------------
create or replace function public.admin_source_status()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.has_permission(v_uid, 'stats.read') then
    raise exception 'admin_source_status: not_allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'checked_at', now(),
    'sources', coalesce((
      select jsonb_agg(jsonb_build_object(
               'provider', p.provider,
               'last_ok_at', h.last_ok_at,
               'last_error_at', h.last_error_at,
               'last_error', left(h.last_error, 200),
               'threshold_minutes', (extract(epoch from public.ops_feed_threshold(p.provider)) / 60)::integer,
               'late', h.last_ok_at is null or h.last_ok_at < now() - public.ops_feed_threshold(p.provider),
               'alert_opened_at', (
                 select a.opened_at
                   from public.ops_alerts a
                  where a.kind = 'feed_stale'
                    and a.details ->> 'provider' = p.provider
                    and a.closed_at is null
                  limit 1))
             order by p.ord)
        from (values ('usgs', 1), ('emsc', 2), ('geofon', 3), ('isc', 4)) as p(provider, ord)
        left join public.feed_heartbeats h on h.provider = p.provider), '[]'::jsonb),
    'open_alerts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'kind', a.kind,
               'provider', a.details ->> 'provider',
               'message', a.message,
               'opened_at', a.opened_at)
             order by a.opened_at desc)
        from public.ops_alerts a
       where a.closed_at is null), '[]'::jsonb),
    'shake_worker', (
      select jsonb_build_object(
               'token_set', public.shake_dispatch_token_set(),
               'token_expires_at', s.token_expires_at,
               'maps_overdue', public.shake_maps_overdue(),
               'pending', s.pending,
               'pending_since', s.pending_since,
               'last_dispatched_at', s.last_dispatched_at,
               'last_outcome', s.last_outcome,
               'last_status', s.last_status,
               'last_error', left(s.last_error, 200),
               'last_reason', s.last_reason,
               'last_answer_at', s.last_answer_at,
               'failures', s.failures,
               'dispatch_count', s.dispatch_count)
        from public.worker_dispatch_state s
       where s.id = 1)
  );
end
$$;
revoke all on function public.admin_source_status() from public, anon;
grant execute on function public.admin_source_status() to authenticated;

-- Self-check ---------------------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}';
  v_name text;
begin
  if public.github_token_expiry('2027-12-20 23:00:00 UTC') is distinct from timestamptz '2027-12-20 23:00:00+00' then
    v_missing := v_missing || 'the end date is read'::text;
  end if;
  if not exists (select 1 from cron.job where cron.job.jobname = 'ops_check_warnings') then
    v_missing := v_missing || 'cron ops_check_warnings'::text;
  end if;
  foreach v_name in array array['ops_check_warnings', 'shake_maps_overdue', 'dispatch_shake_worker', 'github_token_expiry'] loop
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
    raise exception '0096: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
