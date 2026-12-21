-- 0092: a rejected agency id can be registered again; busy time counts people; a smaller budget per session.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why (status check 2026-12-15: the part of S-01 left by 0089, S-07, S-08).
-- 1. A guest could register a world earthquake's agency id before anyone
--    else, with wrong values. The engine rejects that record after a
--    quarter of an hour (record review_status 'deleted', the earthquake
--    'unconfirmed' and 'deleted' when no other record is left). From then
--    on the first lookup of upsert_event_from_client answered with the dead
--    earthquake for that id, for good: its hub and felt reports stayed
--    unreachable until repaired by hand. 0 rejected records on 2026-12-21.
-- 2. Busy time (surge_state, 0086) switched on at 50 felt-report ROWS on
--    any earthquake of the last day, unconfirmed ones included. One guest
--    session can write 60 rows an hour under made-up device ids, so one
--    person could hold every comment of accounts younger than 7 days (all
--    January testers) for a moderator.
-- 3. Three guest sessions used up the app-wide hourly budget of 300
--    registrations (120 each).
--
-- 1. upsert_event_from_client: the 0089 function, unchanged, except for a
--    call from an app
--    a. a record the engine rejected no longer answers: the call goes on
--       as for an unknown id;
--    b. the match never answers with an earthquake whose review_status is
--       'deleted';
--    c. no match: the rejected record and its earthquake are re-opened in
--       place with the new values (unconfirmed, unverified, created now,
--       so the engine judges them again; same ids, nothing else moves).
--       When the earthquake still has other live records, or was merged,
--       the call is refused. A re-opening counts against the budget.
--    Every server call behaves as before.
-- 2. take_event_registration(): the two budget checks of 0071 in one
--    place, used by the 0071 trigger and by a re-opening. Per session 20 a
--    minute and 30 an hour (was 120); for all app callers 30 a minute and
--    300 an hour, as before.
-- 3. surge_state: the 0086 function, unchanged, except that the felt
--    branch counts people (account, else install) and published
--    earthquakes only. Its admin text already says "people".
-- 4. A check at the end fails the whole paste when a part is missing.
--
-- Needs 0071, 0086 and 0089 as applied live.

