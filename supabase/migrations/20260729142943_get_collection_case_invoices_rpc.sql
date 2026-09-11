-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function public.get_collection_case_invoices(
  p_case_id uuid,
  p_scope   text default 'in_collections'   -- 'in_collections' | 'unpaid' | 'all'
)
returns table (
  invoice_id           uuid,
  number               text,
  status               text,
  invoice_date         date,
  stated_due_date      date,
  collections_due_date date,
  is_overdue           boolean,
  days_overdue         int,
  total                numeric,
  amount_paid          numeric,
  balance              numeric,
  payer_alias_id       uuid,
  payer_name           text,
  on_hold              boolean,
  hold_until           date
)
language sql
security definer
set search_path to 'public'
as $fix$
  with cs as (
    select cc.resident_id, cc.llc_id
    from collection_case cc where cc.id = p_case_id
  ),
  v_today as (select (now() at time zone 'America/Los_Angeles')::date as d),
  base as (
    select ai.id, ai.number, ai.status, ai.date::date as invoice_date, ai.due_date,
           ai.total, ai.amount_paid, coalesce(ai.balance,0) as balance,
           ai.payer_alias_id, coalesce(pa.alias,'Unknown Payer') as payer_name,
           ai.collections_hold_until,
           (ai.date::date + (
             case
               when ai.terms ilike 'net_15' then 15
               when ai.terms ilike 'net_30' then 30
               when ai.terms ilike 'net_45' then 45
               else case
                      when pa.canonical ilike '%recuperative%' then 45
                      when pa.payment_terms_days is not null then pa.payment_terms_days
                      else 30
                    end
             end + coalesce(pa.grace_period_days,5))) as coll_due
    from accounting_invoice ai
    join cs on cs.resident_id = ai.resident_id
    left join payer_alias pa on pa.id = ai.payer_alias_id
    where ai.date is not null
      and coalesce(ai.is_soft_deleted,false) = false
      and ai.invoice_type is distinct from 'credit_memo'
  )
  select b.id, b.number, b.status, b.invoice_date, b.due_date, b.coll_due,
         (b.coll_due < t.d
            and coalesce(b.balance,0) > 0
            and (b.status is null or b.status not in ('paid','void','voided'))
            and (b.collections_hold_until is null or b.collections_hold_until < t.d)) as is_overdue,
         greatest(t.d - b.coll_due, 0)::int as days_overdue,
         b.total, b.amount_paid, b.balance, b.payer_alias_id, b.payer_name,
         (b.collections_hold_until is not null and b.collections_hold_until >= t.d) as on_hold,
         b.collections_hold_until
  from base b cross join v_today t
  where case p_scope
          when 'in_collections' then
            b.coll_due < t.d
            and coalesce(b.balance,0) > 0
            and (b.status is null or b.status not in ('paid','void','voided'))
            and (b.collections_hold_until is null or b.collections_hold_until < t.d)
          when 'unpaid' then
            coalesce(b.balance,0) > 0
            and (b.status is null or b.status not in ('paid','void','voided'))
          else true
        end
  order by b.coll_due asc, b.number asc;
$fix$;

grant execute on function public.get_collection_case_invoices(uuid, text) to authenticated;
notify pgrst, 'reload schema';
