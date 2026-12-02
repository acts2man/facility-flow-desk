-- ── 3. MAR audit: who changed what, and when (for every role) ────────────────
create table if not exists public.medication_audit (
  id uuid primary key default gen_random_uuid(),
  acted_at timestamptz not null default now(),
  table_name text not null check (table_name in ('medication', 'medication_log')),
  action text not null check (action in ('insert', 'update', 'delete')),
  row_id uuid,
  resident_id uuid,
  actor_id uuid,          -- effective_actor_uuid(auth.uid()): the attribution seat
  real_actor_id uuid,     -- the real login (auth.uid())
  old_row jsonb,
  new_row jsonb
);
create index if not exists medication_audit_resident_idx on public.medication_audit (resident_id, acted_at desc);
alter table public.medication_audit enable row level security;
revoke all on public.medication_audit from anon;
revoke all on public.medication_audit from public;
revoke all on public.medication_audit from authenticated;
grant select on public.medication_audit to authenticated;
drop policy if exists medication_audit_select on public.medication_audit;
create policy medication_audit_select on public.medication_audit for select to authenticated
  using ((select public.can_open_resident_records()));

-- Every audit write that FAILS is counted here (when, which row, what error), so a silent gap in the history can be seen.
-- Read it with: select count(*), max(failed_at) from public.medication_audit_failure;
create table if not exists public.medication_audit_failure (
  id uuid primary key default gen_random_uuid(),
  failed_at timestamptz not null default clock_timestamp(),
  table_name text,
  action text,
  row_id uuid,
  resident_id uuid,
  actor_id uuid,
  error_state text,
  error_message text
);
alter table public.medication_audit_failure enable row level security;
revoke all on public.medication_audit_failure from anon;
revoke all on public.medication_audit_failure from public;
revoke all on public.medication_audit_failure from authenticated;
grant select on public.medication_audit_failure to authenticated;
drop policy if exists medication_audit_failure_select on public.medication_audit_failure;
create policy medication_audit_failure_select on public.medication_audit_failure for select to authenticated
  using ((select public.is_exec()));

create or replace function public.medication_audit_write() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- An audit failure must never block a medication save: it is logged as a warning and the save goes through.
  begin
    insert into public.medication_audit (table_name, action, row_id, resident_id, actor_id, real_actor_id, old_row, new_row)
    values (tg_table_name, lower(tg_op),
            coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'id', null)::uuid,
            coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'resident_id', null)::uuid,
            public.effective_actor_uuid(auth.uid()), auth.uid(),
            case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
            case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end);
  exception when others then
    raise warning 'medication_audit write failed (%): %', sqlstate, sqlerrm;
    begin
      insert into public.medication_audit_failure (table_name, action, row_id, resident_id, actor_id, error_state, error_message)
      values (tg_table_name, lower(tg_op),
              coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'id', null)::uuid,
              coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'resident_id', null)::uuid,
              public.effective_actor_uuid(auth.uid()), sqlstate, sqlerrm);
    exception when others then
      raise warning 'medication_audit_failure write also failed (%): %', sqlstate, sqlerrm;
    end;
  end;
  return coalesce(new, old);
end $$;
revoke all on function public.medication_audit_write() from public;
revoke all on function public.medication_audit_write() from anon;
revoke all on function public.medication_audit_write() from authenticated;

create or replace function public.medication_audit_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'The MAR audit cannot be changed or deleted.' using errcode = '42501';
end $$;
revoke all on function public.medication_audit_append_only() from public;
revoke all on function public.medication_audit_append_only() from anon;

drop trigger if exists trg_medication_audit_write on public.medication;
create trigger trg_medication_audit_write after insert or update or delete on public.medication
  for each row execute function public.medication_audit_write();
drop trigger if exists trg_medication_log_audit_write on public.medication_log;
create trigger trg_medication_log_audit_write after insert or update or delete on public.medication_log
  for each row execute function public.medication_audit_write();
drop trigger if exists trg_medication_audit_append_only on public.medication_audit;
create trigger trg_medication_audit_append_only before update or delete on public.medication_audit
  for each row execute function public.medication_audit_append_only();

