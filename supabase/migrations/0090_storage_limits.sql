-- 0090: every stored photo belongs to a row, is removed with it, and nobody can fill the storage.
--
-- Pasted into the SQL editor as one line: full-line comments only, no
-- transaction statements, ASCII, no question marks, idempotent (safe to
-- run twice).
--
-- Why (status check 2026-12-15, findings S-03 and S-04).
-- S-03: a feedback screenshot is stored at
-- <person>/<feedback>/<photo>.jpg, one folder deeper than the purge queue
-- of 0083 accepts (<person> or <person>/<file>). The row trigger's entry
-- was refused silently and a queued account folder held only sub-folders,
-- so screenshots outlived account deletion and the one-year rule. Three
-- such files exist since 2026-12-21, the first that ever arrived.
-- S-04: one guest could store 150 files of 5 MB a day in feedback-photos,
-- any account any number of 1 MB files in avatars, an upload needed no
-- row, and a file without a row was never removed. The plan holds 1 GB.
--
-- 1. The purge queue also takes <person>/<folder>/<file>, in
--    feedback-photos only. One function, storage_purge_path_ok, holds the
--    allowed shapes for the table and for queue_storage_purge. Queuing a
--    person's feedback-photos folder also queues each file below it.
-- 2. feedback-photos and felt-photos take files up to 2 MB (was 5 MB; the
--    app saves every photo at 1600 px, well under 0.5 MB).
-- 3. Uploads, per person in 24 hours: 40 feedback screenshots (was 150,
--    rows too), 20 felt photos (as before), 5 profile pictures (new).
--    Only the path the app writes is accepted (upload_path_ok), so every
--    file fits the queue. A ceiling per bucket (bucket_has_room): 200 MB
--    feedback-photos, 300 MB felt-photos, 100 MB avatars; over it new
--    files there are refused, the report or message itself is not.
-- 4. queue_orphan_files(), nightly at 04:10 (between purge_retention at
--    04:05 and the purge function at 04:15): a file older than a day
--    that no row points to is queued for removal.
-- 5. A check at the end fails the whole paste when a part is missing.
--
-- Left as it is: home-photos (accounts only, 30 files of 3 MB per home,
-- 0042), the read and delete policies, delete_my_account (it already
-- queues the three folders), purge_retention.
--
-- Needs 0078 (my_recent_upload_count, client_daily_write_limit), 0083
-- (storage_purge, queue_storage_purge) and 0054 (my_is_restricted) as
-- applied live. The purge-home-photos function must accept the deeper
-- path too (same release).

-- 1. The purge queue ------------------------------------------------------------------------------
create or replace function public.storage_purge_path_ok(p_bucket text, p_path text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_bucket in ('avatars', 'felt-photos', 'feedback-photos')
     and p_path is not null
     and length(p_path) <= 300
     and p_path !~ '(^|/)[.]{1,2}(/|$)'
     and (
       p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$'
       or (
         p_bucket = 'feedback-photos'
         and p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+/[^/]+$'
       )
     )
$$;

alter table public.storage_purge drop constraint if exists storage_purge_path;
alter table public.storage_purge
  add constraint storage_purge_path check (public.storage_purge_path_ok(bucket_id, object_path));

-- Queues one entry when it has an allowed shape; never raises. A person's
-- feedback-photos folder brings the files in its sub-folders with it.
create or replace function public.queue_storage_purge(p_bucket text, p_path text)
returns void
language plpgsql
security definer
set search_path = public, storage, pg_temp
as $$
begin
  if not public.storage_purge_path_ok(p_bucket, p_path) then
    return;
  end if;
  insert into public.storage_purge (bucket_id, object_path) values (p_bucket, p_path)
  on conflict (bucket_id, object_path) do nothing;
  if p_bucket = 'feedback-photos' and position('/' in p_path) = 0 then
    insert into public.storage_purge (bucket_id, object_path)
    select 'feedback-photos', o.name
      from storage.objects o
     where o.bucket_id = 'feedback-photos'
       and o.name like p_path || '/%/%'
       and public.storage_purge_path_ok('feedback-photos', o.name)
    on conflict (bucket_id, object_path) do nothing;
  end if;
end
$$;

-- 2. File size -----------------------------------------------------------------------------------
update storage.buckets
   set file_size_limit = 2097152
 where id in ('feedback-photos', 'felt-photos')
   and file_size_limit is distinct from 2097152;

-- 3. Uploads -------------------------------------------------------------------------------------
-- The one path the app writes in each bucket, under the caller's own folder.
create or replace function public.upload_path_ok(p_bucket text, p_name text, p_uid uuid)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_uid is not null
     and p_name is not null
     and length(p_name) <= 200
     and left(p_name, 37) = p_uid::text || '/'
     and case p_bucket
           when 'feedback-photos' then
             substr(p_name, 38) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}[.]jpg$'
           when 'felt-photos' then
             substr(p_name, 38) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}[.]jpg$'
           when 'avatars' then
             substr(p_name, 38) ~ '^avatar-[0-9]{1,20}[.]jpg$'
           else false
         end
