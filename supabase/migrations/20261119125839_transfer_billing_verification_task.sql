-- ============================================================================
-- bed_lease → main transfer → auto-create an accounting billing-verification task
-- ============================================================================
-- WHY. When a resident moves from a bed-lease home into an in-house (main)
-- home, their billing has to be re-checked against the new home: the payer
-- profiles, the rates and the private-pay recurring setup. Nothing in the CRM
-- asked anyone to do that. public.transfer_resident() closes the old
-- assignment, opens the new one, generates the old home's final invoice, syncs
-- the resident and writes ONE public.move_history row — and creates no
-- accounting task. Desiree (the configured accounting seat) has been tracking
-- these by hand.
--
-- The one existing AFTER INSERT trigger on move_history,
-- move_history_stop_bed_lease_payouts → trg_move_history_stop_bed_lease_payouts(),
-- is a DIFFERENT job and is left exactly as it is: it returns early unless the
-- resident has an ACTIVE bed_lease_payout_rate at the old home, and when it
-- does fire it stops payouts and writes a PAYOUT task (no task_type, assigned
-- to a hardcoded executive, facility_id = the OLD home). This migration adds a
-- second, independent trigger; the two never touch the same task.
--
-- WHEN IT FIRES. AFTER INSERT on move_history, only when all of:
--   * resident_id, from_facility_id, to_facility_id and move_in_date are set,
--   * to_facility_id <> from_facility_id   (both enforced in the trigger's
--     WHEN clause, so a room change costs nothing), and
--   * facility(from).facility_type = 'bed_lease'
--     AND facility(to).facility_type = 'main'  (checked in the function; a
--     WHEN clause cannot run a subquery).
-- main → main, main → bed_lease, bed_lease → bed_lease and anything involving
-- room_and_board create NOTHING.
--
-- WHAT IT WRITES, routed exactly like create_discharge_billing_review_task():
--   * ONE task, task_type 'transfer_billing_verification', department
--     'accounting', source 'auto', source_entity_type 'move_history',
--     source_entity_id = the move_history row id (so the task points at the
--     actual transfer), facility_id = the NEW home;
--   * assignee = the active user named by app_config
--     'task_department_default_accounting'; else the first active app_manager
--     plus a 'routing_warning' task_event;
--   * due_date = move_in_date + 3  (the brief: "3 days from the transfer");
--   * a 'created' task_event;
--   * a 'task_assigned' system_alert for the assignee — the same shape the
--     Tasks page writes, so send-alert-task-emails folds it into that person's
--     one-per-person digest instead of sending a per-task email.
--
-- IDEMPOTENCY — one task per TRANSFER, not per resident.
-- The move_history row id canNOT be the key: re-running the same transfer
-- inserts a NEW move_history row with a NEW id, so keying on it would create a
-- second task. The key is the transfer's own identity, held by the partial
-- unique index
--     uq_task_transfer_billing_verification
--       on task (resident_id, facility_id, due_date)
--       where task_type = 'transfer_billing_verification'
-- plus ON CONFLICT DO NOTHING. Because due_date is move_in_date + 3 with NO
-- greatest(…, today) clamp, that triple is a deterministic fingerprint of
-- "this resident moved into this home on this date": the same transfer
-- recorded twice is a no-op, while a LATER transfer (different date and/or a
-- different destination home) gets its own task. The predicate confines the
-- index to this one task_type, so no other task type can collide with it.
--
-- SAFETY — this trigger can never break a transfer.
-- transfer_resident() wraps its move_history INSERT in its own
-- `exception when others` block. An error raised from this trigger would
-- therefore roll that sub-transaction back and SILENTLY LOSE the move_history
-- row (and the bed-lease payout task with it), surfacing only as
-- move_history: "failed: …" in the RPC's JSON. So the whole body runs inside
-- its own exception block: on any failure it raises a WARNING and returns,
-- leaving the move, the history row and the payout trigger untouched.
--
-- NO CONSTRAINT CHANGE NEEDED. task.task_type is free text — none of the 20
-- CHECK constraints on public.task mentions it. department 'accounting' and
-- source 'auto' are already allowed by task_department_check /
-- task_source_check, and verification_outcome/_note/_period stay NULL because
-- task_verification_fields_check reserves them for insurance_verification.
--
-- NOT CHANGED: billing_profile, payer_alias, accounting_invoice, recurring
-- billing, transfer_resident(), trg_move_history_stop_bed_lease_payouts(), any
-- frontend code. Billing profiles and payers do not change at transfer; this
-- task only asks a human to confirm what is on file.
--
-- NO BACKFILL. An AFTER INSERT trigger only sees rows inserted after this
-- migration applies. The two bed_lease → main rows already in move_history
-- (2026-07-17 and 2026-10-14) get nothing, by construction.
--
-- Escape hatch for bulk imports / data repair, same shape as
-- app.suppress_discharge_task:
--   select set_config('app.suppress_transfer_billing_task','on', true);
-- ============================================================================

