-- 0086: Felt-report review (pre-launch checklist B2.6, stage 3; owner
-- approval of the wording and the five choices 2026-11-29).
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- 1. felt_reports gets a "not counted" mark: excluded_at, excluded_by,
--    excluded_reason (joke_spam, wrong_place, wrong_event, test, other) and
--    excluded_note (at most 200 characters, needed for other, cleaned like
--    the Home message of 0084). A report counts where withdrawn_at is null
--    and excluded_at is null. The mark is not a withdrawal: the report
--    stays with its sender, is never purged for it, keeps its slot (the
--    unique index on device and earthquake for reports not withdrawn is
--    unchanged, so the same phone cannot add a second counted report for
--    that earthquake), and the sender may still withdraw it and restore it
--    within the undo window (a restored report is still not counted).
-- 2. Nobody but a reviewer writes the mark: felt_reports_server_times (0085
--    body) clears the four columns on every insert (clients may name any
--    column; it also clears withdrawn_at, withdrawn_by and restored_at,
--    which only withdraw and restore set), clients hold no UPDATE or DELETE
--    on felt_reports (checked below), and
--    the sender's own read (policy felt_reports_select_own) loses the four
--    columns: SELECT becomes a column grant of the fourteen earlier
--    columns, so the reason, the note and the reviewer stay with staff
--    (owner choice 2: the sender sees only Not counted). The app never
--    reads the table directly. export_my_data (0082 body) drops the four
--    keys from its felt_reports rows, so the export stays as it was.
-- 3. New permission felt.review for admin, official and moderator (the
--    holders of photos.moderate; owner choice 1). The session rule is the
--    one every permission carries since 0076 (has_permission wants a
--    two-step session for the caller), the same as the felt-photo review.
--    Activity log actions felt_report_exclude and felt_report_include,
--    target type felt_report (both checks rebuilt as a union with the live
--    lists, as in 0084 and 0085); is_content_audit_action (0055 body) lists
--    them, so moderators and officials (audit.read) see them in the log.
-- 4. Warnings (hints only, owner choice 4) come from one internal helper,
--    felt_review_set(devices), for the list rows, the With a warning
--    filter and the tile count, so the three never disagree. It reads the
--    whole review window in one pass (window functions by phone, one
--    grouped count per phone and earthquake), never one lookup per report;
--    given phones, it reads only theirs (the rows of one list page).
--    far: the level is not Not felt (cartoon_level >= 2), the report has an
--    earthquake with a magnitude, and that earthquake could not be felt
--    there by the alerts' rule (alert_context_min, 0062, D74) negated:
--    distance > 100 km and ipe_aww2012_mmi(M, sqrt(km^2 + depth^2)) < 2.0
--    with depth 10 km when unknown. No magnitude (possible earthquakes):
--    never far.
--    repeat: the phone (device_id) has two or more reports for the same
--    earthquake (any age), or the report sits in a 24-hour span holding
--    three reports of the phone (ordered by submitted_at: t - lag2,
--    lead2 - t or lead1 - lag1 at most 24 hours; the pass reads 31 days so
--    every neighbour within 24 hours of a 30-day report is seen). Withdrawn
--    and not-counted reports of the phone count for both.
-- 5. Admin functions, each refusing a caller without felt.review (42501):
--    admin_felt_reports(filter, event, before, limit): the last 30 days,
--    not withdrawn, newest first, 1 to 50 a page, keyset on submitted_at
--    with a limit for every filter (the warned filter reads the helper
--    once; town, comment, photo and warnings only for the page rows),
--    cut at whole milliseconds (a page ends after every report of its last
--    millisecond, so the next page, submitted_at < next_before, skips none
--    even when a phone rounds the time; a page can hold a few more than
--    the limit only when reports share that millisecond). Filters all,
--    warned (counted with a warning), excluded (not counted); else 22023
--    invalid_filter. A row shows the time, level, state and mark, the
--    earthquake (the admin card fields plus possible and hidden), the
--    nearest town, the whole km to the epicentre, the phone short code
--    (device_fingerprint), the sender's own comment text, the newest photo and the
--    warnings. Never a name, an account, a user id, a full device id or a
--    location.
--    admin_felt_find_events(query, limit): earthquakes with a report in the
--    last 30 days (not withdrawn), matched like admin_hide_find_events, with
--    the number of such reports.
--    admin_exclude_felt_report(report, reason, note) and
--    admin_include_felt_report(report): the row is locked, so two reviewers
--    cannot both succeed. Errors (22023): invalid_reason, note_required,
--    note_too_long, not_found, withdrawn, already_excluded, not_excluded.
--    Both write the activity log (reason, note, earthquake and its Bumelerze
--    id; no person) and,
--    when the report has an earthquake, ask the 2-minute felt map rebuild
--    of 0085 (felt_cells_refresh).
--    admin_tool_counts() (0085 body) gains felt_reports {total, warned,
--    excluded} for felt.review: one aggregate over the helper.
-- 6. excluded_report_ids(report ids, device id): the twin of
--    existing_report_ids (0064, unchanged, it still lists not-counted
--    reports so phones on 26.5.2 keep them): same proof, same 500 cap, same
--    callers; the ids that are not counted and not withdrawn.
-- 7. Every reader of felt_reports in the chain (latest definition), and
--    what it does with a not-counted report:
--    left out (live body plus excluded_at is null):
--      event_hub_summary 0073, event_felt_towns 0073, event_felt_timeline
--      0073 (felt by, towns, timeline);
--      felt_report_is_live 0064 (the comment and photo policies: hidden for
--      everyone);
--      my_stats 0064, public_profile 0064 (report number and badges);
--      surge_state 0085 (busy time);
--      detect_possible_events 0064 (possible earthquakes; one already made
--      is not removed, owner choice 5);
--      assign_unassigned_felt_reports 0085 (a not-counted report without an
--      earthquake is not linked to one; the slot check stays on withdrawn);
--      event_comments_before_insert 0064 (a hub comment takes no area from
--      a not-counted report);
--      admin_stats 0066 (felt numbers), admin_hide_impact 0085 (the number
--      shown counts counted reports).
--    unchanged, slot rule (withdrawn_at is null), a not-counted report
--    moves like any other: admin_hide_event 0085, admin_unhide_event 0085,
--    merge_possible_event 0064 (moving past a not-counted report of the
--    same phone would break the unique index), restore_felt_report 0067
--    (its conflict check).
--    unchanged, the sender's own report: existing_report_ids 0064,
--    owns_felt_report 0079, withdraw_felt_report 0064,
--    export_my_data_base 0061 (the top layer drops the mark, item 2),
--    check_in 0085 (I'm safe from one's own report is a safety message,
--    not a felt count), activity_on_checkins 0064 (time of the own report).
--    unchanged, account and device housekeeping: claim_device_reports 0035,
--    claim_device_handover 0079, delete_my_account 0083, purge_retention
--    0083 (only withdrawn reports are purged; a not-counted one is kept like
--    any other), guest_has_activity 0055, felt_writes_rate_limit 0071.
--    unchanged, staff views of raw reports: admin_person 0064,
--    admin_people_search 0067, admin_felt_photo_queue 0064,
--    admin_felt_photo_moderate 0060.
--    unchanged, no read of its own: run_crowd_pipeline 0034,
--    admin_surge_status 0059, felt_cells_refresh_run 0085.
--    policies: felt_comments_select_approved and felt_photos_select_approved
--    (through felt_report_is_live), felt_report_details_select_own and
--    felt_reports_select_own (the sender, unchanged), felt_reports_insert.
--    No view reads felt_reports. The edge function aggregate-felt-cells
--    leaves not-counted reports out of the felt map (changed with this,
--    redeploy after); felt_cells_public and felt_cell_is_latest read only
--    the rebuilt cells.
-- 8. A last block checks the result and fails the whole paste if a part is
--    missing.
--
-- Needs 0064, 0066, 0073, 0076, 0080, 0082, 0084 and 0085 as applied live.

