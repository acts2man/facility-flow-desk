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

-- Rolled-back proof: runs the function as several real seats, then always raises.
do $$
declare
  v_out text := '';
  r record;
  u record;
  v_anon boolean;
begin
  for u in select * from (values
    ('41e48971-5109-4b7f-b81c-02177f6cf06a'::uuid, 'app_manager'),
    ('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'::uuid, 'executive_director'),
    ('115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'::uuid, 'accounting_manager'),
    ('cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b'::uuid, 'placement_agent'),
    ('56e8c703-491b-4d22-98b5-cb982d92dd1a'::uuid, 'home_director')) s(id, label)
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', u.id, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    v_out := v_out || u.label || ': ';
    for r in select * from public.communication_new_email_counts(now() - interval '1 day') order by 1 loop
      v_out := v_out || r.inbox_key || '=' || r.thread_count || ' ';
    end loop;
    -- placement agent must never see billing
    if u.label = 'placement_agent' and exists (select 1 from public.communication_new_email_counts(now() - interval '14 days') where inbox_key in ('billing','accounting','admin')) then
      raise exception 'FAIL placement agent sees billing/accounting/admin';
    end if;
    execute 'reset role';
    v_out := v_out || '| ';
  end loop;
  select has_function_privilege('anon', 'public.communication_new_email_counts(timestamptz)', 'execute') into v_anon;
  if v_anon then raise exception 'FAIL anon can execute'; end if;
  raise exception 'PROOF OK (rolled back): %', v_out;
end $$;
