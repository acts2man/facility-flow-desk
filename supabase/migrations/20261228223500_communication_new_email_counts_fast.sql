-- Fix: the Communications menu badge query timed out for everyone (CRM spinning, 2026-12-28).
--
-- communication_new_email_counts() was SECURITY INVOKER, so row security on
-- communication_message and communication_thread (email_thread_id_visible /
-- email_thread_visible, evaluated per row) ran underneath a query that already
-- applies the same access rules itself through email_recipient_access().
-- Measured on live as an office_manager: 1.87 s and ~43,000 buffers for one call,
-- from every open browser tab every minute, which filled the connection pool.
--
-- Now SECURITY DEFINER with the same access filter written in the function
-- (own counts only: user id comes from auth.uid() via email_recipient_access(),
-- read state is joined on that same id) plus the can_file_incident_report()
-- "has a seat" check the thread policy also asks. Same signature and result.
-- PUBLIC and anon revoked; signed-in logins and service_role may call it.
-- Who may read: every signed-in login with a seat, own counts only. Writes: none.

create or replace function public.communication_new_email_counts(p_since timestamptz default null)
returns table (inbox_key text, thread_count integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with acc as (select * from public.email_recipient_access()),
  win as (
    select greatest(coalesce(p_since, now() - interval '1 day'), now() - interval '14 days') as s
  ),
  inbound as (
    select m.thread_id, max(m.created_at) as last_in
    from public.communication_message m
    cross join win
    where m.direction = 'inbound'
      and m.created_at > win.s
    group by m.thread_id
  )
  select case when t.inbox_type = 'personal' then 'personal' else t.department_key end as inbox_key,
         count(*)::int as thread_count
  from inbound i
  join public.communication_thread t on t.id::text = i.thread_id
  cross join acc
  left join public.communication_thread_read_state rs
         on rs.thread_id = t.id and rs.user_id = acc.user_id
  where public.can_file_incident_report()
    and coalesce(t.is_deleted, false) = false
    and coalesce(t.is_junk, false) = false
    and t.inbox_type in ('personal', 'team')
    and (rs.read_at is null or rs.read_at < i.last_in)
    and (
      acc.is_supervisor
      or (
        not (coalesce(t.source_channel, '') = 'internal' or coalesce(t.department_key, '') = 'internal')
        and (
          (t.inbox_type = 'personal' and (t.assigned_to = acc.user_id::text or t.assigned_to = acc.user_email))
          or (t.inbox_type = 'team' and (
                (t.department_key = 'workforce' and acc.workforce_all)
                or t.department_key = any(acc.departments)))
        )
      )
    )
  group by 1
$$;

revoke all on function public.communication_new_email_counts(timestamptz) from public, anon;
grant execute on function public.communication_new_email_counts(timestamptz) to authenticated, service_role;
