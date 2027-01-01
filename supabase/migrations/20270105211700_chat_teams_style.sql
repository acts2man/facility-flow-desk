-- Internal Chat, Teams style: reactions, replies that quote a message, favorite chats, the chat list preview and the
-- Activity list (who @mentioned me, replied to me, or reacted to a message I sent).
--
-- WHO CAN READ OR WRITE (plain words): the four new tables have row security ON and NO grant to anon or signed-in logins.
-- Everything goes through the SECURITY DEFINER functions below, which use the REAL auth.uid(), give a signed-out or
-- inactive login nothing, and only ever touch chats the caller is a participant of (chat__thread_for / chat_is_participant,
-- the same rule as chat version 1). A person removed from a chat stops seeing its activity at once.
-- No phone notification is added here, and nothing here changes a message: the original row and chat_audit are untouched.
set local lock_timeout = '3s';

-- ---------------------------------------------------------------- tables
create table if not exists public.chat_reaction (
  message_id uuid not null,
  thread_id  text not null,
  user_id    uuid not null,
  kind       text not null check (kind in ('like','heart','laugh','wow','sad','party')),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, kind)
);
create index if not exists chat_reaction_thread_idx on public.chat_reaction (thread_id);

create table if not exists public.chat_reply (
  message_id uuid primary key,
  thread_id  text not null,
  reply_to   uuid not null,
  created_at timestamptz not null default now(),
  check (message_id <> reply_to)
);
create index if not exists chat_reply_thread_idx on public.chat_reply (thread_id);
create index if not exists chat_reply_to_idx on public.chat_reply (reply_to);

create table if not exists public.chat_favorite (
  user_id    uuid not null,
  thread_id  text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, thread_id)
);

create table if not exists public.chat_activity_seen (
  user_id uuid primary key,
  seen_at timestamptz not null default now()
);

alter table public.chat_reaction      enable row level security;
alter table public.chat_reply         enable row level security;
alter table public.chat_favorite      enable row level security;
alter table public.chat_activity_seen enable row level security;
revoke all on public.chat_reaction, public.chat_reply, public.chat_favorite, public.chat_activity_seen from public, anon, authenticated;
grant all on public.chat_reaction, public.chat_reply, public.chat_favorite, public.chat_activity_seen to service_role;

-- the message, only when it is a live (not deleted) chat message in a chat the caller is in; else an empty row (internal)
create or replace function public.chat__message_for(p_message uuid, p_uid uuid, p_email text)
returns public.communication_message language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_m public.communication_message; v_t public.communication_thread;
begin
  if p_uid is null then return null; end if;
  select * into v_m from public.communication_message m where m.id = p_message and m.direction = 'internal';
  if v_m.id is null then return null; end if;
  v_t := public.chat__thread_for(v_m.thread_id, p_uid, p_email);
  if v_t.id is null then return null; end if;
  if exists (select 1 from public.chat_message_state s where s.message_id = p_message and s.deleted_at is not null) then return null; end if;
  return v_m;
