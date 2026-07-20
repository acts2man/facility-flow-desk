CREATE OR REPLACE FUNCTION public.suggest_payment_matches(p_bank_transaction_id uuid, p_date_window integer DEFAULT 7)
 RETURNS TABLE(payment_id uuid, payment_date date, amount numeric, method text, reference_number text, resident_id uuid, invoice_id uuid, exact_amount boolean, date_diff integer)
 LANGUAGE plpgsql
 STABLE
AS $function$
declare t bank_transaction%rowtype;
begin
  select * into t from bank_transaction where id = p_bank_transaction_id;
  if not found or t.direction <> 'credit' then return; end if;

  return query
  select p.id, p.payment_date, p.amount, p.method, p.reference_number,
         p.resident_id, p.invoice_id,
         (abs(p.amount - t.amount) < 0.005) as exact_amount,
         abs(p.payment_date - t.transaction_date) as date_diff
  from accounting_payment p
  where coalesce(p.is_soft_deleted,false) = false
    and coalesce(p.cash_not_deposited,false) = false
    and coalesce(p.status,'completed') = 'completed'
    and not exists (select 1 from bank_payment_match m where m.payment_id = p.id)
    and p.payment_date between t.transaction_date - p_date_window and t.transaction_date + p_date_window
    and (t.llc_id is null or p.llc_id is null or p.llc_id = t.llc_id)
  order by (abs(p.amount - t.amount) < 0.005) desc,
           abs(p.payment_date - t.transaction_date) asc, p.amount desc;
end; $function$
