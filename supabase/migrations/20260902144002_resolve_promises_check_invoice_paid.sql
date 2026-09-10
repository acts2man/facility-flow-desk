-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function resolve_promises_to_pay(
  p_run_date date default null, p_grace int default 3, p_dry_run boolean default true
)
returns jsonb language plpgsql security definer as $$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_kept int := 0; v_broken int := 0; v_partial int := 0; v_late int := 0;
begin
  create temp table _pp on commit drop as
  select ptp.id, ptp.amount, ptp.promise_date,
         -- Paid ON TIME: money on the promised invoice by promise date + grace.
         coalesce((
           select sum(p.amount) from accounting_payment p
           where coalesce(p.is_soft_deleted,false)=false
             and p.payment_date >= ptp.created_at::date
             and p.payment_date <= ptp.promise_date + p_grace
             and ((ptp.invoice_id is not null and p.invoice_id = ptp.invoice_id)
               or (ptp.invoice_id is null and exists (
                     select 1 from accounting_invoice ai2
                     where ai2.id = p.invoice_id and ai2.resident_id = ptp.resident_id
                       and ai2.payer_alias_id = ptp.payer_alias_id)))
         ),0) as paid_on_time,
         -- The invoice is settled NOW, whenever that happened. A promise whose
         -- invoice is paid was honoured; only the timing was late. Marking it
         -- broken because the cheque cleared on day 5 is simply wrong.
         (ptp.invoice_id is not null and exists (
            select 1 from accounting_invoice ai
            where ai.id = ptp.invoice_id and ai.status = 'paid'
              and coalesce(ai.is_soft_deleted,false)=false)) as invoice_settled
  from promise_to_pay ptp
  where ptp.status in ('pending','broken','partial')
    and ptp.promise_date is not null
    and ptp.promise_date + p_grace < v_run
    and coalesce(ptp.created_by,'') <> 'mastercare_remittance_import';

  select count(*) filter (where paid_on_time >= amount),
         count(*) filter (where paid_on_time < amount and invoice_settled),
         count(*) filter (where paid_on_time > 0 and paid_on_time < amount and not invoice_settled),
         count(*) filter (where paid_on_time = 0 and not invoice_settled)
    into v_kept, v_late, v_partial, v_broken from _pp;

  if not p_dry_run then
    update promise_to_pay ptp set
      status = case when x.paid_on_time >= ptp.amount then 'kept'
                    when x.invoice_settled            then 'kept_late'
                    when x.paid_on_time > 0           then 'partial'
                    else 'broken' end,
      notes = coalesce(ptp.notes||' | ','')||'Resolved '||to_char(v_run,'YYYY-MM-DD')||': '
              || case when x.invoice_settled and x.paid_on_time < x.amount
                      then 'invoice settled after the promised date'
                      else '$'||to_char(x.paid_on_time,'FM999,999,990.00')||' of $'
                           ||to_char(ptp.amount,'FM999,999,990.00')||' received by '
                           ||to_char(ptp.promise_date + p_grace,'Mon DD') end,
      updated_at = now()
    from _pp x where x.id = ptp.id;

    update promise_to_pay set status='recorded',
      notes = coalesce(notes||' | ','')||'Remittance record, not a promise. Closed '||to_char(v_run,'YYYY-MM-DD')||'.',
      updated_at = now()
    where status='pending' and created_by='mastercare_remittance_import';
  end if;

  return jsonb_build_object('run_date',v_run,'dry_run',p_dry_run,
    'evaluated',(select count(*) from _pp),
    'kept',v_kept,'kept_late',v_late,'partial',v_partial,'broken',v_broken);
end $$;