$$;
revoke all on function public.upload_path_ok(text, text, uuid) from public, anon;
grant execute on function public.upload_path_ok(text, text, uuid) to authenticated, service_role;

-- True while the bucket holds less than its ceiling. A file still on its
-- way has no size yet and counts as nothing.
create or replace function public.bucket_has_room(p_bucket text)
returns boolean
language sql
stable
security definer
set search_path = public, storage, pg_temp
as $$
  select coalesce(sum(coalesce((o.metadata ->> 'size')::bigint, 0)), 0)
         < case p_bucket
             when 'feedback-photos' then 209715200
             when 'felt-photos' then 314572800
             when 'avatars' then 104857600
             else 0
           end
    from storage.objects o
   where o.bucket_id = p_bucket
$$;
revoke all on function public.bucket_has_room(text) from public, anon;
grant execute on function public.bucket_has_room(text) to authenticated, service_role;

-- 0078's felt_photos_storage_insert_own plus the path and the ceiling.
drop policy if exists felt_photos_storage_insert_own on storage.objects;
create policy felt_photos_storage_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'felt-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.upload_path_ok('felt-photos', name, auth.uid())
    and public.my_recent_upload_count('felt-photos') < 20
    and public.bucket_has_room('felt-photos')
  );

-- 0016's felt_photos_storage_update_own plus the path.
drop policy if exists felt_photos_storage_update_own on storage.objects;
create policy felt_photos_storage_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'felt-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'felt-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.upload_path_ok('felt-photos', name, auth.uid())
  );

-- 0078's feedback_photos_storage_insert_own: 40 a day, the path, the ceiling.
drop policy if exists feedback_photos_storage_insert_own on storage.objects;
create policy feedback_photos_storage_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'feedback-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.upload_path_ok('feedback-photos', name, auth.uid())
    and public.my_recent_upload_count('feedback-photos') < 40
    and public.bucket_has_room('feedback-photos')
  );

-- 0020's feedback_photos_storage_update_own plus the path.
drop policy if exists feedback_photos_storage_update_own on storage.objects;
create policy feedback_photos_storage_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'feedback-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'feedback-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.upload_path_ok('feedback-photos', name, auth.uid())
  );

-- 0054's avatars_insert_own plus the path, 5 a day and the ceiling.
drop policy if exists avatars_insert_own on storage.objects;
create policy avatars_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
    and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    and not public.my_is_restricted()
    and public.upload_path_ok('avatars', name, auth.uid())
    and public.my_recent_upload_count('avatars') < 5
    and public.bucket_has_room('avatars')
  );

-- 0054's avatars_update_own plus the path.
drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
    and not public.my_is_restricted()
    and public.upload_path_ok('avatars', name, auth.uid())
  );

-- 0078's row limit for feedback screenshots follows the file limit.
drop trigger if exists feedback_photos_rate_limit on public.feedback_photos;
create trigger feedback_photos_rate_limit
  before insert on public.feedback_photos
  for each row execute function public.client_daily_write_limit('40');

-- 4. Files that belong to no row -----------------------------------------------------------------
create or replace function public.queue_orphan_files()
returns jsonb
language plpgsql
security definer
set search_path = public, storage, pg_temp
as $$
declare
  n_found integer;
  n_queued integer;
begin
  with found as (
    select o.bucket_id, o.name
      from storage.objects o
     where o.created_at < now() - interval '1 day'
       and (
         (o.bucket_id = 'feedback-photos'
          and not exists (select 1 from public.feedback_photos p where p.storage_path = o.name))
         or (o.bucket_id = 'felt-photos'
          and not exists (select 1 from public.felt_photos p where p.storage_path = o.name))
         or (o.bucket_id = 'avatars'
          and not exists (select 1 from public.profiles p where p.avatar_path = o.name))
       )
     order by o.created_at
     limit 5000
  ), queued as (
    insert into public.storage_purge (bucket_id, object_path)
    select f.bucket_id, f.name
      from found f
     where public.storage_purge_path_ok(f.bucket_id, f.name)
       and position('/' in f.name) > 0
    on conflict (bucket_id, object_path) do nothing
    returning 1
  )
  select (select count(*) from found), (select count(*) from queued)
    into n_found, n_queued;

  return jsonb_build_object('found', n_found, 'queued', n_queued);
