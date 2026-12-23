-- 0098: the Home answer is prepared once instead of worked out for every phone.
--
-- Every open Home asks home_extras() once a minute (the message, the chosen
-- and the hidden earthquakes). The answer is the same for everyone, but it
-- was worked out again for each call.
--
-- 1. home_extras_build() is the body of home_extras() from 0085, unchanged.
-- 2. home_extras_ready holds one row: the answer and when it was prepared.
-- 3. home_extras_refresh() prepares it. It takes the row first and reads the
--    tables after, so two changes at the same moment cannot lose one.
-- 4. A change to a message, a chosen or a hidden earthquake prepares it at
--    once, in the same transaction; a failure there never blocks the change.
-- 5. A job prepares it every minute, for start times and for changes to the
--    earthquakes themselves. End times are also kept by the phone.
-- 6. home_extras() hands out the prepared answer. If it is older than 10
--    minutes (the job stopped) it works the answer out as before.
-- 7. A last block checks the result.
--
-- Needs 0084, 0085 and 0089 as applied live. No app change.

-- 1. The answer, worked out ------------------------------------------------------------------------
create or replace function public.home_extras_build()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'notice', (
      select jsonb_build_object(
               'notice_id', n.notice_id,
               'kind', n.kind,
               'texts', jsonb_strip_nulls(jsonb_build_object(
                 'en', n.text_en, 'ckb', n.text_ckb, 'kmr', n.text_kmr, 'ar', n.text_ar)),
               'starts_at', n.starts_at,
               'ends_at', n.ends_at)
        from public.home_notices n
       where n.removed_at is null
         and n.starts_at <= now()
         and n.ends_at > now()
       order by n.starts_at desc
       limit 1),
    'pins', coalesce((
      select jsonb_agg(public.home_event_json(x.event_id) || jsonb_build_object('pinned_at', x.pinned_at, 'ends_at', x.ends_at)
                       order by x.origin_time desc)
        from (
          select p.event_id, p.pinned_at, p.ends_at, e.origin_time
            from public.home_pins p
            join public.events e on e.event_id = p.event_id
           where p.removed_at is null
             and p.ends_at > now()
             and e.merged_into is null
             and e.review_status <> 'deleted'
             and e.status = 'published'
             and not exists (select 1 from public.hidden_events h where h.event_id = p.event_id)
           order by p.pinned_at desc
           limit 3
        ) x), '[]'::jsonb),
    'hidden', coalesce((
      select jsonb_agg(jsonb_build_object(
               'bumelerze_id', e.bumelerze_id,
               'provider_ids', public.event_provider_ids(h.event_id),
               'reason_kind', case when h.reason = 'duplicate' then 'duplicate' else 'removed' end,
               'kept', case when h.reason = 'duplicate' and k.event_id is not null then jsonb_build_object(
                         'bumelerze_id', k.bumelerze_id,
                         'provider_ids', public.event_provider_ids(k.event_id)) end)
             order by h.hidden_at desc, h.event_id)
        from public.hidden_events h
        join public.events e on e.event_id = h.event_id
        left join public.events k on k.event_id = h.kept_event_id), '[]'::jsonb)
  )
$$;
revoke all on function public.home_extras_build() from public, anon, authenticated;

-- 2. The answer, prepared --------------------------------------------------------------------------
create table if not exists public.home_extras_ready (
  id smallint primary key default 1,
  answer jsonb not null,
  built_at timestamptz not null,
  constraint home_extras_ready_one_row check (id = 1)
);
alter table public.home_extras_ready enable row level security;
revoke all on public.home_extras_ready from public, anon, authenticated;

-- 3. Preparing it ----------------------------------------------------------------------------------
create or replace function public.home_extras_refresh()
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  perform 1 from public.home_extras_ready r where r.id = 1 for update;
  insert into public.home_extras_ready as r (id, answer, built_at)
  values (1, public.home_extras_build(), now())
  on conflict (id) do update set answer = excluded.answer, built_at = excluded.built_at;
end
$$;
revoke all on function public.home_extras_refresh() from public, anon, authenticated;

-- 4. At once after a change ------------------------------------------------------------------------
create or replace function public.home_extras_changed()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    perform public.home_extras_refresh();
  exception when others then
    update public.home_extras_ready set built_at = '-infinity' where id = 1;
  end;
  return null;
end
$$;
revoke all on function public.home_extras_changed() from public, anon, authenticated;

drop trigger if exists home_notices_refresh_home on public.home_notices;
create trigger home_notices_refresh_home
  after insert or update or delete on public.home_notices
  for each statement execute function public.home_extras_changed();
drop trigger if exists home_pins_refresh_home on public.home_pins;
create trigger home_pins_refresh_home
  after insert or update or delete on public.home_pins
  for each statement execute function public.home_extras_changed();
drop trigger if exists hidden_events_refresh_home on public.hidden_events;
create trigger hidden_events_refresh_home
  after insert or update or delete on public.hidden_events
  for each statement execute function public.home_extras_changed();

-- 5. Every minute ----------------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from cron.job where cron.job.jobname = 'home_extras_refresh') then
    perform cron.unschedule('home_extras_refresh');
  end if;
  perform cron.schedule('home_extras_refresh', '* * * * *', $cron$select public.home_extras_refresh();$cron$);
end
$$;
select public.home_extras_refresh();

-- 6. What the phones ask ---------------------------------------------------------------------------
create or replace function public.home_extras()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_answer jsonb;
begin
  select r.answer into v_answer
    from public.home_extras_ready r
   where r.id = 1 and r.built_at > now() - interval '10 minutes';
  if v_answer is null then
    v_answer := public.home_extras_build();
  end if;
  return v_answer;
end
$$;
revoke all on function public.home_extras() from public;
grant execute on function public.home_extras() to anon, authenticated;

-- 7. Self-check ------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}';
  v_name text;
begin
  if public.home_extras() is distinct from public.home_extras_build() then
    v_missing := v_missing || 'the prepared answer'::text;
  end if;
  if not exists (select 1 from cron.job where cron.job.jobname = 'home_extras_refresh') then
    v_missing := v_missing || 'cron home_extras_refresh'::text;
  end if;
  if (select count(*) from pg_trigger t where t.tgname in ('home_notices_refresh_home', 'home_pins_refresh_home', 'hidden_events_refresh_home')) <> 3 then
    v_missing := v_missing || 'the three triggers'::text;
  end if;
  if not has_function_privilege('anon', 'public.home_extras()', 'execute')
     or not has_function_privilege('authenticated', 'public.home_extras()', 'execute') then
    v_missing := v_missing || 'home_extras is open to the app'::text;
  end if;
  if has_table_privilege('anon', 'public.home_extras_ready', 'select')
     or has_table_privilege('authenticated', 'public.home_extras_ready', 'select') then
    v_missing := v_missing || 'home_extras_ready is closed to the app'::text;
  end if;
  foreach v_name in array array['home_extras_build', 'home_extras_refresh', 'home_extras_changed'] loop
    if has_function_privilege('anon', 'public.' || v_name || '()', 'execute')
       or has_function_privilege('authenticated', 'public.' || v_name || '()', 'execute') then
      v_missing := v_missing || (v_name || ' is closed to the app');
    end if;
  end loop;
  if array_length(v_missing, 1) > 0 then
    raise exception '0098: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