-- 1. The mark ---------------------------------------------------------------------------------------
alter table public.felt_reports add column if not exists excluded_at timestamptz;
alter table public.felt_reports add column if not exists excluded_by uuid references auth.users (id) on delete set null;
alter table public.felt_reports add column if not exists excluded_reason text;
alter table public.felt_reports add column if not exists excluded_note text;
alter table public.felt_reports drop constraint if exists felt_reports_excluded_check;
alter table public.felt_reports add constraint felt_reports_excluded_check check (
  (excluded_at is null and excluded_by is null and excluded_reason is null and excluded_note is null)
  or (excluded_at is not null
      and excluded_reason in ('joke_spam', 'wrong_place', 'wrong_event', 'test', 'other')
      and (excluded_reason <> 'other' or excluded_note is not null))
);
alter table public.felt_reports drop constraint if exists felt_reports_excluded_note_check;
alter table public.felt_reports add constraint felt_reports_excluded_note_check check (
  excluded_note is null or char_length(excluded_note) between 1 and 200
);
create index if not exists felt_reports_excluded_idx on public.felt_reports (excluded_at) where excluded_at is not null;
create index if not exists felt_reports_excluded_by_idx on public.felt_reports (excluded_by) where excluded_by is not null;

-- 2. The sender reads the earlier columns only (a revoke on the table also drops column grants) ----
revoke select on public.felt_reports from anon, authenticated;
grant select (report_id, device_id, user_id, event_id, cartoon_level, lat, lon, location_quality,
              created_at, submitted_at, geohash_p5, withdrawn_at, withdrawn_by, restored_at)
  on public.felt_reports to authenticated;

-- 3. The permission ---------------------------------------------------------------------------------
insert into public.role_permissions (role, permission) values
  ('admin', 'felt.review'),
  ('official', 'felt.review'),
  ('moderator', 'felt.review')
on conflict do nothing;

-- 4. The activity log accepts the new actions and target type (union with the live lists) ----------
do $$
declare
  c record;
  v_found text[];
  v_list text;
  v_actions text[] := array['felt_report_exclude', 'felt_report_include'];
begin
  for c in
    select conname, pg_get_constraintdef(oid) as def
      from pg_constraint
     where conrelid = 'public.moderation_log'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%comment_approve%'
  loop
    select coalesce(array_agg(r.m[1]), '{}'::text[]) into v_found
      from regexp_matches(c.def, '''([a-z_]+)''', 'g') as r(m);
    v_found := v_found || coalesce((
      select array_agg(x)
        from regexp_matches(c.def, '''[{]([a-z_,]+)[}]''', 'g') as r(m),
             unnest(string_to_array(r.m[1], ',')) as x), '{}'::text[]);
    v_actions := v_actions || v_found;
    execute format('alter table public.moderation_log drop constraint %I', c.conname);
  end loop;
  select string_agg(quote_literal(a), ', ' order by a) into v_list
    from (select distinct a from unnest(v_actions) as a where a <> 'text') d;
  execute format(
    'alter table public.moderation_log add constraint moderation_log_action_check check (action in (%s))',
    v_list);
end
$$;

do $$
declare
  c record;
  v_found text[];
  v_list text;
  v_types text[] := array['felt_report'];
begin
  for c in
    select conname, pg_get_constraintdef(oid) as def
      from pg_constraint
     where conrelid = 'public.moderation_log'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%target_type%'
  loop
    select coalesce(array_agg(r.m[1]), '{}'::text[]) into v_found
      from regexp_matches(c.def, '''([a-z_]+)''', 'g') as r(m);
    v_found := v_found || coalesce((
      select array_agg(x)
        from regexp_matches(c.def, '''[{]([a-z_,]+)[}]''', 'g') as r(m),
             unnest(string_to_array(r.m[1], ',')) as x), '{}'::text[]);
    v_types := v_types || v_found;
    execute format('alter table public.moderation_log drop constraint %I', c.conname);
  end loop;
  select string_agg(quote_literal(a), ', ' order by a) into v_list
    from (select distinct a from unnest(v_types) as a where a <> 'text') d;
  execute format(
    'alter table public.moderation_log add constraint moderation_log_target_type_check check (target_type is null or target_type in (%s))',
    v_list);
end
$$;

-- 5. New reports (0085 body): the mark is never sent by a client ------------------------------------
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
  return new;
end
$$;

-- 6. Warnings: one pass over the review window, for the list, the filter and the tile count. Internal.
-- Rows: the reports of the last 30 days that are not withdrawn. p_devices limits it to those phones
-- (a list page); null reads every phone.
-- A great-circle distance is never longer than 6371 km times the latitude plus longitude difference
-- in radians, so a report within 0.89 degrees of the epicentre in total is within 99 km and cannot be
-- far: its distance is not computed (an exact shortcut, the rule is unchanged). The distance and the
-- intensity are the bodies of alert_distance_km (0062) and ipe_aww2012_mmi (0034) written in place,
-- with the same types (a call to either is about six times slower per row; same results). work_mem
-- lets the one sort by phone stay in memory at 100,000 reports.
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
  with scope as (
    select fr.report_id, fr.device_id, fr.event_id, fr.submitted_at, fr.withdrawn_at, fr.excluded_at,
           fr.cartoon_level, fr.lat, fr.lon
      from public.felt_reports fr
     where p_devices is null
       and fr.submitted_at > now() - interval '31 days'
    union all
    select fr.report_id, fr.device_id, fr.event_id, fr.submitted_at, fr.withdrawn_at, fr.excluded_at,
           fr.cartoon_level, fr.lat, fr.lon
      from public.felt_reports fr
     where p_devices is not null
       and fr.device_id = any (p_devices)
       and fr.submitted_at > now() - interval '31 days'
  ),
  base as (
    select x.*,
           lag(x.submitted_at, 1) over w as lag1,
           lag(x.submitted_at, 2) over w as lag2,
           lead(x.submitted_at, 1) over w as lead1,
           lead(x.submitted_at, 2) over w as lead2
      from scope x
    window w as (partition by x.device_id order by x.submitted_at, x.report_id)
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
                  or r.submitted_at - r.lag2 <= interval '24 hours'
                  or r.lead2 - r.submitted_at <= interval '24 hours'
                  or r.lead1 - r.lag1 <= interval '24 hours'
                then 'repeat' end
         ], null)
    from base r
    left join same m on m.device_id = r.device_id and m.event_id = r.event_id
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

