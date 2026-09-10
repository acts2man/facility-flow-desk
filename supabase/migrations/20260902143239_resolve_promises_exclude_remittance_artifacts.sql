-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function resolve_promises_to_pay(
  p_run_date date default null, p_grace int default 3, p_dry_run boolean default true
)
returns jsonb language plpgsql security definer as $$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_kept int := 0; v_broken int := 0; v_partial int := 0;
begin
  create temp table _pp on commit drop as
  select ptp.id, ptp.amount, ptp.promise_date,
         coalesce((
           select sum(p.amount) from accounting_payment p
           where coalesce(p.is_soft_deleted,false)=false
             and p.payment_date >= ptp.created_at::date
             and p.payment_date <= ptp.promise_date + p_grace
             and ((ptp.invoice_id is not null and p.invoice_id = ptp.invoice_id)
               or (ptp.invoice_id is null and exists (
                     select 1 from accounting_invoice ai
                     where ai.id = p.invoice_id and ai.resident_id = ptp.resident_id
                       and ai.payer_alias_id = ptp.payer_alias_id)))
         ),0) as paid
  from promise_to_pay ptp
  where ptp.status = 'pending'
    and ptp.promise_date is not null
    and ptp.promise_date + p_grace < v_run
    -- Rows written by the remittance matcher are NOT promises. The matcher
    -- creates one per confirmed line to record money MasterCare already sent.
    -- Nobody promised anything, so nobody can break it.
    and coalesce(ptp.created_by,'') <> 'mastercare_remittance_import';

  select count(*) filter (where paid >= amount),
         count(*) filter (where paid > 0 and paid < amount),
         count(*) filter (where paid = 0)
    into v_kept, v_partial, v_broken from _pp;

  if not p_dry_run then
    update promise_to_pay ptp set
      status = case when x.paid >= ptp.amount then 'kept'
                    when x.paid > 0           then 'partial' else 'broken' end,
      notes = coalesce(ptp.notes||' | ','')||'Resolved '||to_char(v_run,'YYYY-MM-DD')
              ||': $'||to_char(x.paid,'FM999,999,990.00')||' of $'
              ||to_char(ptp.amount,'FM999,999,990.00')||' received by '
              ||to_char(ptp.promise_date + p_grace,'Mon DD'),
      updated_at = now()
    from _pp x where x.id = ptp.id;

    -- Close out the matcher's bookkeeping rows so they stop masquerading as
    -- 342 outstanding promises worth $1.6M on every screen that counts them.
    update promise_to_pay set status = 'recorded',
      notes = coalesce(notes||' | ','')||'Remittance record, not a promise. Closed '||to_char(v_run,'YYYY-MM-DD')||'.',
      updated_at = now()
    where status = 'pending' and created_by = 'mastercare_remittance_import';
  end if;

  return jsonb_build_object('run_date',v_run,'grace_days',p_grace,'dry_run',p_dry_run,
    'evaluated',(select count(*) from _pp),'kept',v_kept,'partial',v_partial,'broken',v_broken,
    'remittance_records_closed',(select count(*) from promise_to_pay
       where status='pending' and created_by='mastercare_remittance_import'));
end $$;
