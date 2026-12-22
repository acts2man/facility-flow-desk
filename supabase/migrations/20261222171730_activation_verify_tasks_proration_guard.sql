-- Activation checklist tasks + a warn-only proration guard.
-- (Owner request 2026-12-22.) Writes task / task_event / system_alert rows only.
-- It creates, changes and blocks NO invoice, billing profile or billing date.
--
-- 1. When the activation wizard raises its "Verify billing setup" alert for the accounting manager (or its
--    "Verify resident setup" alert for the RSC), a task with a step-by-step checklist is made for the same
--    person the other accounting / RSC tasks go to. The wizard code is unchanged: a trigger on system_alert does it.
--    Nothing is back-filled for residents activated earlier.
-- 2. proration_gap_sweep(): a daily warn-only check. An active, billable profile whose authorization / start date
--    is not covered by any invoice period (for example: wrap approved 11/13, only December invoiced) gets ONE
--    task for the accountant naming the uncovered days. Recent profiles only (see the window below).

-- ── 1. checklist tasks from the activation alerts ───────────────────────────
create or replace function public.activation_verify_task_from_alert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_res    uuid := new.resident_id;
  v_name   text;
  v_home   uuid;
  v_due    date := (now() at time zone 'America/Los_Angeles')::date + 2;
  v_who    uuid;
  v_fb     boolean;
  v_type   text;
  v_desc   text;
  v_accept text;
  v_title  text;
begin
  begin
    if v_res is null then
      return null;
    end if;
    select trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) into v_name
      from public.resident where id = v_res;
    v_home := public.weekly_insurance_resident_home(v_res);

    if new.alert_type = 'accountant_verify_new_resident_billing' then
      v_type  := 'activation_verify_billing';
      v_title := 'Verify billing setup: ' || coalesce(nullif(v_name, ''), 'new resident');
      select a.user_id, a.is_fallback into v_who, v_fb from public.coverage_lapse_accounting_assignee() a limit 1;
      v_desc :=
        'New resident activated. Work through each step on the resident''s Billing tab:' || E'\n' ||
        '1. Billing profile matches the payer, rate and the signed SBA / authorization.' || E'\n' ||
        '2. Start date = the approval / authorization / move-in date. If it is EARLIER than the first invoice period, BACK-PRORATE: invoice the days from that date to the end of that period (e.g. approved Nov 13 and only December invoiced = Nov 13-30 is still unbilled).' || E'\n' ||
        '3. First invoice exists, covers the right period, and the amount is right.' || E'\n' ||
        '4. Recurring billing is on and the next invoice date is right (private pay bills on the 20th).' || E'\n' ||
        '5. Only ONE primary profile. MasterCare Long-Term is the primary when there is more than one payer.' || E'\n' ||
        '6. Private pay: the first month''s rent was received and posted.' || E'\n' ||
        '7. Add a note on the resident saying what you verified.';
      v_accept := 'Every step above is checked, any missing days are invoiced, and a note is on the resident.';
    elsif new.alert_type = 'rsc_verify_new_resident_setup' then
      v_type  := 'activation_verify_setup';
      v_title := 'Verify resident setup: ' || coalesce(nullif(v_name, ''), 'new resident');
      select a.user_id, a.is_fallback into v_who, v_fb from public.weekly_insurance_rsc_assignee() a limit 1;
      v_desc :=
        'New resident activated. Check on the resident record:' || E'\n' ||
        '1. Assignment: right home, room and bed.' || E'\n' ||
        '2. Insurance tab filled in; first weekly insurance check done this week.' || E'\n' ||
        '3. LIC 602A current and on file; admission agreement signed.' || E'\n' ||
        '4. PCP status set; appointment and ride booked once the home asks.' || E'\n' ||
        '5. SBA / rate document uploaded under Compliance; rates sent to the accountant (message AND task).' || E'\n' ||
        '6. Responsible party / conservator correct; documents complete.';
      v_accept := 'Every step above is checked and a note is on the resident.';
    else
      return null;
    end if;

    if v_who is null
       or exists (select 1 from public.task t where t.task_type = v_type and t.source_entity_id = new.id) then
      return null;
    end if;

    perform public.weekly_insurance_raise_task(
      v_type, v_res, v_home, v_name, v_title, v_desc, v_accept,
      v_due, v_who, 'system_alert', new.id, 'Raised from the activation wizard alert', coalesce(v_fb, false));
  exception when others then
    raise warning 'activation_verify_task_from_alert(%): %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.activation_verify_task_from_alert() from public, anon, authenticated;

create or replace trigger trg_activation_verify_task_from_alert
  after insert on public.system_alert
  for each row
  when (new.alert_type in ('accountant_verify_new_resident_billing', 'rsc_verify_new_resident_setup'))
  execute function public.activation_verify_task_from_alert();

-- ── 2. warn-only proration guard ────────────────────────────────────────────
create unique index if not exists uq_task_proration_gap_once
  on public.task (source_entity_id) where task_type = 'proration_gap';

