-- Faster email search for common words (TKT: "invoice" took ~1.4 s, a rare phrase ~0.3 s).
-- Same function, same signature, same rules and same answers. Only the plan changes:
-- the old body first collected every matching message in the WHOLE mailbox (and scanned
-- every thread's text) and only then kept the threads this person may see in this inbox.
-- The new body narrows to this inbox's visible threads first (index on department_key),
-- then tests each one, so a common word no longer pays for the rest of the mailbox.
-- Measured on live, read-only, as an Accounting Manager: "invoice" in Billing 1414 ms -> 180 ms.
-- Rollback: re-apply the body from 20270104110000_email_search_message_text.sql.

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
  pats as (
    select array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%')
             filter (where length(w) > 1) as p,
           array_agg('(^|[^a-z0-9])' || regexp_replace(w, '([^a-z0-9])', '\\\1', 'g') || '([^a-z0-9]|$)')
             filter (where length(w) = 1) as r,
           count(*) as n
    from words
  )
  select t.*
  from public.communication_thread t, pats
  where auth.uid() is not null
    and (select public.can_file_incident_report())
    and pats.n > 0
    and (p_inbox_type is null or t.inbox_type = p_inbox_type)
    and (p_department_key is null or t.department_key = p_department_key)
    and (p_assigned_to is null or t.assigned_to = p_assigned_to)
    and (p_department_inbox_id is null or t.department_inbox_id = p_department_inbox_id)
    and public.email_thread_visible(t.inbox_type, t.department_key, t.source_channel, t.assigned_to,
                                    t.notes, t.created_by, (select public.email_my_scope()))
    and (
      exists (
        select 1 from public.communication_message_search s
        where s.thread_id = t.id::text
          and (pats.p is null or s.h like all (pats.p))
          and (pats.r is null or s.h ~ all (pats.r))
      )
      or (
        (pats.p is null or lower(concat_ws(' ', t.subject, t.last_message_preview, t.from_email, t.contact_email, t.to_email)) like all (pats.p))
        and (pats.r is null or lower(concat_ws(' ', t.subject, t.last_message_preview, t.from_email, t.contact_email, t.to_email)) ~ all (pats.r))
      )
    )
  order by t.last_message_at desc nulls last, t.id
  limit least(greatest(coalesce(p_limit, 200), 1), 1000)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.communication_search_threads(text, text, text, text, text, integer, integer) from public, anon;
grant execute on function public.communication_search_threads(text, text, text, text, text, integer, integer) to authenticated, service_role;
