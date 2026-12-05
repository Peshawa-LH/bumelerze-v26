-- 0088: a flag counts toward hiding a comment only from an account at least 7 days old.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why (security audit 2026-10-27, DB-14). Three open flags that count send
-- an ordinary person's visible event comment back to review (status
-- pending, hidden_reason flagged; comment_flags_after_insert 0052). A flag
-- counts when the flagger is not a guest (0052). Three new accounts made
-- the same day could therefore hide any comment until a moderator acts.
-- Owner's decision (2026-12-05): an account counts from 7 days.
--
-- 1. comment_flags_before_insert: the 0056 function, unchanged, except
--    that counts also needs the account to be at least 7 days old. The age
--    starts at the later of auth.users.created_at and email_confirmed_at: a
--    guest becomes an account in place (same user id, created_at stays the
--    day the guest started), so the confirmed email marks the day the
--    account began. No confirmed email (an account linked through another
--    sign-in): created_at alone. A user missing from auth.users does not
--    count, as before.
-- 2. A check at the end fails the whole paste when the new function or the
--    two triggers of 0052 are not in place.
--
-- Unchanged: every flag is still stored and accepted, flag_count still
-- counts every open flag (moderators see them all in the queue), the limit
-- of 30 flags a day, the reasons and notes, the rank rule and the number 3
-- in comment_flags_after_insert, and flags already stored (their counts
-- stays as it was). The person flagging sees nothing different.
--
-- Error tokens (as 0056): comment_flags: invalid_reason (22023),
-- comment_flags: flag_limit (54000), and assert_not_restricted's own.

-- 1. Reporting a comment ----------------------------------------------------------------------------
create or replace function public.comment_flags_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_anonymous boolean;
  v_since timestamptz;
  v_recent integer;
begin
  perform public.assert_not_restricted(new.user_id, 'comment_flags');
  new.reason := public.normalize_report_reason(new.reason);
  if new.reason is null or new.reason = 'impersonation' then
    raise exception 'comment_flags: invalid_reason' using errcode = '22023';
  end if;
  new.note := public.normalize_report_note(new.note);
  new.created_at := now();
  new.settled := false;
  new.withdrawn_at := null;
  select coalesce(u.is_anonymous, true), greatest(u.created_at, u.email_confirmed_at)
    into v_anonymous, v_since
    from auth.users u where u.id = new.user_id;
  new.counts := not coalesce(v_anonymous, true)
    and v_since is not null
    and v_since <= now() - interval '7 days';
  select count(*) into v_recent
    from public.comment_flags f
   where f.user_id = new.user_id and f.created_at > now() - interval '24 hours';
  if v_recent >= 30 then
    raise exception 'comment_flags: flag_limit' using errcode = '54000';
  end if;
  return new;
end
$$;

-- 2. The paste fails as a whole when a part is not in place ------------------------------------------
do $$
declare
  v_missing text[] := '{}'::text[];
begin
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.comment_flags_before_insert()')
       and p.prosecdef
       and p.proconfig @> array['search_path=public, pg_temp']
       and p.prosrc like '%greatest(u.created_at, u.email_confirmed_at)%'
       and p.prosrc like '%v_since <= now() - interval ''7 days''%'
       and p.prosrc like '%assert_not_restricted(new.user_id, ''comment_flags'')%'
       and p.prosrc like '%v_recent >= 30%'
  ) then
    v_missing := v_missing || 'comment_flags_before_insert with the account age'::text;
  end if;
  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.comment_flags'::regclass
       and t.tgname = 'comment_flags_before_insert'
       and t.tgfoid = to_regprocedure('public.comment_flags_before_insert()')
       and t.tgenabled <> 'D'
  ) then
    v_missing := v_missing || 'comment_flags_before_insert trigger (0052)'::text;
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.comment_flags_after_insert()')
       and p.prosrc like '%v_counted >= 3%'
  ) or not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.comment_flags'::regclass
       and t.tgname = 'comment_flags_after_insert'
       and t.tgenabled <> 'D'
  ) then
    v_missing := v_missing || 'comment_flags_after_insert unchanged (0052)'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0088: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
