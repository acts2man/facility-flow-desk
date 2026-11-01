-- Sent tab: every thread in the viewer's scope that holds an outbound message.
--
-- The Communications inbox loads only the newest 500 threads (supervisor) or
-- 300 per inbox (everyone else), and the Sent tab used to filter only those.
-- Billing had 12 threads with outbound messages ranked #60..#2251 overall, so
-- a supervisor saw 1 and a Billing login saw 4.
--
-- communication_message.thread_id is text and communication_thread.id is uuid,
-- with no foreign key, so PostgREST cannot join them; this function does the
-- EXISTS on the server. Each parameter mirrors a filter the inbox already
-- uses (inbox_type / department_key / assigned_to / source_channel); NULL
-- means "no filter on that column".
--
-- Access: SECURITY INVOKER, so it reads exactly what the caller's own direct
-- select on communication_thread / communication_message can read. The client
-- calls it with the same scopes as its existing thread queries and still runs
-- every row through filterThreadsByAccess() and the view filter. anon has no
-- EXECUTE. Returns thread rows only (no message bodies).

create or replace function public.communication_sent_threads(
  p_inbox_type text default null,
  p_department_keys text[] default null,
  p_assigned_to text[] default null,
  p_source_channel text default null
) returns setof public.communication_thread
language sql
stable
security invoker
set search_path = public
as $$
  select t.*
  from public.communication_thread t
  where (p_inbox_type is null or t.inbox_type = p_inbox_type)
    and (p_department_keys is null or t.department_key = any(p_department_keys))
    and (p_assigned_to is null or t.assigned_to = any(p_assigned_to))
    and (p_source_channel is null or t.source_channel = p_source_channel)
    and exists (
      select 1 from public.communication_message m
      where m.thread_id = t.id::text
        and m.direction = 'outbound'
    )
  order by t.last_message_at desc nulls last, t.id
$$;

revoke all on function public.communication_sent_threads(text, text[], text[], text) from public, anon;
grant execute on function public.communication_sent_threads(text, text[], text[], text) to authenticated;

comment on function public.communication_sent_threads(text, text[], text[], text) is
  'Communications Sent tab: threads in the given scope with at least one outbound message. SECURITY INVOKER; client re-applies filterThreadsByAccess.';
