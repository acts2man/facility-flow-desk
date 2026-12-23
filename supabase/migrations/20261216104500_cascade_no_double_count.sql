-- ============================================================================
-- Overpayments are no longer counted twice.
--
-- ── THE BUG (read on live 2026-12-16) ───────────────────────────────────────
-- When a payment is bigger than its invoice, trg_payment_clears_collections
-- calls cascade_payment_to_oldest(), which writes a child payment row on the
-- resident's oldest open invoice(s) for the same payer. It never reduced the
-- PARENT row, and every caller then bumped the first invoice's amount_paid by the
-- FULL payment. So the extra was counted twice: once as the child row on the
-- older invoice, and again as a negative balance ("credit") on the first invoice.
-- The child's own invoice was not even credited unless the caller happened to
-- re-derive it (only stripe-webhook did).
--
-- Live examples (corrected separately the same day after review; this file
-- changes no existing row):
-- a $12,002 payment on a $4,500 invoice shows -$7,502 while the same $7,502 also
-- paid two other invoices; -$571.50 and -$376.24 on two others; and a $5,301.60
-- child left its target invoice reading fully unpaid.
--
-- ── THE FIX ─────────────────────────────────────────────────────────────────
-- 1. cascade_payment_to_oldest() now:
--    - moves the extra: the PARENT row is reduced by exactly what was applied to
--      the other invoices, so parent + children = the money received, once;
--    - credits each target invoice itself (amount_paid, balance, status) while
--      holding a row lock on it, before inserting the child row;
--    - copies the deposit links (bank_transaction_id, check_group_id) and the
--      cash-not-deposited fields onto each child, so a bank deposit or a check
--      still sums to the same total across its rows. transaction_id is NOT
--      copied (it is unique);
--    - measures the extra as the SMALLEST of: the payment itself, care rows on
--      the invoice minus its total, and the payment minus the invoice's balance
--      before this payment. The last term keeps an invoice whose stored balance
--      is already lower than its rows say (legacy imports, older drift) from
--      pushing someone else's money away;
--    - never targets a write_off or credit_memo invoice, and ignores reversed rows;
--    - only reaches invoices of the SAME company (llc_id) as the paid invoice;
--      before, it reached any company's invoice for the same resident + payer;
--    - marks the parent (cascade_reduced = true) and refuses a second cascade
--      of the same row, and a real (non dry run) call outside the insert trigger.
--    Callers bump the first invoice by the payment row's amount AFTER the insert
--    (re-read), so they add only what stayed there.
-- 2. Reports that treated the parent row as the whole payment now add the
--    children of parents the cascade reduced (payment_cascade_total):
--    the check-deposit expected amount, the collector reports, and the amount
--    recorded on a returned payment. Older parents still carry the full amount,
--    so for them nothing changes.
--
-- ── WHAT IS NOT CHANGED ─────────────────────────────────────────────────────
-- No existing payment or invoice row is touched. The trigger, its order, the
-- target ordering (oldest period first) and the fee-row exclusion are as before.
-- One column is added (accounting_payment.cascade_reduced, default false).
-- Grants: cascade_payment_to_oldest and check_deposit_expected_amount stay
-- callable by postgres / service_role only; the new helper likewise.
-- ============================================================================

-- ── 1. A marker on each parent the cascade reduced ───────────────────────────
-- Set only by cascade_payment_to_oldest() when it moves money out of a row.
-- Older parents (before this migration) keep the full amount and stay false,
-- so readers never add their children twice. A column, not a date, so a
-- back-dated or re-applied row cannot be misread.
alter table public.accounting_payment
  add column if not exists cascade_reduced boolean not null default false;

comment on column public.accounting_payment.cascade_reduced is
  'True when cascade_payment_to_oldest() moved part of this payment to other invoices and reduced this row. Its children (cascaded_from_payment_id = id) hold the rest.';

-- ── 2. The whole amount received for one payment ─────────────────────────────
create or replace function public.payment_cascade_total(p_payment_id uuid)
returns numeric
language sql
stable
set search_path = public, pg_temp
as $function$
  select coalesce(p.amount, 0)
       + case when p.cascaded_from_payment_id is null
                   and coalesce(p.cascade_reduced, false)
              then coalesce((select sum(c.amount)
                               from public.accounting_payment c
                              where c.cascaded_from_payment_id = p.id
                                and not coalesce(c.is_soft_deleted, false)
                                and coalesce(c.status, '') <> 'reversed'), 0)
              else 0 end
    from public.accounting_payment p
   where p.id = p_payment_id
$function$;

comment on function public.payment_cascade_total(uuid) is
  'Money received for one payment: the row itself plus, when the cascade reduced it (cascade_reduced), the rows its overpayment was moved to.';

