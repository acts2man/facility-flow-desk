-- One-click "move my personal folder under an inbox": makes a shared folder of the same name inside the inbox
-- and moves this person's filed emails that belong to that inbox into it. Emails of other inboxes stay in the
-- personal folder. Nothing is deleted except the personal folder itself, and only when it ends up empty.
-- Who can use it: a signed-in person, for their OWN personal folder, into an inbox they can open
-- (shared_folder_dept_ok). Additive: one new function; no table, policy or grant changes.
set local lock_timeout = '3s';

create or replace function public.shared_folder_adopt_personal(p_personal_folder_id uuid, p_department_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare uid uuid := auth.uid(); pname text; fid uuid; moved integer := 0; left_n integer := 0; removed boolean := false;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select name into pname from public.communication_folder where id = p_personal_folder_id and created_by = uid;
  if pname is null then raise exception 'Personal folder not found' using errcode = '42501'; end if;
  if not public.shared_folder_dept_ok(p_department_key) then
    raise exception 'You do not have access to this inbox' using errcode = '42501';
  end if;
  fid := public.shared_folder_create(p_department_key, pname, null);

  with mine as (
    select tf.thread_id from public.communication_thread_folder tf
     where tf.user_id = uid and tf.folder_id = p_personal_folder_id
  ), ok as (
    select t.id from public.communication_thread t join mine m on m.thread_id = t.id
     where t.inbox_type = 'team' and t.department_key = split_part(p_department_key, ':', 1)
       and public.shared_folder_scope_of(t.department_key, t.department_inbox_id) = p_department_key
       and public.email_thread_visible(t.inbox_type, t.department_key, t.source_channel, t.assigned_to, t.notes, t.created_by, public.email_my_scope())
  ), ins as (
    insert into public.communication_shared_thread_folder (thread_id, folder_id, filed_by, source)
    select id, fid, uid, 'manual' from ok
    on conflict (thread_id) do nothing
    returning thread_id
  )
  select count(*) into moved from ins;

  -- A thread now in the shared folder leaves the personal one (a thread already in another shared folder stays put).
  delete from public.communication_thread_folder tf
   using public.communication_shared_thread_folder s
   where tf.user_id = uid and tf.folder_id = p_personal_folder_id and s.thread_id = tf.thread_id and s.folder_id = fid;

  select count(*) into left_n from public.communication_thread_folder where user_id = uid and folder_id = p_personal_folder_id;
  if left_n = 0 then
    delete from public.communication_folder where id = p_personal_folder_id and created_by = uid;
    removed := true;
  end if;
  return jsonb_build_object('shared_folder_id', fid, 'moved', moved, 'left_in_personal', left_n, 'personal_removed', removed);
end; $$;

revoke all on function public.shared_folder_adopt_personal(uuid, text) from public, anon;
grant execute on function public.shared_folder_adopt_personal(uuid, text) to authenticated, service_role;
