-- 0089: a record sent from an app never adds to, or changes, an earthquake that already exists.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why (status check 2026-12-15, findings S-01 and S-02). Since 0033 a
-- call of upsert_event_from_client from an app whose time, place and
-- magnitude matched an earthquake already in the registry stored the
-- app's record on that earthquake, unverified. Two later steps trusted
-- such a record. (a) event_provider_ids (0085) listed every record of an
-- earthquake, so home_extras() sent the app's id out in the hidden list
-- and every phone dropped the earthquake with that id: one guest call
-- could make a real, not yet registered earthquake disappear by tying its
-- agency id to a hidden one, or tie a new earthquake to an old one. (b)
-- The ingest function re-derives time, place and magnitude from all
-- records of an earthquake, verified or not (fixed in the function
-- itself, same release). Never used: 0 unverified records, 0 hidden
-- earthquakes on 2026-12-20.
--
-- 1. upsert_event_from_client: the 0077 function, unchanged, except
--    a. a call from an app that matches an earthquake already in the
--       registry answers with its id and stores nothing (no record, no
--       new election). When the matched earthquake is hidden as a
--       duplicate the answer is the one that was kept.
--    b. for a call from an app the match prefers an earthquake that is
--       not hidden; among equals the nearest in time, as before.
--    Unchanged: a known provider id answers with its earthquake; an app's
--    call that matches nothing creates a new unconfirmed earthquake with
--    its unverified record (0077); every server call (ingest function,
--    engine) behaves as before, stores its verified record on a match and
--    re-runs the election; the checks, the limits, the grants.
-- 2. event_provider_ids: only records an agency verified, and none the
--    engine rejected. It feeds the hidden list and the kept earthquake of
--    home_extras() (0085).
-- 3. A check at the end fails the whole paste when the two functions or
--    their grants are not in place.
--
-- Left as it is: an app can still register a new earthquake under an
-- agency id the registry does not hold yet (the designed path for the
-- first report of a world earthquake).

-- 1. The registration (0077 body) -----------------------------------------------------------------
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

  select esr.event_id into v_event_id
  from public.event_source_records esr
  where esr.provider = p_provider
    and esr.provider_event_id = p_provider_event_id;

  if v_event_id is not null then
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

-- 2. The provider ids of one earthquake: verified records only (0085 body) -------------------------
create or replace function public.event_provider_ids(p_event_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(s.provider_event_id order by s.fetched_at, s.provider_event_id), '{}'::text[])
    from public.event_source_records s
   where s.event_id = p_event_id
     and s.verified_at is not null
     and s.review_status <> 'deleted'
$$;
revoke all on function public.event_provider_ids(uuid) from public, anon, authenticated;

-- 3. The check ------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}'::text[];
  v_sig constant text := 'public.upsert_event_from_client(text, text, timestamp with time zone, double precision, double precision, numeric, numeric, text, text)';
begin
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure(v_sig)
       and p.prosecdef
       and p.prosrc like '%return coalesce(v_kept_event_id, v_match_event_id);%'
       and p.prosrc like '%order by (v_client and exists (select 1 from public.hidden_events h where h.event_id = e.event_id)) asc%'
       and p.prosrc like '%then ''unconfirmed'' else ''published''%'
       and p.prosrc like '%is not accepted from clients%'
  ) then
    v_missing := v_missing || 'upsert_event_from_client: an app''s match stores nothing'::text;
  end if;
  if has_function_privilege('anon', v_sig, 'execute')
     or not has_function_privilege('authenticated', v_sig, 'execute')
     or not has_function_privilege('service_role', v_sig, 'execute') then
    v_missing := v_missing || 'upsert_event_from_client grants (0077)'::text;
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.event_provider_ids(uuid)')
       and p.prosecdef
       and p.prosrc like '%s.verified_at is not null%'
       and p.prosrc like '%s.review_status <> ''deleted''%'
  ) then
    v_missing := v_missing || 'event_provider_ids: verified records only'::text;
  end if;
  if has_function_privilege('anon', 'public.event_provider_ids(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.event_provider_ids(uuid)', 'execute') then
    v_missing := v_missing || 'event_provider_ids is internal (0085)'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0089: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
