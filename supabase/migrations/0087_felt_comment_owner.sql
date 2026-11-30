-- 0087: a felt comment goes only on the commenter's own felt report.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why. felt_comments_insert (0073) checks that a new comment is pending,
-- not moderated and carries the session's own user_id, but not whose report
-- it is attached to. A signed-in caller (every guest is an anonymous
-- session) who knew another person's report id could attach a pending
-- comment to that report; once approved it showed as that report's
-- comment. The details and the photo row of a report already go through
-- functions that check the owner (submit_felt_report_details 0067 and
-- submit_felt_photo 0080, both through owns_felt_report 0079); the comment
-- was the last direct felt insert without that check.
--
-- 1. can_comment_on_felt_report(report id): true only when the report
--    exists, belongs to the calling session (auth.uid() is not null and the
--    report's user_id is auth.uid(), the rule of owns_felt_report 0079) and
--    is not withdrawn. Refused, all alike: another person's report, a report
--    without an owner (account deleted, 0083), a missing id, a withdrawn
--    report (its owner took it back; Undo brings it back and the comment can
--    go then). Allowed: a report a reviewer marked not counted (0086). It is
--    still its sender's report, a reviewer may count it again, its comment
--    stays hidden with it until then (felt_report_is_live in the select
--    policy), and submit_felt_report_details, which the app calls just
--    before the comment, accepts it too, so refusing here would only make
--    the phone send the comment again and again. Security definer with a
--    fixed search_path: the policy runs as the caller and must not depend on
--    the caller's felt_reports policy or column grants (pattern:
--    felt_report_is_live 0064). It answers only about the caller's own
--    reports (another person's report and a missing id are both false), so
--    it tells nobody whether somebody else's report exists. Execute for
--    authenticated only, the one role the insert policy applies to.
-- 2. felt_comments_insert: the 0073 conditions, unchanged, plus that
--    function on the comment's report_id. A refusal is 42501 (row-level
--    security), as before for a wrong user_id; it is checked before the
--    unique key, so a resend of a comment already there still answers 23505
--    while the report is the sender's. The select policy, the triggers
--    (bidi, user fill, rate limit) and the privileges of felt_comments are
--    unchanged; anon still has no INSERT (0073). Comments already stored
--    are not touched.
--
-- How the app meets it (src/features/felt/supabase-transport.ts,
-- submitTier2): the comment is sent only after submit_felt_report_details
-- succeeded for the same report in the same session, and that already needs
-- the report to be this session's. A guest's queued report that is sent
-- after signing in to an account is sent as the account (user_id is the
-- session's), or was moved there by claim_device_handover (0079) together
-- with its comments, so its comment passes. A sign-out empties the
-- device's queue, so nothing is sent under the next identity.

-- 1. The owner check, for the policy ----------------------------------------------------------------
create or replace function public.can_comment_on_felt_report(p_report_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.felt_reports r
     where r.report_id = p_report_id
       and auth.uid() is not null
       and r.user_id = auth.uid()
       and r.withdrawn_at is null
  )
$$;
revoke all on function public.can_comment_on_felt_report(uuid) from public, anon;
grant execute on function public.can_comment_on_felt_report(uuid) to authenticated;

-- 2. The insert policy: the 0073 conditions plus the owner check ----------------------------------
drop policy if exists felt_comments_insert on public.felt_comments;
create policy felt_comments_insert on public.felt_comments
  for insert to authenticated
  with check (
    moderation_status = 'pending'
    and moderated_at is null
    and moderated_by is null
    and user_id = auth.uid()
    and public.can_comment_on_felt_report(report_id)
  );

-- End-of-paste check: fails the paste when a part is missing. --------------------------------------
do $$
declare
  v_missing text[] := '{}'::text[];
  v_check text;
begin
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.can_comment_on_felt_report(uuid)')
       and p.prosecdef
       and p.provolatile = 's'
       and p.proconfig @> array['search_path=public, pg_temp']
       and p.prosrc like '%r.user_id = auth.uid()%'
       and p.prosrc like '%r.withdrawn_at is null%'
       and p.prosrc not like '%device_id%'
  ) then
    v_missing := v_missing || 'can_comment_on_felt_report'::text;
  elsif has_function_privilege('anon', 'public.can_comment_on_felt_report(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.can_comment_on_felt_report(uuid)', 'execute') then
    v_missing := v_missing || 'can_comment_on_felt_report for authenticated only'::text;
  end if;
  select pg.with_check into v_check
    from pg_policies pg
   where pg.schemaname = 'public'
     and pg.tablename = 'felt_comments'
     and pg.policyname = 'felt_comments_insert'
     and pg.cmd = 'INSERT'
     and pg.permissive = 'PERMISSIVE'
     and pg.roles = array['authenticated']::name[];
  if v_check is null
     or v_check not like '%can_comment_on_felt_report(report_id)%'
     or v_check not like '%auth.uid()%'
     or v_check not like '%pending%'
     or v_check not like '%moderated_at IS NULL%'
     or v_check not like '%moderated_by IS NULL%' then
    v_missing := v_missing || 'felt_comments_insert with the owner check'::text;
  end if;
  if (select count(*) from pg_policies pg
       where pg.schemaname = 'public' and pg.tablename = 'felt_comments'
         and pg.cmd in ('INSERT', 'ALL')) <> 1 then
    v_missing := v_missing || 'one insert policy on felt_comments'::text;
  end if;
  if not exists (select 1 from pg_policies pg
                  where pg.schemaname = 'public' and pg.tablename = 'felt_comments'
                    and pg.policyname = 'felt_comments_select_approved' and pg.cmd = 'SELECT') then
    v_missing := v_missing || 'felt_comments_select_approved kept'::text;
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.felt_comments'::regclass)
     or has_any_column_privilege('anon', 'public.felt_comments', 'insert')
     or not has_table_privilege('authenticated', 'public.felt_comments', 'insert') then
    v_missing := v_missing || 'felt_comments rls and insert grants (0073)'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0087: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
