-- ============================================================================
-- Discharge → auto-create an accounting task to verify final billing
-- ============================================================================
-- When a resident transitions from active into a non-active status
-- (discharged or deceased), create ONE accounting task that surfaces every
-- open invoice, the discharge final invoice, any open PNI balance, and whether
-- recurring billing is now off — populated with real data at creation time so a
-- human can make the billing-policy decision the system deliberately does NOT
-- make automatically.
--
-- WHY A TRIGGER, NOT A CHANGE TO discharge_resident:
--   * Both client discharge routes (ResidentDetail, ResidentEditDialog) funnel
--     through the live discharge_resident RPC, which sets resident.status last,
--     inside the same transaction that mints the final invoice. A status-
--     transition trigger therefore fires once per real discharge, sees the
--     final invoice, and CANNOT be bypassed by any future route that sets the
--     status directly.
--   * It leaves discharge_resident's signature and billing behaviour untouched
--     (that is a separate coordinated release), and sidesteps the repo/live
--     divergence in that function entirely.
--
-- THE POLICY THIS ENCODES (read-only — it never voids/adjusts an invoice):
--   * Forward / prepaid payer  → an already-issued invoice for a period after
--     discharge STANDS (billed in advance, no refund unless requested).
--   * Reverse / arrears payer  → billing should only ever run THROUGH the
--     discharge date. An arrears invoice extending past discharge is flagged
--     WITH the corrected (prorated) amount, and the task priority is raised.
--   Source of truth is payer_alias.billing_period_direction. NOTE:
--   move_out_proration_allowed is NOT consulted by any billing code today — see
--   the follow-up issue; the task says so explicitly so the reader is not
--   misled by the payer-alias config screen.
--
-- IDEMPOTENCY + BACKFILL SAFETY:
--   * Partial unique index on (source_entity_id) where the task_type is
--     discharge_billing_review — one open review task per resident, so re-firing
--     the trigger is a no-op. (verification_period is NOT reused for the key:
--     a CHECK constraint reserves that column for insurance_verification tasks
--     and only accepts YYYY-MM.) Trade-off: a resident reactivated and later
--     re-discharged does not get a second task; that is the safe default against
--     duplicates, and by then a human is already involved.
--   * The trigger only fires on active → discharged/deceased (a genuine
--     transition), never on INSERT and never when the row was already
--     non-active — so a bulk status backfill does not fire it.
--   * A session may additionally suppress the trigger by setting
--       select set_config('app.suppress_discharge_task','on', true);
--     at the top of a migration/import transaction.
-- ============================================================================

-- One open review task per resident. Predicate scopes it to this task_type, so
-- it never collides with the insurance_verification / alert-bridge use of
-- source_entity_id.
create unique index if not exists uq_task_discharge_billing_review
  on public.task (source_entity_id)
  where task_type = 'discharge_billing_review';

create or replace function public.create_discharge_billing_review_task()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_today          date := (now() at time zone 'America/Los_Angeles')::date;
  v_discharge_date date;
  v_period         text;
  v_resident_name  text;
  v_facility_name  text;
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
  v_lines          text := '';
  v_final_line     text := '';
  v_pni            numeric := 0;
  v_active_prof    integer := 0;
  v_open_count     integer := 0;
  r                record;
  v_period_days    integer;
  v_billable_days  integer;
  v_corrected      numeric;