revoke all on function public.payment_cascade_total(uuid) from public, anon, authenticated;
grant execute on function public.payment_cascade_total(uuid) to service_role;

-- ── 3. The cascade ───────────────────────────────────────────────────────────
create or replace function public.cascade_payment_to_oldest(p_payment_id uuid, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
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

  -- It is only correct while the payment is being inserted: the caller adds
  -- the reduced row to the invoice AFTER this. Run later, by hand, it would
  -- move money the invoice has already counted. Dry runs are always allowed.
  if not p_dry_run and pg_trigger_depth() = 0 then
    return jsonb_build_object('ok',false,'error','the cascade only runs from the payment insert trigger'); end if;
  if coalesce(pay.cascade_reduced,false)
     or exists (select 1 from accounting_payment c where c.cascaded_from_payment_id = pay.id) then
    return jsonb_build_object('ok',true,'skipped','already cascaded'); end if;

  -- A card surcharge / ACH processing fee is money collected ON TOP of what the
  -- resident owes. It reduces no balance, so it has no remainder to pass on.
  if coalesce(pay.payment_kind,'care') <> 'care' then
    return jsonb_build_object('ok',true,'skipped','fee row, not a care payment'); end if;
  if coalesce(pay.amount,0) <= 0 then
    return jsonb_build_object('ok',true,'skipped','no positive amount'); end if;

  select * into inv from accounting_invoice where id = pay.invoice_id;
  if not found then return jsonb_build_object('ok',true,'skipped','no invoice'); end if;

  -- CARE rows only, live and not reversed.
  select coalesce(sum(p.amount),0) into v_rows
  from accounting_payment p
  where p.invoice_id = inv.id and coalesce(p.is_soft_deleted,false)=false
    and coalesce(p.status,'') <> 'reversed'
    and coalesce(p.payment_kind,'care') = 'care';

  v_rows_excess := greatest(v_rows - coalesce(inv.total,0), 0);
  -- The invoice's balance before this payment is applied (callers bump it after
  -- the insert). A balance already at or below $0 means all of it is extra.
  v_bal_excess  := greatest(pay.amount - greatest(coalesce(inv.balance,0), 0), 0);
  v_excess      := least(pay.amount, v_rows_excess, v_bal_excess);
  v_found       := v_excess;

  if v_excess <= 0 then
    return jsonb_build_object('ok',true,'excess',0,'note','nothing to cascade'); end if;

  for tgt in
    select ai.id, ai.number, ai.balance, ai.period_start, ai.total, ai.amount_paid,
           ai.credits_applied, ai.write_offs_applied, ai.status, ai.facility_id
    from accounting_invoice ai
    where ai.resident_id = inv.resident_id
      and ai.payer_alias_id = inv.payer_alias_id
      and ai.id <> inv.id
      -- Same company only. A deposit to one company never pays another
      -- company's invoice (that is an intercompany transfer, done by a person).
      and ai.llc_id is not distinct from inv.llc_id
      and ai.status not in ('paid','void','write_off','credit_memo')
      and ai.balance > 0
      and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    order by ai.period_start nulls first, ai.due_date nulls first, ai.created_at
    for update of ai
  loop
    exit when v_excess <= 0;
    v_take := least(v_excess, tgt.balance);

    v_paid := round(coalesce(tgt.amount_paid,0) + v_take, 2);
    v_bal  := round(coalesce(tgt.total,0) - v_paid - coalesce(tgt.credits_applied,0)
                    - coalesce(tgt.write_offs_applied,0), 2);
    v_status := case when v_bal <= 0 then 'paid'
                     when tgt.status = 'overdue' then 'overdue'
                     else 'open' end;

    if not p_dry_run then
      -- Credit the target invoice first, then record the row that explains it.
      update accounting_invoice
         set amount_paid = v_paid, balance = v_bal, status = v_status
       where id = tgt.id;

      insert into accounting_payment
        (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount,
         payment_date, method, reference_number, status, notes, cascaded_from_payment_id,
         posted_by_email, payment_kind, bank_transaction_id, check_group_id,
         cash_not_deposited, cash_taken_by, cash_disposition)
      values (pay.llc_id, coalesce(tgt.facility_id, pay.facility_id), tgt.id, pay.resident_id, pay.customer_id, pay.payer_alias_id,
              v_take, pay.payment_date, pay.method, pay.reference_number, pay.status,
              'Part of the '||to_char(pay.amount,'FM999,999,990.00')
              ||' payment received on '||to_char(pay.payment_date,'Mon DD YYYY')
              ||'. It was more than invoice '||coalesce(inv.number,'(unnumbered)')
              ||', so this part was applied to the oldest open invoice. Same money, counted once.',
              pay.id, coalesce(pay.posted_by_email,'system'), 'care',
              pay.bank_transaction_id, pay.check_group_id,
              coalesce(pay.cash_not_deposited,false), pay.cash_taken_by, pay.cash_disposition);
    end if;

    v_excess := v_excess - v_take;
    v_moved  := v_moved + v_take;
    v_n := v_n + 1;
    v_applied := v_applied || jsonb_build_object(
      'invoice', tgt.number, 'period', tgt.period_start, 'applied', v_take,
      'invoice_balance_was', tgt.balance, 'invoice_balance_now', v_bal, 'invoice_status_now', v_status);
  end loop;

  -- The parent keeps only what stays on its own invoice. Anything with no open
  -- invoice to go to stays on the parent as a real credit, counted once.
  if not p_dry_run and v_moved > 0 then
    update accounting_payment
       set amount = round(pay.amount - v_moved, 2),
           cascade_reduced = true,
           notes  = btrim(coalesce(pay.notes,'') || E'\n' ||
                    format('Received %s; %s of it was more than this invoice and was applied to %s other invoice(s). This row keeps %s.',
                           to_char(pay.amount,'FM999,999,990.00'), to_char(v_moved,'FM999,999,990.00'),
                           v_n, to_char(pay.amount - v_moved,'FM999,999,990.00')))
     where id = pay.id;
  end if;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'source_invoice',inv.number,
    'payment_received', pay.amount, 'excess_found', v_found, 'moved', v_moved,
    'payment_row_keeps', pay.amount - v_moved,
    'invoices_credited', v_n, 'still_unapplied', v_excess, 'detail', v_applied);
