-- 0091: an account with two-step sign-in does nothing in public until the code was entered.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why (status check 2026-12-15, finding S-05; live note L-02). Since 0076
-- admin and official tools need a session that entered the 6-digit code
-- (aal2). Ordinary writes did not: with the password alone, a session of
-- the official account could still comment in a hub, post on its profile,
-- change its name, bio and picture, and call delete_my_account (which
-- removes the account, its rank and with it official_account_id()). One
-- account holds a rank on 2026-12-21; it is the official account and it
-- has a verified factor.
--
-- 1. session_two_step_ok(): true when the caller has no verified factor,
--    or this session entered the code. An account that never turned
--    two-step sign-in on is not affected.
-- 2. two_step_guard, a trigger before insert, update and delete on
--    event_comments, profile_posts, post_comments and profiles: a call
--    from an app that writes the caller's own row is refused (42501,
--    two_step_needed) unless session_two_step_ok(). It runs first and
--    covers the policies and every function that writes there (comments,
--    posts, shares, edits, restores, profile fields, pinned post). Rows of
--    other people, moderators' actions (they need aal2 since 0076), the
--    server's own jobs and counters are not touched.
-- 3. Profile pictures: 0090's two avatar policies plus the same check.
-- 4. delete_my_account: the 0083 function, unchanged, plus the check right
--    after the "no account" check.
-- 5. my_roles(): the caller's own public badges (role, organisation). The
--    Me screen read user_roles directly, which 0080 closed to clients.
-- 6. A check at the end fails the whole paste when a part is missing.
--
-- Left as it is: reading, following, reactions, flags, felt reports, home
-- tags, feedback (none speaks in public as the account); password and
-- e-mail changes (Supabase Auth's own rules).
--
-- Needs 0076 (aal2 for permissions), 0083 (delete_my_account), 0090 (the
-- avatar policies) as applied live.

-- 1. The session check ---------------------------------------------------------------------------
create or replace function public.session_two_step_ok()
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (
        select 1
          from auth.mfa_factors f
         where f.user_id = auth.uid()
           and f.status::text = 'verified'
      )
$$;
revoke all on function public.session_two_step_ok() from public, anon;
grant execute on function public.session_two_step_ok() to authenticated, service_role;

-- 2. The guard on public writes ------------------------------------------------------------------
create or replace function public.two_step_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_own boolean := false;
begin
  if v_uid is not null and public.request_is_client() then
    if tg_op = 'INSERT' then
      v_own := new.user_id = v_uid;
    elsif tg_op = 'UPDATE' then
      v_own := old.user_id = v_uid or new.user_id = v_uid;
    else
      v_own := old.user_id = v_uid;
    end if;
    if coalesce(v_own, false) and not public.session_two_step_ok() then
      raise exception '%: two_step_needed', tg_table_name using errcode = '42501',
        hint = 'Enter the sign-in code on this device first.';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$$;
revoke all on function public.two_step_guard() from public, anon, authenticated;

drop trigger if exists a0_two_step_guard on public.event_comments;
create trigger a0_two_step_guard
  before insert or update or delete on public.event_comments
  for each row execute function public.two_step_guard();
drop trigger if exists a0_two_step_guard on public.profile_posts;
create trigger a0_two_step_guard
  before insert or update or delete on public.profile_posts
  for each row execute function public.two_step_guard();
drop trigger if exists a0_two_step_guard on public.post_comments;
create trigger a0_two_step_guard
  before insert or update or delete on public.post_comments
  for each row execute function public.two_step_guard();
drop trigger if exists a0_two_step_guard on public.profiles;
create trigger a0_two_step_guard
  before insert or update or delete on public.profiles
  for each row execute function public.two_step_guard();

-- 3. Profile pictures ----------------------------------------------------------------------------
-- 0090's avatars_insert_own plus the session check.
drop policy if exists avatars_insert_own on storage.objects;
create policy avatars_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
    and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    and not public.my_is_restricted()
    and public.session_two_step_ok()
    and public.upload_path_ok('avatars', name, auth.uid())
    and public.my_recent_upload_count('avatars') < 5
    and public.bucket_has_room('avatars')
  );

-- 0090's avatars_update_own plus the session check.
drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
    and not public.my_is_restricted()
    and public.session_two_step_ok()
    and public.upload_path_ok('avatars', name, auth.uid())
  );

-- 4. Delete my account ---------------------------------------------------------------------------
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_tags uuid[];
  v_complexes uuid[];
  v_keep_evidence boolean;
  v_salt text := gen_random_uuid()::text;
