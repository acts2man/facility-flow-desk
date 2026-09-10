-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- 1. allow a truthful "nothing overdue" bucket
alter table collection_case drop constraint if exists collection_case_aging_bucket_check;
alter table collection_case add constraint collection_case_aging_bucket_check
  check (aging_bucket is null or aging_bucket = any (array['current','0-30','31-60','61-90','91-120','120+']));

-- 2. rebuild the automation: (a) match ANY non-closed case so payment_plan /
--    promise_to_pay residents no longer crash the insert, (b) add a stand-down
--    pass that closes or de-escalates cases with nothing overdue, (c) per-resident
--    exception trapping so one bad row can never kill the whole nightly run.
create or replace function public.run_collections_automation()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $fix$
declare
  v_today        date := (now() at time zone 'America/Los_Angeles')::date;
  v_created      int := 0;
  v_updated      int := 0;
  v_stood_down   int := 0;
  v_closed       int := 0;
  v_residents    int := 0;
  v_invoices     int := 0;
  v_errors       jsonb := '[]'::jsonb;
  v_handled      uuid[] := '{}';
  v_existing_id  uuid;
  v_existing_st  text;
  v_days         int;
  v_bucket       text;
  v_priority     text;
  v_bal          numeric;
  v_next_due     date;
  r              record;
  c              record;
