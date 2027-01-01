-- Internal Chat unread tracking (chat version 1, piece 2).
--
-- chat_read_state remembers, per login and per chat, when that login last opened the chat. Two functions answer the
-- screen: chat_unread_counts() = how many messages from other people came in after that, for chats the caller is a
-- participant of; chat_mark_read(thread) = "I opened it".
--
-- WHO CAN READ OR WRITE: the table has row security on and no policy and no grant: nobody signed in reads or writes it
-- directly. The two functions are SECURITY DEFINER, refuse anon, use the REAL auth.uid(), and only ever touch the
-- caller's own rows. An inactive login gets nothing and records nothing. A caller who is not a participant of the chat
-- gets no count for it and cannot mark it. Participant rule = the one in src/lib/threadAccess.js isInternalParticipant
-- (creator, or participant_ids in thread.notes, by id or email). No message text, name or resident is returned.
create table if not exists public.chat_read_state (
  user_id      uuid not null references public.user_profile(id) on delete cascade,
  thread_id    text not null,
  last_read_at timestamptz not null default now(),
  primary key (user_id, thread_id)
);
alter table public.chat_read_state enable row level security;
revoke all on public.chat_read_state from public, anon, authenticated;
grant all on public.chat_read_state to service_role;

create or replace function public.chat_is_participant(p_thread public.communication_thread, p_user uuid, p_email text)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_ids jsonb;
begin
  if p_thread.source_channel is distinct from 'internal' then return false; end if;
  if p_thread.assigned_to::text = p_user::text or lower(p_thread.assigned_to::text) = lower(p_email) then return true; end if;
  begin v_ids := coalesce(p_thread.notes::jsonb -> 'participant_ids', '[]'::jsonb);
  exception when others then return false; end;
  return exists (select 1 from jsonb_array_elements_text(v_ids) x where x = p_user::text or lower(x) = lower(p_email));
end $$;
revoke all on function public.chat_is_participant(public.communication_thread, uuid, text) from public, anon, authenticated;

create or replace function public.chat_unread_counts()
returns table (thread_id text, unread integer)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); v_email text;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select lower(btrim(up.email)) into v_email from public.user_profile up where up.id = v_uid and up.is_active is true;
  if v_email is null then return; end if;
  return query
    select t.id::text, count(m.id)::integer
      from public.communication_thread t
      join public.communication_message m on m.thread_id = t.id::text and m.direction = 'internal'
      left join public.chat_read_state s on s.user_id = v_uid and s.thread_id = t.id::text
     where t.source_channel = 'internal'
       and public.chat_is_participant(t, v_uid, v_email)
       and lower(btrim(coalesce(m.from_email, ''))) <> v_email
       and m.created_at > coalesce(s.last_read_at, '-infinity'::timestamptz)
     group by t.id;
end $$;
revoke all on function public.chat_unread_counts() from public, anon;
grant execute on function public.chat_unread_counts() to authenticated, service_role;

create or replace function public.chat_mark_read(p_thread text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); v_email text; v_t public.communication_thread;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select lower(btrim(up.email)) into v_email from public.user_profile up where up.id = v_uid and up.is_active is true;
  if v_email is null then return; end if;
  select * into v_t from public.communication_thread t where t.id::text = p_thread;
  if v_t.id is null or not public.chat_is_participant(v_t, v_uid, v_email) then return; end if;
  insert into public.chat_read_state (user_id, thread_id, last_read_at) values (v_uid, p_thread, now())
  on conflict (user_id, thread_id) do update set last_read_at = excluded.last_read_at;
end $$;
revoke all on function public.chat_mark_read(text) from public, anon;
grant execute on function public.chat_mark_read(text) to authenticated, service_role;
