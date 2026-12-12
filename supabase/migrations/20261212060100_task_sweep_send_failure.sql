-- task_sweep_send_failure: who each failed task-reminder email was for, and why it failed.
--
-- WHY. The 7:00 AM Pacific task-reminder-sweep raises one in-app alert when emails fail ("Task reminders: 12 emails failed" on
-- 2026-12-10, "32 emails failed" on 2026-12-09). The alert holds a COUNT only. A failed single-task email is still stamped as
-- "reminded" in task_event, so a failure looks like a success, and the edge logs carry no error text. Nobody could say who missed a
-- reminder or what went wrong. This table is that record. It only RECORDS: nothing in this migration changes who is emailed, what
-- is retried or what is marked reminded.
--
-- WHAT. One row per failed email: when the run happened, which kind of email (single_task / walkthrough_digest / escalation), the
-- task (NULL for a walkthrough digest, which covers many tasks), the person the email was for, and the error text cut to 500
-- characters. The sweep scrubs the text before it is written (never the email body; no token, key, or address). resolved_at is for a
-- person to stamp once a failure has been looked at; nothing writes it automatically.
--
-- WHO CAN READ / WRITE (section 0B).
--   write: service_role only (the sweep runs with the service key), and only INSERT, UPDATE and SELECT. Supabase gives service_role
--          EVERY privilege on a new public table by default, so this file revokes DELETE and TRUNCATE from it explicitly: a failure
--          log that the sweep (or anything holding the service key) could empty would not be a record. authenticated and anon hold
--          no INSERT / UPDATE / DELETE grant and there is no write policy, so a signed-in login cannot add, change or remove a row.
--          (Read from live 2026-12-11: the default ACL for tables created by postgres in public is service_role=arwdDxtm. This file
--          takes away only DELETE and TRUNCATE; REFERENCES, TRIGGER and MAINTAIN stay as the default leaves them. None of those three reads, adds, changes or removes a row.)
--   read:  public.is_legal_exec() only = an ACTIVE login whose PRIMARY functional role is executive_director or app_manager (the same
--          two seats as the Lawsuits and Security Policies screens). Chosen because it is the existing predicate for exactly those
--          seats and the precedent for a non-lawsuit table (20261127170500). It is NOT is_exec(), which means platform role 'admin'.
--          The coupling is one-way safe: "Lawsuits never widen" (CLAUDE.md). OWNER DECISION: say so if you want is_exec() instead.
--   anon / PUBLIC: no privilege at all. TRUNCATE, REFERENCES and TRIGGER are revoked from authenticated.
--
-- NOT DONE HERE (separate decisions): no retention or purge job (rows stay until someone removes them); no email or task is raised
-- from a row; the sweep's retry rules, recipients and "reminded" stamping are untouched.
--
-- ORDER: the edge function task-reminder-sweep is hand-deployed (not in config.toml). Apply this migration FIRST, then deploy the
-- function. A function that runs before the table exists logs the insert error into its result and carries on (it never stops the
-- sweep), but then records nothing.
--
-- ROLLBACK: supabase/rollbacks/20261212060100_rollback_task_sweep_send_failure.sql
-- Ledger max when this was written: 20261211133000 (read from live 2026-12-11; open PR stamps compared: #1462 (since re-stamped to 20261212060000), #1461 20261211140500, #1460 20261211134800, #1452 20261210151500, #1450 20261209161500, #1449 20261209160059). Re-check immediately before merge (section 0A rule 3).

create table if not exists public.task_sweep_send_failure (
  id                uuid primary key default gen_random_uuid(),
  run_at            timestamptz not null,
  kind              text not null,
  task_id           uuid references public.task(id) on delete set null,
  recipient_user_id uuid not null,
  error_text        text not null,
  created_at        timestamptz not null default now(),
  resolved_at       timestamptz,
  constraint task_sweep_send_failure_kind_check check (kind in ('single_task', 'walkthrough_digest', 'escalation')),
  constraint task_sweep_send_failure_error_text_len check (char_length(error_text) <= 500)
);

comment on table public.task_sweep_send_failure is
  'One row per email the task-reminder-sweep failed to send: kind, task (NULL for a walkthrough digest), recipient, scrubbed error text (max 500). Written by the sweep with the service key only; read by executive_director / app_manager only. resolved_at is set by a person.';

create index if not exists task_sweep_send_failure_run_at_idx on public.task_sweep_send_failure (run_at desc);
create index if not exists task_sweep_send_failure_open_idx on public.task_sweep_send_failure (run_at desc) where resolved_at is null;

alter table public.task_sweep_send_failure enable row level security;

revoke all on public.task_sweep_send_failure from anon;
revoke all on public.task_sweep_send_failure from public;
revoke all on public.task_sweep_send_failure from authenticated;
grant select on public.task_sweep_send_failure to authenticated;
grant select, insert, update on public.task_sweep_send_failure to service_role;
-- Supabase's default privileges already gave service_role ALL on this new table (a plain GRANT above cannot take any away), so the
-- two that could destroy the log are revoked by name. Repeatable: revoking a privilege that is not held is a no-op.
revoke delete, truncate on public.task_sweep_send_failure from service_role;

drop policy if exists task_sweep_send_failure_select on public.task_sweep_send_failure;
create policy task_sweep_send_failure_select on public.task_sweep_send_failure
  for select to authenticated
  using ((select public.is_legal_exec()));
-- No insert / update / delete policy for any client role: service_role bypasses row security, and nobody else is granted a write.

-- self-check: refuse to finish if the lock is not what this file says
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.task_sweep_send_failure'::regclass) then
    raise exception 'self-check failed: row security is off on task_sweep_send_failure';
  end if;
  if has_table_privilege('anon', 'public.task_sweep_send_failure', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_table_privilege('authenticated', 'public.task_sweep_send_failure', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or not has_table_privilege('authenticated', 'public.task_sweep_send_failure', 'SELECT')
     or not has_table_privilege('service_role', 'public.task_sweep_send_failure', 'SELECT')
     or not has_table_privilege('service_role', 'public.task_sweep_send_failure', 'INSERT')
     or not has_table_privilege('service_role', 'public.task_sweep_send_failure', 'UPDATE') then
    raise exception 'self-check failed: privileges on task_sweep_send_failure are not as intended';
  end if;
  -- has_table_privilege with a list is true if ANY one is held, so this one line fails if service_role can still delete OR truncate
  if has_table_privilege('service_role', 'public.task_sweep_send_failure', 'DELETE,TRUNCATE') then
    raise exception 'self-check failed: service_role can still DELETE or TRUNCATE task_sweep_send_failure';
  end if;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'task_sweep_send_failure') <> 1 then
    raise exception 'self-check failed: task_sweep_send_failure must have exactly one policy (the executive SELECT)';
  end if;
end $$;
