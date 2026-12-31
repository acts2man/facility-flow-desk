-- Check Register payout check: any worker whose check was actually written.
--
-- record_labor_check refused a check for a worker whose staff profile says
-- direct deposit (or no method). Owner decision 2026-12-31: a check that was
-- really cut is recorded as that worker's payout for that period whatever
-- their usual method, without changing the staff profile and without
-- Leadership. Everything else stays: the amount must equal the checks-to-cut
-- (payout preview) net for that worker, company and period; it is coded 320
-- and counts on the 1099; and it is refused when that period is already in a
-- direct deposit / payout run batch or already recorded. Those two refusals
-- now say which applies (batch sent, sent and returned, batch not yet paid, or already recorded
-- with how and when). No amount, rate, day count or gross is in any message.
--
-- Once logged, the core marks the period's time reports paid, so the period
-- drops off the payout preview and out of any new direct deposit batch.
--
-- Guarded text rewrite of the LIVE body: each replaced fragment must occur
-- exactly once and every other guard must remain, or the migration fails.
-- A re-run finds the new text and changes nothing.

set local lock_timeout = '3s';

do $mig$
declare
  v_def  text;
  v_new  text;
  v_old1 constant text := $o1$  if nullif(btrim(coalesce(v_method, '')), '') is null then
    return jsonb_build_object('ok', false, 'error',
      'This worker has no payment method set, so they are not on the checks-to-cut list. Ask payroll (Leadership) to open the worker''s staff profile, set Payment Method to Live Check, then log the check again.');
  end if;
  if v_method <> 'live_check' then
    return jsonb_build_object('ok', false, 'error',
      format('This worker is set to be paid by %s, not by check, so there is no check for them on the checks-to-cut list. If this worker is really paid by check, ask payroll (Leadership) to set Payment Method to Live Check on their staff profile.',
             case v_method when 'direct_deposit' then 'direct deposit' when 'ach' then 'direct deposit' else replace(v_method, '_', ' ') end));
  end if;$o1$;
  v_new1 constant text := $n1$  -- Any payment method may be paid by a check that was actually written
  -- (owner decision 2026-12-31). The amount, period and double-pay checks
  -- below decide; the staff profile's usual method does not.$n1$;
  v_old2 constant text := $o2$  if exists (select 1 from disbursement_entry de
               join disbursement_batch db on db.id = de.batch_id
              where de.staff_id = v_staff_id
                and de.llc_id = v_llc
                and db.period_start = p_period_start and db.period_end = p_period_end
                and coalesce(de.payment_status, 'pending') <> 'voided'
                and db.status not in ('void', 'voided', 'discarded', 'cancelled')) then
    return jsonb_build_object('ok', false, 'error',
      'A payout run is already open for this worker, company and pay period. Ask Leadership to pay it from Payout Runs or discard the run first.');
  end if;$o2$;
  v_new2 constant text := $n2$  -- live payment_status values: NULL, pending, sent, cleared, returned, voided;
  -- batch status: draft ... paid, closed, exported. Anything past draft/pending
  -- counts as sent.
  select coalesce(bool_or(coalesce(de.payment_status, '') = 'returned'), false),
         coalesce(bool_or(coalesce(de.payment_status, '') in ('sent', 'cleared')
                          or de.paid_at is not null
                          or de.contractor_payment_id is not null
                          or db.status in ('paid', 'closed', 'exported')), false),
         count(*) > 0
    into v_batch_returned, v_batch_paid, v_batch_open
    from disbursement_entry de
    join disbursement_batch db on db.id = de.batch_id
   where de.staff_id = v_staff_id
     and de.llc_id = v_llc
     and db.period_start = p_period_start and db.period_end = p_period_end
     and coalesce(de.payment_status, 'pending') <> 'voided'
     and db.status not in ('void', 'voided', 'discarded', 'cancelled');
  if v_batch_returned then
    return jsonb_build_object('ok', false, 'error',
      format('This worker''s direct deposit from %s for that pay period was sent and came back (returned). Ask Leadership to settle the returned payment before logging a check.', v_llc_label));
  end if;
  if v_batch_paid then
    return jsonb_build_object('ok', false, 'error',
      format('This worker''s pay from %s for that pay period was already sent in a direct deposit / payout run batch. Do not log this check: it would pay them twice. Ask Leadership.', v_llc_label));
  end if;
  if v_batch_open then
    return jsonb_build_object('ok', false, 'error',
      format('This worker''s pay from %s for that pay period is already in a direct deposit / payout run batch that has not been paid yet. Ask Leadership to take them out of that batch (Payout Runs) first, then log the check.', v_llc_label));
  end if;$n2$;
  v_old3 constant text := $o3$  if exists (select 1 from contractor_payment cp
              where cp.staff_id = v_staff_id
                and cp.llc_id = v_llc
                and cp.status <> 'voided'
                and coalesce(cp.payment_type, 'contractor_payout') = 'contractor_payout'
                and cp.period_start is not null
                and cp.period_start <= p_period_end and cp.period_end >= p_period_start) then
    return jsonb_build_object('ok', false, 'error',
      'A payout is already recorded for this worker, company and pay period. It cannot be recorded twice. Ask Leadership.');
  end if;$o3$;
  v_new3 constant text := $n3$  select cp.method, cp.pay_date, cp.reference
    into v_paid_method, v_paid_date, v_paid_ref
    from contractor_payment cp
   where cp.staff_id = v_staff_id
     and cp.llc_id = v_llc
     and cp.status <> 'voided'
     and coalesce(cp.payment_type, 'contractor_payout') = 'contractor_payout'
     and cp.period_start is not null
     and cp.period_start <= p_period_end and cp.period_end >= p_period_start
   order by cp.pay_date desc nulls last
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error',
      format('A payout is already recorded for this worker, company and pay period (paid by %s on %s%s). It cannot be recorded twice. Look for it in Check Register, or ask Leadership.',
             case coalesce(v_paid_method, '') when 'ach' then 'direct deposit' when 'direct_deposit' then 'direct deposit'
                  when 'check' then 'check' when '' then 'an unknown method' else replace(v_paid_method, '_', ' ') end,
             coalesce(to_char(v_paid_date, 'MM/DD/YY'), 'an unknown date'),
             case when nullif(btrim(coalesce(v_paid_ref, '')), '') is null then '' else ', ref ' || btrim(v_paid_ref) end));
  end if;$n3$;
  v_decl_old constant text := 'v_primary    text;';
  v_decl_new constant text := 'v_primary    text;
  v_batch_returned boolean;
  v_batch_paid boolean;
  v_batch_open boolean;
  v_paid_method text;
  v_paid_date  date;
  v_paid_ref   text;';
  n int;
