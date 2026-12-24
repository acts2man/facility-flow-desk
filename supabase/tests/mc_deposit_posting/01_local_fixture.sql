-- Stand-ins for the live objects migration 20261225211700 reads, for a throwaway PostgreSQL cluster
-- (scripts/verify-mc-deposit-posting-sql.sh). Columns follow live (read 2026-12-24). The overpayment cascade,
-- bank_transaction_is_linked and reconcile_deposit_to_payments__impl are copies of the live bodies.
-- Nothing here runs on live. Names are made up.
create role anon; create role authenticated; create role service_role;
create extension if not exists pgcrypto;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create schema cron;
create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text, active boolean default true);
create function cron.schedule(p_name text, p_sched text, p_cmd text) returns bigint language sql as
  $$ insert into cron.job (jobname, schedule, command) values (p_name, p_sched, p_cmd) returning jobid $$;
create function cron.alter_job(job_id bigint, active boolean) returns void language sql as
  $$ update cron.job set active = alter_job.active where jobid = job_id $$;

create table payer_alias (id uuid primary key default gen_random_uuid(), canonical text, updated_at timestamptz);
create table resident (id uuid primary key default gen_random_uuid(), first_name text, last_name text,
  status text default 'active', llc_id text, is_soft_deleted boolean default false, updated_at timestamptz);
create table user_profile (id uuid primary key, email text);
create table app_config (key text primary key, value text, updated_at timestamptz default now());

create table bank_transaction (id uuid primary key default gen_random_uuid(), bank_account_id uuid, llc_id text,
  facility_id uuid, transaction_date date, amount numeric, direction text, description text,
  status text default 'pending_coding', updated_at timestamptz, has_matched_payments boolean default false,
  source text default 'plaid', pending boolean default false);
create table transaction_allocation (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid, amount numeric);
create table bank_payment_match (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid);

create table accounting_invoice (
  id uuid primary key default gen_random_uuid(), number text, resident_id uuid, customer_id uuid, payer_alias_id uuid,
  total numeric(12,2), amount_paid numeric(12,2) default 0, credits_applied numeric(12,2) default 0,
  write_offs_applied numeric(12,2) default 0, balance numeric(12,2), status text,
  period_start date, period_end date, due_date date, created_at timestamptz default now(), updated_at timestamptz,
  is_soft_deleted boolean default false, voided_at timestamptz, llc_id text, facility_id uuid,
  legacy_qb_invoice_number text);

create table accounting_payment (
  id uuid primary key default gen_random_uuid(), llc_id text, facility_id uuid, invoice_id uuid,
  resident_id uuid, customer_id uuid, payer_alias_id uuid, amount numeric(12,2), payment_date date,
  method text, reference_number text, status text default 'completed', notes text,
  cascaded_from_payment_id uuid, cascade_reduced boolean default false, posted_by_email text,
  payment_kind text default 'care', bank_transaction_id uuid, check_group_id uuid,
  cash_not_deposited boolean default false, cash_taken_by text, cash_disposition text,
  is_soft_deleted boolean default false, created_at timestamptz default now(), updated_at timestamptz,
  created_by_id text);

create table pni_transaction (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid,
  amount numeric, txn_type text, written_off_at timestamptz, voided_at timestamptz, deleted_at timestamptz,
  cash_not_deposited boolean default false);

create table collection_case (id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid,
  llc_id text, status text default 'open', balance_due numeric, last_activity_at timestamptz, closed_at timestamptz,
  notes text);
create table collection_payment_plan (id uuid primary key default gen_random_uuid(), collection_case_id uuid,
  status text default 'active', updated_at timestamptz);
create table collections_worklist_item (id uuid primary key default gen_random_uuid(), collection_case_id uuid,
  status text default 'open', completed_at timestamptz);
create table billing_audit_log (id uuid primary key default gen_random_uuid(), resident_id text, entity_type text,
  entity_id text, action text, field_changes text, performed_by text, performed_at timestamptz default now(),
  notes text, performed_by_email text, performed_by_id uuid);

-- Stubs for the gates.
create function money_rpc_caller_ok(p_scope text) returns boolean language sql stable as
  $$ select coalesce(current_setting('test.money_ok', true), 'off') = 'on' $$;
create function effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable as
  $$ select coalesce(p_uid, auth.uid()) $$;

-- Live copy (read 2026-12-24).
create function bank_transaction_is_linked(p_id uuid) returns boolean language sql stable security definer
set search_path to 'public', 'pg_temp' as $function$
  SELECT p_id IS NOT NULL AND (
       EXISTS (SELECT 1 FROM public.bank_payment_match m WHERE m.bank_transaction_id = p_id)
    OR EXISTS (SELECT 1 FROM public.accounting_payment ap WHERE ap.bank_transaction_id = p_id
                  AND COALESCE(ap.is_soft_deleted, false) = false)
    OR EXISTS (SELECT 1 FROM public.pni_transaction pt WHERE pt.bank_transaction_id = p_id
                  AND pt.voided_at IS NULL AND pt.deleted_at IS NULL));