-- 7. Admin: one report as the review list shows it (no person, no location). Internal. --------------
-- The warnings come from felt_review_set (the caller passes them in).
create or replace function public.felt_review_row(p_report_id uuid, p_warnings text[])
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
           'report_id', fr.report_id,
           'submitted_at', fr.submitted_at,
           'level', fr.cartoon_level,
           'state', case when fr.excluded_at is null then 'counted' else 'excluded' end,
           'excluded', case when fr.excluded_at is null then null else jsonb_build_object(
                         'at', fr.excluded_at, 'reason', fr.excluded_reason, 'note', fr.excluded_note) end,
           'event', case when e.event_id is null then null else jsonb_build_object(
                      'event_id', e.event_id, 'bumelerze_id', e.bumelerze_id, 'magnitude', e.magnitude,
                      'place', e.place, 'time', e.origin_time, 'origin_time', e.origin_time,
                      'status', e.status, 'possible', e.status = 'possible',
                      'hidden', exists (select 1 from public.hidden_events h where h.event_id = e.event_id)) end,
           'town', public.area_town(fr.lat, fr.lon),
           'distance_km', case when e.event_id is null then null
                               else round(public.alert_distance_km(fr.lat, fr.lon, e.lat, e.lon))::integer end,
           'phone', public.device_fingerprint(fr.device_id),
           'comment', (select c.body from public.felt_comments c
                        where c.report_id = fr.report_id
                          and c.user_id is not distinct from fr.user_id
                        order by c.created_at desc, c.comment_id desc
                        limit 1),
           'photo', (select jsonb_build_object('photo_id', ph.photo_id, 'storage_path', ph.storage_path,
                                               'status', ph.moderation_status)
                       from public.felt_photos ph
                      where ph.report_id = fr.report_id
                      order by ph.created_at desc, ph.photo_id desc
                      limit 1),
           'warnings', to_jsonb(coalesce(p_warnings, '{}'::text[])))
    from public.felt_reports fr
    left join public.events e on e.event_id = fr.event_id
   where fr.report_id = p_report_id
$$;

-- 8. Admin: the felt reports of the last 30 days, newest first --------------------------------------
create or replace function public.admin_felt_reports(
  p_filter text default 'all',
  p_event_id uuid default null,
  p_before timestamptz default null,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_filter text := coalesce(p_filter, 'all');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 50);
  v_since timestamptz := now() - interval '30 days';
  v_excluded boolean;
  v_ids uuid[] := '{}';
  v_n integer;
  v_last timestamptz;
  v_cut timestamptz;
  v_next timestamptz;
  v_devices text[];
  v_rows jsonb := '[]'::jsonb;
begin
  if v_uid is null or not public.has_permission(v_uid, 'felt.review') then
    raise exception 'admin_felt_reports: not_allowed' using errcode = '42501';
  end if;
  if v_filter not in ('all', 'warned', 'excluded') then
    raise exception 'admin_felt_reports: invalid_filter' using errcode = '22023';
  end if;
  v_excluded := v_filter = 'excluded';

  if v_filter = 'warned' then
    with s as materialized (
      select x.report_id, x.submitted_at
        from public.felt_review_set(null) x
       where x.excluded_at is null
         and cardinality(x.warnings) > 0
         and (p_event_id is null or x.event_id = p_event_id)
         and (p_before is null or x.submitted_at < p_before)
    ),
    c as (
      select date_trunc('milliseconds', t.submitted_at) as cut_at
        from (select s.submitted_at from s order by s.submitted_at desc, s.report_id desc
               offset v_limit - 1 limit 1) t
    )
    select coalesce((select array_agg(s.report_id order by s.submitted_at desc, s.report_id desc)
                       from s
                      where not exists (select 1 from c) or s.submitted_at >= (select c.cut_at from c)), '{}'::uuid[]),
           (select c.cut_at from c where exists (select 1 from s where s.submitted_at < c.cut_at))
      into v_ids, v_next;
  else
    select coalesce(array_agg(t.report_id order by t.submitted_at desc, t.report_id desc), '{}'::uuid[]),
           count(*)::integer, min(t.submitted_at)
      into v_ids, v_n, v_last
      from (
        select fr.report_id, fr.submitted_at
          from public.felt_reports fr
         where fr.submitted_at > v_since
           and fr.withdrawn_at is null
           and (not v_excluded or fr.excluded_at is not null)
           and (p_event_id is null or fr.event_id = p_event_id)
           and (p_before is null or fr.submitted_at < p_before)
         order by fr.submitted_at desc, fr.report_id desc
         limit v_limit
      ) t;
    if v_n = v_limit then
      v_cut := date_trunc('milliseconds', v_last);
      select coalesce(array_agg(fr.report_id order by fr.submitted_at desc, fr.report_id desc), '{}'::uuid[])
        into v_ids
        from public.felt_reports fr
       where fr.submitted_at >= v_cut
         and fr.submitted_at > v_since
         and fr.withdrawn_at is null
         and (not v_excluded or fr.excluded_at is not null)
         and (p_event_id is null or fr.event_id = p_event_id)
         and (p_before is null or fr.submitted_at < p_before);
      if exists (
        select 1 from public.felt_reports fr
         where fr.submitted_at < v_cut
           and fr.submitted_at > v_since
           and fr.withdrawn_at is null
           and (not v_excluded or fr.excluded_at is not null)
           and (p_event_id is null or fr.event_id = p_event_id)
      ) then
        v_next := v_cut;
      end if;
    end if;
  end if;

  if cardinality(v_ids) > 0 then
    select coalesce(array_agg(distinct fr.device_id), '{}'::text[]) into v_devices
      from public.felt_reports fr
     where fr.report_id = any (v_ids);
    select coalesce(jsonb_agg(public.felt_review_row(u.id, w.warnings) order by u.n), '[]'::jsonb)
      into v_rows
      from unnest(v_ids) with ordinality as u(id, n)
      left join public.felt_review_set(v_devices) w on w.report_id = u.id;
  end if;
  return jsonb_build_object('rows', v_rows, 'next_before', v_next);
end
$$;

