-- Whole-mailbox email search (sender, recipients, subject, message text).
--
-- The inbox search only looked at a thread's subject, preview and sender, and
-- matched the typed text as one exact phrase, so a resident-name + "bill"
-- search found nothing even though the emails were in the CRM. This adds a
-- search helper table kept by a trigger, plus a paged search function that
-- reads the WHOLE mailbox on the server (every word must appear, any order).
--
-- Access: the helper table has row security on and NO client grant. The search
-- function is the only reader and applies the SAME rule the communication_thread
-- policy uses (can_file_incident_report() and email_thread_visible() with
-- email_my_scope()), so a person only ever gets threads they may already open.
-- (Row security directly on the helper table made each of ~35,000 rows call an
-- access function before the text match, which took ~18 s.) anon has nothing.
--
-- The table is separate on purpose: a trigram index on communication_message
-- itself would block inbound email writes while it builds.
set local lock_timeout = '3s';

create extension if not exists pg_trgm with schema public;

create table if not exists public.communication_message_search (
  message_id text primary key,
  thread_id  text not null,
  h          text not null
);

create index if not exists communication_message_search_thread_idx
  on public.communication_message_search (thread_id);
create index if not exists communication_message_search_trgm_idx
  on public.communication_message_search using gin (h public.gin_trgm_ops);

alter table public.communication_message_search enable row level security;
-- No client policy and no client grant: the table is read only by
-- communication_search_threads() below, which applies the mailbox access rule.
revoke all on public.communication_message_search from public, anon, authenticated;
grant all on public.communication_message_search to service_role;

-- One place that says what text of a message is searchable.
create or replace function public.communication_message_search_text(
  p_from_name text, p_from_email text, p_to_email text, p_cc_email text,
  p_subject text, p_body text
) returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select lower(
    coalesce(p_from_name, '') || ' ' || coalesce(p_from_email, '') || ' ' ||
    coalesce(p_to_email, '')  || ' ' || coalesce(p_cc_email, '')   || ' ' ||
    coalesce(p_subject, '')   || ' ' || left(coalesce(p_body, ''), 10000)
  );
$$;
revoke all on function public.communication_message_search_text(text, text, text, text, text, text) from public, anon;
grant execute on function public.communication_message_search_text(text, text, text, text, text, text) to authenticated, service_role;

-- Keeps the helper table in step with every message write. A fault here must
-- never stop an email being saved, so it only warns.
create or replace function public.communication_message_search_sync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    if tg_op = 'DELETE' then
      delete from public.communication_message_search where message_id = old.id::text;
      return old;
    end if;
    insert into public.communication_message_search (message_id, thread_id, h)
    values (new.id::text, new.thread_id::text,
            public.communication_message_search_text(new.from_name, new.from_email, new.to_email,
                                                     new.cc_email, new.subject, new.body_text))
    on conflict (message_id) do update
      set thread_id = excluded.thread_id, h = excluded.h;
  exception when others then
    raise warning 'communication_message_search_sync: %', sqlerrm;
  end;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.communication_message_search_sync() from public, anon;

drop trigger if exists trg_communication_message_search_sync on public.communication_message;
create trigger trg_communication_message_search_sync
  after insert or update of thread_id, from_name, from_email, to_email, cc_email, subject, body_text
  or delete on public.communication_message
  for each row execute function public.communication_message_search_sync();

-- Fill it from the messages that already exist.
insert into public.communication_message_search (message_id, thread_id, h)
select m.id::text, m.thread_id::text,
       public.communication_message_search_text(m.from_name, m.from_email, m.to_email,
                                                m.cc_email, m.subject, m.body_text)
from public.communication_message m
on conflict (message_id) do nothing;

-- Paged search over the whole mailbox the caller may open.
create or replace function public.communication_search_threads(
  p_query text,
  p_inbox_type text default null,
  p_department_key text default null,
  p_assigned_to text default null,
  p_department_inbox_id text default null,
  p_limit integer default 200,
  p_offset integer default 0
) returns setof public.communication_thread
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with words as (
    select distinct w
    from regexp_split_to_table(lower(btrim(coalesce(p_query, ''))), '\s+') as w
    where length(w) > 0
    limit 8
  ),
  -- Words of 2+ letters match anywhere inside the text (case ignored); a one-letter word ("J")
  -- must stand alone, otherwise it matches nearly every email.
  pats as (
    select array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%')
             filter (where length(w) > 1) as p,
           array_agg('(^|[^a-z0-9])' || regexp_replace(w, '([^a-z0-9])', '\\\1', 'g') || '([^a-z0-9]|$)')
             filter (where length(w) = 1) as r,
           count(*) as n
    from words
  ),
  hits as (
    select s.thread_id
    from public.communication_message_search s, pats
    where pats.n > 0
      and (pats.p is null or s.h like all (pats.p))
      and (pats.r is null or s.h ~ all (pats.r))
    union
    select t.id::text
    from public.communication_thread t, pats
    where pats.n > 0
      and (pats.p is null or lower(concat_ws(' ', t.subject, t.last_message_preview, t.from_email, t.contact_email, t.to_email)) like all (pats.p))
      and (pats.r is null or lower(concat_ws(' ', t.subject, t.last_message_preview, t.from_email, t.contact_email, t.to_email)) ~ all (pats.r))
  )
  select t.*
  from public.communication_thread t
  where auth.uid() is not null
    and (select public.can_file_incident_report())
    and t.id::text in (select thread_id from hits)
    and public.email_thread_visible(t.inbox_type, t.department_key, t.source_channel, t.assigned_to,
                                    t.notes, t.created_by, (select public.email_my_scope()))
    and (p_inbox_type is null or t.inbox_type = p_inbox_type)
    and (p_department_key is null or t.department_key = p_department_key)
    and (p_assigned_to is null or t.assigned_to = p_assigned_to)
    and (p_department_inbox_id is null or t.department_inbox_id = p_department_inbox_id)
  order by t.last_message_at desc nulls last, t.id
  limit least(greatest(coalesce(p_limit, 200), 1), 1000)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.communication_search_threads(text, text, text, text, text, integer, integer) from public, anon;
grant execute on function public.communication_search_threads(text, text, text, text, text, integer, integer) to authenticated, service_role;
