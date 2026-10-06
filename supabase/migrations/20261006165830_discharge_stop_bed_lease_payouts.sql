-- Discharge / death → stop the resident's active bed-lease payout rate.
--
-- Before this, only a TRANSFER ended a payout rate automatically
-- (move_history_stop_bed_lease_payouts on move_history). A discharge or death
-- left the rate active, so roll_forward_bed_lease_obligations kept queueing
-- months up to the discharge date and the daily sweep raised a
-- "Stop bed-lease payouts: <name> is no longer at <home>" task until someone ran
-- Stop Payouts by hand.
--
-- This trigger copies the move_history pattern onto resident:
--   • fires only on the transition INTO 'discharged' / 'deceased' from any other
--     status (same WHEN clause as trg_discharge_billing_review), so a
--     discharged → deceased correction does not fire it again;
--   • no active rate (effective_end IS NULL, status 'active') → nothing, no task;
--   • NEW.discharge_date NULL → no guess: a high-priority ACTION NEEDED task,
--     rate left untouched;
--   • otherwise stop_bed_lease_payouts(NEW.id, NEW.discharge_date) inside an
--     exception block. A failure never blocks the discharge; it becomes an
--     ACTION NEEDED task carrying SQLERRM;
--   • on success, a task saying payouts stopped. Priority 'high' with an
--     overpayment WARNING when any obligation is already PAID for the discharge
--     month (discharge before month end) or a later month; 'normal' otherwise.
--
-- discharge_resident, stop_bed_lease_payouts, reactivate_resident and the
-- move_history trigger are unchanged. discharge_resident sets status and
-- discharge_date in ONE update, so NEW.discharge_date is populated when it
-- fires this trigger.
--
-- Once the rate is ended, sweep_bed_lease_payout_alerts no longer matches it
-- (its mismatch insert requires effective_end IS NULL) and its existing
-- auto-close step approves any open "Stop bed-lease payouts" task and resolves
-- the mismatch alert on the next run. No sweep change needed.
--
-- Tasks go to the same executive seat and use source 'auto' like the
-- move_history trigger. due_date is the Pacific calendar date (CLAUDE.md §3.10).

create or replace function public.trg_resident_discharge_stop_bed_lease_payouts()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_rate   record;
  v_res    text;
  v_home   text;
  v_result jsonb;
  v_paid   int;
  v_month  date;
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_exec   uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
begin
  select * into v_rate from bed_lease_payout_rate
  where resident_id = NEW.id and effective_end is null and status = 'active'
  order by effective_start desc limit 1;
  if v_rate.id is null then return NEW; end if;

  v_res := coalesce(nullif(trim(coalesce(NEW.first_name,'')||' '||coalesce(NEW.last_name,'')),''), 'resident');
  select name into v_home from facility where id = v_rate.facility_id;

  if NEW.discharge_date is null then
    insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
      resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
    values ('ACTION NEEDED: stop bed-lease payouts — '||v_res||' '||NEW.status||', no discharge date',
      v_res||' was set to '||NEW.status||' but has no discharge date, so bed-lease payouts to '||coalesce(v_home,'the home')
        ||' were NOT stopped automatically. Enter the real discharge date on the resident, then Bed Lease → '
        ||coalesce(v_home,'home')||' → Stop Payouts with that date.',
      'Payouts stopped at the real discharge date; nothing queued after it.',
      v_today, 'pending', 'high', v_exec, NEW.id, v_rate.facility_id, 'auto', 'resident', NEW.id, now(), now(), now());
    return NEW;
  end if;

  begin
    v_result := stop_bed_lease_payouts(NEW.id, NEW.discharge_date);
  exception when others then
    insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
      resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
    values ('ACTION NEEDED: stop bed-lease payouts — '||v_res||' '||NEW.status,
      v_res||' was set to '||NEW.status||' effective '||to_char(NEW.discharge_date,'MM/DD/YYYY')
        ||'. Automatic Stop Payouts failed ('||SQLERRM||'). Open Bed Lease → '||coalesce(v_home,'home')
        ||' → Stop Payouts, move-out '||to_char(NEW.discharge_date,'MM/DD/YYYY')||'.',
      'Payouts stopped at the discharge date; nothing queued after it.',
      v_today, 'pending', 'high', v_exec, NEW.id, v_rate.facility_id, 'auto', 'resident', NEW.id, now(), now(), now());
    return NEW;
  end;

  v_month := date_trunc('month', NEW.discharge_date)::date;
  select count(*) into v_paid from bed_lease_payout_obligation
  where resident_id = NEW.id and status = 'paid'
    and ( service_month > v_month
       or (service_month = v_month
           and NEW.discharge_date < (v_month + interval '1 month - 1 day')::date) );

  insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
    resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
  values ('Bed-lease payouts stopped: '||v_res||' '||NEW.status,
    v_res||' was set to '||NEW.status||' effective '||to_char(NEW.discharge_date,'MM/DD/YYYY')
      ||'. Payouts to '||coalesce(v_home,'the home')||' stopped automatically after '||to_char(NEW.discharge_date,'MM/DD/YYYY')
      ||' ('||coalesce(v_result->>'future_obligations_deleted','0')||' future month(s) removed'
      ||case when coalesce((v_result->>'move_out_month_prorated_rows')::int,0) > 0
             then '; '||to_char(NEW.discharge_date,'Mon YYYY')||' prorated to $'||(v_result->>'move_out_month_amount')
             else '' end
      ||').'
      ||case when v_paid > 0 then ' WARNING: '||v_paid||' month(s) from '||to_char(NEW.discharge_date,'Mon YYYY')
           ||' on are already recorded as paid — the discharge month should be prorated. Check for overpayment.' else '' end,
    'Confirm the discharge date and that no overpayment went to the home.',
    v_today, 'pending', case when v_paid > 0 then 'high' else 'normal' end, v_exec,
    NEW.id, v_rate.facility_id, 'auto', 'resident', NEW.id, now(), now(), now());
  return NEW;
end;
$function$;

revoke all on function public.trg_resident_discharge_stop_bed_lease_payouts() from public, anon, authenticated;

drop trigger if exists trg_resident_discharge_stop_bed_lease_payouts on public.resident;
create trigger trg_resident_discharge_stop_bed_lease_payouts
  after update on public.resident
  for each row
  when (old.status is distinct from new.status
        and new.status = any (array['discharged'::text, 'deceased'::text])
        and coalesce(old.status, ''::text) <> all (array['discharged'::text, 'deceased'::text]))
  execute function public.trg_resident_discharge_stop_bed_lease_payouts();