$function$;

-- Live trigger effects, reduced: keep has_matched_payments in step with the payment link.
create function _sync_matched() returns trigger language plpgsql as $$
begin
  if new.bank_transaction_id is not null then
    update bank_transaction set has_matched_payments = bank_transaction_is_linked(new.bank_transaction_id)
     where id = new.bank_transaction_id;
  end if;
  return new;
end $$;

-- Live copy of the overpayment cascade (read 2026-12-24), so the proof shows it moves nothing.
create function cascade_payment_to_oldest(p_payment_id uuid, p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  pay record; inv record; tgt record;
  v_rows numeric; v_rows_excess numeric; v_bal_excess numeric;
  v_excess numeric; v_found numeric; v_take numeric; v_moved numeric := 0;
  v_paid numeric; v_bal numeric; v_status text;
  v_applied jsonb := '[]'::jsonb; v_n int := 0;
begin
  select * into pay from accounting_payment where id = p_payment_id for update;
  if not found then return jsonb_build_object('ok',false,'error','payment not found'); end if;
  if coalesce(pay.is_soft_deleted,false) then return jsonb_build_object('ok',true,'skipped','soft deleted'); end if;
  if coalesce(pay.status,'') = 'reversed' then return jsonb_build_object('ok',true,'skipped','reversed'); end if;
  if pay.cascaded_from_payment_id is not null then
    return jsonb_build_object('ok',true,'skipped','this row is itself a cascade'); end if;
  if not p_dry_run and pg_trigger_depth() = 0 then
    return jsonb_build_object('ok',false,'error','the cascade only runs from the payment insert trigger'); end if;
  if coalesce(pay.cascade_reduced,false)
     or exists (select 1 from accounting_payment c where c.cascaded_from_payment_id = pay.id) then
    return jsonb_build_object('ok',true,'skipped','already cascaded'); end if;
  if coalesce(pay.payment_kind,'care') <> 'care' then
    return jsonb_build_object('ok',true,'skipped','fee row, not a care payment'); end if;
  if coalesce(pay.amount,0) <= 0 then
    return jsonb_build_object('ok',true,'skipped','no positive amount'); end if;
  select * into inv from accounting_invoice where id = pay.invoice_id;
  if not found then return jsonb_build_object('ok',true,'skipped','no invoice'); end if;
  select coalesce(sum(p.amount),0) into v_rows
  from accounting_payment p
  where p.invoice_id = inv.id and coalesce(p.is_soft_deleted,false)=false
    and coalesce(p.status,'') <> 'reversed'
    and coalesce(p.payment_kind,'care') = 'care';
  v_rows_excess := greatest(v_rows - coalesce(inv.total,0), 0);
  v_bal_excess  := greatest(pay.amount - greatest(coalesce(inv.balance,0), 0), 0);
  v_excess      := least(pay.amount, v_rows_excess, v_bal_excess);
  v_found       := v_excess;
  if v_excess <= 0 then
    return jsonb_build_object('ok',true,'excess',0,'note','nothing to cascade'); end if;
  for tgt in
    select ai.id, ai.number, ai.balance, ai.period_start, ai.total, ai.amount_paid,
           ai.credits_applied, ai.write_offs_applied, ai.status, ai.facility_id
    from accounting_invoice ai
    where ai.resident_id = inv.resident_id and ai.payer_alias_id = inv.payer_alias_id and ai.id <> inv.id
      and ai.llc_id is not distinct from inv.llc_id
      and ai.status not in ('paid','void','write_off','credit_memo') and ai.balance > 0
      and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    order by ai.period_start nulls first, ai.due_date nulls first, ai.created_at
    for update of ai
  loop
    exit when v_excess <= 0;
    v_take := least(v_excess, tgt.balance);
    v_paid := round(coalesce(tgt.amount_paid,0) + v_take, 2);
    v_bal  := round(coalesce(tgt.total,0) - v_paid - coalesce(tgt.credits_applied,0)
                    - coalesce(tgt.write_offs_applied,0), 2);
    v_status := case when v_bal <= 0 then 'paid' when tgt.status = 'overdue' then 'overdue' else 'open' end;
    if not p_dry_run then
      update accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_status where id = tgt.id;
      insert into accounting_payment
        (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount,
         payment_date, method, reference_number, status, notes, cascaded_from_payment_id,
         posted_by_email, payment_kind, bank_transaction_id, check_group_id,
         cash_not_deposited, cash_taken_by, cash_disposition)
      values (pay.llc_id, coalesce(tgt.facility_id, pay.facility_id), tgt.id, pay.resident_id, pay.customer_id,
              pay.payer_alias_id, v_take, pay.payment_date, pay.method, pay.reference_number, pay.status,
              'cascade part', pay.id, coalesce(pay.posted_by_email,'system'), 'care',
              pay.bank_transaction_id, pay.check_group_id,
              coalesce(pay.cash_not_deposited,false), pay.cash_taken_by, pay.cash_disposition);
    end if;
    v_excess := v_excess - v_take; v_moved := v_moved + v_take; v_n := v_n + 1;
  end loop;
  if not p_dry_run and v_moved > 0 then
    update accounting_payment set amount = round(pay.amount - v_moved, 2), cascade_reduced = true where id = pay.id;
  end if;
  return jsonb_build_object('ok',true,'moved', v_moved);
end $function$;

create function payment_clears_collections_queue() returns trigger language plpgsql as $$
begin
  if coalesce(new.is_soft_deleted,false) then return new; end if;
  if new.cascaded_from_payment_id is null then perform cascade_payment_to_oldest(new.id, false); end if;
  return new;
end $$;
create trigger trg_payment_clears_collections after insert on accounting_payment
  for each row execute function payment_clears_collections_queue();
create trigger trg_ap_sync_matched_flag after insert or update of bank_transaction_id on accounting_payment
  for each row execute function _sync_matched();

-- Live copy of reconcile_deposit_to_payments__impl (read 2026-12-24).
create function reconcile_deposit_to_payments__impl(p_deposit_id uuid, p_payment_ids uuid[],
  p_pni_transaction_ids uuid[] default '{}'::uuid[]) returns jsonb language plpgsql security definer
set search_path to 'public', 'pg_temp' as $function$
declare
  v_dep bank_transaction%rowtype; v_pay accounting_payment%rowtype; v_pni pni_transaction%rowtype;
  v_alloc_count int; v_pay_total numeric := 0; v_pni_total numeric := 0; v_pay_count int := 0;
  v_pni_count int := 0; v_total numeric := 0; pid uuid; tid uuid;
begin
  select * into v_dep from bank_transaction where id = p_deposit_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'deposit not found'); end if;
  if v_dep.direction <> 'credit' then return jsonb_build_object('ok', false, 'error', 'not a deposit (credit)'); end if;
  if coalesce(v_dep.has_matched_payments, false) = true or v_dep.status in ('reconciled','coded') then
    return jsonb_build_object('ok', false, 'error', 'deposit already resolved (matched/coded/reconciled)');
  end if;
  select count(*) into v_alloc_count from transaction_allocation where bank_transaction_id = p_deposit_id;
  if v_alloc_count > 0 then return jsonb_build_object('ok', false, 'error', 'deposit already has coding allocations'); end if;
  if (p_payment_ids is null or array_length(p_payment_ids, 1) is null)
     and (p_pni_transaction_ids is null or array_length(p_pni_transaction_ids, 1) is null) then
    return jsonb_build_object('ok', false, 'error', 'no payment or PNI ids provided');
  end if;
  if p_payment_ids is not null then
    foreach pid in array p_payment_ids loop
      select * into v_pay from accounting_payment where id = pid for update;
      if not found then return jsonb_build_object('ok', false, 'error', 'payment not found: ' || pid); end if;
      if v_pay.bank_transaction_id is not null then
        return jsonb_build_object('ok', false, 'error', 'payment already linked to another deposit: ' || pid); end if;
      if coalesce(v_pay.is_soft_deleted, false) = true then
        return jsonb_build_object('ok', false, 'error', 'payment is deleted: ' || pid); end if;
      if coalesce(v_pay.cash_not_deposited, false) = true then
        return jsonb_build_object('ok', false, 'error', 'payment is cash-not-deposited (never deposited): ' || pid); end if;
      v_pay_total := v_pay_total + coalesce(v_pay.amount, 0); v_pay_count := v_pay_count + 1;
    end loop;
  end if;
  v_total := v_pay_total + v_pni_total;
  if abs(v_total - v_dep.amount) >= 0.005 then
    return jsonb_build_object('ok', false, 'error', 'selected rows do not sum to the deposit',
      'difference', round(v_dep.amount - v_total, 2));
  end if;
  if v_pay_count > 0 then
    update accounting_payment set bank_transaction_id = p_deposit_id, updated_at = now() where id = any(p_payment_ids);
  end if;
  update bank_transaction set status = 'reconciled', has_matched_payments = true, updated_at = now() where id = p_deposit_id;
  return jsonb_build_object('ok', true, 'deposit_id', p_deposit_id, 'payments_linked', v_pay_count, 'total', v_total);
end $function$;