create or replace function public.proration_gap_sweep(
  p_dry_run boolean default true,
  p_today   date default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_out    jsonb := '[]'::jsonb;
  r        record;
  v_next   date;
  v_gap_to date;
  v_who    uuid;
  v_fb     boolean;
  v_task   uuid;
  v_name   text;
  v_home   uuid;
  v_desc   text;
begin
  select a.user_id, a.is_fallback into v_who, v_fb from public.coverage_lapse_accounting_assignee() a limit 1;

  for r in
    select bp.id as profile_id, bp.resident_id, pa.canonical,
           least(coalesce(bp.authorization_start_date, bp.start_date), coalesce(bp.start_date, bp.authorization_start_date)) as anchor
      from public.billing_profile bp
      join public.payer_alias pa on pa.id = bp.payer_alias_id
      join public.resident re on re.id = bp.resident_id
     where bp.status = 'active'
       and coalesce(bp.is_soft_deleted, false) = false
       and coalesce(bp.billing_active, false)
       and re.status = 'active'
       and coalesce(re.is_soft_deleted, false) = false
       and pa.canonical not in ('charity_subsidy', 'kaiser', 'sutter')
       and coalesce(bp.authorization_start_date, bp.start_date) is not null
       -- recent start dates only (last 60 days), primary profiles only; older history is not re-flagged
       and least(coalesce(bp.authorization_start_date, bp.start_date), coalesce(bp.start_date, bp.authorization_start_date)) <= v_today - 3
       and least(coalesce(bp.authorization_start_date, bp.start_date), coalesce(bp.start_date, bp.authorization_start_date)) >= v_today - 60
       and coalesce(bp.is_primary, true)
       and not exists (
         select 1 from public.accounting_invoice i
          where i.billing_profile_id = bp.id
            and coalesce(i.is_soft_deleted, false) = false
            and i.status <> 'void'
            and i.period_start <= least(coalesce(bp.authorization_start_date, bp.start_date), coalesce(bp.start_date, bp.authorization_start_date))
            and i.period_end   >= least(coalesce(bp.authorization_start_date, bp.start_date), coalesce(bp.start_date, bp.authorization_start_date)))
       and not exists (select 1 from public.task t where t.task_type = 'proration_gap' and t.source_entity_id = bp.id)
  loop
    select min(i.period_start) into v_next
      from public.accounting_invoice i
     where i.billing_profile_id = r.profile_id
       and coalesce(i.is_soft_deleted, false) = false and i.status <> 'void'
       and i.period_start > r.anchor;
    v_gap_to := coalesce(v_next - 1, (date_trunc('month', r.anchor) + interval '1 month - 1 day')::date);

    select trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) into v_name
      from public.resident where id = r.resident_id;
    v_home := public.weekly_insurance_resident_home(r.resident_id);
    v_desc := 'The authorization / start date on this billing profile is ' || to_char(r.anchor, 'Mon DD, YYYY') ||
              ', but no invoice period covers that day. Days that look unbilled: ' ||
              to_char(r.anchor, 'Mon DD, YYYY') || ' to ' || to_char(v_gap_to, 'Mon DD, YYYY') ||
              case when v_next is null then ' (no later invoice exists yet)' else ' (the first invoice starts ' || to_char(v_next, 'Mon DD, YYYY') || ')' end ||
              '. Open the resident''s Billing tab and either create the prorated invoice for those days, or correct the date if it is wrong. ' ||
              'This is a warning only: the CRM did not create or change any invoice.';

    v_out := v_out || jsonb_build_object('profile', r.profile_id, 'resident', r.resident_id, 'payer', r.canonical,
                                         'from', r.anchor, 'to', v_gap_to);
    if not p_dry_run and v_who is not null then
     begin
      v_task := public.weekly_insurance_raise_task(
        'proration_gap', r.resident_id, v_home, v_name,
        'Check back-proration: ' || coalesce(nullif(v_name, ''), 'resident'),
        v_desc, 'The uncovered days are invoiced, or the start date is corrected, and a note is on the resident.',
        v_today + 2, v_who, 'billing_profile', r.profile_id,
        'Raised by the proration check', coalesce(v_fb, false));
      if v_task is not null then
        update public.task set priority = 'high' where id = v_task;
      end if;
     exception when others then
      raise warning 'proration_gap_sweep(%): %', r.profile_id, sqlerrm;
     end;
    end if;
  end loop;
  return v_out;
end;
$$;

revoke all on function public.proration_gap_sweep(boolean, date) from public, anon, authenticated;

do $$
declare v_jobid bigint;
begin
  if not exists (select 1 from cron.job where jobname = 'proration-gap-daily') then
    v_jobid := cron.schedule('proration-gap-daily', '48 15 * * *',
      'select public.proration_gap_sweep(false);');
  end if;
end $$;
