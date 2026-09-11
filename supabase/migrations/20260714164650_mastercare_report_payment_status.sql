-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Extend the MasterCare report engine with payment-applied status + detail.
-- Read-only reporting function. Does not touch billing engine, payments, or invoices.
drop function if exists public.get_mastercare_outstanding(text, text, integer);

create or replace function public.get_mastercare_outstanding(
  p_source        text    default 'all',
  p_payer         text    default 'all',
  p_due_soon_days integer default 7
)
returns table (
  source            text,
  llc_id            text,
  llc_name          text,
  facility_id       uuid,
  home_name         text,
  facility_type     text,
  is_bed_lease      boolean,
  resident_id       uuid,
  resident_name     text,
  invoice_id        uuid,
  invoice_number    text,
  payer_canonical   text,
  payer_label       text,
  invoice_date      date,
  period_start      date,
  period_end        date,
  memo              text,
  total             numeric,
  amount_paid       numeric,
  balance           numeric,
  due_date          date,
  days_past_due     integer,
  aging_bucket      text,
  is_past_due       boolean,
  is_due_soon       boolean,
  has_no_due_date   boolean,
  payment_status    text,      -- 'unpaid' | 'partial' | 'overpaid'
  payment_count     integer,
  last_payment_date date,
  payment_detail    text       -- 'MM/DD/YYYY: $X | MM/DD/YYYY: $Y'
)
language sql
security definer
set search_path = public
as $$
  with pay as (
    select ap.invoice_id,
           count(*)::int                                   as pcount,
           sum(ap.amount)                                  as psum,
           max(ap.payment_date)                            as last_pay,
           string_agg(
             to_char(ap.payment_date,'MM/DD/YYYY') || ': $'
               || trim(to_char(ap.amount,'FM999999990.00')),
             ' | ' order by ap.payment_date
           )                                               as detail
    from accounting_payment ap
    where ap.invoice_id is not null
      and coalesce(ap.is_soft_deleted,false) = false
    group by ap.invoice_id
  )
  select
    case when ai.is_legacy_import then 'legacy' else 'crm' end,
    ai.llc_id,
    coalesce(l.name, ai.llc_id, 'Unknown LLC'),
    ai.facility_id,
    coalesce(f.name, 'Unassigned Home'),
    f.facility_type,
    (f.facility_type = 'bed_lease'),
    ai.resident_id,
    coalesce(nullif(trim(concat_ws(' ', r.first_name, r.last_name)),''), '(no resident)'),
    ai.id,
    ai.number,
    pa.canonical,
    pa.alias,
    ai.date,
    ai.period_start,
    ai.period_end,
    coalesce(
      nullif(trim(ai.notes), ''),
      nullif(trim(ai.legacy_import_notes), ''),
      case when ai.period_start is not null and ai.period_end is not null
           then 'Billing for ' || to_char(ai.period_start,'MM/DD/YYYY')
                || '-' || to_char(ai.period_end,'MM/DD/YYYY') end
    ),
    ai.total,
    ai.amount_paid,
    ai.balance,
    ai.due_date,
    case when ai.due_date is null then null else (current_date - ai.due_date) end,
    case
      when ai.due_date is null              then 'no_due_date'
      when ai.due_date >= current_date      then 'current'
      when current_date - ai.due_date <= 30 then '1-30'
      when current_date - ai.due_date <= 60 then '31-60'
      when current_date - ai.due_date <= 90 then '61-90'
      else '90+'
    end,
    (ai.due_date is not null and ai.due_date < current_date),
    (ai.due_date is not null and ai.due_date >= current_date
       and ai.due_date <= current_date + p_due_soon_days),
    (ai.due_date is null),
    -- payment_status: any applied payment on an open (balance>0) invoice = partial
    case
      when coalesce(pay.psum,0) = 0 then 'unpaid'
      when coalesce(pay.psum,0) > ai.total then 'overpaid'
      else 'partial'
    end,
    coalesce(pay.pcount,0),
    pay.last_pay,
    pay.detail
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  left join llc      l on l.llc_id = ai.llc_id
  left join facility f on f.id     = ai.facility_id
  left join resident r on r.id     = ai.resident_id
  left join pay        on pay.invoice_id = ai.id
  where pa.canonical in ('mastercare_recuperative','mastercare_long_term')
    and ai.balance > 0
    and coalesce(ai.is_soft_deleted, false) = false
    and ai.voided_at is null
    and (p_source = 'all'
         or (p_source = 'legacy' and ai.is_legacy_import = true)
         or (p_source = 'crm'    and ai.is_legacy_import = false))
    and (p_payer = 'all'
         or (p_payer = 'recuperative' and pa.canonical = 'mastercare_recuperative')
         or (p_payer = 'long_term'    and pa.canonical = 'mastercare_long_term'))
  order by
    case when f.facility_type = 'bed_lease' then 1 else 0 end,
    coalesce(l.name, ai.llc_id, 'Unknown LLC'),
    coalesce(f.name, 'Unassigned Home'),
    coalesce(nullif(trim(concat_ws(' ', r.first_name, r.last_name)),''), '(no resident)'),
    ai.date,
    ai.number;
$$;

grant execute on function public.get_mastercare_outstanding(text, text, integer) to authenticated;
