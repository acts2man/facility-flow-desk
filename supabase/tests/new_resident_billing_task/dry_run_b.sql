-- Live dry run (b: second alert, same resident) of 20261016122335_new_resident_billing_verification_task.sql.
-- Migration verbatim + test, ONE transaction, ends in ROLLBACK. Nothing persists.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
-- ============================================================================
-- Move-in → auto-create an accounting task to verify the new resident's billing
-- ============================================================================
-- The Activation Wizard (src/pages/ActivationWizard.jsx, end of handleActivate)
-- inserts ONE system_alert per resident with
--   alert_type  = 'accountant_verify_new_resident_billing'
--   context_key = 'verify_new_resident_billing_<resident_id>'
-- That alert is only a notice on the role inbox; nothing turns it into a task
-- that a named accountant owns. This trigger does: on INSERT of that alert it
-- creates ONE task (task_type 'new_resident_billing_verification') for the
-- resident, routed exactly like create_discharge_billing_review_task():
--   * assignee = the active user named by app_config
--     'task_department_default_accounting'; else the first active app_manager
--     plus a 'routing_warning' task_event;
--   * due = greatest(event date, today PT) + 3, event date = resident.move_in_date;
--   * a 'created' task_event;
--   * a 'task_assigned' system_alert for the assignee (the Tasks-page shape,
--     folded into the send-alert-task-emails digest).
--
-- NOT CHANGED: the wizard's alert itself (the trigger never updates it and does
-- NOT set system_alert.task_id, so resolving the alert does not cancel the task
-- through resolve_alert_tasks()), any frontend code. No backfill: an AFTER INSERT
-- trigger only sees alerts inserted after this migration.
--
-- IDEMPOTENCY: partial unique index on (source_entity_id) where task_type =
-- 'new_resident_billing_verification' (same shape as
-- uq_task_discharge_billing_review / idx_task_insurance_verification_once) +
-- ON CONFLICT DO NOTHING. One task per resident, ever: a second alert for the
-- same resident (re-run wizard, different context_key, a future backstop sweep)
-- is a no-op. verification_period stays NULL (CHECK reserves it for
-- insurance_verification).
--
-- task_type is free text on public.task (no CHECK or enum lists task types), so
-- no constraint change is needed. department 'accounting' and source 'auto' are
-- already allowed by task_department_check / task_source_check.
--
-- Escape hatch for bulk imports, same as the discharge task:
--   select set_config('app.suppress_new_resident_billing_task','on', true);
-- ============================================================================

create unique index if not exists uq_task_new_resident_billing_verification
  on public.task (source_entity_id)
  where task_type = 'new_resident_billing_verification';

create or replace function public.create_new_resident_billing_verification_task()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_today          date := (now() at time zone 'America/Los_Angeles')::date;
  v_move_in        date;
  v_resident_name  text;
  v_facility_id    uuid;
  v_cfg_email      text;
  v_assignee       uuid;
  v_email          text;
  v_fallback       boolean := false;
  v_priority       text := 'normal';
  v_due            date;
  v_task           uuid;
  v_title          text;
  v_desc           text;
  v_ac             text;
begin
  if lower(coalesce(current_setting('app.suppress_new_resident_billing_task', true), '')) in ('on','1','true','yes') then
    return null;
  end if;

  -- The wizard always sets resident_id; without it there is no resident to verify.
  if new.resident_id is null then
    return null;
  end if;

  -- Cheap pre-check; the unique index below is the real guard.
  if exists (select 1 from public.task t
              where t.task_type = 'new_resident_billing_verification'
                and t.source_entity_id = new.resident_id) then
    return null;
  end if;

  select trim(coalesce(r.first_name,'') || ' ' || coalesce(r.last_name,'')),
         r.move_in_date,
         coalesce(r.assigned_facility_id, new.facility_id)
    into v_resident_name, v_move_in, v_facility_id
    from public.resident r
   where r.id = new.resident_id;

  if nullif(v_resident_name, '') is null then
    v_resident_name := 'resident';
  end if;

  -- ── Assignee: configured accounting seat, else the platform owner + warning ──
  select c.value into v_cfg_email from public.app_config c
   where c.key = 'task_department_default_accounting';
  if nullif(trim(coalesce(v_cfg_email,'')),'') is not null then
    select up.id, up.email into v_assignee, v_email
      from public.user_profile up
     where lower(up.email) = lower(trim(v_cfg_email))
       and coalesce(up.is_active, false)
     limit 1;
  end if;
  if v_assignee is null then
    v_fallback := true;
    select up.id, up.email into v_assignee, v_email
      from public.functional_assignment fa
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where lower(fa.assigned_role) = 'app_manager'
       and coalesce(up.is_active, false)
     order by up.created_at, lower(up.email)
     limit 1;
  end if;

  -- ── Compose ────────────────────────────────────────────────────────────────
  v_title := format('Full billing verification: %s (new move-in)', v_resident_name);
  -- Same wording the Activation Wizard writes on its accountant alert.
  v_desc  := 'New resident activated. Verify (1) billing profile set up correctly for the payer alias, (2) first invoice generated correctly, (3) recurring billing is enabled.';
  v_ac    := 'Billing profile, rate, payer, first invoice and documents checked for this resident, and any problems recorded.';

  v_due := greatest(coalesce(v_move_in, v_today), v_today) + 3;

  -- ── Create the task (idempotent: one per resident) ─────────────────────────
  v_task := null;
  insert into public.task (
    task_type, source, source_entity_type, source_entity_id,
    resident_id, facility_id, client_name, department,
    title, description, acceptance_criteria,
    due_date, status, priority, assigned_to, assigned_by,
    last_activity_at)
  values (
    'new_resident_billing_verification', 'auto', 'resident', new.resident_id,
    new.resident_id, v_facility_id, v_resident_name, 'accounting',
    v_title, v_desc, v_ac,
    v_due, 'pending', v_priority, v_assignee, null,
    now())
  on conflict (source_entity_id)
    where task_type = 'new_resident_billing_verification'
  do nothing
  returning id into v_task;

  if v_task is null then
    return null;
  end if;

  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', null,
          format('new resident billing verification · move-in %s · priority %s · assigned to %s',
                 coalesce(v_move_in::text, '(not set)'), v_priority, coalesce(v_email,'(unassigned)')));

  if v_fallback then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_task, 'routing_warning', null,
            'task_department_default_accounting does not name an active user — assigned to the platform owner instead');
  end if;

  -- In-app alert for the assignee, same shape as the discharge task. Its
  -- alert_type is 'task_assigned', so it does not re-fire this trigger.
  if v_assignee is not null
     and not exists (select 1 from public.system_alert a
                      where a.context_key = 'task_assigned_' || v_task::text and a.resolved_at is null) then
    insert into public.system_alert (
      alert_type, alert_domain, severity, assigned_to_user_id,
      title, description, action_url, context_key,
      source_entity_type, source_entity_id, triggered_by_action, escalation_status,
      task_id, resident_id, facility_id, promotable)
    values (
      'task_assigned', 'task', case when v_priority = 'high' then 'warning' else 'info' end, v_assignee::text,
      'New task: ' || v_title || ' (due ' || v_due::text || ')',
      'Done when: ' || v_ac,
      '/tasks?task=' || v_task::text, 'task_assigned_' || v_task::text,
      'task', v_task, 'new_resident_billing_verification', 'none',
      v_task, new.resident_id, v_facility_id, false);
  end if;

  return null;
