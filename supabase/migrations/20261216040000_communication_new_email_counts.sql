-- New-email counts for the Communications menu badge.
--
-- public.communication_new_email_counts(p_since) returns, per inbox, how many
-- threads the CALLER can see that received an inbound email after p_since and
-- that the caller has not opened since that email arrived.
--
-- * Who can see a thread is the SAME rule as email_recipient_suggestions()
--   (the SQL twin of src/lib/threadAccess.js), read through
--   email_recipient_access(); nothing new is decided here.
-- * Read state is the caller's own communication_thread_read_state rows (row
--   security limits that table to user_id = auth.uid()).
-- * p_since is the browser's "last time I opened Emails". It is clamped to the
--   last 14 days so a missing or very old value cannot scan the whole history,
--   and it defaults to 1 day.
-- * SECURITY INVOKER, read only (STABLE), writes nothing. PUBLIC and anon are
--   revoked; signed-in logins may call it. Who may read it: every signed-in
--   login, for their own counts only. Who may write: nobody (no table here).
-- * Inbox keys match inboxKeyForThread() in src/lib/newEmailAlerts.js:
--   'personal' for a personal thread, else the team thread's department_key.

create or replace function public.communication_new_email_counts(p_since timestamptz default null)
returns table (inbox_key text, thread_count integer)
language sql
stable
security invoker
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
  where coalesce(t.is_deleted, false) = false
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

comment on function public.communication_new_email_counts(timestamptz) is
  'Per-inbox count of threads the caller can see with an inbound email after p_since (clamped to 14 days) that the caller has not opened since. Feeds the Communications menu badge.';
