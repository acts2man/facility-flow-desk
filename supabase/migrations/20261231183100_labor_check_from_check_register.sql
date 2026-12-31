-- Labor checks logged from the Check Register (owner request 2026-12-30).
--
-- The accountant writes the caregiver payout checks from the checks-to-cut
-- list and now logs each one in Check Register. A check coded to 320 Contract
-- Labor must be paid to a worker, and saving it records the PAYOUT itself:
-- the same contractor_payment + check_register pair, the same approved time
-- reports marked paid, the same adjustments applied and the same advance
-- installment taken as the Payments screen records. So the worker's 1099
-- counts it once, and the time reports cannot be paid a second time.
--
-- The accountant never sees a pay rate (owner rule 2026-12-30). She types the
-- amount on the check; the CRM accepts it only when it equals the net on the
-- checks-to-cut list for that worker, that paying company and that pay
-- period. No answer from these functions carries a rate, a day count or a
-- gross; a mismatch says only that the amount does not match the list.
--
-- How it is built (no switch, no bypass flag):
--
-- 1. record_contractor_payment is split. Its live body, minus its first
--    statement (the can_run_payout() gate), becomes the internal function
--    _record_contractor_payment_core, which NO client role can execute
--    (PUBLIC, anon, authenticated and service_role are all revoked). The
--    public record_contractor_payment keeps its signature, defaults, grants
--    and its gate, and calls the core. Same split for void_contractor_payment.
--    Each block reads the live definition, refuses unless the gate text and
--    the function name appear exactly once, and changes only those.
--
-- 2. get_period_payout_preview also answers current_user = 'postgres', the
--    same exception payout_rate_at_home already makes (2026-11-04): a SECURITY
--    DEFINER function runs as its owner and does its own access check first.
--    A signed-in browser call is never postgres, so nobody new sees a rate.
--    Today no SECURITY DEFINER function calls the preview (checked 2026-12-30);
--    record_labor_check is the first, and it returns no rate, days or gross.
--
-- 3. record_labor_check(...) has its own gate, can_log_labor_check(): an
--    active login that is the payroll tier (can_run_payout()) or holds
--    accounting_manager (primary or backup) with finance access. Dry run by
--    default. It refuses unless ALL hold:
--      - the payee is a vendor linked to a staff record (a worker);
--      - the worker is paid by live check;
--      - the period is a real pay period;
--      - the checks-to-cut list has a row for that worker at the company that
--        owns the bank account, with a rate on every day, and its net equals
--        the typed amount to the cent;
--      - no payout run entry is waiting for that worker, company and period;
--      - no other payment is recorded for that worker, company and an
--        overlapping period (the Payments screen, a backfill, a payout run);
--      - the check number is not already on that bank account (register or
--        an already-coded bank feed line);
--      - the recorded net (from the core's own dry run) equals the amount.
--    Then the core records it with the list's own gross, adjustments and
--    advance, and labor_check_log links the check to the payment.
--
-- 4. Protection on a logged labor check (check_register rows in
--    labor_check_log): amount, payee, company, bank, check number and type
--    cannot change; it cannot be deleted; a cleared or bank-matched check
--    cannot be voided; a voided one cannot be restored. Voiding it in Check
--    Register voids the payment and puts the time reports, adjustments and
--    advance back exactly as the Payments screen void does (before this the
--    register void left a Payments-screen payment recorded and its time
--    reports paid). Recording a second labor check from Check Register for the
--    same worker after a void is the way to re-pay.
--
-- Tables: labor_check_log is RLS on, no policy, no client grant; written only
-- by record_labor_check. Who reads it: nobody from the browser.

set local lock_timeout = '3s';

-- ── 1a. record_contractor_payment -> core + gated wrapper ────────────────────
do $$
declare
  v_sig  constant text := 'public.record_contractor_payment(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean)';
  v_gate constant text := E'  IF NOT public.can_run_payout() THEN\n    RAISE EXCEPTION ''Not authorized to record contractor payments'';\n  END IF;\n';
  v_name constant text := 'FUNCTION public.record_contractor_payment(';
  v_def  text;
  v_hits int;
begin
  if to_regprocedure('public._record_contractor_payment_core(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean)') is not null then
    raise notice '_record_contractor_payment_core already exists; not rebuilt';
    return;
  end if;
  v_def := pg_get_functiondef(v_sig::regprocedure);
  v_hits := (length(v_def) - length(replace(v_def, v_gate, ''))) / length(v_gate);
  if v_hits <> 1 then
    raise exception 'record_contractor_payment gate found % times, expected exactly 1; not changed', v_hits;
  end if;
  v_hits := (length(v_def) - length(replace(v_def, v_name, ''))) / length(v_name);
  if v_hits <> 1 then
    raise exception 'record_contractor_payment name found % times, expected exactly 1; not changed', v_hits;
  end if;
  v_def := replace(v_def, v_gate, '');
  v_def := replace(v_def, v_name, 'FUNCTION public._record_contractor_payment_core(');
  execute v_def;
end $$;

revoke all on function public._record_contractor_payment_core(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean)
  from public, anon, authenticated, service_role;

create or replace function public.record_contractor_payment(
  p_staff_id uuid, p_llc_id text, p_period_start date, p_period_end date, p_pay_date date,
  p_method text, p_reference text, p_bank_account_id uuid, p_gross numeric,
  p_adjustment_ids uuid[] default '{}'::uuid[], p_loan_id uuid default null::uuid,
  p_loan_amount numeric default 0, p_payment_type text default 'contractor_payout'::text,
  p_notes text default null::text, p_entered_by text default null::text,
  p_mark_timecards_paid boolean default true, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  -- The gate the function always had. Everything after it is
  -- _record_contractor_payment_core, which record_labor_check shares.
  if not public.can_run_payout() then
    raise exception 'Not authorized to record contractor payments';
  end if;
  -- A payout already logged as a check in Check Register is never paid again
  -- from this screen (it would settle no days and still count on the 1099).
  -- The same lock record_labor_check takes, so the two cannot race.
  if coalesce(p_payment_type, 'contractor_payout') = 'contractor_payout'
     and p_period_start is not null and p_period_end is not null then
    perform pg_advisory_xact_lock(hashtextextended('labor_check:' || p_staff_id || ':' || p_llc_id || ':' || p_period_start, 0));
    if exists (select 1 from contractor_payment cp
                 join labor_check_log l on l.contractor_payment_id = cp.id
                where cp.staff_id = p_staff_id and cp.llc_id = p_llc_id
                  and cp.status <> 'voided'
                  and cp.payment_type = 'contractor_payout'
                  and cp.period_start <= p_period_end and cp.period_end >= p_period_start) then
      return jsonb_build_object('ok', false, 'error',
        'This worker''s payout for that company and pay period was already logged as a check in Check Register. Void that check first if it is wrong.');
    end if;
  end if;
  return public._record_contractor_payment_core(
    p_staff_id, p_llc_id, p_period_start, p_period_end, p_pay_date, p_method, p_reference,
    p_bank_account_id, p_gross, p_adjustment_ids, p_loan_id, p_loan_amount, p_payment_type,
    p_notes, p_entered_by, p_mark_timecards_paid, p_dry_run);
end;
$function$;

revoke all on function public.record_contractor_payment(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean) from public, anon;
grant execute on function public.record_contractor_payment(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean) to authenticated, service_role;

-- ── 1b. void_contractor_payment -> core + gated wrapper ──────────────────────
do $$
declare
  v_sig  constant text := 'public.void_contractor_payment(uuid,text,boolean)';
  v_gate constant text := E'  IF NOT public.can_run_payout() THEN\n    RAISE EXCEPTION ''Not authorized to void contractor payments'';\n  END IF;\n';
  v_name constant text := 'FUNCTION public.void_contractor_payment(';
  v_def  text;
  v_hits int;
begin
  if to_regprocedure('public._void_contractor_payment_core(uuid,text,boolean)') is not null then
    raise notice '_void_contractor_payment_core already exists; not rebuilt';
    return;
  end if;
  v_def := pg_get_functiondef(v_sig::regprocedure);
  v_hits := (length(v_def) - length(replace(v_def, v_gate, ''))) / length(v_gate);
  if v_hits <> 1 then
    raise exception 'void_contractor_payment gate found % times, expected exactly 1; not changed', v_hits;
  end if;
  v_hits := (length(v_def) - length(replace(v_def, v_name, ''))) / length(v_name);
  if v_hits <> 1 then
    raise exception 'void_contractor_payment name found % times, expected exactly 1; not changed', v_hits;
  end if;
  v_def := replace(v_def, v_gate, '');
  v_def := replace(v_def, v_name, 'FUNCTION public._void_contractor_payment_core(');
  execute v_def;
end $$;

revoke all on function public._void_contractor_payment_core(uuid,text,boolean)
  from public, anon, authenticated, service_role;

create or replace function public.void_contractor_payment(p_payment_id uuid, p_reason text, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to void contractor payments';
  end if;
  return public._void_contractor_payment_core(p_payment_id, p_reason, p_dry_run);
end;
$function$;

revoke all on function public.void_contractor_payment(uuid,text,boolean) from public, anon;
grant execute on function public.void_contractor_payment(uuid,text,boolean) to authenticated, service_role;

-- ── 2. the preview answers its owner (definer callers) ───────────────────────
do $$
declare
  v_old  constant text := 'if not ((select public.can_run_payout()) or current_user = ''service_role'') then';
  v_new  constant text := 'if not ((select public.can_run_payout()) or current_user in (''service_role'', ''postgres'')) then';
  v_def  text;
  v_hits int;
begin
  v_def := pg_get_functiondef('public.get_period_payout_preview(date,date)'::regprocedure);
  if position(v_new in v_def) > 0 then
    raise notice 'get_period_payout_preview already answers postgres';
    return;
  end if;
  v_hits := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  if v_hits <> 1 then
    raise exception 'get_period_payout_preview gate found % times, expected exactly 1; not changed', v_hits;
  end if;
  execute replace(v_def, v_old, v_new);
end $$;

-- ── 3. the log ────────────────────────────────────────────────────────────────
create table if not exists public.labor_check_log (
  id                    uuid primary key default gen_random_uuid(),
  check_register_id     uuid not null unique references public.check_register(id) on delete restrict,
  contractor_payment_id uuid not null unique references public.contractor_payment(id) on delete restrict,
  staff_id              uuid not null,
  llc_id                text not null,
  period_start          date not null,
  period_end            date not null,
  amount                numeric(12,2) not null,
  created_by            uuid,
  created_at            timestamptz not null default now()
);
alter table public.labor_check_log enable row level security;
revoke all on table public.labor_check_log from public, anon, authenticated, service_role;
comment on table public.labor_check_log is
  'One row per payout check logged from Check Register (record_labor_check). '
  'RLS on, no policy, no client grant. Written only by record_labor_check.';

-- ── 4. the gate ───────────────────────────────────────────────────────────────
create or replace function public.can_log_labor_check()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active)
     and (   public.can_run_payout()
          or (public.has_finance_access()
              and public._has_functional_role(array['accounting_manager'])));
$function$;
revoke all on function public.can_log_labor_check() from public, anon;
grant execute on function public.can_log_labor_check() to authenticated, service_role;

-- ── 5. pay periods the screen offers (dates only) ─────────────────────────────
create or replace function public.labor_check_periods()
returns table(period_start date, period_end date, pay_date date)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select pp.period_start, pp.period_end, pp.pay_date
    from public.pay_period pp
   where public.can_log_labor_check()
     and pp.period_start <= (now() at time zone 'America/Los_Angeles')::date
     and pp.period_end   >= (now() at time zone 'America/Los_Angeles')::date - 120
   order by pp.period_start desc;
$function$;
revoke all on function public.labor_check_periods() from public, anon;
grant execute on function public.labor_check_periods() to authenticated, service_role;

-- ── 6. record one labor check ─────────────────────────────────────────────────
create or replace function public.record_labor_check(
  p_vendor_id       uuid,
  p_bank_account_id uuid,
  p_check_number    text,
  p_check_date      date,
  p_amount          numeric,
  p_period_start    date,
  p_period_end      date,
  p_dry_run         boolean default true)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_staff_id   uuid;
  v_worker     text;
  v_method     text;
  v_llc        text;
  v_llc_label  text;
  v_number     text := nullif(btrim(coalesce(p_check_number, '')), '');
  v_amount     numeric := round(coalesce(p_amount, 0), 2);
  v_row        record;
  v_primary    text;
  v_adj_ids    uuid[];
  v_loan_id    uuid;
  v_loan_n     int;
  v_loan_sum   numeric;
  v_res        jsonb;
  v_mismatch   constant text := 'This amount does not match the checks-to-cut list for this worker, company and pay period. Check the list, or ask Leadership.';
begin
  if not public.can_log_labor_check() then
    raise exception 'Not authorized to log labor checks' using errcode = '42501';
  end if;

  select v.staff_id into v_staff_id from vendor v where v.id = p_vendor_id;
  if v_staff_id is null then
    return jsonb_build_object('ok', false, 'error',
      'Contract Labor checks must be paid to a worker. Pick the worker as the payee (their payee record must be linked to their staff profile).');
  end if;
  select nullif(btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')), ''), s.payment_method
    into v_worker, v_method from staff s where s.id = v_staff_id;
  if v_worker is null then
    return jsonb_build_object('ok', false, 'error', 'That worker no longer exists.');
  end if;
  if coalesce(v_method, '') <> 'live_check' then
    return jsonb_build_object('ok', false, 'error',
      'This worker is not paid by check, so there is no check for them on the checks-to-cut list. Ask Leadership.');
  end if;

  select ba.llc_id into v_llc from bank_account ba where ba.id = p_bank_account_id;
  if v_llc is null then
    return jsonb_build_object('ok', false, 'error', 'Pick the bank account the check was written on.');
  end if;
  v_llc_label := public.payout_llc_label(v_llc);
  if v_number is null then
    return jsonb_build_object('ok', false, 'error', 'A check needs its check number.');
  end if;
  if p_check_date is null then
    return jsonb_build_object('ok', false, 'error', 'A check needs its date.');
  end if;
  if v_amount <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The amount must be more than $0.');
  end if;
  if p_period_start is null or p_period_end is null
     or not exists (select 1 from pay_period pp
                     where pp.period_start = p_period_start and pp.period_end = p_period_end) then
    return jsonb_build_object('ok', false, 'error', 'Pick the pay period this check pays.');
  end if;

  -- one save at a time per worker + company + period, and per bank + check number
  perform pg_advisory_xact_lock(hashtextextended('labor_check:' || v_staff_id || ':' || v_llc || ':' || p_period_start, 0));
  perform pg_advisory_xact_lock(hashtextextended('check_number:' || p_bank_account_id || ':' || v_number, 0));

  if exists (select 1 from check_register cr
              where cr.bank_account_id = p_bank_account_id
                and btrim(cr.check_number) = v_number
                and cr.status <> 'void') then
    return jsonb_build_object('ok', false, 'error',
      format('Check number %s is already recorded on that bank account.', v_number));
  end if;
  if exists (select 1 from bank_transaction bt
              where bt.bank_account_id = p_bank_account_id
                and btrim(bt.check_number) = v_number
                and bt.status <> 'pending_coding') then
    return jsonb_build_object('ok', false, 'error',
      format('Check number %s already cleared that bank account and was coded in Expense Coding. Ask Leadership before logging it again.', v_number));
  end if;

  if exists (select 1 from disbursement_entry de
               join disbursement_batch db on db.id = de.batch_id
              where de.staff_id = v_staff_id
                and de.llc_id = v_llc
                and db.period_start = p_period_start and db.period_end = p_period_end
                and coalesce(de.payment_status, 'pending') <> 'voided'
                and db.status not in ('void', 'voided', 'discarded', 'cancelled')) then
    return jsonb_build_object('ok', false, 'error',
      'A payout run is already open for this worker, company and pay period. Ask Leadership to pay it from Payout Runs or discard the run first.');
  end if;

  if exists (select 1 from contractor_payment cp
              where cp.staff_id = v_staff_id
                and cp.llc_id = v_llc
                and cp.status <> 'voided'
                and coalesce(cp.payment_type, 'contractor_payout') = 'contractor_payout'
                and cp.period_start is not null
                and cp.period_start <= p_period_end and cp.period_end >= p_period_start) then
    return jsonb_build_object('ok', false, 'error',
      'A payout is already recorded for this worker, company and pay period. It cannot be recorded twice. Ask Leadership.');
  end if;

  -- The checks-to-cut list's row (the list is this preview, live_check, net <> 0).
  select v.* into v_row
    from public.get_period_payout_preview(p_period_start, p_period_end) v
   where v.out_staff_id = v_staff_id
     and v.paying_llc = v_llc
     and coalesce(v.supplemental, false) = false
   limit 1;
  if not found or coalesce(v_row.net_payout, 0) = 0 then
    return jsonb_build_object('ok', false, 'error',
      format('There is no check on the checks-to-cut list for this worker from %s for that pay period. Check the bank account, or ask Leadership.', v_llc_label));
  end if;
  if v_row.gross is null or coalesce(v_row.rate_missing, false) or coalesce(v_row.llc_unassigned, false) then
    return jsonb_build_object('ok', false, 'error',
      'This worker''s payout is not ready to record (it needs Leadership to finish setting it up). Ask Leadership.');
  end if;
  if round(v_row.net_payout, 2) <> v_amount then
    return jsonb_build_object('ok', false, 'error', v_mismatch);
  end if;

  -- adjustments: exactly the list's lines for this row
  select coalesce(array_agg((l->>'id')::uuid), '{}')
    into v_adj_ids
    from jsonb_array_elements(coalesce(v_row.adjustment_lines, '[]'::jsonb)) l;

  -- advance: the same loans and the same attachment the preview uses
  if coalesce(v_row.loan_deduction, 0) <> 0 then
    select p.paying_llc into v_primary
      from public.get_period_payout_preview(p_period_start, p_period_end) p
     where p.out_staff_id = v_staff_id and coalesce(p.supplemental, false) = false
       and p.day_source is not null
     order by p.days desc, p.paying_llc
     limit 1;
    select count(*), sum(least(l.installment_amount, l.balance_remaining)), min(l.id::text)::uuid
      into v_loan_n, v_loan_sum, v_loan_id
      from staff_loan l
     where l.staff_id = v_staff_id
       and l.status = 'active'
       and l.balance_remaining > 0
       and (l.first_period_start is null or l.first_period_start <= p_period_start)
       and not exists (select 1 from staff_loan_installment i
                        where i.loan_id = l.id and i.period_start = p_period_start and i.period_end = p_period_end)
       and (case when l.llc_id is not null and exists (
                   select 1 from public.get_period_payout_preview(p_period_start, p_period_end) q
                    where q.out_staff_id = v_staff_id and q.paying_llc = l.llc_id
                      and coalesce(q.supplemental, false) = false and q.day_source is not null)
                 then l.llc_id else v_primary end) = v_llc;
    if v_loan_n <> 1 or round(v_loan_sum, 2) <> round(v_row.loan_deduction, 2) then
      return jsonb_build_object('ok', false, 'error',
        'This payout takes more than one advance repayment. Ask Leadership to record it from Payout Runs.');
    end if;
  end if;

  -- The core's own dry run must come to the same net.
  v_res := public._record_contractor_payment_core(
    v_staff_id, v_llc, p_period_start, p_period_end, p_check_date, 'check', v_number,
    p_bank_account_id, v_row.gross, v_adj_ids, v_loan_id, coalesce(v_row.loan_deduction, 0),
    'contractor_payout', null, null, true, true);
  if not coalesce((v_res->>'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'error', coalesce(v_res->>'error', 'The payout could not be recorded.'));
  end if;
  if round((v_res->>'net')::numeric, 2) <> v_amount then
    return jsonb_build_object('ok', false, 'error', v_mismatch);
  end if;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'action', 'would record',
      'worker', v_worker, 'llc_id', v_llc, 'llc_name', v_llc_label,
      'check_number', v_number, 'amount', v_amount,
      'memo', 'Pay period ' || to_char(p_period_start, 'MM/DD/YY') || '-' || to_char(p_period_end, 'MM/DD/YY'));
  end if;

  v_res := public._record_contractor_payment_core(
    v_staff_id, v_llc, p_period_start, p_period_end, p_check_date, 'check', v_number,
    p_bank_account_id, v_row.gross, v_adj_ids, v_loan_id, coalesce(v_row.loan_deduction, 0),
    'contractor_payout', null, null, true, false);
  if not coalesce((v_res->>'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'error', coalesce(v_res->>'error', 'The payout could not be recorded.'));
  end if;
  if round((v_res->>'net')::numeric, 2) <> v_amount then
    raise exception 'labor check: recorded net differs from the typed amount; nothing kept';
  end if;

  insert into labor_check_log
    (check_register_id, contractor_payment_id, staff_id, llc_id, period_start, period_end, amount, created_by)
  values
    ((v_res->>'check_register_id')::uuid, (v_res->>'payment_id')::uuid, v_staff_id, v_llc,
     p_period_start, p_period_end, v_amount, auth.uid());

  -- No days, rate or gross in the answer (owner rule 2026-12-30).
  return jsonb_build_object('ok', true, 'dry_run', false, 'action', 'recorded',
    'check_register_id', (v_res->>'check_register_id')::uuid,
    'payment_id', (v_res->>'payment_id')::uuid,
    'worker', v_worker, 'llc_id', v_llc, 'llc_name', v_llc_label,
    'check_number', v_number, 'amount', v_amount,
    'memo', 'Pay period ' || to_char(p_period_start, 'MM/DD/YY') || '-' || to_char(p_period_end, 'MM/DD/YY'));
end;
$function$;
revoke all on function public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean) from public, anon;
grant execute on function public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean) to authenticated, service_role;

-- ── 7. protection on a logged labor check ─────────────────────────────────────
-- Yes/no helpers for the guards below (the guards run as the caller, who
-- cannot read labor_check_log). They return a boolean about one id only.
create or replace function public.labor_check_is_logged(p_check_register_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$ select exists (select 1 from public.labor_check_log l where l.check_register_id = p_check_register_id) $$;
revoke all on function public.labor_check_is_logged(uuid) from public, anon;
grant execute on function public.labor_check_is_logged(uuid) to authenticated, service_role;

create or replace function public.labor_payment_is_logged(p_payment_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$ select exists (select 1 from public.labor_check_log l where l.contractor_payment_id = p_payment_id) $$;
revoke all on function public.labor_payment_is_logged(uuid) from public, anon;
grant execute on function public.labor_payment_is_logged(uuid) to authenticated, service_role;

-- 320 Contract Labor on a check needs a worker as the payee.
create or replace function public.check_codes_contract_labor(p_category_id uuid, p_allocations jsonb)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$
  select exists (
    select 1 from public.expense_category ec
     where btrim(coalesce(ec.code, '')) = '320'
       and (ec.id = p_category_id
            or ec.id::text in (select a->>'expense_category_id'
                                 from jsonb_array_elements(case when jsonb_typeof(p_allocations) = 'array'
                                                                then p_allocations else '[]'::jsonb end) a)))
$$;
revoke all on function public.check_codes_contract_labor(uuid, jsonb) from public, anon;
grant execute on function public.check_codes_contract_labor(uuid, jsonb) to authenticated, service_role;

create or replace function public.vendor_is_worker(p_vendor_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$ select exists (select 1 from public.vendor v where v.id = p_vendor_id and v.staff_id is not null) $$;
revoke all on function public.vendor_is_worker(uuid) from public, anon;
grant execute on function public.vendor_is_worker(uuid) to authenticated, service_role;

-- Runs as the CALLER. A signed-in login writing check_register directly is
-- current_user 'authenticated'; the payout functions run as their owner and
-- are not affected by the direct-write rules.
create or replace function public.tg_check_register_labor_guard()
returns trigger
language plpgsql
security invoker
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_direct boolean := current_user = 'authenticated';
begin
  -- New checks and recoding, direct writes only.
  if v_direct and TG_OP in ('INSERT', 'UPDATE') then
    if NEW.check_type = 'contractor'
       and (TG_OP = 'INSERT' or OLD.check_type is distinct from 'contractor') then
      raise exception 'A payout check is logged through Check Register''s worker payout path, never written directly.' using errcode = '42501';
    end if;
    -- Only a check that BECOMES 320 Contract Labor, or changes payee while
    -- coded 320, is judged. Editing the memo or date of an older check that
    -- was already coded this way is left alone.
    if coalesce(NEW.check_type, '') not in ('refund', 'contractor')
       and public.check_codes_contract_labor(NEW.category_id, NEW.allocations)
       and (TG_OP = 'INSERT'
            or not public.check_codes_contract_labor(OLD.category_id, OLD.allocations)
            or NEW.vendor_id is distinct from OLD.vendor_id) then
      if not public.vendor_is_worker(NEW.vendor_id) then
        raise exception 'Contract Labor checks must be paid to a worker. Pick the worker as the payee (their payee record must be linked to their staff profile).' using errcode = '42501';
      end if;
      -- A worker check coded 320 that skips the payout path settles no days
      -- and never reaches the 1099, so only payroll may write one that way.
      if not public.can_run_payout() then
        raise exception 'A check to a worker coded Contract Labor is logged as a payout check, so it matches the checks-to-cut list and counts on their 1099.' using errcode = '42501';
      end if;
    end if;
  end if;
  if TG_OP = 'INSERT' then
    return NEW;
  end if;

  if not public.labor_check_is_logged(OLD.id) then
    return case when TG_OP = 'DELETE' then OLD else NEW end;
  end if;
  if TG_OP = 'DELETE' then
    raise exception 'This payout check cannot be deleted. Void it instead.' using errcode = '42501';
  end if;
  if NEW.amount is distinct from OLD.amount
     or NEW.vendor_id is distinct from OLD.vendor_id
     or NEW.llc_id is distinct from OLD.llc_id
     or NEW.bank_account_id is distinct from OLD.bank_account_id
     or btrim(NEW.check_number) is distinct from btrim(OLD.check_number)
     or NEW.check_type is distinct from OLD.check_type
     or NEW.check_date is distinct from OLD.check_date then
    raise exception 'The amount, payee, company, bank, check number and date of a payout check cannot be changed. Void it and log it again.' using errcode = '42501';
  end if;
  if v_direct and not public.check_codes_contract_labor(NEW.category_id, NEW.allocations) then
    raise exception 'A payout check stays coded to 320 Contract Labor.' using errcode = '42501';
  end if;
  if OLD.status = 'void' and NEW.status is distinct from 'void' then
    raise exception 'A voided payout check cannot be restored. Log the check again.' using errcode = '42501';
  end if;
  if NEW.status = 'void' and OLD.status is distinct from 'void' then
    if OLD.status = 'cleared' or OLD.matched_bank_transaction_id is not null then
      raise exception 'This payout check already cleared the bank, so it cannot be voided.' using errcode = '42501';
    end if;
    -- Voiding it reverses the payout, so only the people who may log one.
    if v_direct and not public.can_log_labor_check() then
      raise exception 'Only the accountant or payroll can void a payout check.' using errcode = '42501';
    end if;
  end if;
  return NEW;
end;
$function$;
revoke all on function public.tg_check_register_labor_guard() from public, anon;

drop trigger if exists trg_check_register_labor_guard on public.check_register;
create trigger trg_check_register_labor_guard
  before insert or update or delete on public.check_register
  for each row execute function public.tg_check_register_labor_guard();

create or replace function public.tg_check_register_labor_void()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_pay uuid;
begin
  if NEW.status = 'void' and coalesce(OLD.status, '') <> 'void' then
    select l.contractor_payment_id into v_pay
      from labor_check_log l
      join contractor_payment cp on cp.id = l.contractor_payment_id and cp.status <> 'voided'
      join check_register cr on cr.id = l.check_register_id and cr.status = 'void'
     where l.check_register_id = NEW.id;
    if v_pay is not null then
      perform public._void_contractor_payment_core(
        v_pay, coalesce(nullif(btrim(coalesce(NEW.voided_reason, '')), ''), 'Voided in Check Register'), false);
    end if;
  end if;
  return NEW;
end;
$function$;
revoke all on function public.tg_check_register_labor_void() from public, anon;

drop trigger if exists trg_check_register_labor_void on public.check_register;
-- Deferred to the end of the transaction: a void started from the Payments
-- page (void_contractor_payment) has finished by then and voided the payment
-- itself, so this finds nothing to do and its counts stay correct. A void made
-- in Check Register finds the payment still recorded and reverts it.
create constraint trigger trg_check_register_labor_void
  after update of status on public.check_register
  deferrable initially deferred
  for each row execute function public.tg_check_register_labor_void();

-- ── 8. the payment row behind a logged check: no direct edits ────────────────
-- Runs as the caller. Payout functions (owner rights) are not affected, so
-- the Check Register void and the Payments-page void still settle it.
create or replace function public.tg_contractor_payment_labor_guard()
returns trigger
language plpgsql
security invoker
set search_path to 'public', 'pg_temp'
as $function$
begin
  -- No screen writes payment rows directly; every payout goes through a
  -- payout function. A direct signed-in insert would reach the 1099 unchecked.
  if TG_OP = 'INSERT' then
    if current_user = 'authenticated' then
      raise exception 'Payouts are recorded through the payout screens, never written directly.' using errcode = '42501';
    end if;
    return NEW;
  end if;
  if current_user <> 'authenticated' or not public.labor_payment_is_logged(OLD.id) then
    return case when TG_OP = 'DELETE' then OLD else NEW end;
  end if;
  if TG_OP = 'DELETE' then
    raise exception 'This payout was logged as a check. Void the check in Check Register instead.' using errcode = '42501';
  end if;
  if (NEW.net_amount, NEW.gross, NEW.days, NEW.rate, NEW.adjustments_total, NEW.loan_deduction,
      NEW.taxable_1099, NEW.status, NEW.staff_id, NEW.vendor_id, NEW.llc_id, NEW.period_start,
      NEW.period_end, NEW.pay_date, NEW.payment_type, NEW.check_register_id, NEW.covered_timecard_ids,
      NEW.applied_adjustment_ids, NEW.loan_id, NEW.loan_installment_id)
     is distinct from
     (OLD.net_amount, OLD.gross, OLD.days, OLD.rate, OLD.adjustments_total, OLD.loan_deduction,
      OLD.taxable_1099, OLD.status, OLD.staff_id, OLD.vendor_id, OLD.llc_id, OLD.period_start,
      OLD.period_end, OLD.pay_date, OLD.payment_type, OLD.check_register_id, OLD.covered_timecard_ids,
      OLD.applied_adjustment_ids, OLD.loan_id, OLD.loan_installment_id) then
    raise exception 'This payout was logged as a check. Void the check in Check Register and log it again.' using errcode = '42501';
  end if;
  return NEW;
end;
$function$;
revoke all on function public.tg_contractor_payment_labor_guard() from public, anon;

drop trigger if exists trg_contractor_payment_labor_guard on public.contractor_payment;
create trigger trg_contractor_payment_labor_guard
  before insert or update or delete on public.contractor_payment
  for each row execute function public.tg_contractor_payment_labor_guard();
