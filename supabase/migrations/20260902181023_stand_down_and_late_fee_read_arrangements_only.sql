-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function payment_plan_period_status(p_plan_id uuid, p_as_of date default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date);
  pl record; cc record;
  v_start date; v_eom date; v_due date; v_paid numeric; v_met boolean;
  v_balance numeric; v_months_left numeric; v_stale boolean;
begin
  select * into pl from collection_payment_plan where id = p_plan_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'plan not found'); end if;
  select * into cc from collection_case where id = pl.collection_case_id;

  v_start := date_trunc('month', v_as_of)::date;
  v_eom   := (v_start + interval '1 month - 1 day')::date;

  v_due := case
    when pl.expect_full_by_day is not null then least(v_start + (pl.expect_full_by_day - 1), v_eom)
    when pl.expected_day is not null       then least(v_start + (pl.expected_day - 1), v_eom)
    else v_eom end;

  select coalesce(sum(p.amount),0) into v_paid
  from accounting_payment p join accounting_invoice ai on ai.id = p.invoice_id
  where coalesce(p.is_soft_deleted,false)=false
    and ai.resident_id = cc.resident_id and ai.payer_alias_id = cc.payer_alias_id
    and p.payment_date >= v_start and p.payment_date < (v_start + interval '1 month')::date;

  select coalesce(sum(ai.balance),0) into v_balance
  from accounting_invoice ai
  where ai.resident_id = cc.resident_id and ai.payer_alias_id = cc.payer_alias_id
    and ai.status not in ('paid','void')
    and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null;

  select exists (
    select 1 from accounting_invoice ai
    where ai.resident_id = cc.resident_id and ai.payer_alias_id = cc.payer_alias_id
      and ai.status not in ('paid','void') and ai.balance > 0
      and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
      and ai.period_end is not null and ai.period_end < v_start
  ) into v_stale;

  v_met := case
    -- agreed_date and split_payment both test the BALANCE: the full amount is
    -- owed, only the timing differs. pay_down tests the instalment.
    when pl.kind in ('split_payment','agreed_date') then v_balance <= 0
    when pl.expected_amount is null                 then v_paid > 0
    else v_paid >= pl.expected_amount end;

  v_months_left := case when pl.kind='pay_down' and coalesce(pl.expected_amount,0) > 0 and v_balance > 0
                        then ceil(v_balance / pl.expected_amount) else null end;

  return jsonb_build_object(
    'ok', true, 'plan_id', pl.id, 'kind', pl.kind,
    'period_start', v_start, 'expected_by', v_due,
    'expected_amount', pl.expected_amount,
    'installments_per_period', pl.installments_per_period,
    'received_this_period', v_paid, 'balance', v_balance,
    'met', v_met,
    'overdue_in_period', ((not v_met and v_as_of > v_due)
                          or (pl.kind in ('split_payment','agreed_date') and v_stale)),
    'carrying_prior_period', v_stale,
    'months_to_clear', v_months_left,
    'consecutive_misses', pl.consecutive_misses, 'status', pl.status);
end $$;

create or replace function collections_case_stood_down(p_case_id uuid, p_as_of date default null)
returns boolean language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date);
  pl record; st jsonb;
begin
  -- ONE source: the arrangement record. Nothing on the billing profile can
  -- change how collections behaves.
  select * into pl from collection_payment_plan
   where collection_case_id = p_case_id and status = 'active' limit 1;
  if not found then return false; end if;

  st := payment_plan_period_status(pl.id, v_as_of);
  return ((st->>'met')::boolean or not (st->>'overdue_in_period')::boolean);
end $$;

create or replace function run_late_fees(
  p_run_date date default null, p_dry_run boolean default true
)
returns jsonb language plpgsql security definer as $$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_effective_from date; inv record; prof billing_profile%rowtype;
  v_grace int; v_fee numeric; v_cutoff date;
  v_applied int := 0; v_skipped int := 0; v_out jsonb := '[]'::jsonb;
begin
  select coalesce(nullif(value,'')::date,'2026-10-04'::date) into v_effective_from
    from app_config where key = 'late_fee_effective_from';
  if v_effective_from is null then v_effective_from := '2026-10-04'::date; end if;

  for inv in
    select ai.* from accounting_invoice ai
    join payer_alias pa on pa.id = ai.payer_alias_id
    where ai.status in ('open','overdue')
      and coalesce(ai.late_fee_applied,false) = false
      and ai.due_date is not null and ai.billing_profile_id is not null
      and coalesce(ai.is_soft_deleted,false) = false and ai.voided_at is null
      and ai.due_date >= v_effective_from
      and pa.collections_track = 'private_pay'
  loop
    select * into prof from billing_profile where id = inv.billing_profile_id;
    if not found or not coalesce(prof.late_fee_enabled,false) then
      v_skipped := v_skipped + 1; continue; end if;

    -- Any ACTIVE arrangement suppresses the fee, of every kind. Charging $100
    -- for paying exactly the way we agreed they could pay loses the arrangement
    -- and the goodwill with it.
    if exists (
      select 1 from collection_payment_plan pl
      join collection_case cc on cc.id = pl.collection_case_id
      where pl.status = 'active'
        and cc.resident_id = inv.resident_id
        and cc.payer_alias_id = inv.payer_alias_id
    ) then v_skipped := v_skipped + 1; continue; end if;

    if exists (
      select 1 from resident_billing_flag rbf
      join billing_flag bf on bf.id = rbf.billing_flag_id
      where rbf.resident_id = inv.resident_id and bf.name = 'No Late Fee'
    ) then v_skipped := v_skipped + 1; continue; end if;

    v_grace  := coalesce(prof.grace_period_days, 5);
    v_fee    := coalesce(prof.late_fee_amount, 100);
    v_cutoff := inv.due_date + v_grace;
    if v_run <= v_cutoff then v_skipped := v_skipped + 1; continue; end if;

    if not p_dry_run then
      insert into invoice_line_item
        (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
      values (inv.id, inv.resident_id, 'Late Fee', 'other', 1, v_fee, v_fee, inv.period_start, inv.period_end);
      update accounting_invoice set
        subtotal = coalesce(subtotal,0) + v_fee, total = coalesce(total,0) + v_fee,
        balance = coalesce(balance,0) + v_fee, late_fee_applied = true,
        pending_past_due_notice = true, delivery_status = 'queued',
        scheduled_send_at = now() + interval '15 minutes', last_edited_at = now()
      where id = inv.id;
    end if;

    v_applied := v_applied + 1;
    v_out := v_out || jsonb_build_object('invoice_number', inv.number,
      'due_date', inv.due_date, 'late_fee', v_fee, 'new_total', coalesce(inv.total,0) + v_fee);
  end loop;

  return jsonb_build_object('run_date', to_char(v_run,'YYYY-MM-DD'),
    'effective_from', to_char(v_effective_from,'YYYY-MM-DD'),
    'dry_run', p_dry_run, 'applied', v_applied, 'skipped', v_skipped, 'details', v_out);
end $$;