-- 1. The registration (0089 body) -----------------------------------------------------------------
create or replace function public.upsert_event_from_client(
  p_provider text,
  p_provider_event_id text,
  p_origin_time timestamp with time zone,
  p_lat double precision,
  p_lon double precision,
  p_depth_km numeric,
  p_magnitude numeric,
  p_mag_type text,
  p_place_name text
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_client constant boolean := public.request_is_client();
  v_verified_at timestamptz := case when public.request_is_client() then null else now() end;
  v_event_id uuid;
  v_match_event_id uuid;
  v_kept_event_id uuid;
  v_record_id uuid;
  v_record_status text;
  v_source_record_id uuid;
  v_bml_id text;
  v_region_min_lat constant double precision := 33.0;
  v_region_max_lat constant double precision := 38.5;
  v_region_min_lon constant double precision := 41.0;
  v_region_max_lon constant double precision := 48.5;
begin
  if p_provider is null or p_provider_event_id is null or length(p_provider_event_id) = 0 then
    raise exception 'upsert_event_from_client: provider and provider_event_id are required'
      using errcode = '22023';
  end if;
  if p_provider = 'bumelerze-crowd' then
    raise exception 'upsert_event_from_client: provider bumelerze-crowd is reserved for detect_possible_events'
      using errcode = '22023';
  end if;
  if v_client and p_provider not in ('usgs', 'emsc', 'geofon') then
    raise exception 'upsert_event_from_client: provider % is not accepted from clients', p_provider
      using errcode = '42501';
  end if;
  if length(p_provider_event_id) > 64 or coalesce(length(p_place_name), 0) > 200
     or coalesce(length(p_mag_type), 0) > 16 then
    raise exception 'upsert_event_from_client: field too long' using errcode = '22023';
  end if;
  if p_origin_time is null
     or p_origin_time < timestamptz '1900-01-01'
     or p_origin_time > now() + interval '1 day' then
    raise exception 'upsert_event_from_client: origin_time out of sane range: %', p_origin_time
      using errcode = '22023';
  end if;
  if p_lat is null or p_lat < -90 or p_lat > 90 then
    raise exception 'upsert_event_from_client: invalid lat: %', p_lat using errcode = '22023';
  end if;
  if p_lon is null or p_lon < -180 or p_lon > 180 then
    raise exception 'upsert_event_from_client: invalid lon: %', p_lon using errcode = '22023';
  end if;
  if p_magnitude is null or p_magnitude < -2 or p_magnitude > 10 then
    raise exception 'upsert_event_from_client: invalid magnitude: %', p_magnitude
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_provider || ':' || p_provider_event_id));

  select esr.event_id, esr.source_record_id, esr.review_status
    into v_event_id, v_record_id, v_record_status
  from public.event_source_records esr
  where esr.provider = p_provider
    and esr.provider_event_id = p_provider_event_id;

  if v_event_id is not null and not (v_client and v_record_status = 'deleted') then
    if not v_client then
      update public.event_source_records
      set verified_at = coalesce(verified_at, now())
      where provider = p_provider and provider_event_id = p_provider_event_id
        and review_status <> 'deleted';
    end if;
    return v_event_id;
  end if;

  if v_client and p_place_name is not null
     and (public.text_has_link(p_place_name)
          or p_place_name ~ '[[:cntrl:]]'
          or p_place_name ~ ('[' || chr(8234) || '-' || chr(8238) || chr(8294) || '-' || chr(8297) || ']')) then
    raise exception 'upsert_event_from_client: place must be plain text' using errcode = '22023';
  end if;

  select e.event_id into v_match_event_id
  from public.events e
  where e.merged_into is null
    and (not v_client or e.review_status <> 'deleted')
    and abs(extract(epoch from (e.origin_time - p_origin_time))) <= 16
    and abs(e.magnitude - p_magnitude) <= 1.5
    and ST_DWithin(
          geography(ST_SetSRID(ST_MakePoint(e.lon, e.lat), 4326)),
          geography(ST_SetSRID(ST_MakePoint(p_lon, p_lat), 4326)),
          50000
        )
  order by (v_client and exists (select 1 from public.hidden_events h where h.event_id = e.event_id)) asc,
           abs(extract(epoch from (e.origin_time - p_origin_time))) asc
  limit 1;

  if v_match_event_id is not null then
    if v_client then
      select h.kept_event_id into v_kept_event_id
      from public.hidden_events h
      where h.event_id = v_match_event_id and h.reason = 'duplicate';
      return coalesce(v_kept_event_id, v_match_event_id);
    end if;

    insert into public.event_source_records (
      event_id, provider, provider_event_id, raw_payload,
      parsed_origin_time, parsed_lat, parsed_lon, parsed_depth_km,
      parsed_magnitude, parsed_mag_type, parsed_place, verified_at
    ) values (
      v_match_event_id, p_provider, p_provider_event_id, '{}'::jsonb,
      p_origin_time, p_lat, p_lon, p_depth_km, p_magnitude, p_mag_type, p_place_name, v_verified_at
    )
    on conflict (provider, provider_event_id) do nothing;

    perform public.reelect_event_canonical(v_match_event_id);

    return v_match_event_id;
  end if;

  if v_client
     and (p_origin_time < now() - interval '400 days'
          or p_origin_time > now() + interval '5 minutes') then
    raise exception 'upsert_event_from_client: origin_time out of sane range: %', p_origin_time
      using errcode = '22023';
  end if;

  if v_client and v_record_id is not null then
    if exists (
         select 1 from public.event_source_records o
          where o.event_id = v_event_id
            and o.source_record_id <> v_record_id
            and o.review_status <> 'deleted')
       or not exists (
         select 1 from public.events e
          where e.event_id = v_event_id and e.merged_into is null) then
      raise exception 'upsert_event_from_client: provider id was rejected: %', p_provider_event_id
        using errcode = '22023';
    end if;
    perform public.take_event_registration();
    update public.event_source_records
       set raw_payload = '{}'::jsonb,
           parsed_origin_time = p_origin_time,
           parsed_lat = p_lat,
           parsed_lon = p_lon,
           parsed_depth_km = p_depth_km,
           parsed_magnitude = p_magnitude,
           parsed_mag_type = p_mag_type,
           parsed_place = p_place_name,
           author_agency = null,
           magnitude_author = null,
           provider_updated_at = null,
           review_status = 'automatic',
           verified_at = null,
           fetched_at = now(),
           created_at = now()
     where source_record_id = v_record_id;
    update public.events
       set origin_time = p_origin_time,
           lat = p_lat,
           lon = p_lon,
           depth_km = p_depth_km,
           magnitude = p_magnitude,
           mag_type = p_mag_type,
           place = p_place_name,
           region_flag = (p_lat between v_region_min_lat and v_region_max_lat
                          and p_lon between v_region_min_lon and v_region_max_lon),
           status = 'unconfirmed',
           review_status = 'automatic',
           origin_time_source_id = v_record_id,
           location_source_id = v_record_id,
           depth_source_id = v_record_id,
           magnitude_source_id = v_record_id,
           updated_at = now()
     where event_id = v_event_id;
    return v_event_id;
  end if;

  v_bml_id := public.allocate_bumelerze_id(
    extract(year from (p_origin_time at time zone 'utc'))::integer
  );

  insert into public.events (
    origin_time, lat, lon, depth_km, magnitude, mag_type, place, region_flag, bumelerze_id, status
  ) values (
    p_origin_time, p_lat, p_lon, p_depth_km, p_magnitude, p_mag_type, p_place_name,
    (p_lat between v_region_min_lat and v_region_max_lat
       and p_lon between v_region_min_lon and v_region_max_lon),
    v_bml_id,
    case when v_client then 'unconfirmed' else 'published' end
  )
  returning event_id into v_event_id;

  insert into public.event_source_records (
    event_id, provider, provider_event_id, raw_payload,
    parsed_origin_time, parsed_lat, parsed_lon, parsed_depth_km,
    parsed_magnitude, parsed_mag_type, parsed_place, verified_at
  ) values (
    v_event_id, p_provider, p_provider_event_id, '{}'::jsonb,
    p_origin_time, p_lat, p_lon, p_depth_km, p_magnitude, p_mag_type, p_place_name, v_verified_at
  )
  returning source_record_id into v_source_record_id;

  update public.events
  set origin_time_source_id = v_source_record_id,
      location_source_id = v_source_record_id,
      depth_source_id = v_source_record_id,
      magnitude_source_id = v_source_record_id
  where event_id = v_event_id;

  if not v_client then
    perform public.reconcile_possible_event(v_event_id);
  end if;

  return v_event_id;
