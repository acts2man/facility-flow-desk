-- The daily proration check told accounting to back-bill a start date that the next automatic bill already covers.
-- Payers billed at the end of the period (A Voice for Seniors, MasterCare Long-Term) have no invoice until then, so a new
-- move-in looked unbilled for weeks. Same function, one added condition; warn-only as before, it never touches an invoice.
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
       -- a payer billed at the END of the period is not late while the upcoming bill still covers the start date
       and not (pa.billing_period_direction = 'reverse' and coalesce(bp.recurring_enabled, false)
                and bp.next_invoice_date >= v_today
                and (public.compute_billing_period(bp.next_invoice_date, coalesce(bp.recurring_frequency, 'monthly'), true)->>'period_start')::date
                    <= least(coalesce(bp.authorization_start_date, bp.start_date), coalesce(bp.start_date, bp.authorization_start_date)))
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
