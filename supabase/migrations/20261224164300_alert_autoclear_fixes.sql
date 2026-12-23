-- Alert auto-clear fixes (alerts review, 2026-12-23).
--
-- 1. Task alerts clear themselves when their task closes or is deleted.
--    Until now only the Tasks page (src/lib/taskAlerts.js resolveTaskAlerts) resolved
--    them, so a task closed by the system (auth renewal auto-close, sibling closes,
--    sweeps) or deleted left its reminder / overdue / escalation alerts open for ever.
--    On close: only the "do something" types are resolved; notices about the outcome
--    (approved, declined, answered, error closed, reassigned) stay until read.
--    On delete: every open task-domain alert of that task is resolved.
--    Writes system_alert only.
--
-- 2. Billing gap alerts clear themselves once the gap is filled.
--    reconcile_billing_gaps (03:30 PT) raises billing_gap_detected but never resolves
--    it, and it runs before the 05:00 PT billing run, so every bill day it flags bills
--    that are about to be made. resolve_cleared_billing_gap_alerts() resolves an open
--    gap alert when billing_expected_periods() shows no unbilled due period for that
--    profile. It READS billing and WRITES system_alert only; no billing table, date,
--    cycle or schedule changes. Scheduled at 13:40 UTC, after run-recurring-billing.
--
-- 3. Authorization renewal tasks go to an active Resident Services Coordinator.
--    sync_payer_auth_tasks() looked the assignee up by a fixed email that belongs to an
--    inactive login. It now uses weekly_insurance_rsc_assignee() (oldest active primary
--    RSC, else the platform owner). Same change replaces bare current_date with the
--    Pacific date (CLAUDE.md rule 10). Patched in place from the live body, guarded by
--    its md5, so nothing else in the function can change.

-- ── 1. task alerts ──────────────────────────────────────────────────────────────────
create or replace function public.task_resolve_own_alerts()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    update public.system_alert
       set resolved_at = now(), resolved_by = 'System',
           resolved_notes = 'Task was deleted', updated_at = now()
     where resolved_at is null
       and alert_domain = 'task'
       and source_entity_id = old.id::text
       and (task_id is null or task_id = old.id);
    return old;
  end if;

  if new.status in ('approved', 'cancelled') and old.status is distinct from new.status then
    update public.system_alert
       set resolved_at = now(), resolved_by = 'System',
           resolved_notes = 'Task closed (' || new.status || ')', updated_at = now()
     where resolved_at is null
       and alert_domain = 'task'
       and source_entity_id = new.id::text
       and (task_id is null or task_id = new.id)
       and alert_type in ('task_assigned', 'task_reminder', 'task_overdue', 'task_escalated',
                          'task_review_pending', 'task_rework', 'task_comment', 'task_question',
                          'task_approval_requested', 'task_approval_question',
                          'task_reassign_requested', 'task_error_reported', 'task_due_today');
  end if;
  return new;
exception when others then
  -- never let alert housekeeping stop a task save
  raise warning 'task_resolve_own_alerts: %', sqlerrm;
  return coalesce(new, old);
end;
$$;

revoke all on function public.task_resolve_own_alerts() from public, anon;

drop trigger if exists trg_task_resolve_own_alerts_upd on public.task;
create trigger trg_task_resolve_own_alerts_upd
  after update of status on public.task
  for each row execute function public.task_resolve_own_alerts();

drop trigger if exists trg_task_resolve_own_alerts_del on public.task;
create trigger trg_task_resolve_own_alerts_del
  after delete on public.task
  for each row execute function public.task_resolve_own_alerts();

-- ── 2. billing gap alerts ───────────────────────────────────────────────────────────
create or replace function public.resolve_cleared_billing_gap_alerts(p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_ids uuid[];
begin
  select coalesce(array_agg(a.id), '{}')
    into v_ids
    from public.system_alert a
    join public.billing_profile bp on bp.id::text = a.source_entity_id
   where a.resolved_at is null
     and a.alert_type = 'billing_gap_detected'
     and a.source_entity_type = 'billing_profile'
     and not exists (
       select 1 from public.billing_expected_periods(bp.id, v_today) p
        where not p.billed and p.is_due);

  if not p_dry_run and cardinality(v_ids) > 0 then
    update public.system_alert
       set resolved_at = now(), resolved_by = 'System',
           resolved_notes = 'Gap filled: no unbilled period is due for this profile',
           updated_at = now()
     where id = any(v_ids) and resolved_at is null;
  end if;

  return jsonb_build_object('dry_run', p_dry_run, 'resolved', cardinality(v_ids));
end;
$$;

revoke all on function public.resolve_cleared_billing_gap_alerts(boolean) from public, anon, authenticated;

select cron.schedule(
  'resolve-cleared-billing-gap-alerts',
  '40 13 * * *',
  $$select public.resolve_cleared_billing_gap_alerts(false)$$
);

-- ── 3. auth renewal assignee ────────────────────────────────────────────────────────
do $$
declare
  v_def text := pg_get_functiondef('public.sync_payer_auth_tasks()'::regprocedure);
  v_old_lookup text := E'  SELECT id INTO v_rsc FROM public.user_profile\n   WHERE lower(email) = ''sacramentoseniorcare1@gmail.com'' LIMIT 1;';
  v_new_lookup text := E'  SELECT user_id INTO v_rsc FROM public.weekly_insurance_rsc_assignee() LIMIT 1;';
begin
  if (select md5(prosrc) from pg_proc where oid = 'public.sync_payer_auth_tasks()'::regprocedure)
     <> '98ea1aa5ee599ffa3eb4498ed886e222' then
    raise exception 'sync_payer_auth_tasks changed since this migration was written; refusing to patch';
  end if;
  if position(v_old_lookup in v_def) = 0 then
    raise exception 'sync_payer_auth_tasks: assignee lookup not found';
  end if;
  v_def := replace(v_def, v_old_lookup, v_new_lookup);
  v_def := replace(v_def, 'current_date', '(now() at time zone ''America/Los_Angeles'')::date');
  execute v_def;
end;
$$;
