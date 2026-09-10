-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Two genuinely different arrangements, one table.
--
--   PAY-DOWN (Grace): an old balance, a small amount each month, no end date.
--     expected_amount = 25, expect_full_by_day = null.
--     Met when at least the expected amount arrives in the month.
--
--   SPLIT PAYMENT (Raymundo): the CURRENT month's invoice, paid in instalments,
--     cleared in full within the month.
--     expected_amount = null, expect_full_by_day = 31, installments = 2.
--     Met when the balance for the period reaches zero by that day. Part-paid
--     before the day is fine and stays out of the queue; part-paid AFTER it is
--     a missed plan.
alter table collection_payment_plan
  add column if not exists expect_full_by_day int,
  add column if not exists installments_per_period int;

alter table collection_payment_plan drop constraint if exists cpp_full_by_chk;
alter table collection_payment_plan add constraint cpp_full_by_chk
  check (expect_full_by_day is null or expect_full_by_day between 1 and 31);

comment on column collection_payment_plan.expect_full_by_day is
  'For a SPLIT-PAYMENT arrangement: the day of the month by which the balance
   must reach zero. Use with expected_amount NULL. A pay-down plan against an
   old balance leaves this null and sets expected_amount instead.';

create or replace function payment_plan_period_status(p_plan_id uuid, p_as_of date default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date);
  pl record; cc record;
  v_start date; v_eom date; v_due date; v_paid numeric; v_met boolean;
  v_balance numeric; v_months_left numeric; v_kind text;
begin
  select * into pl from collection_payment_plan where id = p_plan_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'plan not found'); end if;
  select * into cc from collection_case where id = pl.collection_case_id;

  v_start := date_trunc('month', v_as_of)::date;
  v_eom   := (v_start + interval '1 month - 1 day')::date;

  v_kind := case when pl.expect_full_by_day is not null then 'split_payment' else 'pay_down' end;

  v_due := case
    when pl.expect_full_by_day is not null then least(v_start + (pl.expect_full_by_day - 1), v_eom)
    when pl.expected_day is not null       then least(v_start + (pl.expected_day - 1), v_eom)
    else v_eom end;

  select coalesce(sum(p.amount),0) into v_paid
  from accounting_payment p
  join accounting_invoice ai on ai.id = p.invoice_id
  where coalesce(p.is_soft_deleted,false) = false
    and ai.resident_id = cc.resident_id and ai.payer_alias_id = cc.payer_alias_id
    and p.payment_date >= v_start and p.payment_date < (v_start + interval '1 month')::date;

  select coalesce(sum(ai.balance),0) into v_balance
  from accounting_invoice ai
  where ai.resident_id = cc.resident_id and ai.payer_alias_id = cc.payer_alias_id
    and ai.status not in ('paid','void')
    and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null;

  v_met := case
    -- Split payment: the test is the BALANCE, not the amount received. Two
    -- instalments totalling the invoice is met; two totalling less is not.
    when v_kind = 'split_payment'      then v_balance <= 0
    when pl.expected_amount is null    then v_paid > 0
    else v_paid >= pl.expected_amount end;

  v_months_left := case when v_kind = 'pay_down' and coalesce(pl.expected_amount,0) > 0 and v_balance > 0
                        then ceil(v_balance / pl.expected_amount) else null end;

  return jsonb_build_object(
    'ok', true, 'plan_id', pl.id, 'kind', v_kind,
    'period_start', v_start, 'expected_by', v_due,
    'expected_amount', pl.expected_amount,
    'installments_per_period', pl.installments_per_period,
    'received_this_period', v_paid, 'balance', v_balance,
    'met', v_met, 'overdue_in_period', (not v_met and v_as_of > v_due),
    'months_to_clear', v_months_left,
    'consecutive_misses', pl.consecutive_misses, 'status', pl.status);
end $$;