create unique index if not exists uq_task_transfer_billing_verification
  on public.task (resident_id, facility_id, due_date)
  where task_type = 'transfer_billing_verification';

create or replace function public.create_transfer_billing_verification_task()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_from_type     text;
  v_to_type       text;
  v_resident_name text;
  v_from_name     text;
  v_to_name       text;
  v_cfg_email     text;
  v_assignee      uuid;
  v_email         text;
  v_fallback      boolean := false;
  v_due           date;
  v_task          uuid;
  v_title         text;
  v_desc          text;
  v_ac            text;
begin
  -- Nothing below may abort the caller: transfer_resident() swallows an error
  -- from here and loses the move_history row with it. See the header.
  begin
    -- Escape hatch for bulk imports / data repair.
    if lower(coalesce(current_setting('app.suppress_transfer_billing_task', true), '')) in ('on','1','true','yes') then
      return null;
    end if;

    -- ── Gate: bed-lease home → in-house (main) home only ─────────────────────
    select f.facility_type, f.name into v_from_type, v_from_name
      from public.facility f where f.id = new.from_facility_id;
    select f.facility_type, f.name into v_to_type, v_to_name
      from public.facility f where f.id = new.to_facility_id;

    if v_from_type is distinct from 'bed_lease' or v_to_type is distinct from 'main' then
      return null;
    end if;

    select trim(coalesce(r.first_name,'') || ' ' || coalesce(r.last_name,''))
      into v_resident_name
      from public.resident r where r.id = new.resident_id;
    v_resident_name := nullif(trim(coalesce(v_resident_name,'')), '');

    -- ── Assignee: configured accounting seat, else platform owner + warning ──
    select c.value into v_cfg_email
      from public.app_config c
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

    -- ── Compose ──────────────────────────────────────────────────────────────
    v_due := new.move_in_date + 3;

    v_title := format('Billing verification after transfer: %s',
                      coalesce(v_resident_name, '(resident?)'));

    v_desc :=
         format(E'%s transferred from %s (bed-lease home) to %s (in-house home) on %s.\n\n',
                coalesce(v_resident_name,'This resident'),
                coalesce(v_from_name,'(old home?)'),
                coalesce(v_to_name,'(new home?)'),
                to_char(new.move_in_date, 'MM/DD/YYYY'))
      || E'Confirm this resident''s billing information is correct for the NEW home:\n'
      || E'  • Payer profiles — every payer on file is the right one for the new home, with the right start date.\n'
      || E'  • Rates — the monthly/daily rate on each profile matches what the new home should be billing.\n'
      || E'  • Private pay recurring — if there is a private-pay portion, recurring billing is set up and pointed at the new home.\n\n'
      || E'Nothing has been changed automatically. Billing profiles and payers do NOT change at a transfer — '
      || E'this task only asks you to confirm what is already on file is right for the new home.';

    v_ac :=
         E'Payer profiles, rates and private-pay recurring billing all confirmed correct for the new home '
      || E'(or corrected). Outcome noted on this task.';

    -- ── Create the task (idempotent: one per transfer) ───────────────────────
    -- verification_* stay NULL: a CHECK reserves them for insurance_verification.
    v_task := null;
    insert into public.task (
      task_type, source, source_entity_type, source_entity_id,
      resident_id, facility_id, client_name, department,
      title, description, acceptance_criteria,
      due_date, status, priority, assigned_to, assigned_by,
      last_activity_at)
    values (
      'transfer_billing_verification', 'auto', 'move_history', new.id,
      new.resident_id, new.to_facility_id, v_resident_name, 'accounting',
      v_title, v_desc, v_ac,
      v_due, 'pending', 'normal', v_assignee, null,
      now())
    on conflict (resident_id, facility_id, due_date)
      where task_type = 'transfer_billing_verification'
    do nothing
    returning id into v_task;

    -- Already recorded for this transfer (re-run / race) — nothing more to do.
    if v_task is null then
      return null;
    end if;

    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', null,
            format('bed-lease → in-house transfer billing verification · %s → %s · moved %s · move_history %s · assigned to %s',
                   coalesce(v_from_name,'?'), coalesce(v_to_name,'?'),
                   to_char(new.move_in_date,'YYYY-MM-DD'), new.id::text,
                   coalesce(v_email,'(unassigned)')));

    if v_fallback then
      insert into public.task_event (task_id, event, actor_id, detail)
      values (v_task, 'routing_warning', null,
              'task_department_default_accounting does not name an active user — assigned to the platform owner instead');
    end if;

    -- In-app alert for the assignee, the same shape the Tasks page writes, so
    -- the send-alert-task-emails digest folds it in (no per-task email storm).
    -- promote_alerts_to_tasks() skips alert_type like 'task\_%', so this alert
    -- is never promoted into a second task.
    if v_assignee is not null
       and not exists (select 1 from public.system_alert a
                        where a.context_key = 'task_assigned_' || v_task::text
                          and a.resolved_at is null) then
      insert into public.system_alert (
        alert_type, alert_domain, severity, assigned_to_user_id,
        title, description, action_url, context_key,
        source_entity_type, source_entity_id, triggered_by_action, escalation_status,
        task_id, resident_id, facility_id, promotable)
      values (
        'task_assigned', 'task', 'info', v_assignee::text,
        'New task: ' || v_title || ' (due ' || v_due::text || ')',
        'Done when: ' || v_ac,
        '/tasks?task=' || v_task::text, 'task_assigned_' || v_task::text,
        'task', v_task, 'transfer_billing_verification', 'none',
        v_task, new.resident_id, new.to_facility_id, false);
    end if;

    return null;

  exception when others then
    -- Never break the transfer. transfer_resident() would catch an error here
    -- and lose the move_history row, so swallow it and leave a trace instead.
    raise warning 'create_transfer_billing_verification_task failed for move_history % (resident %): %',
      new.id, new.resident_id, sqlerrm;
    return null;
  end;
end;
$fn$;

revoke all on function public.create_transfer_billing_verification_task() from public, anon, authenticated;

drop trigger if exists trg_transfer_billing_verification on public.move_history;

create trigger trg_transfer_billing_verification
after insert on public.move_history
for each row
when (new.resident_id is not null
      and new.from_facility_id is not null
      and new.to_facility_id is not null
      and new.move_in_date is not null
      and new.to_facility_id is distinct from new.from_facility_id)
execute function public.create_transfer_billing_verification_task();

comment on function public.create_transfer_billing_verification_task() is
  'AFTER INSERT on move_history: when a resident moves from a bed_lease home to a main home, creates one accounting task (task_type transfer_billing_verification) asking the configured accounting seat to confirm payer profiles, rates and private-pay recurring for the new home. Due move_in_date + 3. Idempotent per transfer via uq_task_transfer_billing_verification. Wrapped in its own exception block so it can never abort transfer_resident()''s move_history insert.';

notify pgrst, 'reload schema';