end $$;
revoke all on function public.chat__message_for(uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- write side
create or replace function public.chat_react(p_message uuid, p_kind text, p_on boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_m public.communication_message;
begin
  select * into v_uid, v_email from public.chat__me();
  v_m := public.chat__message_for(p_message, v_uid, v_email);
  if v_m.id is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('like','heart','laugh','wow','sad','party') then
    raise exception 'unknown reaction' using errcode = '22023';
  end if;
  if coalesce(p_on, false) then
    insert into public.chat_reaction (message_id, thread_id, user_id, kind)
    values (p_message, v_m.thread_id, v_uid, p_kind) on conflict do nothing;
  else
    delete from public.chat_reaction r where r.message_id = p_message and r.user_id = v_uid and r.kind = p_kind;
  end if;
end $$;

-- the sender marks her own new message as a reply to another message of the same chat
create or replace function public.chat_reply_set(p_message uuid, p_reply_to uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_m public.communication_message; v_o public.communication_message;
begin
  select * into v_uid, v_email from public.chat__me();
  v_m := public.chat__message_for(p_message, v_uid, v_email);
  v_o := public.chat__message_for(p_reply_to, v_uid, v_email);
  if v_m.id is null or v_o.id is null or v_m.thread_id <> v_o.thread_id or v_m.id = v_o.id
     or lower(btrim(coalesce(v_m.from_email,''))) <> v_email then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.chat_reply (message_id, thread_id, reply_to)
  values (p_message, v_m.thread_id, p_reply_to) on conflict (message_id) do nothing;
end $$;

create or replace function public.chat_favorite_set(p_thread text, p_on boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_t public.communication_thread;
begin
  select * into v_uid, v_email from public.chat__me();
  v_t := public.chat__thread_for(p_thread, v_uid, v_email);
  if v_t.id is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(p_on, false) then
    insert into public.chat_favorite (user_id, thread_id) values (v_uid, v_t.id::text) on conflict do nothing;
  else
    delete from public.chat_favorite f where f.user_id = v_uid and f.thread_id = v_t.id::text;
  end if;
end $$;

create or replace function public.chat_activity_mark_seen() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text;
begin
  select * into v_uid, v_email from public.chat__me();
  if v_uid is null then return; end if;
  insert into public.chat_activity_seen (user_id, seen_at) values (v_uid, now())
  on conflict (user_id) do update set seen_at = excluded.seen_at;
end $$;

-- ---------------------------------------------------------------- read side
-- reactions and quoted replies of one chat. A reply to a message that was since deleted keeps the link, without its text.
create or replace function public.chat_thread_extras(p_thread text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_t public.communication_thread;
begin
  select * into v_uid, v_email from public.chat__me();
  v_t := public.chat__thread_for(p_thread, v_uid, v_email);
  if v_t.id is null then return jsonb_build_object('reactions', '[]'::jsonb, 'replies', '[]'::jsonb); end if;
  return jsonb_build_object(
    'reactions', coalesce((
      select jsonb_agg(jsonb_build_object('message_id', x.message_id, 'kind', x.kind, 'n', x.n, 'mine', x.mine, 'names', x.names) order by x.first_at)
        from (select r.message_id, r.kind, count(*) n, bool_or(r.user_id = v_uid) mine, min(r.created_at) first_at,
                     jsonb_agg(public.chat__full_name(r.user_id) order by r.created_at) names
                from public.chat_reaction r where r.thread_id = v_t.id::text group by r.message_id, r.kind) x), '[]'::jsonb),
    'replies', coalesce((
      select jsonb_agg(jsonb_build_object('message_id', p.message_id, 'reply_to', p.reply_to, 'from_name', m.from_name,
                 'snippet', case when s.deleted_at is null then left(coalesce(s.edited_body, m.body_text), 200) end,
                 'deleted', s.deleted_at is not null))
        from public.chat_reply p
        join public.communication_message m on m.id = p.reply_to
        left join public.chat_message_state s on s.message_id = p.reply_to
       where p.thread_id = v_t.id::text), '[]'::jsonb));
end $$;

-- one row per chat of mine: favorite, and the newest message for the preview line
create or replace function public.chat_list_extras()
returns table (thread_id text, favorite boolean, last_from text, last_mine boolean, last_snippet text, last_deleted boolean, last_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text;
begin
  select * into v_uid, v_email from public.chat__me();
  if v_uid is null then return; end if;
  return query
    select t.id::text, f.user_id is not null, l.from_name,
           coalesce(lower(btrim(l.from_email)) = v_email, false),
           case when s.deleted_at is null then left(coalesce(s.edited_body, l.body_text), 140) end,
           s.deleted_at is not null, l.created_at
      from public.communication_thread t
      left join public.chat_favorite f on f.user_id = v_uid and f.thread_id = t.id::text
      left join lateral (select m.id, m.from_name, m.from_email, m.body_text, m.created_at
                           from public.communication_message m
                          where m.thread_id = t.id::text and m.direction = 'internal'
                          order by m.created_at desc limit 1) l on true
      left join public.chat_message_state s on s.message_id = l.id
     where t.source_channel = 'internal' and public.chat_is_participant(t, v_uid, v_email);
end $$;

-- Activity: newest first. Reactions to one message are one row ("A and 1 other"); deleted messages never show.
create or replace function public.chat_activity(p_q text default null, p_limit int default 60)
returns table (kind text, thread_id text, message_id uuid, actor_name text, others int, reaction text, snippet text, at timestamptz, unread boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_uid uuid; v_email text; v_seen timestamptz; v_q text := btrim(coalesce(p_q,''));
begin
  select * into v_uid, v_email from public.chat__me();
  if v_uid is null or length(v_q) > 100 then return; end if;
  select s.seen_at into v_seen from public.chat_activity_seen s where s.user_id = v_uid;
  v_q := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  return query
  with mine as materialized (
    select t.id::text as tid, t.subject, t.notes from public.communication_thread t
     where t.source_channel = 'internal' and public.chat_is_participant(t, v_uid, v_email)
  ), msg as (
    select m.id, m.thread_id as tid, m.from_name, lower(btrim(coalesce(m.from_email,''))) as from_email, m.created_at,
           left(coalesce(s.edited_body, m.body_text), 160) as body
      from public.communication_message m
      join mine on mine.tid = m.thread_id
      left join public.chat_message_state s on s.message_id = m.id
     where m.direction = 'internal' and s.deleted_at is null
  ), reacted as (
    select r.message_id, r.user_id, max(r.created_at) as last_at,
           (array_agg(r.kind order by r.created_at desc))[1] as last_kind
      from public.chat_reaction r where r.user_id <> v_uid group by r.message_id, r.user_id
  ), feed as (
    select 'mention'::text as k, msg.tid, msg.id, msg.from_name as who, 0 as more, null::text as react, msg.body, msg.created_at as happened
      from public.chat_message_mention mm join msg on msg.id = mm.message_id
     where mm.user_id = v_uid and msg.from_email <> v_email
    union all
    select 'reply', msg.tid, msg.id, msg.from_name, 0, null, msg.body, msg.created_at
      from public.chat_reply p join msg on msg.id = p.message_id join msg orig on orig.id = p.reply_to
     where orig.from_email = v_email and msg.from_email <> v_email
       and not exists (select 1 from public.chat_message_mention mm where mm.message_id = msg.id and mm.user_id = v_uid)
    union all
    select 'reaction', msg.tid, msg.id,
           public.chat__full_name((array_agg(r.user_id order by r.last_at desc))[1]),
           count(*)::int - 1, (array_agg(r.last_kind order by r.last_at desc))[1], msg.body, max(r.last_at)
      from reacted r join msg on msg.id = r.message_id
     where msg.from_email = v_email
     group by msg.tid, msg.id, msg.body
  )
  select feed.k, feed.tid, feed.id, feed.who, feed.more, feed.react, feed.body, feed.happened,
         (v_seen is null or feed.happened > v_seen)
    from feed join mine on mine.tid = feed.tid
   where v_q = '' or feed.who ilike '%' || v_q || '%' or feed.body ilike '%' || v_q || '%' or mine.subject ilike '%' || v_q || '%'
   order by feed.happened desc
   limit least(greatest(coalesce(p_limit, 60), 1), 200);
end $$;

-- ---------------------------------------------------------------- grants for the screen
revoke all on function public.chat_react(uuid, text, boolean) from public, anon;
revoke all on function public.chat_reply_set(uuid, uuid) from public, anon;
revoke all on function public.chat_favorite_set(text, boolean) from public, anon;
revoke all on function public.chat_activity_mark_seen() from public, anon;
revoke all on function public.chat_thread_extras(text) from public, anon;
revoke all on function public.chat_list_extras() from public, anon;
revoke all on function public.chat_activity(text, int) from public, anon;
grant execute on function public.chat_react(uuid, text, boolean) to authenticated, service_role;
grant execute on function public.chat_reply_set(uuid, uuid) to authenticated, service_role;
grant execute on function public.chat_favorite_set(text, boolean) to authenticated, service_role;
grant execute on function public.chat_activity_mark_seen() to authenticated, service_role;
grant execute on function public.chat_thread_extras(text) to authenticated, service_role;
grant execute on function public.chat_list_extras() to authenticated, service_role;
grant execute on function public.chat_activity(text, int) to authenticated, service_role;

notify pgrst, 'reload schema';
