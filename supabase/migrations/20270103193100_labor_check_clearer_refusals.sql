-- Check Register payout check: plainer refusal messages.
--
-- record_labor_check (20261231183100) refused a check for a worker with no
-- payment method with "This worker is not paid by check ... Ask Leadership.",
-- and a check written on the wrong company's bank with "There is no check on
-- the checks-to-cut list for this worker from <company>". Neither said what to
-- do. This file changes ONLY those two messages:
--
--   * no payment method set   -> says so, and where it is set (staff profile,
--                                Payment Method: Live Check, done by payroll);
--   * another payment method  -> names that method;
--   * wrong company           -> names the company (or companies) whose list
--                                DOES have this worker's check for that period,
--                                and says to switch the bank account;
--   * already paid elsewhere  -> names the company it was recorded from.
--
-- No amount, rate, day count or gross is in any message. Every rule stays as
-- it was: the same refusals happen in the same order, the amount must still
-- equal the list's net, nothing is loosened, no bypass. Built by a guarded text
-- rewrite of the LIVE body: each replaced fragment must occur exactly once, and
-- the result must still contain every other refusal, or the migration fails.
-- A re-run finds the new text and changes nothing.

set local lock_timeout = '3s';

do $mig$
declare
  v_def  text;
  v_new  text;
  v_old1 constant text := $o1$  if coalesce(v_method, '') <> 'live_check' then
    return jsonb_build_object('ok', false, 'error',
      'This worker is not paid by check, so there is no check for them on the checks-to-cut list. Ask Leadership.');
  end if;$o1$;
  v_new1 constant text := $n1$  if nullif(btrim(coalesce(v_method, '')), '') is null then
    return jsonb_build_object('ok', false, 'error',
      'This worker has no payment method set, so they are not on the checks-to-cut list. Ask payroll (Leadership) to open the worker''s staff profile, set Payment Method to Live Check, then log the check again.');
  end if;
  if v_method <> 'live_check' then
    return jsonb_build_object('ok', false, 'error',
      format('This worker is set to be paid by %s, not by check, so there is no check for them on the checks-to-cut list. If this worker is really paid by check, ask payroll (Leadership) to set Payment Method to Live Check on their staff profile.',
             case v_method when 'direct_deposit' then 'direct deposit' when 'ach' then 'direct deposit' else replace(v_method, '_', ' ') end));
  end if;$n1$;
  v_old2 constant text := $o2$  if not found or coalesce(v_row.net_payout, 0) = 0 then
    return jsonb_build_object('ok', false, 'error',
      format('There is no check on the checks-to-cut list for this worker from %s for that pay period. Check the bank account, or ask Leadership.', v_llc_label));
  end if;$o2$;
  v_new2 constant text := $n2$  if not found or coalesce(v_row.net_payout, 0) = 0 then
    if found and (v_row.gross is null or coalesce(v_row.rate_missing, false) or coalesce(v_row.llc_unassigned, false)) then
      return jsonb_build_object('ok', false, 'error',
        'This worker''s payout is not ready to record (it needs Leadership to finish setting it up). Ask Leadership.');
    end if;
    select string_agg(distinct public.payout_llc_label(o.paying_llc), ' and ')
      into v_primary
      from public.get_period_payout_preview(p_period_start, p_period_end) o
     where o.out_staff_id = v_staff_id
       and o.paying_llc is not null
       and o.paying_llc <> v_llc
       and coalesce(o.supplemental, false) = false
       and coalesce(o.net_payout, 0) <> 0;
    if v_primary is not null then
      return jsonb_build_object('ok', false, 'error',
        format('This worker''s check for that pay period is owed by %s, not %s. Switch the bank account to %s''s account and log it again.',
               v_primary, v_llc_label, v_primary));
    end if;
    select string_agg(distinct public.payout_llc_label(cp.llc_id), ' and ')
      into v_primary
      from contractor_payment cp
     where cp.staff_id = v_staff_id
       and cp.status <> 'voided'
       and coalesce(cp.payment_type, 'contractor_payout') = 'contractor_payout'
       and cp.period_start is not null
       and cp.period_start <= p_period_end and cp.period_end >= p_period_start;
    if v_primary is not null then
      return jsonb_build_object('ok', false, 'error',
        format('This worker''s payout for that pay period is already recorded from %s. It cannot be recorded twice. Look for it in Check Register, or ask Leadership.', v_primary));
    end if;
    return jsonb_build_object('ok', false, 'error',
      'This worker has no check on the checks-to-cut list for that pay period (no approved time reports to pay). Check the pay period, or ask Leadership.');
  end if;$n2$;
begin
  select pg_get_functiondef('public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean)'::regprocedure)
    into v_def;

  -- already rewritten (a re-run): nothing to do
  if position('This worker has no payment method set' in v_def) > 0 then
    raise notice 'record_labor_check already has the clearer refusals; not changed';
    return;
  end if;

  if (length(v_def) - length(replace(v_def, v_old1, ''))) / length(v_old1) <> 1 then
    raise exception 'record_labor_check: method refusal found % times, expected 1; not changed',
      (length(v_def) - length(replace(v_def, v_old1, ''))) / length(v_old1);
  end if;
  if (length(v_def) - length(replace(v_def, v_old2, ''))) / length(v_old2) <> 1 then
    raise exception 'record_labor_check: list refusal found % times, expected 1; not changed',
      (length(v_def) - length(replace(v_def, v_old2, ''))) / length(v_old2);
  end if;
  -- v_primary is reused as scratch in the new block; it must exist and be text.
  if position('v_primary    text;' in v_def) = 0 then
    raise exception 'record_labor_check: v_primary text declaration missing; not changed';
  end if;

  v_new := replace(replace(v_def, v_old1, v_new1), v_old2, v_new2);

  -- every other refusal is still there
  if position('A payout is already recorded for this worker, company and pay period' in v_new) = 0
     or position('A payout run is already open for this worker' in v_new) = 0
     or position('already recorded on that bank account' in v_new) = 0
     or position('round(v_row.net_payout, 2) <> v_amount' in v_new) = 0
     or position('can_log_labor_check()' in v_new) = 0 then
    raise exception 'record_labor_check: a guard went missing in the rewrite; not changed';
  end if;

  execute v_new;
end
$mig$;

revoke all on function public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean) from public, anon;
grant execute on function public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
