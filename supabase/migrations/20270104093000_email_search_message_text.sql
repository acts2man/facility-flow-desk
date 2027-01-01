-- Email search that looks inside the messages (sender, recipients, subject, body).
--
-- The inbox search only looked at a thread's subject, preview and sender, and
-- matched the typed text as one exact phrase, so "Jane Doe BILL" found nothing
-- even though the emails were in the CRM. The screen now matches every typed
-- word (any order) and asks this function which of the threads it already
-- loaded also have those words inside a message.
--
-- Access: SECURITY INVOKER, so row security applies as the caller; the screen
-- passes only thread ids it already let the person open. Signed-in only.
create or replace function public.communication_search_thread_ids(
  p_thread_ids uuid[],
  p_query text
) returns setof uuid
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with words as (
    select distinct w
    from regexp_split_to_table(lower(btrim(coalesce(p_query, ''))), '\s+') as w
    where length(w) > 0
    limit 8
  ),
  hay as (
    select m.thread_id,
           lower(concat_ws(' ', m.from_name, m.from_email, m.to_email, m.cc_email,
                           m.subject, left(m.body_text, 20000))) as h
    from public.communication_message m
    where m.thread_id = any (p_thread_ids)
      and cardinality(p_thread_ids) <= 1000
  )
  select distinct thread_id
  from hay
  where exists (select 1 from words)
    and not exists (select 1 from words where position(w in hay.h) = 0);
$$;

revoke all on function public.communication_search_thread_ids(uuid[], text) from public, anon;
grant execute on function public.communication_search_thread_ids(uuid[], text) to authenticated, service_role;