begin
  -------------------------------------------------------------------
  -- PASS 1: residents WITH overdue invoices -> create / update case
  -------------------------------------------------------------------
  for r in
    with inv as (
      select ai.id, ai.resident_id, ai.llc_id, ai.facility_id, ai.payer_alias_id,
             coalesce(ai.balance,0) as balance,
             ai.date::date as inv_date,
             case
               when ai.terms ilike 'net_15' then 15
               when ai.terms ilike 'net_30' then 30
               when ai.terms ilike 'net_45' then 45
               else case
                      when pa.canonical ilike '%recuperative%' then 45
                      when pa.payment_terms_days is not null then pa.payment_terms_days
                      else 30
                    end
             end as terms_days,
             coalesce(pa.grace_period_days,5) as grace_days,
             coalesce(pa.alias,'Unknown Payer') as payer_name
      from accounting_invoice ai
      left join payer_alias pa on pa.id = ai.payer_alias_id
      where ai.resident_id is not null
        and ai.date is not null
        and (ai.status is null or ai.status not in ('paid','void','voided'))
        and ai.invoice_type is distinct from 'credit_memo'
        and coalesce(ai.balance,0) > 0
        and coalesce(ai.is_soft_deleted,false) = false
        and (ai.collections_hold_until is null or ai.collections_hold_until < v_today)
    ),
    overdue as (
      select inv.*, (inv.inv_date + (inv.terms_days + inv.grace_days)) as computed_due_date
      from inv
      where (inv.inv_date + (inv.terms_days + inv.grace_days)) < v_today
    ),
    ranked as (
      select o.*, row_number() over (partition by o.resident_id
             order by o.computed_due_date asc, o.id asc) as rn
      from overdue o
    ),
    per_resident as (
      select o.resident_id, sum(o.balance) as total_balance,
             min(o.computed_due_date) as oldest_due_date, count(*) as invoice_count
      from overdue o group by o.resident_id
    )
    select pr.resident_id, pr.total_balance, pr.oldest_due_date, pr.invoice_count,
           oldest.llc_id, oldest.facility_id, oldest.payer_alias_id, oldest.payer_name
    from per_resident pr
    join ranked oldest on oldest.resident_id = pr.resident_id and oldest.rn = 1
  loop
    begin
      v_residents := v_residents + 1;
      v_invoices  := v_invoices + r.invoice_count;
      v_handled   := v_handled || r.resident_id;

      v_days := v_today - r.oldest_due_date;
      v_bucket := case
        when v_days <= 30  then '0-30'
        when v_days <= 60  then '31-60'
        when v_days <= 90  then '61-90'
        when v_days <= 120 then '91-120'
        else '120+' end;
      v_priority := case
        when v_bucket = '0-30'  then case when r.total_balance > 5000 then 'high' else 'medium' end
        when v_bucket = '31-60' then 'high'
        else 'critical' end;

      -- ANY non-closed case for this resident (was: status='active' only,
      -- which is what caused uq_open_case_per_resident violations)
      select cc.id, cc.status into v_existing_id, v_existing_st
      from collection_case cc
      where cc.resident_id = r.resident_id
        and cc.status <> 'closed'
      order by cc.created_at desc nulls last, cc.id desc
      limit 1;

      if v_existing_id is null then
        insert into collection_case (
          resident_id, llc_id, facility_id, payer_alias_id, payer_name,
          status, priority, aging_bucket, balance_due, oldest_due_date,
          opened_at, last_activity_at, notes)
        values (
          r.resident_id, r.llc_id, r.facility_id, r.payer_alias_id, r.payer_name,
          'active', v_priority, v_bucket, r.total_balance, r.oldest_due_date,
          now(), now(),
          'Auto-created by collections automation on ' || to_char(v_today,'YYYY-MM-DD'));
        v_created := v_created + 1;
      else
        update collection_case
           set balance_due     = r.total_balance,
               oldest_due_date = r.oldest_due_date,
               aging_bucket    = v_bucket,
               -- human-set workflow statuses keep their human-set priority
               priority        = case when v_existing_st = 'active' then v_priority else priority end,
               updated_at      = now()
         where id = v_existing_id;
        v_updated := v_updated + 1;
      end if;
    exception when others then
      v_errors := v_errors || jsonb_build_object(
        'phase','overdue','resident_id',r.resident_id,'error',sqlerrm);
    end;
  end loop;

  -------------------------------------------------------------------
  -- PASS 2: open cases with NOTHING overdue -> close or stand down
  -------------------------------------------------------------------
  for c in
    select cc.id, cc.resident_id, cc.status
    from collection_case cc
    where cc.status <> 'closed'
      and not (cc.resident_id = any (v_handled))
  loop
    begin
      select coalesce(sum(coalesce(ai.balance,0)),0),
             min(ai.date::date + (
               case
                 when ai.terms ilike 'net_15' then 15
                 when ai.terms ilike 'net_30' then 30
                 when ai.terms ilike 'net_45' then 45
                 else case
                        when pa.canonical ilike '%recuperative%' then 45
                        when pa.payment_terms_days is not null then pa.payment_terms_days
                        else 30
                      end
               end + coalesce(pa.grace_period_days,5)))
        into v_bal, v_next_due
      from accounting_invoice ai
      left join payer_alias pa on pa.id = ai.payer_alias_id
      where ai.resident_id = c.resident_id
        and ai.date is not null
        and (ai.status is null or ai.status not in ('paid','void','voided'))
        and ai.invoice_type is distinct from 'credit_memo'
        and coalesce(ai.balance,0) > 0
        and coalesce(ai.is_soft_deleted,false) = false;

      if coalesce(v_bal,0) <= 0 then
        update collection_case
           set status       = 'closed',
               closed_at    = now(),
               balance_due  = 0,
               aging_bucket = null,
               notes        = coalesce(notes || E'\n','') ||
                              'Auto-closed ' || to_char(v_today,'YYYY-MM-DD') ||
                              ' — no open invoices remaining.',
               updated_at   = now()
         where id = c.id;
        v_closed := v_closed + 1;
      else
        update collection_case
           set balance_due     = v_bal,
               oldest_due_date = v_next_due,
               aging_bucket    = 'current',
               priority        = case when c.status = 'active' then 'low' else priority end,
               updated_at      = now()
         where id = c.id;
        v_stood_down := v_stood_down + 1;
      end if;
    exception when others then
      v_errors := v_errors || jsonb_build_object(
        'phase','standdown','case_id',c.id,'error',sqlerrm);
    end;
  end loop;

  return jsonb_build_object(
    'success',             jsonb_array_length(v_errors) = 0,
    'as_of_date',          v_today,
    'residents_evaluated', v_residents,
    'invoices_considered', v_invoices,
    'cases_created',       v_created,
    'cases_updated',       v_updated,
    'cases_stood_down',    v_stood_down,
    'cases_closed',        v_closed,
    'errors',              v_errors,
    'ran_at',              now());
end $fix$;