-- Admin: find an earthquake that has felt reports in the last 30 days (admin_hide_find_events search).
create or replace function public.admin_felt_find_events(p_query text default null, p_limit integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_q text := lower(btrim(coalesce(p_query, '')));
  v_id text;
  v_like text;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_found jsonb;
begin
  if v_uid is null or not public.has_permission(v_uid, 'felt.review') then
    raise exception 'admin_felt_find_events: not_allowed' using errcode = '42501';
  end if;
  v_id := regexp_replace(v_q, '[^a-z0-9]', '', 'g');
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  select coalesce(jsonb_agg(x.j order by x.t desc, x.event_id), '[]'::jsonb) into v_found
    from (
      select e.origin_time as t, e.event_id, jsonb_build_object(
               'event_id', e.event_id, 'bumelerze_id', e.bumelerze_id, 'magnitude', e.magnitude,
               'place', e.place, 'time', e.origin_time, 'origin_time', e.origin_time,
               'status', e.status, 'possible', e.status = 'possible',
               'hidden', exists (select 1 from public.hidden_events h where h.event_id = e.event_id),
               'reports', n.reports) as j
        from public.events e
        join (
          select fr.event_id, count(*)::integer as reports
            from public.felt_reports fr
           where fr.event_id is not null
             and fr.submitted_at > now() - interval '30 days'
             and fr.withdrawn_at is null
           group by fr.event_id
        ) n on n.event_id = e.event_id
       where v_q = ''
          or (v_id <> '' and lower(e.bumelerze_id) like v_id || '%')
          or e.place ilike v_like
       order by e.origin_time desc, e.event_id
       limit v_limit
    ) x;
  return v_found;
end
$$;

-- 9. Admin: Don't count a report ---------------------------------------------------------------------
create or replace function public.admin_exclude_felt_report(
  p_report_id uuid,
  p_reason text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_note text := public.home_notice_clean(p_note);
  v_row record;
  v_bml text;
  v_at timestamptz := now();
begin
  if v_uid is null or not public.has_permission(v_uid, 'felt.review') then
    raise exception 'admin_exclude_felt_report: not_allowed' using errcode = '42501';
  end if;
  if coalesce(p_reason, '') not in ('joke_spam', 'wrong_place', 'wrong_event', 'test', 'other') then
    raise exception 'admin_exclude_felt_report: invalid_reason' using errcode = '22023';
  end if;
  if p_reason = 'other' and v_note is null then
    raise exception 'admin_exclude_felt_report: note_required' using errcode = '22023';
  end if;
  if char_length(v_note) > 200 then
    raise exception 'admin_exclude_felt_report: note_too_long' using errcode = '22023';
  end if;
  select fr.report_id, fr.event_id, fr.withdrawn_at, fr.excluded_at into v_row
    from public.felt_reports fr
   where fr.report_id = p_report_id
   for update;
  if not found then
    raise exception 'admin_exclude_felt_report: not_found' using errcode = '22023';
  end if;
  if v_row.withdrawn_at is not null then
    raise exception 'admin_exclude_felt_report: withdrawn' using errcode = '22023';
  end if;
  if v_row.excluded_at is not null then
    raise exception 'admin_exclude_felt_report: already_excluded' using errcode = '22023';
  end if;

  update public.felt_reports
     set excluded_at = v_at, excluded_by = v_uid, excluded_reason = p_reason, excluded_note = v_note
   where report_id = p_report_id;

  if v_row.event_id is not null then
    insert into public.felt_cells_refresh (event_id, requested_at)
    values (v_row.event_id, now())
    on conflict (event_id) do update set requested_at = excluded.requested_at;
  end if;

  select e.bumelerze_id into v_bml from public.events e where e.event_id = v_row.event_id;
  perform public.write_audit(
    v_uid, 'felt_report_exclude', 'felt_report', p_report_id::text,
    null, null, null, p_reason, v_note,
    jsonb_build_object('reason', p_reason, 'note', v_note, 'event_id', v_row.event_id, 'bumelerze_id', v_bml));
  return jsonb_build_object('report_id', p_report_id, 'excluded_at', v_at, 'reason', p_reason);
end
$$;

-- 10. Admin: Count again -------------------------------------------------------------------------------
create or replace function public.admin_include_felt_report(p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_row record;
  v_bml text;
begin
  if v_uid is null or not public.has_permission(v_uid, 'felt.review') then
    raise exception 'admin_include_felt_report: not_allowed' using errcode = '42501';
  end if;
  select fr.report_id, fr.event_id, fr.withdrawn_at, fr.excluded_at, fr.excluded_reason, fr.excluded_note
    into v_row
    from public.felt_reports fr
   where fr.report_id = p_report_id
   for update;
  if not found then
    raise exception 'admin_include_felt_report: not_found' using errcode = '22023';
  end if;
  if v_row.withdrawn_at is not null then
    raise exception 'admin_include_felt_report: withdrawn' using errcode = '22023';
  end if;
  if v_row.excluded_at is null then
    raise exception 'admin_include_felt_report: not_excluded' using errcode = '22023';
  end if;

  update public.felt_reports
     set excluded_at = null, excluded_by = null, excluded_reason = null, excluded_note = null
   where report_id = p_report_id;

  if v_row.event_id is not null then
    insert into public.felt_cells_refresh (event_id, requested_at)
    values (v_row.event_id, now())
    on conflict (event_id) do update set requested_at = excluded.requested_at;
  end if;

  select e.bumelerze_id into v_bml from public.events e where e.event_id = v_row.event_id;
  perform public.write_audit(
    v_uid, 'felt_report_include', 'felt_report', p_report_id::text,
    null, null, null, v_row.excluded_reason, v_row.excluded_note,
    jsonb_build_object('reason', v_row.excluded_reason, 'note', v_row.excluded_note,
                       'event_id', v_row.event_id, 'bumelerze_id', v_bml, 'excluded_at', v_row.excluded_at));
  return jsonb_build_object('report_id', p_report_id);
end
$$;

-- 11. The sender: which of my reports are not counted (twin of existing_report_ids, 0064) ------------
create or replace function public.excluded_report_ids(p_report_ids uuid[], p_device_id text)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select report_id from public.felt_reports
  where report_id = any(p_report_ids[1:500]) and device_id = p_device_id
    and withdrawn_at is null
    and excluded_at is not null
$$;

-- 11a. Activity log for moderators (0055 body): the two new actions are content actions -------------
create or replace function public.is_content_audit_action(p_action text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_action ~ '^(comment|post|report)_'
      or p_action in (
        'profile_reports_resolve', 'restrict', 'suspend', 'lift',
        'profile_reset', 'profile_restore',
        'felt_report_exclude', 'felt_report_include'
      )
$$;

-- 12. Admin launcher (0085 body): the felt report numbers for felt.review ---------------------------
create or replace function public.admin_tool_counts()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_out jsonb := '{}'::jsonb;
  v_waiting integer;
begin
  if v_uid is null or not public.holds_admin_permission(v_uid) then
    raise exception 'admin_tool_counts: not_allowed' using errcode = '42501';
  end if;
  if public.has_permission(v_uid, 'people.view') then
    v_out := v_out || jsonb_build_object('accounts',
      (select count(*) from auth.users u where coalesce(u.is_anonymous, false) = false));
  end if;
  if public.has_permission(v_uid, 'comments.moderate') then
    v_waiting := (select count(*) from public.moderation_queue(200))
               + (select count(*) from public.post_queue(200))
               + (select count(*) from public.moderation_profile_reports())
               + (select count(*) from public.post_comment_queue(200));
    if public.has_permission(v_uid, 'photos.moderate') then
      v_waiting := v_waiting
        + (select count(*) from public.felt_photos f where f.moderation_status = 'pending');
    end if;
    v_out := v_out || jsonb_build_object('waiting', v_waiting);
  end if;
  if public.has_permission(v_uid, 'filter.manage') then
    v_out := v_out || jsonb_build_object('busy', public.surge_state() -> 'active');
  end if;
  if public.has_permission(v_uid, 'alerts.test') then
    v_out := v_out || jsonb_build_object(
      'alerts_mode', public.alert_mode(),
      'alert_devices', (select count(*) from public.push_subscriptions s where s.disabled_at is null));
  end if;
  if public.has_permission(v_uid, 'hubs.open') then
    v_out := v_out || jsonb_build_object('hubs_open',
      (select count(*) from public.events e where e.hub_featured));
  end if;
  if public.has_permission(v_uid, 'feedback.manage') then
    v_out := v_out || jsonb_build_object('feedback_new',
      (select count(*) from public.feedback f where f.status = 'unseen'));
  end if;
  if public.has_permission(v_uid, 'events.hide') then
    v_out := v_out || jsonb_build_object('hidden_events',
      (select count(*) from public.hidden_events h));
  end if;
  if public.has_permission(v_uid, 'felt.review') then
    v_out := v_out || jsonb_build_object('felt_reports', (
      select jsonb_build_object(
               'total', count(*),
               'warned', count(*) filter (where x.excluded_at is null and cardinality(x.warnings) > 0),
               'excluded', count(*) filter (where x.excluded_at is not null))
        from public.felt_review_set(null) x));
  end if;
  return v_out;
end
$$;

-- 13. Readers: a not-counted report is left out (each the live body plus excluded_at is null) ----

-- event_hub_summary (0073 body)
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
                    and not public.is_suspended(c.user_id)),
    'featured', coalesce((select hub_featured from public.events where event_id = p_event_id), false)
  )
$$;

-- event_felt_towns (0073 body)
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

-- event_felt_timeline (0073 body)
create or replace function public.event_felt_timeline(p_event_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with ev as (
    select e.origin_time as t0 from public.events e where e.event_id = p_event_id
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

-- felt_report_is_live (0064 body)
create or replace function public.felt_report_is_live(p_report_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.felt_reports r
     where r.report_id = p_report_id and r.withdrawn_at is null and r.excluded_at is null
  )
$$;

-- my_stats (0064 body)
create or replace function public.my_stats()
returns table (
  member_since timestamptz,
  reports integer,
  detailed_reports integer,
  photo_reports integer,
  comments integer,
  helpful_received integer,
  family_linked boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    (select p.created_at
       from public.profiles p
      where p.user_id = auth.uid()),
    (select count(*)::integer
       from public.felt_reports r
      where r.user_id = auth.uid()
        and r.withdrawn_at is null
        and r.excluded_at is null),
    (select count(*)::integer
       from public.felt_reports r
      where r.user_id = auth.uid()
        and r.withdrawn_at is null
        and r.excluded_at is null
        and exists (select 1 from public.felt_report_details d
                     where d.felt_report_id = r.report_id)),
    (select count(*)::integer
       from public.felt_reports r
      where r.user_id = auth.uid()
        and r.withdrawn_at is null
        and r.excluded_at is null
        and exists (select 1 from public.felt_photos ph
                     where ph.report_id = r.report_id)),
    (select count(*)::integer
       from public.event_comments c
      where c.user_id = auth.uid()
        and c.status = 'visible'),
    (select coalesce(sum(c.helpful_count), 0)::integer
       from public.event_comments c
      where c.user_id = auth.uid()
        and c.status = 'visible'),
    exists (
      select 1
        from public.home_members m
       where m.user_id = auth.uid()
         and m.status = 'approved'
         and (select count(*)
                from public.home_members o
               where o.tag_id = m.tag_id
                 and o.status = 'approved') >= 2
    )
$$;

-- public_profile (0064 body)
create or replace function public.public_profile(p_username text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_viewer uuid := auth.uid();
  v_name text := lower(ltrim(btrim(coalesce(p_username, '')), '@'));
  v_id uuid;
  v_username text;
  v_display text;
  v_avatar text;
  v_private boolean;
  v_since timestamptz;
  v_bio text;
  v_city_id text;
  v_city_name text;
  v_pinned uuid;
  v_self boolean;
  v_status text;
  v_blocked boolean;
  v_full boolean;
  v_hide boolean;
  v_suspended boolean;
  v_roles jsonb;
  v_base jsonb;
begin
  select p.user_id, p.username, p.display_name, p.avatar_path, p.is_private, p.created_at,
         p.bio, p.city_place_id, p.city_name, p.pinned_post_id
    into v_id, v_username, v_display, v_avatar, v_private, v_since,
         v_bio, v_city_id, v_city_name, v_pinned
    from public.profiles p
   where lower(p.username) = v_name;
  if not found then
    return null;
  end if;
  if v_viewer is not null and exists (
    select 1 from public.blocks b where b.blocker_id = v_id and b.blocked_id = v_viewer
  ) then
    return null;
  end if;

  v_self := v_viewer is not null and v_viewer = v_id;
  v_suspended := public.is_suspended(v_id);
  select f.status into v_status
    from public.follows f
   where f.follower_id = v_viewer and f.followee_id = v_id;
  v_blocked := v_viewer is not null and exists (
    select 1 from public.blocks b where b.blocker_id = v_viewer and b.blocked_id = v_id
  );
  if v_suspended and not v_self then
    return jsonb_build_object(
      'user_id', v_id,
      'username', v_username,
      'display_name', null::text,
      'avatar_path', null::text,
      'is_private', v_private,
      'roles', '[]'::jsonb,
      'is_self', false,
      'follow_status', 'none',
      'is_blocked', v_blocked,
      'can_view_full', false,
      'suspended', true
    );
  end if;
  v_full := not v_blocked
    and (not v_private or v_self or coalesce(v_status, '') = 'accepted');
  v_roles := coalesce((
    select jsonb_agg(jsonb_build_object('role', ur.role, 'org_name', ur.org_name))
      from public.user_roles ur where ur.user_id = v_id
  ), '[]'::jsonb);

  v_base := jsonb_build_object(
    'user_id', v_id,
    'username', v_username,
    'display_name', v_display,
    'avatar_path', v_avatar,
    'is_private', v_private,
    'roles', v_roles,
    'is_self', v_self,
    'follow_status', coalesce(v_status, 'none'),
    'is_blocked', v_blocked,
    'can_view_full', v_full,
    'suspended', v_suspended
  );
  if not v_full then
    return v_base;
  end if;

  select coalesce(pp.hide_badges, false) into v_hide
    from (select 1) one
    left join public.profile_private pp on pp.user_id = v_id;

  return v_base || jsonb_build_object(
    'member_since', v_since,
    'bio', v_bio,
    'city_place_id', v_city_id,
    'city_name', v_city_name,
    'pinned_post_id', (
      select po.post_id from public.profile_posts po
       where po.post_id = v_pinned and po.user_id = v_id and po.status = 'visible'
    ),
    'followers', (select count(*) from public.follows f where f.followee_id = v_id and f.status = 'accepted'),
    'following', (select count(*) from public.follows f where f.follower_id = v_id and f.status = 'accepted'),
    'comments', (select count(*) from public.event_comments c where c.user_id = v_id and c.status = 'visible'),
    'helpful_received', (select coalesce(sum(c.helpful_count), 0) from public.event_comments c where c.user_id = v_id and c.status = 'visible'),
    'posts_count', (select count(*) from public.profile_posts po where po.user_id = v_id and po.status = 'visible'),
    'badges_hidden', v_hide,
    'milestones', case when v_hide then null else jsonb_build_object(
      'reports', (select count(*) from public.felt_reports r where r.user_id = v_id and r.withdrawn_at is null and r.excluded_at is null),
      'detailed_reports', (select count(*) from public.felt_reports r
         where r.user_id = v_id
           and r.withdrawn_at is null
           and r.excluded_at is null
           and exists (select 1 from public.felt_report_details d where d.felt_report_id = r.report_id)),
      'photo_reports', (select count(*) from public.felt_reports r
         where r.user_id = v_id
           and r.withdrawn_at is null
           and r.excluded_at is null
           and exists (select 1 from public.felt_photos ph where ph.report_id = r.report_id))
    ) end,
    'recent_comments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'comment_id', rc.comment_id,
               'body', left(rc.body, 280),
               'created_at', rc.created_at,
               'helpful_count', rc.helpful_count,
               'hub_id', e.bumelerze_id,
               'place', e.place,
               'magnitude', e.magnitude
             ) order by rc.created_at desc)
        from (
          select cc.comment_id, cc.event_id, cc.body, cc.created_at, cc.helpful_count
            from public.event_comments cc
           where cc.user_id = v_id and cc.status = 'visible'
           order by cc.created_at desc
           limit 10
        ) rc
        join public.events e on e.event_id = rc.event_id
    ), '[]'::jsonb)
  );
end
$$;

-- surge_state (0085 body)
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
  select e.bumelerze_id, e.place, e.origin_time, count(*)::integer as n
    into v_felt
    from public.events e
    join public.felt_reports fr on fr.event_id = e.event_id
   where e.origin_time > now() - interval '24 hours'
     and e.review_status <> 'deleted'
     and fr.withdrawn_at is null
     and fr.excluded_at is null
     and fr.created_at >= e.origin_time
     and fr.created_at < e.origin_time + interval '1 hour'
     and not exists (select 1 from public.hidden_events h where h.event_id = e.event_id)
   group by e.event_id, e.bumelerze_id, e.place, e.origin_time
  having count(*) >= 50
   order by count(*) desc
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

-- assign_unassigned_felt_reports (0085 body)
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

-- detect_possible_events (0064 body)
create or replace function public.detect_possible_events()
returns setof uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_time_window constant interval := interval '10 minutes';
  v_live_window constant interval := interval '12 minutes';
  v_n_min_users constant integer := 8;
  v_min_cartoon_level constant smallint := 2;
  v_min_gps_share constant double precision := 0.5;
  v_min_cells constant integer := 3;
  v_cooldown constant interval := interval '30 minutes';
  v_cooldown_radius_m constant double precision := 100000;
  v_provider constant text := 'bumelerze-crowd';
  v_region_min_lat constant double precision := 33.0;
  v_region_max_lat constant double precision := 38.5;
  v_region_min_lon constant double precision := 41.0;
  v_region_max_lon constant double precision := 48.5;
  v_bucket bigint := floor(extract(epoch from now()) / 600);
  v_cell record;
  s record;
  v_provider_event_id text;
  v_existing uuid;
  v_new_event_id uuid;
  v_source_record_id uuid;
begin
  for v_cell in
    select left(fr.geohash_p5, 4) as p4, count(distinct fr.user_id) as n
    from public.felt_reports fr
    where fr.event_id is null
      and fr.withdrawn_at is null
      and fr.excluded_at is null
      and fr.user_id is not null
      and fr.created_at >= now() - v_time_window
      and fr.submitted_at >= now() - v_live_window
      and fr.lat between v_region_min_lat and v_region_max_lat
      and fr.lon between v_region_min_lon and v_region_max_lon
    group by left(fr.geohash_p5, 4)
    order by n desc, p4 asc
  loop
    with cluster as (
      select fr.*,
        row_number() over (partition by fr.user_id order by fr.created_at asc) as user_rn
      from public.felt_reports fr
      where fr.event_id is null
        and fr.withdrawn_at is null
        and fr.excluded_at is null
        and fr.user_id is not null
        and fr.created_at >= now() - v_time_window
        and fr.submitted_at >= now() - v_live_window
        and fr.lat between v_region_min_lat and v_region_max_lat
        and fr.lon between v_region_min_lon and v_region_max_lon
        and left(fr.geohash_p5, 4) = any (array[v_cell.p4] || public.geohash_neighbors(v_cell.p4))
    ),
    people as (select * from cluster where user_rn = 1)
    select
      (select count(*) from cluster) as reports,
      count(*) as users,
      count(*) filter (where cartoon_level >= v_min_cartoon_level) as felt,
      count(*) filter (where location_quality = 'gps') as gps,
      count(distinct geohash_p5) filter (where location_quality = 'gps') as cells,
      percentile_cont(0.5) within group (order by lat) filter (where location_quality = 'gps') as lat,
      percentile_cont(0.5) within group (order by lon) filter (where location_quality = 'gps') as lon,
      to_timestamp(percentile_cont(0.5) within group (order by extract(epoch from created_at)::double precision)) as origin_time,
      min(created_at) as first_at,
      array_agg(report_id) as report_ids
    into s
    from people;

    if s.users < v_n_min_users then continue; end if;
    if s.felt * 2 < s.users then continue; end if;
    if s.gps < v_min_gps_share * s.users then continue; end if;
    if s.cells < v_min_cells then continue; end if;

    select e.event_id into v_existing
    from public.events e
    where e.status = 'possible'
      and e.created_at >= now() - v_cooldown
      and ST_DWithin(
            geography(ST_SetSRID(ST_MakePoint(e.lon, e.lat), 4326)),
            geography(ST_SetSRID(ST_MakePoint(s.lon, s.lat), 4326)),
            v_cooldown_radius_m
          )
    limit 1;
    if v_existing is not null then continue; end if;

    v_provider_event_id := 'crowd-' || v_cell.p4 || '-' || v_bucket::text;
    perform pg_advisory_xact_lock(hashtext(v_provider || ':' || v_provider_event_id));
    select esr.event_id into v_existing
    from public.event_source_records esr
    where esr.provider = v_provider and esr.provider_event_id = v_provider_event_id;
    if v_existing is not null then continue; end if;

    insert into public.events (
      origin_time, lat, lon, depth_km, magnitude, mag_type, place, status, region_flag,
      crowd_first_report_at, crowd_user_count, crowd_report_count
    ) values (
      s.origin_time, s.lat, s.lon, null, null, null, null, 'possible',
      (s.lat between v_region_min_lat and v_region_max_lat and s.lon between v_region_min_lon and v_region_max_lon),
      s.first_at, s.users, s.reports
    )
    returning event_id into v_new_event_id;

    insert into public.event_source_records (
      event_id, provider, provider_event_id, raw_payload,
      parsed_origin_time, parsed_lat, parsed_lon, parsed_depth_km,
      parsed_magnitude, parsed_mag_type, parsed_place
    ) values (
      v_new_event_id, v_provider, v_provider_event_id,
      jsonb_build_object(
        'rule', 'crowd-v2', 'report_count', s.reports, 'user_count', s.users,
        'felt_count', s.felt, 'gps_count', s.gps, 'p5_cells', s.cells,
        'first_report_at', s.first_at, 'seed_cell', v_cell.p4
      ),
      s.origin_time, s.lat, s.lon, null, null, null, null
    )
    returning source_record_id into v_source_record_id;

    update public.events
    set origin_time_source_id = v_source_record_id, location_source_id = v_source_record_id
    where event_id = v_new_event_id;

    update public.felt_reports fr
    set event_id = v_new_event_id
    where fr.report_id = any (s.report_ids);

    return next v_new_event_id;
  end loop;
  return;
end
$$;

-- event_comments_before_insert (0064 body)
create or replace function public.event_comments_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_anonymous boolean := coalesce((auth.jwt() ->> 'is_anonymous')::boolean, true);
  v_recent integer;
  v_parent record;
begin
  perform public.assert_not_restricted(new.user_id, 'event_comments');
  perform public.assert_guidelines_accepted(new.user_id, 'event_comments');
  new.created_at := now();
  new.updated_at := now();
  new.helpful_count := 0;
  new.reply_count := 0;
  new.flag_count := 0;
  new.hidden_reason := null;
  new.author_deleted_at := null;
  new.account_deleted_at := null;
  new.status := case when v_anonymous then 'pending' else 'visible' end;
  new.body := btrim(new.body);

  if new.parent_id is not null then
    select parent_id, event_id into v_parent from public.event_comments where comment_id = new.parent_id;
    if not found or v_parent.event_id <> new.event_id then
      raise exception 'event_comments: reply target not found' using errcode = '22023';
    end if;
    if v_parent.parent_id is not null then
      new.parent_id := v_parent.parent_id;
    end if;
  end if;

  select count(*) into v_recent from public.event_comments
  where user_id = new.user_id and created_at > now() - interval '10 minutes';
  if v_recent >= 10 then
    raise exception 'event_comments: too many comments, try again in a few minutes' using errcode = '54000';
  end if;

  select fr.geohash_p5 into new.area_geohash
  from public.felt_reports fr
  where fr.user_id = new.user_id and fr.event_id = new.event_id
    and fr.withdrawn_at is null
    and fr.excluded_at is null
  order by fr.created_at desc
  limit 1;

  return new;
end
$$;

-- admin_stats (0066 body)
create or replace function public.admin_stats(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_tz text := 'Asia/Baghdad';
  v_to date := (now() at time zone 'Asia/Baghdad')::date;
  v_from date;
  v_step text;
  v_series jsonb;
  v_totals jsonb;
  v_buildings jsonb;
  v_since timestamptz;
begin
  if v_uid is null or not public.has_permission(v_uid, 'stats.read') then
    raise exception 'admin_stats: not_allowed' using errcode = '42501';
  end if;
  if p_days in (7, 30, 90) then
    v_from := v_to - (p_days - 1);
  else
    select least(
             coalesce((select min(u.created_at) from auth.users u where coalesce(u.is_anonymous, false) = false), now()),
             coalesce((select min(r.created_at) from public.felt_reports r), now())
           )
      into v_since;
    v_from := greatest((v_since at time zone v_tz)::date, v_to - 730);
  end if;
  v_step := case when v_to - v_from > 120 then 'week' else 'day' end;
  v_since := (v_from::timestamp at time zone v_tz);

  with buckets as (
    select b::date as d,
           (b::timestamp at time zone v_tz) as t0,
           ((b + case when v_step = 'week' then interval '7 days' else interval '1 day' end)::timestamp at time zone v_tz) as t1
      from generate_series(
             case when v_step = 'week' then date_trunc('week', v_from::timestamp) else v_from::timestamp end,
             v_to::timestamp,
             case when v_step = 'week' then interval '7 days' else interval '1 day' end) as b
  )
  select jsonb_agg(jsonb_build_object(
           'date', bk.d,
           'accounts', (select count(*) from auth.users u
                         where coalesce(u.is_anonymous, false) = false
                           and u.created_at >= bk.t0 and u.created_at < bk.t1),
           'felt', (select count(*) from public.felt_reports r
                     where r.withdrawn_at is null and r.excluded_at is null and r.created_at >= bk.t0 and r.created_at < bk.t1),
           'checkins', (select count(*) from public.safety_checkins c
                         where c.status = 'safe' and c.created_at >= bk.t0 and c.created_at < bk.t1),
           'comments', (select count(*) from public.event_comments c
                         where c.created_at >= bk.t0 and c.created_at < bk.t1)
                     + (select count(*) from public.post_comments c
                         where c.created_at >= bk.t0 and c.created_at < bk.t1),
           'waiting', (select count(*) from public.event_comments c
                        where c.status = 'pending' and c.created_at >= bk.t0 and c.created_at < bk.t1)
                    + (select count(*) from public.post_comments c
                        where c.status = 'pending' and c.created_at >= bk.t0 and c.created_at < bk.t1),
           'devices', jsonb_build_object(
             'web', (select count(*) from public.push_subscriptions s
                      where s.kind = 'web' and s.created_at < bk.t1
                        and (s.disabled_at is null or s.disabled_at >= bk.t1)),
             'ios', (select count(*) from public.push_subscriptions s
                      join public.app_presence ap on ap.user_id = s.user_id and ap.platform = 'ios'
                      where s.kind = 'expo' and s.created_at < bk.t1
                        and (s.disabled_at is null or s.disabled_at >= bk.t1)),
             'android', (select count(*) from public.push_subscriptions s
                          join public.app_presence ap on ap.user_id = s.user_id and ap.platform = 'android'
                          where s.kind = 'expo' and s.created_at < bk.t1
                            and (s.disabled_at is null or s.disabled_at >= bk.t1)),
             'other', (select count(*) from public.push_subscriptions s
                        left join public.app_presence ap on ap.user_id = s.user_id
                        where s.kind = 'expo' and s.created_at < bk.t1
                          and (s.disabled_at is null or s.disabled_at >= bk.t1)
                          and (ap.platform is null or ap.platform not in ('ios', 'android'))))
         ) order by bk.d)
    into v_series
    from buckets bk;

  select jsonb_build_object(
           'accounts', (select count(*) from auth.users u where coalesce(u.is_anonymous, false) = false),
           'accounts_new', (select count(*) from auth.users u
                             where coalesce(u.is_anonymous, false) = false and u.created_at >= v_since),
           'felt', (select count(*) from public.felt_reports r
                     where r.withdrawn_at is null and r.excluded_at is null and r.created_at >= v_since),
           'checkins', (select count(*) from public.safety_checkins c
                         where c.status = 'safe' and c.created_at >= v_since),
           'waiting', (select count(*) from public.event_comments c where c.status = 'pending')
                    + (select count(*) from public.post_comments c where c.status = 'pending')
                    + (select count(*) from public.profile_posts p where p.status = 'pending')
                    + (select count(*) from public.felt_photos f where f.moderation_status = 'pending'))
    into v_totals;

  with latest as (
    select distinct on (a.tag_id) a.tag_id, a.vc_most_likely as vc
      from public.home_assessments a
     order by a.tag_id, a.created_at desc
  ),
  homes as (
    select h.tag_id, coalesce(public.area_town(h.lat, h.lon), 'other') as area, l.vc
      from public.home_tags h
      left join latest l on l.tag_id = h.tag_id
     where h.status = 'active'
  )
  select jsonb_build_object(
           'homes', (select count(*) from homes),
           'classes', (select jsonb_object_agg(v.vc, (select count(*) from homes where homes.vc = v.vc))
                         from (values ('A'), ('B'), ('C'), ('D'), ('E'), ('F')) as v(vc)),
           'areas', coalesce((select jsonb_agg(jsonb_build_object('area', x.area, 'homes', x.n)
                                              order by (x.area = 'other'), x.n desc, x.area)
                                from (select homes.area, count(*) as n from homes group by homes.area) x), '[]'::jsonb))
    into v_buildings;

  return jsonb_build_object(
    'from', v_from,
    'to', v_to,
    'step', v_step,
    'days', case when p_days in (7, 30, 90) then p_days end,
    'totals', v_totals,
    'series', coalesce(v_series, '[]'::jsonb),
    'buildings', v_buildings
  );
end
$$;

-- admin_hide_impact (0085 body)
create or replace function public.admin_hide_impact(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.has_permission(v_uid, 'events.hide') then
    raise exception 'admin_hide_impact: not_allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events e where e.event_id = p_event_id) then
    raise exception 'admin_hide_impact: event_not_found' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'felt_reports', (select count(*)::integer from public.felt_reports fr
                      where fr.event_id = p_event_id and fr.withdrawn_at is null and fr.excluded_at is null),
    'safety_checkins', (select count(*)::integer from public.safety_checkins c
                         where c.event_id = p_event_id and c.status = 'safe'),
    'on_home', exists (select 1 from public.home_pins p
                        where p.event_id = p_event_id and p.removed_at is null and p.ends_at > now()));
end
$$;

-- 14. My data (0082 body): the export keeps its felt report rows as they were, without the mark --
create or replace function public.export_my_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_out jsonb;
begin
  v_out := public.export_my_data_0065()
    || jsonb_build_object(
      'officials_view', jsonb_build_object(
        'shown', coalesce((
          select p.is_private = false
            from public.profiles p
            join auth.users u on u.id = p.user_id
           where p.user_id = v_uid and coalesce(u.is_anonymous, false) = false
        ), false)
      )
    );
  if jsonb_typeof(v_out -> 'felt_reports') = 'array' then
    v_out := jsonb_set(v_out, '{felt_reports}', coalesce((
      select jsonb_agg(x.r - array['excluded_at', 'excluded_by', 'excluded_reason', 'excluded_note'] order by x.i)
        from jsonb_array_elements(v_out -> 'felt_reports') with ordinality as x(r, i)), '[]'::jsonb));
  end if;
  return v_out;
end
$$;

-- 15. Who may call what ----------------------------------------------------------------------------
revoke all on function public.felt_review_set(text[]) from public, anon, authenticated;
revoke all on function public.felt_review_row(uuid, text[]) from public, anon, authenticated;
revoke all on function public.admin_felt_reports(text, uuid, timestamptz, integer) from public, anon;
grant execute on function public.admin_felt_reports(text, uuid, timestamptz, integer) to authenticated;
revoke all on function public.admin_felt_find_events(text, integer) from public, anon;
grant execute on function public.admin_felt_find_events(text, integer) to authenticated;
revoke all on function public.admin_exclude_felt_report(uuid, text, text) from public, anon;
grant execute on function public.admin_exclude_felt_report(uuid, text, text) to authenticated;
revoke all on function public.admin_include_felt_report(uuid) from public, anon;
grant execute on function public.admin_include_felt_report(uuid) to authenticated;
revoke all on function public.is_content_audit_action(text) from public, anon;
grant execute on function public.is_content_audit_action(text) to authenticated;
revoke all on function public.excluded_report_ids(uuid[], text) from public;
grant execute on function public.excluded_report_ids(uuid[], text) to anon, authenticated;
revoke all on function public.admin_tool_counts() from public, anon;
grant execute on function public.admin_tool_counts() to authenticated;
revoke all on function public.felt_reports_server_times() from public, anon, authenticated;
revoke all on function public.surge_state() from public, anon, authenticated;
revoke all on function public.assign_unassigned_felt_reports() from public, anon, authenticated;
revoke all on function public.detect_possible_events() from public, anon, authenticated;
revoke all on function public.admin_stats(integer) from public, anon;
grant execute on function public.admin_stats(integer) to authenticated;
revoke all on function public.admin_hide_impact(uuid) from public, anon;
grant execute on function public.admin_hide_impact(uuid) to authenticated;
revoke all on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated;

-- 16. Check ----------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}';
  v_name text;
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'felt_reports'
         and column_name in ('excluded_at', 'excluded_by', 'excluded_reason', 'excluded_note')) <> 4
     or not exists (select 1 from pg_constraint where conrelid = 'public.felt_reports'::regclass
                     and conname = 'felt_reports_excluded_check')
     or not exists (select 1 from pg_constraint where conrelid = 'public.felt_reports'::regclass
                     and conname = 'felt_reports_excluded_note_check') then
    v_missing := v_missing || 'the mark'::text;
  end if;
  if not exists (select 1 from pg_proc p where p.oid = 'public.felt_reports_server_times()'::regprocedure
                  and p.prosrc like '%new.withdrawn_at := null;%' and p.prosrc like '%new.restored_at := null;%') then
    v_missing := v_missing || 'felt_reports_server_times clears the withdraw columns'::text;
  end if;
  if not exists (
    select 1 from pg_indexes
     where schemaname = 'public' and indexname = 'felt_reports_device_event_live_uq'
       and indexdef like '%(device_id, event_id)%'
       and indexdef like '%withdrawn_at IS NULL%'
       and indexdef not like '%excluded_at%'
  ) then
    v_missing := v_missing || 'the slot index on withdrawn_at only'::text;
  end if;
  if has_table_privilege('anon', 'public.felt_reports', 'update')
     or has_table_privilege('authenticated', 'public.felt_reports', 'update')
     or has_table_privilege('anon', 'public.felt_reports', 'delete')
     or has_table_privilege('authenticated', 'public.felt_reports', 'delete')
     or has_any_column_privilege('anon', 'public.felt_reports', 'update')
     or has_any_column_privilege('authenticated', 'public.felt_reports', 'update')
     or has_table_privilege('authenticated', 'public.felt_reports', 'select')
     or has_any_column_privilege('anon', 'public.felt_reports', 'select')
     or has_column_privilege('authenticated', 'public.felt_reports', 'excluded_at', 'select')
     or has_column_privilege('authenticated', 'public.felt_reports', 'excluded_by', 'select')
     or has_column_privilege('authenticated', 'public.felt_reports', 'excluded_reason', 'select')
     or has_column_privilege('authenticated', 'public.felt_reports', 'excluded_note', 'select')
     or not has_column_privilege('authenticated', 'public.felt_reports', 'user_id', 'select')
     or not has_column_privilege('authenticated', 'public.felt_reports', 'restored_at', 'select')
     or not has_table_privilege('authenticated', 'public.felt_reports', 'insert') then
    v_missing := v_missing || 'felt_reports client privileges'::text;
  end if;
  if (select count(*) from public.role_permissions where permission = 'felt.review'
       and role in ('admin', 'official', 'moderator')) <> 3
     or exists (select 1 from public.role_permissions where permission = 'felt.review'
                 and role not in ('admin', 'official', 'moderator')) then
    v_missing := v_missing || 'felt.review for admin, official and moderator'::text;
  end if;
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.moderation_log'::regclass
       and conname = 'moderation_log_action_check'
       and pg_get_constraintdef(oid) like '%felt_report_exclude%'
       and pg_get_constraintdef(oid) like '%felt_report_include%'
       and pg_get_constraintdef(oid) like '%event_hide%'
       and pg_get_constraintdef(oid) like '%home_unpin%'
  ) or not exists (
    select 1 from pg_constraint
     where conrelid = 'public.moderation_log'::regclass
       and conname = 'moderation_log_target_type_check'
       and pg_get_constraintdef(oid) like '%''felt_report''%'
       and pg_get_constraintdef(oid) like '%''felt_photo''%'
       and pg_get_constraintdef(oid) like '%''event''%'
  ) then
    v_missing := v_missing || 'activity log actions and target type'::text;
  end if;
  foreach v_name in array array[
    'public.admin_felt_reports(text, uuid, timestamptz, integer)',
    'public.admin_felt_find_events(text, integer)',
    'public.admin_exclude_felt_report(uuid, text, text)',
    'public.admin_include_felt_report(uuid)']
  loop
    if has_function_privilege('anon', v_name, 'execute')
       or not has_function_privilege('authenticated', v_name, 'execute') then
      v_missing := v_missing || ('grants of ' || v_name);
    end if;
  end loop;
  foreach v_name in array array[
    'public.felt_review_set(text[])', 'public.felt_review_row(uuid, text[])']
  loop
    if has_function_privilege('anon', v_name, 'execute')
       or has_function_privilege('authenticated', v_name, 'execute') then
      v_missing := v_missing || ('internal ' || v_name);
    end if;
  end loop;
  if not has_function_privilege('anon', 'public.excluded_report_ids(uuid[], text)', 'execute')
     or not has_function_privilege('authenticated', 'public.excluded_report_ids(uuid[], text)', 'execute')
     or not exists (select 1 from pg_proc p where p.oid = 'public.existing_report_ids(uuid[], text)'::regprocedure
                     and p.prosrc not like '%excluded_at%') then
    v_missing := v_missing || 'excluded_report_ids and existing_report_ids'::text;
  end if;
  foreach v_name in array array[
    'felt_reports_server_times', 'event_hub_summary', 'event_felt_towns', 'event_felt_timeline',
    'my_stats', 'public_profile', 'surge_state', 'assign_unassigned_felt_reports',
    'detect_possible_events', 'felt_report_is_live', 'event_comments_before_insert', 'admin_stats',
    'admin_hide_impact', 'admin_tool_counts', 'export_my_data']
  loop
    if not exists (
      select 1 from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname = v_name
         and p.prosrc like '%excluded%'
    ) then
      v_missing := v_missing || ('not-counted check in ' || v_name);
    end if;
  end loop;
  if not exists (select 1 from pg_proc p where p.oid = 'public.is_content_audit_action(text)'::regprocedure
                  and p.prosrc like '%felt_report_exclude%' and p.prosrc like '%felt_report_include%'
                  and p.prosrc like '%profile_restore%')
     or not has_function_privilege('authenticated', 'public.is_content_audit_action(text)', 'execute') then
    v_missing := v_missing || 'is_content_audit_action lists the felt report actions'::text;
  end if;
  if not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
                  and p.proname = 'export_my_data' and p.prosrc like '%officials_view%') then
    v_missing := v_missing || 'export_my_data officials_view'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0086: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