end;
$fn$;

-- [dry run] migration line "drop trigger if exists trg_new_resident_billing_verification on public.system_alert;" omitted:
-- the Supabase MCP holds any DROP for interactive confirmation and times out. The trigger does not exist live, so the line is a no-op there.
create trigger trg_new_resident_billing_verification
  after insert on public.system_alert
  for each row
  when (new.alert_type = 'accountant_verify_new_resident_billing')
  execute function public.create_new_resident_billing_verification_task();

comment on function public.create_new_resident_billing_verification_task() is
  'On INSERT of an accountant_verify_new_resident_billing alert (Activation Wizard), creates one accounting task ("new_resident_billing_verification") per resident, routed like create_discharge_billing_review_task. Never modifies the alert. Suppress via set_config(''app.suppress_new_resident_billing_task'',''on'',true).';

notify pgrst, 'reload schema';

-- (a) first alert
insert into public.system_alert (alert_type, alert_domain, assigned_role, severity, escalation_status,
  context_key, triggered_by_action, triggered_at, title, description, resident_id, action_url)
select 'accountant_verify_new_resident_billing', 'billing_setup', 'accounting_manager', 'warning', 'none',
       'dryrun_nrbv_a_' || r.id, 'dry_run_test', now(), 'Verify billing setup (DRY RUN)', 'DRY RUN', r.id, '/residents/' || r.id || '?tab=billing'
  from public.resident r where r.status = 'active' and r.move_in_date is not null order by r.move_in_date desc, r.id limit 1;

-- (b) second alert, same resident, different context_key
insert into public.system_alert (alert_type, alert_domain, assigned_role, severity, escalation_status,
  context_key, triggered_by_action, triggered_at, title, description, resident_id, action_url)
select 'accountant_verify_new_resident_billing', 'billing_setup', 'accounting_manager', 'warning', 'none',
       'dryrun_nrbv_b_' || r.id, 'dry_run_test', now(), 'Verify billing setup (DRY RUN)', 'DRY RUN', r.id, '/residents/' || r.id || '?tab=billing'
  from public.resident r where r.status = 'active' and r.move_in_date is not null order by r.move_in_date desc, r.id limit 1;

with res as (select a.resident_id from public.system_alert a where a.context_key like 'dryrun_nrbv_a_%')
select 'task' as kind, to_jsonb(x) as row from (
  select t.id, t.task_type, t.source, t.department, t.source_entity_type, t.source_entity_id, t.resident_id, t.facility_id,
         t.client_name, t.title, t.description, t.acceptance_criteria, t.due_date, t.status, t.priority,
         t.assigned_to, up.email as assigned_to_email, t.assigned_by
    from public.task t left join public.user_profile up on up.id = t.assigned_to
   where t.task_type = 'new_resident_billing_verification' and t.source_entity_id = (select resident_id from res)) x
union all
select 'task_event', to_jsonb(x) from (
  select e.task_id, e.event, e.to_status, e.actor_id, e.detail from public.task_event e join public.task t on t.id = e.task_id
   where t.task_type = 'new_resident_billing_verification' and t.source_entity_id = (select resident_id from res)) x
union all
select 'in_app_alert', to_jsonb(x) from (
  select a.alert_type, a.alert_domain, a.severity, a.assigned_to_user_id, a.title, a.description, a.action_url, a.context_key,
         a.triggered_by_action, a.task_id, a.resident_id, a.facility_id, a.promotable
    from public.system_alert a join public.task t on t.id = a.task_id
   where a.alert_type = 'task_assigned' and t.task_type = 'new_resident_billing_verification' and t.source_entity_id = (select resident_id from res)) x
union all
select 'wizard_alert', to_jsonb(x) from (
  select a.alert_type, a.context_key, a.resident_id, a.task_id, a.resolved_at from public.system_alert a
   where a.context_key like 'dryrun_nrbv_%' order by a.context_key) x;
rollback;
