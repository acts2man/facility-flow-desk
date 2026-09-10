-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- A payer who has never been late does not need chasing three times a month.
-- Four emails a month to someone who always pays teaches them to stop reading
-- any of them, which costs you the one reminder that would have mattered.
--
-- RELIABLE = at least 3 paid invoices, none of them paid after the due date,
-- and nothing currently past due. Three is the floor on purpose: a brand-new
-- resident has no record, and "no history" is not the same as "reliable".
create or replace function collections_payer_is_reliable(p_billing_profile_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  with hist as (
    select count(*) filter (where ai.status='paid') as paid_invoices,
           count(*) filter (where ai.status='paid' and p.payment_date > ai.due_date) as paid_late,
           count(*) filter (where ai.status not in ('paid','void') and ai.balance>0
                              and ai.due_date < current_date) as open_past_due
    from accounting_invoice ai
    left join lateral (select max(x.payment_date) as payment_date
                       from accounting_payment x
                       where x.invoice_id = ai.id and coalesce(x.is_soft_deleted,false)=false) p on true
    where ai.billing_profile_id = p_billing_profile_id
      and coalesce(ai.is_soft_deleted,false) = false and ai.voided_at is null
  )
  select coalesce((select paid_invoices >= 3 and paid_late = 0 and open_past_due = 0 from hist), false);
$$;

grant execute on function collections_payer_is_reliable(uuid) to authenticated;

alter table collections_cadence
  add column if not exists pre_due_days_reliable int[];

comment on column collections_cadence.pre_due_days_reliable is
  'The shorter ladder for a payer with a clean record (collections_payer_is_reliable).
   Null means reliable payers get the same ladder as everyone else.';

-- Two rungs, not three. The 3-day sat between the other two and added little;
-- dropping it removes an email a month from every payer on the list.
update collections_cadence
set pre_due_days          = '{7,1}',
    pre_due_days_manual   = '{7,3,1}',
    pre_due_days_reliable = '{1}',
    notes = 'Emailed payers get 7 and 1 days before due. A payer with a clean '
         || 'record (3+ invoices, never paid late, nothing past due) gets the '
         || '1-day only. Hand-delivered invoices keep the full 7/3/1 - those '
         || 'residents have no email and are the hardest to reach.'
where track = 'private_pay';