begin
  -- Escape hatch for bulk imports / migrations.
  if lower(coalesce(current_setting('app.suppress_discharge_task', true), '')) in ('on','1','true','yes') then
    return null;
  end if;

  -- Prefer the trustworthy field (resident.discharge_date); today only as a last resort.
  v_discharge_date := coalesce(new.discharge_date, v_today);
  v_period         := to_char(v_discharge_date, 'YYYY-MM-DD');
  v_resident_name  := trim(coalesce(new.first_name,'') || ' ' || coalesce(new.last_name,''));

  select f.name into v_facility_name from public.facility f where f.id = new.assigned_facility_id;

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

  -- ── Open / overdue invoices, with the rule that applies to each ─────────────
  for r in
    select i.number, i.period_start, i.period_end, i.total, i.balance,
           coalesce(pa.canonical, '(unknown alias)') as alias,
           pa.billing_period_direction as direction,
           coalesce(pa.prepaid,false) as prepaid, pa.billing_type
      from public.accounting_invoice i
      left join public.payer_alias pa on pa.id = i.payer_alias_id
     where i.resident_id = new.id
       and i.status in ('open','overdue')
       and coalesce(i.is_soft_deleted,false) = false
       and coalesce(i.balance,0) > 0
     order by i.period_start
  loop
    v_open_count := v_open_count + 1;
    if r.direction = 'reverse' then
      if r.period_start > v_discharge_date then
        -- Whole period is beyond discharge — arrears should not have billed it.
        v_priority := 'high';
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias)
          || format(E'      → WRONG: entire period is after the discharge date (%s). Corrected amount should be $0.00 — confirm and prorate/credit.\n',
                    v_discharge_date);
      elsif r.period_end > v_discharge_date then
        -- Period spans discharge — should be clipped to the discharge date.
        v_priority := 'high';
        v_period_days   := (r.period_end - r.period_start) + 1;
        v_billable_days := (v_discharge_date - r.period_start) + 1;
        v_corrected     := round(r.total * v_billable_days::numeric / nullif(v_period_days,0), 2);
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias)
          || format(E'      → SHOULD BE PRORATED to the discharge date (%s): %s of %s days billable. Corrected amount ≈ $%s (was $%s).\n',
                    v_discharge_date, v_billable_days, v_period_days,
                    to_char(v_corrected,'FM999999990.00'), to_char(r.total,'FM999999990.00'));
      else
        -- Arrears within the stay — correct.
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears, within stay — OK]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
      end if;
    elsif r.direction = 'forward' then
      v_lines := v_lines
        || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [FORWARD/prepaid — STANDS under no-refund policy unless a refund is requested]\n',
                  r.number, r.period_start, r.period_end,
                  to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
    else
      v_lines := v_lines
        || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [alias/direction unknown — review manually]\n',
                  r.number, r.period_start, r.period_end,
                  to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
    end if;
  end loop;

  if v_open_count = 0 then
    v_lines := E'  • (none)\n';
  end if;

  -- ── The final invoice discharge generated, if any ───────────────────────────
  select format(E'  %s — %s to %s — $%s (status %s)\n',
                i.number, i.period_start, i.period_end, to_char(i.total,'FM999999990.00'), i.status)
    into v_final_line
    from public.accounting_invoice i
   where i.resident_id = new.id
     and coalesce(i.is_soft_deleted,false) = false
     and (i.notes ilike 'Final invoice%' or i.period_end = v_discharge_date)
   order by i.created_at desc
   limit 1;
  if v_final_line is null then v_final_line := E'  (none found)\n'; end if;

  -- ── Open PNI balance (deposits − purchases; excludes voided/deleted) ─────────
  select coalesce(sum(case when txn_type = 'deposit' then amount
                           when txn_type = 'purchase' then -amount
                           else 0 end), 0)
    into v_pni
    from public.pni_transaction
   where resident_id = new.id and deleted_at is null and voided_at is null;

  -- ── Is recurring billing actually off? ──────────────────────────────────────
  select count(*) into v_active_prof
    from public.billing_profile
   where resident_id = new.id and coalesce(billing_active, false) = true;
  if v_active_prof > 0 then
    v_priority := 'high';
  end if;

  -- ── Compose ────────────────────────────────────────────────────────────────
  v_title := format('Verify final billing — %s — %s — %s %s',
                    v_resident_name, coalesce(v_facility_name,'(facility?)'),
                    new.status, v_discharge_date);

  v_desc :=
       format(E'Resident %s (%s) was set to "%s" effective %s.\n', v_resident_name, coalesce(v_facility_name,'?'), new.status, v_discharge_date)
    || E'Discharge billing was left for a human to confirm. Nothing below has been changed automatically.\n\n'
    || E'RULE (source: payer_alias.billing_period_direction):\n'
    || E'  • FORWARD/prepaid → an invoice already issued for a period after discharge STANDS (billed in advance; no refund unless requested).\n'
    || E'  • REVERSE/arrears → billing must run only THROUGH the discharge date; anything past it should be prorated.\n'
    || E'  NOTE: move_out_proration_allowed is NOT read by any billing code today — do not rely on the payer-alias checkbox.\n\n'
    || format(E'OPEN / OVERDUE INVOICES (%s):\n', v_open_count) || v_lines || E'\n'
    || E'FINAL INVOICE GENERATED AT DISCHARGE:\n' || v_final_line || E'\n'
    || format(E'OPEN PNI BALANCE: $%s%s\n\n', to_char(v_pni,'FM999999990.00'),
              case when v_pni <> 0 then ' — settle / refund per policy.' else ' — nothing to settle.' end)
    || case when v_active_prof > 0
            then format(E'RECURRING BILLING: ⚠ %s billing profile(s) still marked active — verify recurring billing is stopped.\n', v_active_prof)
            else E'RECURRING BILLING: off (all billing profiles deactivated).\n'
       end;

  v_ac :=
       E'Each open invoice above reviewed; every FORWARD/prepaid invoice confirmed to stand under the no-refund policy '
    || E'(or a refund explicitly requested and actioned); every REVERSE/arrears invoice extending past the discharge date '
    || E'corrected to the prorated amount; PNI balance settled; recurring billing confirmed off. Outcome noted on this task.';

  v_due := greatest(v_discharge_date, v_today) + 3;

  -- ── Create the task (idempotent: one review per resident) ───────────────────
  -- verification_period is intentionally left NULL: a CHECK constraint reserves
  -- it for insurance_verification tasks. v_period is used only in the audit text.
  v_task := null;
  insert into public.task (
    task_type, source, source_entity_type, source_entity_id,
    resident_id, facility_id, client_name, department,
    title, description, acceptance_criteria,
    due_date, status, priority, assigned_to, assigned_by,
    last_activity_at)
  values (
    'discharge_billing_review', 'auto', 'resident', new.id,
    new.id, new.assigned_facility_id, v_resident_name, 'accounting',
    v_title, v_desc, v_ac,
    v_due, 'pending', v_priority, v_assignee, null,
    now())
  on conflict (source_entity_id)
    where task_type = 'discharge_billing_review'
  do nothing
  returning id into v_task;

  -- Already exists for this discharge (re-fire / race) — nothing more to do.
  if v_task is null then
    return null;
  end if;

  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', null,
          format('discharge billing review · %s · priority %s · assigned to %s',
                 v_period, v_priority, coalesce(v_email,'(unassigned)')));

  if v_fallback then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_task, 'routing_warning', null,
            'task_department_default_accounting does not name an active user — assigned to the platform owner instead');
  end if;

  -- In-app alert for the assignee, same shape the Tasks page writes, so the
  -- send-alert-task-emails digest folds it in (no per-task email storm).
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
      'task', v_task, 'discharge_billing_review', 'none',
      v_task, new.id, new.assigned_facility_id, false);
  end if;

  return null;
end;
$fn$;

drop trigger if exists trg_discharge_billing_review on public.resident;
create trigger trg_discharge_billing_review
  after update on public.resident
  for each row
  when (
    old.status is distinct from new.status
    and new.status in ('discharged','deceased')
    and coalesce(old.status,'') not in ('discharged','deceased')
  )
  execute function public.create_discharge_billing_review_task();

comment on function public.create_discharge_billing_review_task() is
  'On active→discharged/deceased, creates one accounting task ("discharge_billing_review") listing open invoices with the forward-stands / reverse-prorate rule applied, the discharge final invoice, open PNI balance, and recurring-off status. Read-only: never voids or adjusts an invoice. Suppress in bulk imports via set_config(''app.suppress_discharge_task'',''on'',true).';
