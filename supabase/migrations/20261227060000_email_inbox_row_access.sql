-- Email inbox tables: each login reads only what its inbox screen shows today (owner answer to Q41, 2026-12-26).
-- Before: communication_thread / _message / _attachment were readable and writable by any active login with a role
-- (20261223000500). Now a thread is visible to a login exactly when src/lib/threadAccess.js filterThreadsByAccess()
-- would show it, using the SQL twin that already exists: public.email_recipient_access() (supervisor, own departments
-- plus role grants incl. dual-role and the named Admin-inbox member, workforce/LLC inbox roles).
--   supervisor ................ everything
--   internal chat ............. only a participant (assigned_to, or participant_ids in notes)
--   personal inbox ............ only the login it is assigned to (user id or email)
--   team inbox ................ departments in the login's scope; workforce inbox: the workforce roles
--   the creator of a thread ... always (created_by is now stamped on a direct insert), so a create that reads the row back works
--   non-inbox system threads .. (task, timecard, attendance, unavailability): created by screens for any login and shown in no
--                               inbox; unchanged, still any active role-holder. They are the rows the screens look up by
--                               external_thread_key; locking them would make every login create duplicates.
-- A message is visible when its thread is; an attachment when its message is, or when it is linked to a resident (the
-- resident Documents tab lists those; unchanged for role-holders). communication_contact is NOT changed here.
-- Reassigning a thread to someone else moves it out of the actor's own view, which an UPDATE ... RETURNING cannot do
-- under row security, so it now goes through communication_thread_reassign(); a direct update that would hide the row errors.

create or replace function public.email_my_scope()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select jsonb_build_object('uid', a.user_id::text, 'email', lower(coalesce(a.user_email, '')),
                              'sup', coalesce(a.is_supervisor, false), 'wf', coalesce(a.workforce_all, false),
                              'depts', to_jsonb(coalesce(a.departments, '{}'::text[])))
      from public.email_recipient_access() a limit 1), '{}'::jsonb);
$$;

create or replace function public.email_notes_participant(p_notes text, p_uid text, p_email text)
returns boolean language plpgsql stable set search_path = public, pg_temp as $$
begin
  return coalesce((p_notes::jsonb -> 'participant_ids') ? p_uid
                  or ((p_email <> '') and exists (select 1 from jsonb_array_elements_text(p_notes::jsonb -> 'participant_ids') x where lower(x) = p_email)), false);
exception when others then
  return false;
end $$;

create or replace function public.email_thread_visible(
  p_inbox_type text, p_department_key text, p_source_channel text, p_assigned_to text, p_notes text, p_created_by text, p_scope jsonb)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select case
    when p_scope ->> 'uid' is null then false
    when (p_scope ->> 'sup')::boolean then true
    when p_created_by is not null and p_created_by = p_scope ->> 'uid' then true
    when p_source_channel = 'internal' or p_inbox_type = 'internal' or p_department_key = 'internal' then
         (p_assigned_to is not null and (p_assigned_to = p_scope ->> 'uid' or lower(p_assigned_to) = p_scope ->> 'email'))
         or public.email_notes_participant(p_notes, p_scope ->> 'uid', p_scope ->> 'email')
    when p_inbox_type = 'personal' then
         p_assigned_to is not null and (p_assigned_to = p_scope ->> 'uid' or lower(p_assigned_to) = p_scope ->> 'email')
    when p_inbox_type = 'team' then
         (p_department_key = 'workforce' and (p_scope ->> 'wf')::boolean)
         or (p_department_key is not null and (p_scope -> 'depts') ? p_department_key)
    when p_inbox_type in ('task', 'timecard', 'attendance', 'unavailability') then true
    else false
  end;
$$;

create or replace function public.email_thread_id_visible(p_thread_id text, p_scope jsonb)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.communication_thread t
     where t.id = case when p_thread_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p_thread_id::uuid end
       and public.email_thread_visible(t.inbox_type, t.department_key, t.source_channel, t.assigned_to, t.notes, t.created_by, p_scope));
$$;

create or replace function public.email_message_id_visible(p_message_id text, p_scope jsonb)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.communication_message m
     where m.id = case when p_message_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p_message_id::uuid end
       and public.email_thread_id_visible(m.thread_id, p_scope));
$$;

create or replace function public.comm_thread_stamp_created_by()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if new.created_by is null and auth.uid() is not null then
    new.created_by := auth.uid()::text;
  end if;
  return new;
end $$;
drop trigger if exists comm_thread_stamp_created_by on public.communication_thread;
create trigger comm_thread_stamp_created_by before insert on public.communication_thread
  for each row execute function public.comm_thread_stamp_created_by();