end
$$;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'queue_orphan_files') then
    perform cron.unschedule('queue_orphan_files');
  end if;
  perform cron.schedule('queue_orphan_files', '10 4 * * *', $cron$select public.queue_orphan_files();$cron$);
end
$$;

-- Who may call what --------------------------------------------------------------------------------
revoke all on function public.storage_purge_path_ok(text, text) from public, anon, authenticated;
revoke all on function public.queue_storage_purge(text, text) from public, anon, authenticated;
revoke all on function public.queue_orphan_files() from public, anon, authenticated;
grant execute on function public.queue_orphan_files() to service_role;

-- 5. The check ------------------------------------------------------------------------------------
do $$
declare
  v_missing text[] := '{}'::text[];
  v_policy record;
begin
  if not public.storage_purge_path_ok('feedback-photos', '11111111-2222-3333-4444-555555555555/66666666-7777-8888-9999-000000000000/a.jpg')
     or public.storage_purge_path_ok('felt-photos', '11111111-2222-3333-4444-555555555555/66666666-7777-8888-9999-000000000000/a.jpg')
     or not public.storage_purge_path_ok('avatars', '11111111-2222-3333-4444-555555555555')
     or public.storage_purge_path_ok('feedback-photos', '11111111-2222-3333-4444-555555555555/../a.jpg')
     or public.storage_purge_path_ok('home-photos', '11111111-2222-3333-4444-555555555555') then
    v_missing := v_missing || 'storage_purge_path_ok shapes'::text;
  end if;
  if not exists (
    select 1 from pg_constraint c
     where c.conrelid = 'public.storage_purge'::regclass
       and c.conname = 'storage_purge_path'
       and pg_get_constraintdef(c.oid) like '%storage_purge_path_ok%'
  ) then
    v_missing := v_missing || 'storage_purge_path constraint'::text;
  end if;
  if not exists (
    select 1 from pg_proc p
     where p.oid = to_regprocedure('public.queue_storage_purge(text, text)')
       and p.prosecdef
       and position('o.name like p_path || ''/%/%''' in p.prosrc) > 0
  ) then
    v_missing := v_missing || 'queue_storage_purge: sub-folder files'::text;
  end if;
  if (select count(*) from storage.buckets b
       where b.id in ('feedback-photos', 'felt-photos') and b.file_size_limit = 2097152) <> 2 then
    v_missing := v_missing || 'bucket file size 2 MB'::text;
  end if;
  for v_policy in
    select * from (values
      ('felt_photos_storage_insert_own', 'upload_path_ok(''felt-photos''', 'bucket_has_room(''felt-photos''', '< 20'),
      ('feedback_photos_storage_insert_own', 'upload_path_ok(''feedback-photos''', 'bucket_has_room(''feedback-photos''', '< 40'),
      ('avatars_insert_own', 'upload_path_ok(''avatars''', 'bucket_has_room(''avatars''', '< 5'),
      ('felt_photos_storage_update_own', 'upload_path_ok(''felt-photos''', '', ''),
      ('feedback_photos_storage_update_own', 'upload_path_ok(''feedback-photos''', '', ''),
      ('avatars_update_own', 'upload_path_ok(''avatars''', '', '')
    ) as t(name, path_part, room_part, count_part)
  loop
    if not exists (
      select 1 from pg_policies q
       where q.schemaname = 'storage' and q.tablename = 'objects'
         and q.policyname = v_policy.name
         and position(v_policy.path_part in q.with_check) > 0
         and position(v_policy.room_part in q.with_check) > 0
         and position(v_policy.count_part in q.with_check) > 0
    ) then
      v_missing := v_missing || ('policy ' || v_policy.name)::text;
    end if;
  end loop;
  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.feedback_photos'::regclass
       and t.tgname = 'feedback_photos_rate_limit'
       and encode(t.tgargs, 'escape') like '40%'
  ) then
    v_missing := v_missing || 'feedback_photos row limit 40'::text;
  end if;
  if not exists (select 1 from cron.job j where j.jobname = 'queue_orphan_files' and j.schedule = '10 4 * * *') then
    v_missing := v_missing || 'cron queue_orphan_files'::text;
  end if;
  if has_function_privilege('authenticated', 'public.queue_orphan_files()', 'execute')
     or has_function_privilege('authenticated', 'public.queue_storage_purge(text, text)', 'execute')
     or has_function_privilege('anon', 'public.bucket_has_room(text)', 'execute')
     or not has_function_privilege('authenticated', 'public.bucket_has_room(text)', 'execute')
     or not has_function_privilege('authenticated', 'public.upload_path_ok(text, text, uuid)', 'execute') then
    v_missing := v_missing || 'grants'::text;
  end if;
  if cardinality(v_missing) > 0 then
    raise exception '0090: not in place: %', array_to_string(v_missing, ', ');
  end if;
end
$$;