end $function$;

revoke all on function public.cascade_payment_to_oldest(uuid, boolean) from public, anon, authenticated;
grant execute on function public.cascade_payment_to_oldest(uuid, boolean) to service_role;

-- ── 4. Check deposits: the check is the whole amount received ────────────────
create or replace function public.check_deposit_expected_amount(p_deposit_id uuid)
returns numeric
language sql
stable security definer
set search_path = public, pg_temp
as $function$
  select round(
      coalesce((select sum(public.payment_cascade_total(ap.id))
                  from public.check_deposit_payment l
                  join public.accounting_payment ap on ap.id = l.payment_id
                 where l.deposit_id = p_deposit_id
                   and not coalesce(ap.is_soft_deleted, false)
                   and coalesce(ap.status, '') <> 'reversed'
                   and ap.cascaded_from_payment_id is null), 0)
    + coalesce((select sum(abs(p.amount))
                  from public.check_deposit d
                  join public.pni_transaction p on p.check_group_id = d.check_group_id
                 where d.id = p_deposit_id
                   and d.check_group_id is not null
                   and p.voided_at is null
                   and p.deleted_at is null), 0), 2);
$function$;

revoke all on function public.check_deposit_expected_amount(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_expected_amount(uuid) to service_role;

-- ── 5. Collector reports and returned payments: one text change each ─────────
-- Each body is read from the catalogue, the one expression is replaced, and the
-- migration fails unless that expression occurs exactly once. Nothing else in
-- the functions changes (owner, grants, search_path and the rest of the text
-- are kept by CREATE OR REPLACE).
do $do$
declare
  r record;
  v_def text;
  v_n int;
begin
  for r in
    select * from (values
      ('_collector_work',
       'select p.amount, (coalesce(pa.collections_track',
       'select public.payment_cascade_total(p.id) as amount, (coalesce(pa.collections_track'),
      ('_collector_report',
       'select p.id, p.amount, p.payment_date',
       'select p.id, public.payment_cascade_total(p.id) as amount, p.payment_date'),
      ('record_returned_payment',
       'select amount into v_total from public.accounting_payment where id = v_root;',
       'v_total := public.payment_cascade_total(v_root);')
    ) as t(fn, old_text, new_text)
  loop
    select count(*) into v_n from pg_proc
     where pronamespace = 'public'::regnamespace and proname = r.fn;
    if v_n <> 1 then
      raise exception 'expected exactly one function %, found %', r.fn, v_n;
    end if;
    select pg_get_functiondef(p.oid) into v_def from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = r.fn;
    v_n := (length(v_def) - length(replace(v_def, r.old_text, ''))) / length(r.old_text);
    if v_n <> 1 then
      raise exception '%: expected the text "%" exactly once, found %', r.fn, r.old_text, v_n;
    end if;
    execute replace(v_def, r.old_text, r.new_text);
  end loop;
end
$do$;
