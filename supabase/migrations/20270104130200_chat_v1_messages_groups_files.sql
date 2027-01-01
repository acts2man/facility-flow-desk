-- Internal Chat version 1 (Teams replacement): edit / delete with records kept, "seen by", @mentions, group management,
-- search across chats, and file / photo attachments.
--
-- WHO CAN READ OR WRITE (plain words): every new table below has row security ON and NO grant to anon or signed-in logins,
-- so nobody reads or writes them directly. Everything goes through the SECURITY DEFINER functions, which use the REAL
-- auth.uid(), refuse signed-out callers, give an inactive login nothing, and only ever touch chats the caller is a
-- participant of (the same rule as src/lib/threadAccess.js isInternalParticipant; group changes keep it in step).
-- The new storage bucket chat-attachments is PRIVATE; read and write only by participants of the chat named by the first
-- folder of the path; files are opened with short signed links. Nothing here is visible to anyone who is not in the chat.
--
-- RECORDS KEPT (Anthem / SOC 2): the original message row is never changed or deleted. An edit stores the new text beside
-- it (chat_message_state.edited_body) and a delete only hides it (deleted_at); every edit, delete, attachment and group
-- change writes one append-only chat_audit row (old and new text included) that cannot be updated or deleted.
-- "Who" is stamped with effective_actor_uuid(); "may they" always reads the real auth.uid().
--
-- PHONE TEXT stays generic: no name, resident or message text. A message that @mentions someone sends that person
-- "You were mentioned in a chat. Open the CRM." instead of the general sentence.
set local lock_timeout = '3s';

-- ---------------------------------------------------------------- tables
create table if not exists public.chat_message_state (
  message_id  uuid primary key,
  thread_id   text not null,
  edited_body text,
  edited_at   timestamptz,
  deleted_at  timestamptz,
  deleted_by  uuid
);
create index if not exists chat_message_state_thread_idx on public.chat_message_state (thread_id);

create table if not exists public.chat_message_mention (
  message_id uuid not null,
  thread_id  text not null,
  user_id    uuid not null,
  primary key (message_id, user_id)
);
create index if not exists chat_message_mention_user_idx on public.chat_message_mention (user_id, thread_id);

create table if not exists public.chat_audit (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  action      text not null check (action in ('edit','delete','attachment','group_rename','group_add','group_remove')),
  thread_id   text not null,
  message_id  uuid,
  actor_id    uuid,          -- effective_actor_uuid(): who it is attributed to
  actor_login uuid,          -- the real login
  old_text    text,
  new_text    text,
  detail      jsonb
);
create index if not exists chat_audit_thread_idx on public.chat_audit (thread_id, at);

create table if not exists public.chat_attachment (
  id           uuid primary key default gen_random_uuid(),
  message_id   uuid not null,
  thread_id    text not null,
  storage_path text not null,
  filename     text not null,
  content_type text,
  size         bigint,
  created_by   uuid,
  created_at   timestamptz not null default now()
);
create index if not exists chat_attachment_thread_idx on public.chat_attachment (thread_id, message_id);

alter table public.chat_message_state   enable row level security;
alter table public.chat_message_mention enable row level security;
alter table public.chat_audit           enable row level security;
alter table public.chat_attachment      enable row level security;
revoke all on public.chat_message_state, public.chat_message_mention, public.chat_audit, public.chat_attachment from public, anon, authenticated;
grant all on public.chat_message_state, public.chat_message_mention, public.chat_audit, public.chat_attachment to service_role;

create or replace function public.chat_audit_append_only() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin raise exception 'chat_audit is append-only' using errcode = '42501'; end $$;
drop trigger if exists chat_audit_no_change on public.chat_audit;
create trigger chat_audit_no_change before update or delete on public.chat_audit
  for each row execute function public.chat_audit_append_only();