create or replace function public.communication_thread_reassign(p_thread_id uuid, p_user_id text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_scope jsonb; v_row public.communication_thread;
begin
  if not public.can_file_incident_report() then raise exception 'not allowed' using errcode = '42501'; end if;
  v_scope := public.email_my_scope();
  select * into v_row from public.communication_thread where id = p_thread_id;
  if not found or not public.email_thread_visible(v_row.inbox_type, v_row.department_key, v_row.source_channel, v_row.assigned_to, v_row.notes, v_row.created_by, v_scope) then
    raise exception 'thread not found' using errcode = '42501';
  end if;
  if not exists (select 1 from public.user_profile where id::text = p_user_id and is_active) then
    raise exception 'the person to assign must be an active login' using errcode = '22023';
  end if;
  update public.communication_thread set assigned_to = p_user_id, inbox_type = 'personal'
   where id = p_thread_id returning * into v_row;
  return to_jsonb(v_row);
end $$;

revoke all on function public.email_my_scope() from public, anon;
revoke all on function public.email_notes_participant(text, text, text) from public, anon;
revoke all on function public.email_thread_visible(text, text, text, text, text, text, jsonb) from public, anon;
revoke all on function public.email_thread_id_visible(text, jsonb) from public, anon;
revoke all on function public.email_message_id_visible(text, jsonb) from public, anon;
revoke all on function public.communication_thread_reassign(uuid, text) from public, anon;
grant execute on function public.email_my_scope() to authenticated, service_role;
grant execute on function public.email_notes_participant(text, text, text) to authenticated, service_role;
grant execute on function public.email_thread_visible(text, text, text, text, text, text, jsonb) to authenticated, service_role;
grant execute on function public.email_thread_id_visible(text, jsonb) to authenticated, service_role;
grant execute on function public.email_message_id_visible(text, jsonb) to authenticated, service_role;
grant execute on function public.communication_thread_reassign(uuid, text) to authenticated, service_role;

-- threads: one policy per command
drop policy if exists authenticated_all on public.communication_thread;
create policy comm_thread_select on public.communication_thread for select to authenticated
  using ((select public.can_file_incident_report()) and public.email_thread_visible(inbox_type, department_key, source_channel, assigned_to, notes, created_by, (select public.email_my_scope())));
create policy comm_thread_insert on public.communication_thread for insert to authenticated
  with check ((select public.can_file_incident_report()));
create policy comm_thread_update on public.communication_thread for update to authenticated
  using ((select public.can_file_incident_report()) and public.email_thread_visible(inbox_type, department_key, source_channel, assigned_to, notes, created_by, (select public.email_my_scope())))
  with check ((select public.can_file_incident_report()) and public.email_thread_visible(inbox_type, department_key, source_channel, assigned_to, notes, created_by, (select public.email_my_scope())));
create policy comm_thread_delete on public.communication_thread for delete to authenticated
  using ((select public.can_file_incident_report()) and public.email_thread_visible(inbox_type, department_key, source_channel, assigned_to, notes, created_by, (select public.email_my_scope())));

-- messages follow their thread
drop policy if exists authenticated_all on public.communication_message;
create policy comm_message_select on public.communication_message for select to authenticated
  using ((select public.can_file_incident_report()) and public.email_thread_id_visible(thread_id, (select public.email_my_scope())));
create policy comm_message_insert on public.communication_message for insert to authenticated
  with check ((select public.can_file_incident_report()) and public.email_thread_id_visible(thread_id, (select public.email_my_scope())));
create policy comm_message_update on public.communication_message for update to authenticated
  using ((select public.can_file_incident_report()) and public.email_thread_id_visible(thread_id, (select public.email_my_scope())))
  with check ((select public.can_file_incident_report()) and public.email_thread_id_visible(thread_id, (select public.email_my_scope())));
create policy comm_message_delete on public.communication_message for delete to authenticated
  using ((select public.can_file_incident_report()) and public.email_thread_id_visible(thread_id, (select public.email_my_scope())));

-- attachments follow their message (resident-linked ones stay visible to role-holders, as the resident Documents tab lists them)
drop policy if exists authenticated_all on public.communication_attachment;
create policy comm_attachment_select on public.communication_attachment for select to authenticated
  using ((select public.can_file_incident_report()) and (resident_id is not null or public.email_message_id_visible(message_id, (select public.email_my_scope()))));
create policy comm_attachment_insert on public.communication_attachment for insert to authenticated
  with check ((select public.can_file_incident_report()) and (resident_id is not null or public.email_message_id_visible(message_id, (select public.email_my_scope()))));
create policy comm_attachment_update on public.communication_attachment for update to authenticated
  using ((select public.can_file_incident_report()) and (resident_id is not null or public.email_message_id_visible(message_id, (select public.email_my_scope()))))
  with check ((select public.can_file_incident_report()) and (resident_id is not null or public.email_message_id_visible(message_id, (select public.email_my_scope()))));
create policy comm_attachment_delete on public.communication_attachment for delete to authenticated
  using ((select public.can_file_incident_report()) and (resident_id is not null or public.email_message_id_visible(message_id, (select public.email_my_scope()))));