end;
$function$;

revoke all on function public.upsert_event_from_client(text, text, timestamp with time zone, double precision, double precision, numeric, numeric, text, text) from public, anon;
grant execute on function public.upsert_event_from_client(text, text, timestamp with time zone, double precision, double precision, numeric, numeric, text, text) to authenticated, service_role;

-- 2. The registration budget ---------------------------------------------------------------------
create or replace function public.take_event_registration()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
begin
  if not public.request_is_client() then
    return;
  end if;
  v_uid := auth.uid();
  if v_uid is not null
     and not public.write_rate_take('event_registration:u:' || md5(v_uid::text), 20, 30) then
    raise exception 'upsert_event_from_client: rate_limited' using errcode = 'P0001',
      hint = 'At most 20 new events a minute and 30 an hour from one device.';
  end if;
  if not public.write_rate_take('event_registration:all', 30, 300) then
    raise exception 'upsert_event_from_client: rate_limited' using errcode = 'P0001',
      hint = 'The app may register at most 30 new events a minute and 300 an hour in total.';
  end if;
end
$$;
revoke all on function public.take_event_registration() from public, anon, authenticated;

-- The 0071 trigger function, now through the one budget.
create or replace function public.event_registration_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.take_event_registration();
  return new;
end
$$;
revoke all on function public.event_registration_rate_limit() from public, anon, authenticated;

-- 3. Busy time (0086 body) -----------------------------------------------------------------------
create or replace function public.surge_state()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_value jsonb;
  v_mode text;
  v_until timestamptz;
  v_ev record;
  v_felt record;
