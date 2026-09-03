-- ============================================================================
-- cascade_payment_to_oldest: a SURCHARGE is not an overpayment.
--
-- ── THE BUG ─────────────────────────────────────────────────────────────────
-- A hosted-checkout payment writes TWO accounting_payment rows against one
-- invoice (see supabase/functions/stripe-webhook and _shared/paymentKind.ts):
--
--   the CARE row   payment_kind = 'care'          — money the resident owes
--   the FEE row    payment_kind = 'card_surcharge' | 'ach_processing'
--                                                 — money collected on TOP,
--                                                   coded to expense 550, and
--                                                   never applied to a balance
--
-- Both are plain inserts, so both fire trg_payment_clears_collections, which
-- calls cascade_payment_to_oldest(). That function summed EVERY non-deleted
-- payment row on the invoice against invoice.total, so when the fee row landed
-- it read:
--
--   sum(650.00 care + 19.50 surcharge) - 650.00 total  =  19.50 "excess"
--
-- and cascaded the surcharge onto the resident's next oldest invoice as a care
-- payment. A credit-card fee silently became money off somebody's bill — the
-- exact outcome recomputeInvoiceBalance's header says must never happen.
--
-- It has never fired in production (zero rows carry cascaded_from_payment_id at
-- the time of writing) because it needs a surcharged payment on a resident who
-- ALSO has another open invoice for the same payer. That is precisely the
-- resident the pay portal's account-balance payment is built for, so this is
-- fixed before that ships rather than after.
--
-- ── THE FIX ─────────────────────────────────────────────────────────────────
-- Two guards, both narrowing:
--
--   1. A fee row never cascades AT ALL. It is not a payment against the
--      invoice, so it has no remainder to pass on.
--   2. The excess is measured over CARE rows only, matching every other place
--      in this codebase that sums accounting_payment toward a balance.
--
-- Nothing else changes: the target set, the ordering, the per-invoice cap, the
-- child rows and the returned jsonb are byte-for-byte what they were. A payment
-- on an invoice with no fee row behaves identically before and after.
--
-- NOT a BILLING_GUARDRAIL protected path (see that file's list — this is
-- neither the recurring engine, the admission catch-up, nor activation).
-- ============================================================================

create or replace function public.cascade_payment_to_oldest(p_payment_id uuid, p_dry_run boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  pay record; inv record; tgt record;
  v_excess numeric; v_take numeric; v_applied jsonb := '[]'::jsonb; v_n int := 0;
begin
  select * into pay from accounting_payment where id = p_payment_id;
  if not found then return jsonb_build_object('ok',false,'error','payment not found'); end if;
  if coalesce(pay.is_soft_deleted,false) then return jsonb_build_object('ok',true,'skipped','soft deleted'); end if;
  if pay.cascaded_from_payment_id is not null then
    return jsonb_build_object('ok',true,'skipped','this row is itself a cascade'); end if;

  -- A card surcharge / ACH processing fee is money collected ON TOP of what the
  -- resident owes. It reduces no balance, so it has no remainder to pass on.
  if coalesce(pay.payment_kind,'care') <> 'care' then
    return jsonb_build_object('ok',true,'skipped','fee row, not a care payment'); end if;

  select * into inv from accounting_invoice where id = pay.invoice_id;
  if not found then return jsonb_build_object('ok',true,'skipped','no invoice'); end if;

  -- Everything paid against this invoice, versus what it is for.
  -- CARE rows only: a fee row sitting on the same invoice is not overpayment.
  select greatest(coalesce(sum(p.amount),0) - coalesce(inv.total,0), 0) into v_excess
  from accounting_payment p
  where p.invoice_id = inv.id and coalesce(p.is_soft_deleted,false)=false
    and coalesce(p.payment_kind,'care') = 'care';

  if v_excess <= 0 then
    return jsonb_build_object('ok',true,'excess',0,'note','nothing to cascade'); end if;

  for tgt in
    select ai.id, ai.number, ai.balance, ai.period_start
    from accounting_invoice ai
    where ai.resident_id = inv.resident_id
      and ai.payer_alias_id = inv.payer_alias_id
      and ai.id <> inv.id
      and ai.status not in ('paid','void')
      and ai.balance > 0
      and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    order by ai.period_start nulls first, ai.due_date nulls first, ai.created_at
  loop
    exit when v_excess <= 0;
    v_take := least(v_excess, tgt.balance);

    if not p_dry_run then
      insert into accounting_payment
        (llc_id, facility_id, invoice_id, resident_id, payer_alias_id, amount, payment_date,
         method, reference_number, status, notes, cascaded_from_payment_id, posted_by_email,
         payment_kind)
      values (pay.llc_id, pay.facility_id, tgt.id, pay.resident_id, pay.payer_alias_id,
              v_take, pay.payment_date, pay.method, pay.reference_number, pay.status,
              'Applied automatically from the '||to_char(pay.amount,'FM999,999,990.00')
              ||' payment on '||to_char(pay.payment_date,'Mon DD YYYY')
              ||' - the amount exceeded invoice '||coalesce(inv.number,'(unnumbered)')
              ||', so the remainder was applied to the oldest open invoice.',
              pay.id, coalesce(pay.posted_by_email,'system'),
              -- Explicit rather than relying on the column default: a cascaded
              -- row is money applied to an invoice, and the guard above now
              -- reads this column.
              'care');
    end if;

    v_excess := v_excess - v_take;
    v_n := v_n + 1;
    v_applied := v_applied || jsonb_build_object(
      'invoice', tgt.number, 'period', tgt.period_start, 'applied', v_take,
      'invoice_balance_was', tgt.balance);
  end loop;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'source_invoice',inv.number,
    'excess_found', (select greatest(coalesce(sum(p.amount),0) - coalesce(inv.total,0),0)
                     from accounting_payment p where p.invoice_id=inv.id
                       and coalesce(p.is_soft_deleted,false)=false
                       and coalesce(p.payment_kind,'care') = 'care'),
    'invoices_credited', v_n, 'still_unapplied', v_excess, 'detail', v_applied);
end $function$;

comment on function public.cascade_payment_to_oldest(uuid, boolean) is
  'Applies a payment''s excess over its invoice to that resident''s oldest unpaid '
  'invoices for the same payer, oldest first, one linked accounting_payment row '
  'each. CARE rows only on both sides: a surcharge / processing fee neither '
  'cascades nor counts toward the excess.';