-- ------------------------------------------------------- shared helpers (internal)
-- the caller: (id, email) of an ACTIVE login, or null
create or replace function public.chat__me(out p_uid uuid, out p_email text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  p_uid := auth.uid();
  if p_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select lower(btrim(up.email)) into p_email from public.user_profile up where up.id = p_uid and up.is_active is true;
  if p_email is null then p_uid := null; end if;
end $$;
revoke all on function public.chat__me() from public, anon, authenticated;

-- the chat the caller is a participant of, else null
create or replace function public.chat__thread_for(p_thread text, p_uid uuid, p_email text)
returns public.communication_thread language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_t public.communication_thread;
begin
  if p_uid is null then return null; end if;
  select * into v_t from public.communication_thread t where t.id::text = p_thread and t.source_channel = 'internal';
  if v_t.id is null or not public.chat_is_participant(v_t, p_uid, p_email) then return null; end if;
  return v_t;
end $$;
revoke all on function public.chat__thread_for(text, uuid, text) from public, anon, authenticated;

create or replace function public.chat__full_name(p_user uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(nullif(btrim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''), up.email)
    from public.user_profile up where up.id = p_user $$;
revoke all on function public.chat__full_name(uuid) from public, anon, authenticated;

-- ------------------------------------------------------- edit / delete
create or replace function public.chat_edit_message(p_message uuid, p_body text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_m public.communication_message; v_t public.communication_thread; v_old text; v_body text := btrim(coalesce(p_body,''));
begin
  select * into v_uid, v_email from public.chat__me();
  if v_uid is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if v_body = '' or length(v_body) > 4000 then raise exception 'message must be 1 to 4000 characters' using errcode = '22023'; end if;
  select * into v_m from public.communication_message m where m.id = p_message and m.direction = 'internal';
  if v_m.id is null then raise exception 'not allowed' using errcode = '42501'; end if;
  v_t := public.chat__thread_for(v_m.thread_id, v_uid, v_email);
  if v_t.id is null or lower(btrim(coalesce(v_m.from_email,''))) <> v_email then raise exception 'not allowed' using errcode = '42501'; end if;
  if exists (select 1 from public.chat_message_state s where s.message_id = p_message and s.deleted_at is not null) then
    raise exception 'message was deleted' using errcode = '22023';
  end if;
  select coalesce(s.edited_body, v_m.body_text) into v_old from (select 1) x left join public.chat_message_state s on s.message_id = p_message;
  insert into public.chat_message_state (message_id, thread_id, edited_body, edited_at)
  values (p_message, v_m.thread_id, v_body, now())
  on conflict (message_id) do update set edited_body = excluded.edited_body, edited_at = excluded.edited_at;
  insert into public.chat_audit (action, thread_id, message_id, actor_id, actor_login, old_text, new_text)
  values ('edit', v_m.thread_id, p_message, public.effective_actor_uuid(v_uid), v_uid, v_old, v_body);
end $$;

create or replace function public.chat_delete_message(p_message uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_m public.communication_message; v_t public.communication_thread; v_old text;
begin
  select * into v_uid, v_email from public.chat__me();
  if v_uid is null then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into v_m from public.communication_message m where m.id = p_message and m.direction = 'internal';
  if v_m.id is null then raise exception 'not allowed' using errcode = '42501'; end if;
  v_t := public.chat__thread_for(v_m.thread_id, v_uid, v_email);
  if v_t.id is null or lower(btrim(coalesce(v_m.from_email,''))) <> v_email then raise exception 'not allowed' using errcode = '42501'; end if;
  if exists (select 1 from public.chat_message_state s where s.message_id = p_message and s.deleted_at is not null) then return; end if;
  select coalesce(s.edited_body, v_m.body_text) into v_old from (select 1) x left join public.chat_message_state s on s.message_id = p_message;
  insert into public.chat_message_state (message_id, thread_id, deleted_at, deleted_by)
  values (p_message, v_m.thread_id, now(), v_uid)
  on conflict (message_id) do update set deleted_at = excluded.deleted_at, deleted_by = excluded.deleted_by;
  insert into public.chat_audit (action, thread_id, message_id, actor_id, actor_login, old_text)
  values ('delete', v_m.thread_id, p_message, public.effective_actor_uuid(v_uid), v_uid, v_old);
end $$;

-- ------------------------------------------------------- read side
-- edits, deletes and mentions for one chat (only rows that differ from the plain message)
create or replace function public.chat_message_meta(p_thread text)
returns table (message_id uuid, edited_body text, edited_at timestamptz, deleted_at timestamptz, mentioned_me boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text;
begin
  select * into v_uid, v_email from public.chat__me();
  if public.chat__thread_for(p_thread, v_uid, v_email) is null then return; end if;
  return query
    select coalesce(s.message_id, mm.message_id),
           case when s.deleted_at is null then s.edited_body end, s.edited_at, s.deleted_at,
           coalesce(bool_or(mm.user_id = v_uid), false)
      from (select * from public.chat_message_state where thread_id = p_thread) s
      full join (select * from public.chat_message_mention where thread_id = p_thread) mm on mm.message_id = s.message_id
     group by coalesce(s.message_id, mm.message_id), s.edited_body, s.edited_at, s.deleted_at, s.deleted_at;
end $$;

-- who has read up to when (participants other than the caller)
create or replace function public.chat_seen_by(p_thread text)
returns table (user_id uuid, name text, last_read_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_t public.communication_thread;
begin
  select * into v_uid, v_email from public.chat__me();
  v_t := public.chat__thread_for(p_thread, v_uid, v_email);
  if v_t.id is null then return; end if;
  return query
    select up.id, public.chat__full_name(up.id), s.last_read_at
      from public.user_profile up
      left join public.chat_read_state s on s.user_id = up.id and s.thread_id = p_thread
     where up.id <> v_uid and up.is_active is true and public.chat_is_participant(v_t, up.id, lower(btrim(up.email)));
end $$;

create or replace function public.chat_search(p_q text)
returns table (thread_id text, message_id uuid, snippet text, created_at timestamptz, from_name text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_q text := btrim(coalesce(p_q,''));
begin
  select * into v_uid, v_email from public.chat__me();
  if v_uid is null or length(v_q) < 2 or length(v_q) > 100 then return; end if;
  v_q := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  return query
    select m.thread_id, m.id, left(coalesce(s.edited_body, m.body_text), 160), m.created_at, m.from_name
      from public.communication_thread t
      join public.communication_message m on m.thread_id = t.id::text and m.direction = 'internal'
      left join public.chat_message_state s on s.message_id = m.id
     where t.source_channel = 'internal' and public.chat_is_participant(t, v_uid, v_email)
       and s.deleted_at is null
       and coalesce(s.edited_body, m.body_text) ilike '%' || v_q || '%'
     order by m.created_at desc limit 40;
end $$;

-- ------------------------------------------------------- group management
create or replace function public.chat_group_update(p_thread text, p_name text default null, p_add uuid[] default '{}', p_remove uuid[] default '{}')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid; v_email text; v_t public.communication_thread; v_notes jsonb; v_ids text[]; v_names text[]; v_id text; v_u uuid;
  v_name text := nullif(btrim(coalesce(p_name,'')), ''); v_old_name text; v_actor uuid; v_new_ids text[] := '{}'; v_new_names text[] := '{}';
begin
  select * into v_uid, v_email from public.chat__me();
  v_t := public.chat__thread_for(p_thread, v_uid, v_email);
  if v_t.id is null then raise exception 'not allowed' using errcode = '42501'; end if;
  begin v_notes := coalesce(v_t.notes::jsonb, '{}'::jsonb); exception when others then v_notes := '{}'::jsonb; end;
  if coalesce((v_notes ->> 'is_group')::boolean, false) is not true then raise exception 'not a group chat' using errcode = '22023'; end if;
  if v_name is not null and length(v_name) > 80 then raise exception 'name too long' using errcode = '22023'; end if;
  v_actor := public.effective_actor_uuid(v_uid);
  v_ids := array(select jsonb_array_elements_text(coalesce(v_notes -> 'participant_ids', '[]'::jsonb)));
  -- keep the creator among the ids so the list is the whole truth
  if v_t.assigned_to is not null and not (v_t.assigned_to = any (v_ids)) then v_ids := v_ids || v_t.assigned_to; end if;
  -- removals
  if p_remove is not null and array_length(p_remove, 1) > 0 then
    foreach v_u in array p_remove loop
      if v_u::text = any (v_ids) then
        v_ids := array_remove(v_ids, v_u::text);
        insert into public.chat_audit (action, thread_id, actor_id, actor_login, detail)
        values ('group_remove', p_thread, v_actor, v_uid, jsonb_build_object('user_id', v_u));
      end if;
    end loop;
  end if;
  -- additions (active logins only)
  if p_add is not null and array_length(p_add, 1) > 0 then
    foreach v_u in array p_add loop
      if not (v_u::text = any (v_ids)) and exists (select 1 from public.user_profile up where up.id = v_u and up.is_active is true) then
        v_ids := v_ids || v_u::text;
        insert into public.chat_audit (action, thread_id, actor_id, actor_login, detail)
        values ('group_add', p_thread, v_actor, v_uid, jsonb_build_object('user_id', v_u));
      end if;
    end loop;
  end if;
  if coalesce(array_length(v_ids, 1), 0) < 2 then raise exception 'a group needs at least two people' using errcode = '22023'; end if;
  foreach v_id in array v_ids loop
    v_new_ids := v_new_ids || v_id;
    v_new_names := v_new_names || coalesce((select public.chat__full_name(up.id) from public.user_profile up
                                             where up.id::text = v_id or lower(up.email) = lower(v_id) limit 1), v_id);
  end loop;
  v_notes := v_notes || jsonb_build_object('participant_ids', to_jsonb(v_new_ids), 'participant_names', to_jsonb(v_new_names));
  v_old_name := v_t.subject;
  if v_name is not null and v_name is distinct from v_old_name then
    insert into public.chat_audit (action, thread_id, actor_id, actor_login, old_text, new_text)
    values ('group_rename', p_thread, v_actor, v_uid, v_old_name, v_name);
  end if;
  -- the creator column also grants access: if the creator was removed, hand it to someone still in the chat
  update public.communication_thread t set
      notes = v_notes::text,
      subject = coalesce(v_name, t.subject),
      assigned_to = case when t.assigned_to = any (v_new_ids) or lower(t.assigned_to) = any (select lower(x) from unnest(v_new_ids) x)
                         then t.assigned_to else v_new_ids[1] end
    where t.id::text = p_thread;
end $$;

-- ------------------------------------------------------- attachments
insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-attachments', 'chat-attachments', false, 26214400)
on conflict (id) do update set public = false;

-- may the caller use this storage path? first folder = the chat id
create or replace function public.chat_storage_path_ok(p_name text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text;
begin
  if auth.uid() is null or p_name is null then return false; end if;
  select * into v_uid, v_email from public.chat__me();
  return public.chat__thread_for(split_part(p_name, '/', 1), v_uid, v_email) is not null;
end $$;
revoke all on function public.chat_storage_path_ok(text) from public, anon;
grant execute on function public.chat_storage_path_ok(text) to authenticated, service_role;

drop policy if exists chat_attachments_select on storage.objects;
create policy chat_attachments_select on storage.objects for select to authenticated
  using (bucket_id = 'chat-attachments' and (select public.chat_storage_path_ok(name)));
drop policy if exists chat_attachments_insert on storage.objects;
create policy chat_attachments_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-attachments' and (select public.chat_storage_path_ok(name)));

-- the sender records the files she just uploaded against her own message
create or replace function public.chat_attach_record(p_message uuid, p_path text, p_filename text, p_type text, p_size bigint)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_m public.communication_message; v_id uuid;
begin
  select * into v_uid, v_email from public.chat__me();
  if v_uid is null then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into v_m from public.communication_message m where m.id = p_message and m.direction = 'internal';
  if v_m.id is null or public.chat__thread_for(v_m.thread_id, v_uid, v_email) is null
     or lower(btrim(coalesce(v_m.from_email,''))) <> v_email then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_path is null or split_part(p_path, '/', 1) <> v_m.thread_id or length(p_path) > 400
     or btrim(coalesce(p_filename,'')) = '' or coalesce(p_size, 0) > 26214400 then
    raise exception 'bad attachment' using errcode = '22023';
  end if;
  if (select count(*) from public.chat_attachment a where a.message_id = p_message) >= 10 then
    raise exception 'too many files on one message' using errcode = '22023';
  end if;
  insert into public.chat_attachment (message_id, thread_id, storage_path, filename, content_type, size, created_by)
  values (p_message, v_m.thread_id, p_path, left(p_filename, 200), left(p_type, 100), p_size, v_uid) returning id into v_id;
  insert into public.chat_audit (action, thread_id, message_id, actor_id, actor_login, detail)
  values ('attachment', v_m.thread_id, p_message, public.effective_actor_uuid(v_uid), v_uid,
          jsonb_build_object('filename', left(p_filename, 200), 'size', p_size));
  return v_id;
end $$;

create or replace function public.chat_attachments(p_thread text)
returns table (id uuid, message_id uuid, filename text, content_type text, size bigint, storage_path text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text;
begin
  select * into v_uid, v_email from public.chat__me();
  if public.chat__thread_for(p_thread, v_uid, v_email) is null then return; end if;
  return query
    select a.id, a.message_id, a.filename, a.content_type, a.size, a.storage_path
      from public.chat_attachment a
      left join public.chat_message_state s on s.message_id = a.message_id
     where a.thread_id = p_thread and s.deleted_at is null
     order by a.created_at;
end $$;

-- ------------------------------------------------------- phone alert: message or @mention, instant
create or replace function public.chat_push_on_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_notes text; v_creator text; v_ids text[]; v_id text; v_user uuid; v_email text; v_queued int := 0;
  v_first text; v_last text; v_mention boolean;
  v_body text;
  v_msg constant text := 'You have a new chat message. Open the CRM.';
  v_men constant text := 'You were mentioned in a chat. Open the CRM.';
begin
  if new.direction is distinct from 'internal' then return new; end if;
  begin
    select t.notes, t.assigned_to::text into v_notes, v_creator
      from public.communication_thread t
     where t.id::text = new.thread_id::text and t.source_channel = 'internal';
    if not found then return new; end if;
    begin
      v_ids := array(select jsonb_array_elements_text(coalesce(v_notes::jsonb -> 'participant_ids', '[]'::jsonb)));
    exception when others then
      v_ids := '{}';
    end;
    if v_creator is not null then v_ids := v_ids || v_creator; end if;
    for v_id in select distinct x from unnest(v_ids) x where x is not null and btrim(x) <> '' loop
      v_user := null;
      select up.id, lower(btrim(up.email)), up.first_name, up.last_name into v_user, v_email, v_first, v_last
        from public.user_profile up
       where up.is_active is true and (up.id::text = v_id or lower(btrim(up.email)) = lower(btrim(v_id)))
       order by up.id limit 1;
      continue when v_user is null;
      continue when v_email = lower(btrim(coalesce(new.from_email, '')));
      -- an @mention is the person's full name after an @ in the text
      v_mention := btrim(coalesce(v_first,'') || ' ' || coalesce(v_last,'')) <> ''
        and position(lower('@' || btrim(coalesce(v_first,'') || ' ' || coalesce(v_last,''))) in lower(coalesce(new.body_text,''))) > 0;
      if v_mention then
        insert into public.chat_message_mention (message_id, thread_id, user_id)
        values (new.id, new.thread_id, v_user) on conflict do nothing;
      end if;
      continue when jsonb_array_length(public.push_devices_of(v_user)) = 0;
      v_body := case when v_mention then v_men else v_msg end;
      if exists (select 1 from public.task_push_queue q
                  where q.user_id = v_user and q.body = v_body and q.claimed_at is null
                    and q.created_at > now() - interval '6 hours') then
        continue;
      end if;
      insert into public.task_push_queue (user_id, body, url) values (v_user, v_body, '/communications');
      v_queued := v_queued + 1;
    end loop;
    if v_queued > 0 then
      perform net.http_post(
        url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/calendar-push',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := jsonb_build_object('action', 'send_tasks', 'cron_token',
          trim(both '<>' from (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))));
    end if;
  exception when others then
    raise warning 'chat_push_on_message: %', sqlerrm;
  end;
  return new;
end
$$;
revoke all on function public.chat_push_on_message() from public, anon, authenticated;

-- ------------------------------------------------------- grants for the screen
do $$
declare f text;
begin
  foreach f in array array[
    'chat_edit_message(uuid,text)', 'chat_delete_message(uuid)', 'chat_message_meta(text)', 'chat_seen_by(text)',
    'chat_search(text)', 'chat_group_update(text,text,uuid[],uuid[])', 'chat_attach_record(uuid,text,text,text,bigint)',
    'chat_attachments(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

revoke all on function public.chat_attach_record(uuid, text, text, text, bigint) from public, anon;
revoke all on function public.chat_attachments(text) from public, anon;