begin
  select s.value into v_value from public.moderation_settings s where s.key = 'surge';
  v_mode := coalesce(v_value ->> 'mode', 'auto');
  v_until := nullif(v_value ->> 'until', '')::timestamptz;
  if v_mode not in ('auto', 'on', 'off') or (v_until is not null and v_until <= now()) then
    v_mode := 'auto';
    v_until := null;
  end if;
  if v_mode = 'on' then
    return jsonb_build_object('active', true, 'mode', 'on', 'until', v_until, 'reason', 'manual');
  end if;
  if v_mode = 'off' then
    return jsonb_build_object('active', false, 'mode', 'off', 'until', v_until, 'reason', 'manual');
  end if;
  select e.bumelerze_id, e.magnitude, e.place, e.origin_time
    into v_ev
    from public.events e
   where e.region_flag
     and e.status = 'published'
     and e.magnitude >= 5.0
     and e.origin_time > now() - interval '24 hours'
     and e.origin_time <= now() + interval '10 minutes'
     and e.merged_into is null
     and e.review_status <> 'deleted'
     and not exists (select 1 from public.hidden_events h where h.event_id = e.event_id)
   order by e.magnitude desc, e.origin_time desc
   limit 1;
  if found then
    return jsonb_build_object(
      'active', true, 'mode', 'auto', 'until', v_ev.origin_time + interval '24 hours',
      'reason', 'magnitude', 'event_ref', v_ev.bumelerze_id,
      'magnitude', v_ev.magnitude, 'place', v_ev.place, 'origin_time', v_ev.origin_time
    );
  end if;
  select e.bumelerze_id, e.place, e.origin_time,
         count(distinct coalesce(fr.user_id::text, fr.device_id))::integer as n
    into v_felt
    from public.events e
    join public.felt_reports fr on fr.event_id = e.event_id
   where e.origin_time > now() - interval '24 hours'
     and e.status = 'published'
     and e.review_status <> 'deleted'
     and fr.withdrawn_at is null
     and fr.excluded_at is null
     and fr.created_at >= e.origin_time
     and fr.created_at < e.origin_time + interval '1 hour'
     and not exists (select 1 from public.hidden_events h where h.event_id = e.event_id)
   group by e.event_id, e.bumelerze_id, e.place, e.origin_time
  having count(distinct coalesce(fr.user_id::text, fr.device_id)) >= 50
   order by count(distinct coalesce(fr.user_id::text, fr.device_id)) desc
   limit 1;
  if found then
    return jsonb_build_object(
      'active', true, 'mode', 'auto', 'until', v_felt.origin_time + interval '24 hours',
      'reason', 'felt', 'event_ref', v_felt.bumelerze_id, 'place', v_felt.place,
      'origin_time', v_felt.origin_time, 'reports', v_felt.n
    );
  end if;
  return jsonb_build_object('active', false, 'mode', 'auto', 'until', null, 'reason', null);
end
$$;

revoke all on function public.surge_state() from public, anon, authenticated;

-- 4. The check ------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}'::text[];
  v_sig constant text := 'public.upsert_event_from_client(text, text, timestamp with time zone, double precision, double precision, numeric, numeric, text, text)';
begin
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure(v_sig)
       and p.prosecdef
       and position('not (v_client and v_record_status = ''deleted'')' in p.prosrc) > 0
       and position('(not v_client or e.review_status <> ''deleted'')' in p.prosrc) > 0
       and position('provider id was rejected' in p.prosrc) > 0
       and position('perform public.take_event_registration();' in p.prosrc) > 0
       and position('return coalesce(v_kept_event_id, v_match_event_id);' in p.prosrc) > 0
  ) then
    v_missing := v_missing || 'upsert_event_from_client'::text;
  end if;
  if has_function_privilege('anon', v_sig, 'execute')
     or not has_function_privilege('authenticated', v_sig, 'execute')
     or not has_function_privilege('service_role', v_sig, 'execute') then
    v_missing := v_missing || 'upsert_event_from_client grants'::text;
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.take_event_registration()')
       and p.prosecdef
       and position('md5(v_uid::text), 20, 30)' in p.prosrc) > 0
       and position('''event_registration:all'', 30, 300)' in p.prosrc) > 0
  ) then
    v_missing := v_missing || 'take_event_registration'::text;
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.event_registration_rate_limit()')
       and position('perform public.take_event_registration();' in p.prosrc) > 0
  ) or not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.event_source_records'::regclass
       and t.tgname = 'source_records_client_rate_limit'
       and t.tgenabled = 'O'
  ) then
    v_missing := v_missing || 'registration trigger'::text;
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.surge_state()')
       and position('count(distinct coalesce(fr.user_id::text, fr.device_id)) >= 50' in p.prosrc) > 0
       and position('and e.status = ''published'' and e.review_status <> ''deleted'' and fr.withdrawn_at is null' in regexp_replace(p.prosrc, '\s+', ' ', 'g')) > 0
  ) then
    v_missing := v_missing || 'surge_state'::text;
  end if;
  if has_function_privilege('authenticated', 'public.take_event_registration()', 'execute')
     or has_function_privilege('authenticated', 'public.surge_state()', 'execute') then
    v_missing := v_missing || 'grants'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0092: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
