-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table accounting_payment
  add column if not exists cascaded_from_payment_id uuid references accounting_payment(id);

comment on column accounting_payment.cascaded_from_payment_id is
  'Set when this row was created automatically by splitting a larger payment
   across older invoices. Points at the payment the money actually arrived as,
   so the bank deposit still reconciles to one figure.';

-- Money that exceeds the invoice it was posted to walks BACKWARD through that
-- resident''s oldest unpaid invoices for the same payer.
--
-- WHY: today an overpayment just sits as a negative balance while older
-- invoices stay open — one invoice is $500 in credit right now with unpaid
-- invoices on the same account. It also handles the CEPS pattern directly:
-- income takes ~90 days to establish, three months get invoiced, then one lump
-- arrives and has to be split by hand across them.
--
-- The original payment row keeps its original amount reduced to what that
-- invoice could absorb, and each older invoice gets its own row pointing back
-- at the parent. The bank deposit still reconciles to the total.
create or replace function cascade_payment_to_oldest(p_payment_id uuid, p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  pay record; inv record; tgt record;
  v_excess numeric; v_take numeric; v_applied jsonb := '[]'::jsonb; v_n int := 0;
begin
  select * into pay from accounting_payment where id = p_payment_id;
  if not found then return jsonb_build_object('ok',false,'error','payment not found'); end if;
  if coalesce(pay.is_soft_deleted,false) then return jsonb_build_object('ok',true,'skipped','soft deleted'); end if;
  if pay.cascaded_from_payment_id is not null then
    return jsonb_build_object('ok',true,'skipped','this row is itself a cascade'); end if;

  select * into inv from accounting_invoice where id = pay.invoice_id;
  if not found then return jsonb_build_object('ok',true,'skipped','no invoice'); end if;

  -- Everything paid against this invoice, versus what it is for.
  select greatest(coalesce(sum(p.amount),0) - coalesce(inv.total,0), 0) into v_excess
  from accounting_payment p
  where p.invoice_id = inv.id and coalesce(p.is_soft_deleted,false)=false;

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
         method, reference_number, status, notes, cascaded_from_payment_id, posted_by_email)
      values (pay.llc_id, pay.facility_id, tgt.id, pay.resident_id, pay.payer_alias_id,
              v_take, pay.payment_date, pay.method, pay.reference_number, pay.status,
              'Applied automatically from the '||to_char(pay.amount,'FM999,999,990.00')
              ||' payment on '||to_char(pay.payment_date,'Mon DD YYYY')
              ||' - the amount exceeded invoice '||coalesce(inv.number,'(unnumbered)')
              ||', so the remainder was applied to the oldest open invoice.',
              pay.id, coalesce(pay.posted_by_email,'system'));
    end if;

    v_excess := v_excess - v_take;
    v_n := v_n + 1;
    v_applied := v_applied || jsonb_build_object(
      'invoice', tgt.number, 'period', tgt.period_start, 'applied', v_take,
      'invoice_balance_was', tgt.balance);
  end loop;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'source_invoice',inv.number,
    'excess_found', (select greatest(coalesce(sum(p.amount),0) - coalesce(inv.total,0),0)
                     from accounting_payment p where p.invoice_id=inv.id and coalesce(p.is_soft_deleted,false)=false),
    'invoices_credited', v_n, 'still_unapplied', v_excess, 'detail', v_applied);
end $$;

grant execute on function cascade_payment_to_oldest(uuid, boolean) to authenticated;