begin
  select pg_get_functiondef('public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean)'::regprocedure)
    into v_def;

  if position('Any payment method may be paid by a check' in v_def) > 0 then
    raise notice 'record_labor_check already allows any payment method; not changed';
    return;
  end if;

  foreach v_new in array array[v_old1, v_old2, v_old3, v_decl_old] loop
    n := (length(v_def) - length(replace(v_def, v_new, ''))) / length(v_new);
    if n <> 1 then
      raise exception 'record_labor_check: fragment found % times, expected 1; not changed: %', n, left(v_new, 60);
    end if;
  end loop;

  v_new := replace(replace(replace(replace(v_def, v_old1, v_new1), v_old2, v_new2), v_old3, v_new3), v_decl_old, v_decl_new);

  if position('round(v_row.net_payout, 2) <> v_amount' in v_new) = 0
     or position('can_log_labor_check()' in v_new) = 0
     or position('already recorded on that bank account' in v_new) = 0
     or position('already cleared that bank account' in v_new) = 0
     or position('direct deposit / payout run batch that has not been paid yet' in v_new) = 0
     or position('A payout is already recorded for this worker, company and pay period (paid by' in v_new) = 0
     or position('get_period_payout_preview' in v_new) = 0
     or position('_record_contractor_payment_core' in v_new) = 0
     or position('pg_advisory_xact_lock' in v_new) = 0 then
    raise exception 'record_labor_check: a guard went missing in the rewrite; not changed';
  end if;

  execute v_new;
end
$mig$;

revoke all on function public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean) from public, anon;
grant execute on function public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
