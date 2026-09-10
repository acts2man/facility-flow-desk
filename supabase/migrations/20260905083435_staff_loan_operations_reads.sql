-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.get_staff_loans_detail(p_staff_id uuid)
RETURNS TABLE (
  id uuid, staff_id uuid, worker text, description text,
  llc_id text, llc_name text,
  original_principal numeric, installment_amount numeric,
  total_installments int, installments_paid int, balance_remaining numeric,
  status text, notes text,
  advanced_on date, advance_method text, advance_reference text,
  first_period_start date, first_period_end date,
  paused_at timestamptz, pause_reason text,
  written_off_at timestamptz, write_off_reason text, written_off_amount numeric,
  created_at timestamptz,
  installment_rows int, installments_sum numeric, cash_payments_sum numeric,
  legacy_payments_sum numeric,
  expected_balance numeric, balance_matches boolean, counter_matches boolean,
  next_period_start date, next_period_end date, next_pay_date date,
  next_deduction numeric
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $gsld$
  select l.id, l.staff_id,
         btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')),
         l.description, l.llc_id, coalesce(c.name, l.llc_id),
         l.original_principal, l.installment_amount, l.total_installments,
         l.installments_paid, l.balance_remaining, l.status, l.notes,
         l.advanced_on, l.advance_method, l.advance_reference,
         l.first_period_start, l.first_period_end,
         l.paused_at, l.pause_reason,
         l.written_off_at, l.write_off_reason, l.written_off_amount,
         l.created_at,
         agg.n, agg.taken, agg.cash, agg.legacy,
         l.original_principal - agg.taken - agg.cash - coalesce(l.written_off_amount, 0),
         (l.original_principal - agg.taken - agg.cash - coalesce(l.written_off_amount, 0))
           = l.balance_remaining,
         l.installments_paid = agg.n,
         nxt.period_start, nxt.period_end, nxt.pay_date,
         case when nxt.period_start is null then null
              else least(l.installment_amount, l.balance_remaining) end
  from staff_loan l
  join staff s on s.id = l.staff_id
  left join llc c on c.llc_id = l.llc_id
  cross join lateral (
    select
      (select count(*)::int from staff_loan_installment i where i.loan_id = l.id) as n,
      (select coalesce(sum(i.amount), 0) from staff_loan_installment i where i.loan_id = l.id) as taken,
      (select coalesce(sum(p.amount), 0) from staff_loan_payment p
        where p.loan_id = l.id and p.counts_toward_balance) as cash,
      (select coalesce(sum(p.amount), 0) from staff_loan_payment p
        where p.loan_id = l.id and not p.counts_toward_balance) as legacy
  ) agg
  left join lateral (
    select pp.period_start, pp.period_end, pp.pay_date
    from pay_period pp
    where l.status = 'active' and l.balance_remaining > 0
      and pp.period_end >= (now() at time zone 'America/Los_Angeles')::date
      and pp.period_start >= coalesce(l.first_period_start, pp.period_start)
      and not exists (select 1 from staff_loan_installment i
                       where i.loan_id = l.id
                         and i.period_start = pp.period_start
                         and i.period_end = pp.period_end)
    order by pp.period_start
    limit 1
  ) nxt on true
  where l.staff_id = p_staff_id
  order by (l.status = 'active') desc, l.created_at desc;
$gsld$;

COMMENT ON FUNCTION public.get_staff_loans_detail(uuid) IS
  'One worker loans with the lending company by name, the lifecycle fields and the reconciliation between the stored balance/counter and the installment ledger.';

CREATE OR REPLACE FUNCTION public.get_loans_overview(
  p_llc_id text DEFAULT NULL, p_status text DEFAULT NULL)
RETURNS TABLE (
  id uuid, staff_id uuid, worker text, staff_status text,
  llc_id text, llc_name text, description text,
  original_principal numeric, installment_amount numeric,
  total_installments int, installments_paid int, balance_remaining numeric,
  status text, advanced_on date, created_at timestamptz,
  installment_rows int, installments_sum numeric, cash_payments_sum numeric,
  expected_balance numeric, balance_matches boolean, counter_matches boolean,
  next_period_start date, next_period_end date, next_pay_date date,
  next_deduction numeric
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $glo$
  select l.id, l.staff_id,
         btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')),
         s.status,
         l.llc_id, coalesce(c.name, l.llc_id), l.description,
         l.original_principal, l.installment_amount, l.total_installments,
         l.installments_paid, l.balance_remaining, l.status, l.advanced_on, l.created_at,
         agg.n, agg.taken, agg.cash,
         l.original_principal - agg.taken - agg.cash - coalesce(l.written_off_amount, 0),
         (l.original_principal - agg.taken - agg.cash - coalesce(l.written_off_amount, 0))
           = l.balance_remaining,
         l.installments_paid = agg.n,
         nxt.period_start, nxt.period_end, nxt.pay_date,
         case when nxt.period_start is null then null
              else least(l.installment_amount, l.balance_remaining) end
  from staff_loan l
  join staff s on s.id = l.staff_id
  left join llc c on c.llc_id = l.llc_id
  cross join lateral (
    select
      (select count(*)::int from staff_loan_installment i where i.loan_id = l.id) as n,
      (select coalesce(sum(i.amount), 0) from staff_loan_installment i where i.loan_id = l.id) as taken,
      (select coalesce(sum(p.amount), 0) from staff_loan_payment p
        where p.loan_id = l.id and p.counts_toward_balance) as cash
  ) agg
  left join lateral (
    select pp.period_start, pp.period_end, pp.pay_date
    from pay_period pp
    where l.status = 'active' and l.balance_remaining > 0
      and pp.period_end >= (now() at time zone 'America/Los_Angeles')::date
      and pp.period_start >= coalesce(l.first_period_start, pp.period_start)
      and not exists (select 1 from staff_loan_installment i
                       where i.loan_id = l.id
                         and i.period_start = pp.period_start
                         and i.period_end = pp.period_end)
    order by pp.period_start
    limit 1
  ) nxt on true
  where (p_llc_id is null or l.llc_id = p_llc_id or l.llc_id is null)
    and (p_status is null or l.status = p_status)
  order by (l.status = 'active') desc, l.balance_remaining desc, 3;
$glo$;

COMMENT ON FUNCTION public.get_loans_overview(text, text) IS
  'Every worker loan across every company, for the Payroll loans list. Companies come back BY NAME. A loan with no lending company set is returned by the company filter as well, never dropped.';

CREATE OR REPLACE FUNCTION public.get_loan_schedule(p_loan_id uuid)
RETURNS TABLE (
  seq int, row_kind text, event_date date,
  period_start date, period_end date, pay_date date,
  scheduled numeric, deducted numeric, counted boolean,
  balance_after numeric,
  batch_id uuid, batch_llc_id text, batch_llc_name text, batch_status text,
  ref_id uuid, note text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $gls$
declare
  l staff_loan%ROWTYPE;
  v_running numeric;
  v_remaining numeric;
  v_seq int := 0;
  v_take numeric;
  r record;
  v_guard int := 0;
begin
  select * into l from staff_loan where id = p_loan_id;
  if not found then return; end if;

  v_seq := v_seq + 1;
  v_running := l.original_principal;
  seq := v_seq; row_kind := 'advance';
  event_date := coalesce(l.advanced_on, l.created_at::date);
  period_start := null; period_end := null; pay_date := null;
  scheduled := null; deducted := null; counted := true;
  balance_after := v_running;
  batch_id := null; batch_llc_id := null; batch_llc_name := null; batch_status := null;
  ref_id := l.id;
  note := case when l.advanced_on is null
               then 'Advanced before this screen existed - the exact date was never recorded.'
               else null end;
  return next;

  for r in
    select 'installment'::text as kind,
           i.taken_on as ev, i.period_start as ps, i.period_end as pe,
           i.amount as amt, true as cnt, i.id as rid, i.notes as nt,
           i.batch_id as bid
      from staff_loan_installment i where i.loan_id = p_loan_id
    union all
    select case when p.counts_toward_balance then 'cash_payment' else 'legacy_deduction' end,
           coalesce(p.paid_on, p.pay_period_end, p.created_at::date), null::date, null::date,
           p.amount, p.counts_toward_balance, p.id,
           btrim(concat_ws(' - ', p.deducted_via, p.reference, p.note)), null::uuid
      from staff_loan_payment p where p.loan_id = p_loan_id
    union all
    select 'write_off', l.written_off_at::date, null::date, null::date,
           l.written_off_amount, true, l.id, l.write_off_reason, null::uuid
     where l.written_off_at is not null
    order by 2, 1
  loop
    v_seq := v_seq + 1;
    if r.cnt then v_running := v_running - r.amt; end if;
    seq := v_seq; row_kind := r.kind; event_date := r.ev;
    period_start := r.ps; period_end := r.pe;
    select pp.pay_date into pay_date from pay_period pp
      where pp.period_start = r.ps and pp.period_end = r.pe;
    scheduled := null; deducted := r.amt; counted := r.cnt;
    balance_after := v_running;
    batch_id := r.bid; ref_id := r.rid; note := nullif(r.nt, '');
    if r.bid is not null then
      select b.llc_id, coalesce(c.name, b.llc_id), b.status
        into batch_llc_id, batch_llc_name, batch_status
        from disbursement_batch b left join llc c on c.llc_id = b.llc_id
       where b.id = r.bid;
    else
      batch_llc_id := null; batch_llc_name := null; batch_status := null;
    end if;
    return next;
  end loop;

  v_remaining := l.balance_remaining;
  if l.status in ('active','paused') and v_remaining > 0 then
    for r in
      select pp.period_start ps, pp.period_end pe, pp.pay_date pd
        from pay_period pp
       where pp.period_end >= (now() at time zone 'America/Los_Angeles')::date
         and pp.period_start >= coalesce(l.first_period_start, pp.period_start)
         and not exists (select 1 from staff_loan_installment i
                          where i.loan_id = p_loan_id
                            and i.period_start = pp.period_start
                            and i.period_end = pp.period_end)
       order by pp.period_start
    loop
      exit when v_remaining <= 0;
      v_guard := v_guard + 1;
      exit when v_guard > 60;

      v_take := least(l.installment_amount, v_remaining);
      v_remaining := v_remaining - v_take;
      v_seq := v_seq + 1;
      seq := v_seq; row_kind := 'scheduled';
      event_date := r.pd; period_start := r.ps; period_end := r.pe; pay_date := r.pd;
      scheduled := v_take; deducted := null; counted := false;
      balance_after := v_remaining;
      batch_id := null; batch_llc_id := null; batch_llc_name := null; batch_status := null;
      ref_id := null;
      note := case when l.status = 'paused'
                   then 'Paused - this period will NOT be deducted until the loan is resumed.'
                   else null end;
      return next;
    end loop;
  end if;
end;
$gls$;

COMMENT ON FUNCTION public.get_loan_schedule(uuid) IS
  'One row per event on a loan, oldest first: the advance, every installment actually deducted, outside repayments, a write-off, then the projected future pay periods. balance_after only moves on rows where counted is true.';

CREATE OR REPLACE FUNCTION public.get_loan_events(p_loan_id uuid)
RETURNS TABLE (
  id uuid, event_type text, occurred_at timestamptz, actor_name text,
  amount numeric, from_value text, to_value text, reason text, details jsonb)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $gle$
  select e.id, e.event_type, e.occurred_at,
         nullif(btrim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
         e.amount, e.from_value, e.to_value, e.reason, e.details
  from staff_loan_event e
  left join user_profile up on up.id = e.actor_id
  where e.loan_id = p_loan_id
  order by e.occurred_at desc, e.id;
$gle$;

GRANT EXECUTE ON FUNCTION public.get_staff_loans_detail(uuid)   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_loans_overview(text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_loan_schedule(uuid)        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_loan_events(uuid)          TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