begin
  if v_uid is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'delete_my_account: no account to delete' using errcode = '42501';
  end if;
  if not public.session_two_step_ok() then
    raise exception 'delete_my_account: two_step_needed' using errcode = '42501',
      hint = 'Enter the sign-in code on this device first.';
  end if;

  select coalesce(array_agg(t.tag_id), '{}'::uuid[]) into v_tags
    from public.home_tags t
   where t.owner_user_id = v_uid
      or exists (
        select 1 from public.home_members m
         where m.tag_id = t.tag_id and m.user_id = v_uid and m.role = 'owner'
      );
  select coalesce(array_agg(distinct t.complex_id), '{}'::uuid[]) into v_complexes
    from public.home_tags t
   where t.tag_id = any (v_tags) and t.complex_id is not null;
  delete from public.home_tags where tag_id = any (v_tags);
  delete from public.building_complexes c
   where c.complex_id = any (v_complexes)
     and not exists (select 1 from public.home_tags h where h.complex_id = c.complex_id);

  update public.comment_flags f
     set settled = true
   where not f.settled
     and f.comment_id in (select c.comment_id from public.event_comments c where c.user_id = v_uid);
  update public.event_comments c
     set body = '',
         area_geohash = null,
         user_id = null,
         account_deleted_at = now(),
         flag_count = 0,
         author_deleted_prev_status = null,
         author_deleted_prev_reason = null,
         author_deleted_at = case
           when c.status in ('visible', 'removed') then c.author_deleted_at
           else coalesce(c.author_deleted_at, now()) end,
         hidden_reason = case
           when c.status in ('visible', 'removed') then c.hidden_reason
           else 'account_deleted' end,
         status = case
           when c.status in ('visible', 'removed') then c.status
           else 'hidden' end,
         updated_at = now()
   where c.user_id = v_uid;

  select exists (
    select 1
      from public.account_restrictions r
     where r.user_id = v_uid
       and r.lifted_at is null
       and r.starts_at <= now()
       and (r.ends_at is null or r.ends_at > now())
       and (r.level in ('restrict', 'suspend') or r.appeal_requested_at is not null)
  ) into v_keep_evidence;
  if not v_keep_evidence then
    delete from public.moderation_evidence where author_id = v_uid;
  end if;

  update public.moderation_log
     set snapshot = null
   where target_user_id = v_uid and action = 'profile_reset' and snapshot is not null;

  -- The account's photo files: its own folders, and through the triggers
  -- the file of every photo row of its reports and feedback.
  perform public.queue_storage_purge('avatars', v_uid::text);
  perform public.queue_storage_purge('felt-photos', v_uid::text);
  perform public.queue_storage_purge('feedback-photos', v_uid::text);
  delete from public.felt_photos p
   using public.felt_reports r
   where p.report_id = r.report_id and r.user_id = v_uid;
  delete from public.feedback_photos p
   using public.feedback f
   where p.feedback_id = f.feedback_id and f.user_id = v_uid;

  -- Research data stays, unlinked: no account, no install, location at
  -- about 1 km. Feedback keeps its message without contact or install.
  update public.felt_reports
     set user_id = null,
         device_id = 'deleted-' || left(encode(sha256(convert_to(v_salt || device_id, 'UTF8')), 'hex'), 32),
         lat = round(lat::numeric, 2)::double precision,
         lon = round(lon::numeric, 2)::double precision
   where user_id = v_uid;
  update public.feedback
     set user_id = null,
         contact = null,
         device_id = 'deleted-' || left(encode(sha256(convert_to(v_salt || device_id, 'UTF8')), 'hex'), 32)
   where user_id = v_uid;
  delete from public.felt_comments where user_id = v_uid;

  delete from public.comment_reactions where user_id = v_uid;
  delete from public.comment_flags where user_id = v_uid;
  delete from public.notification_subscriptions where user_id = v_uid;
  delete from public.user_roles where user_id = v_uid;
  delete from public.profile_private where user_id = v_uid;
  delete from public.profiles where user_id = v_uid;
  delete from auth.users where id = v_uid;
end
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- 5. My own badges -------------------------------------------------------------------------------
create or replace function public.my_roles()
returns table (role text, org_name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ur.role, ur.org_name
    from public.user_roles ur
   where ur.user_id = auth.uid()
   order by ur.role
$$;
revoke all on function public.my_roles() from public, anon;
grant execute on function public.my_roles() to authenticated;

-- 6. The check ------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}'::text[];
  v_table text;
begin
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.session_two_step_ok()')
       and p.prosecdef
       and position('f.status::text = ''verified''' in p.prosrc) > 0
       and position('= ''aal2''' in p.prosrc) > 0
  ) then
    v_missing := v_missing || 'session_two_step_ok'::text;
  end if;
  foreach v_table in array array['event_comments', 'profile_posts', 'post_comments', 'profiles'] loop
    if not exists (
      select 1 from pg_trigger t
       where t.tgrelid = ('public.' || v_table)::regclass
         and t.tgname = 'a0_two_step_guard'
         and t.tgfoid = to_regprocedure('public.two_step_guard()')
         and t.tgenabled = 'O'
         and (t.tgtype & 2) = 2
         and (t.tgtype & 28) = 28
    ) then
      v_missing := v_missing || ('trigger on ' || v_table)::text;
    end if;
  end loop;
  if (select count(*) from pg_policies q
       where q.schemaname = 'storage' and q.tablename = 'objects'
         and q.policyname in ('avatars_insert_own', 'avatars_update_own')
         and position('session_two_step_ok()' in q.with_check) > 0
         and position('upload_path_ok(''avatars''' in q.with_check) > 0) <> 2 then
    v_missing := v_missing || 'avatar policies'::text;
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.delete_my_account()')
       and p.prosecdef
       and position('delete_my_account: two_step_needed' in p.prosrc) > 0
       and position('queue_storage_purge(''feedback-photos''' in p.prosrc) > 0
       and position('delete from auth.users where id = v_uid' in p.prosrc) > 0
  ) then
    v_missing := v_missing || 'delete_my_account'::text;
  end if;
  if has_function_privilege('anon', 'public.delete_my_account()', 'execute')
     or not has_function_privilege('authenticated', 'public.delete_my_account()', 'execute')
     or has_function_privilege('anon', 'public.my_roles()', 'execute')
     or not has_function_privilege('authenticated', 'public.my_roles()', 'execute')
     or has_function_privilege('anon', 'public.session_two_step_ok()', 'execute')
     or not has_function_privilege('authenticated', 'public.session_two_step_ok()', 'execute')
     or has_function_privilege('authenticated', 'public.two_step_guard()', 'execute') then
    v_missing := v_missing || 'grants'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0091: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
