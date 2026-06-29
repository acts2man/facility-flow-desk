CREATE OR REPLACE FUNCTION public.refresh_collection_cases(p_days_overdue integer DEFAULT 30, p_run_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  c collection_case%rowtype;
  rec record;
  v_bal numeric; v_oldest date; v_fac uuid; v_days int; v_bucket text;
  v_opened int := 0; v_updated int := 0; v_closed int := 0;
  v_results jsonb := '[]'::jsonb;
begin
  for c in select * from collection_case where status <> 'closed' loop
    select sum(i.balance), min(i.due_date),
           (array_agg(i.facility_id) filter (where i.facility_id is not null))[1]
      into v_bal, v_oldest, v_fac
    from accounting_invoice i
    where i.resident_id = c.resident_id
      and coalesce(i.llc_id,'') = coalesce(c.llc_id,'')
      and coalesce(i.status,'') <> 'void' and coalesce(i.balance,0) > 0;

    if coalesce(v_bal,0) <= 0 then
      if not p_dry_run then
        update collection_case set status='closed', closed_at=now(), balance_due=0 where id = c.id;
      end if;
      v_closed := v_closed + 1;
    else
      v_days := v_run - v_oldest;
      v_bucket := case when v_days<=30 then '0-30' when v_days<=60 then '31-60'
                       when v_days<=90 then '61-90' when v_days<=120 then '91-120' else '120+' end;
      if not p_dry_run then
        update collection_case set balance_due=v_bal, oldest_due_date=v_oldest,
          aging_bucket=v_bucket, facility_id=coalesce(v_fac,facility_id) where id=c.id;
      end if;
      v_updated := v_updated + 1;
    end if;
  end loop;

  for rec in
    select i.resident_id, coalesce(i.llc_id,'') as llc_key, max(i.llc_id) as llc_id,
           (array_agg(i.facility_id) filter (where i.facility_id is not null))[1] as facility_id,
           sum(i.balance) as total_balance, min(i.due_date) as oldest_due
    from accounting_invoice i
    where coalesce(i.status,'') <> 'void' and coalesce(i.balance,0) > 0
    group by i.resident_id, coalesce(i.llc_id,'')
    having min(i.due_date) <= v_run - p_days_overdue
  loop
    if exists (select 1 from collection_case
               where resident_id=rec.resident_id and coalesce(llc_id,'')=rec.llc_key and status<>'closed') then
      continue;
    end if;
    v_days := v_run - rec.oldest_due;
    v_bucket := case when v_days<=30 then '0-30' when v_days<=60 then '31-60'
                     when v_days<=90 then '61-90' when v_days<=120 then '91-120' else '120+' end;
    if not p_dry_run then
      insert into collection_case (resident_id, llc_id, facility_id, balance_due, oldest_due_date,
        aging_bucket, status, priority)
      values (rec.resident_id, nullif(rec.llc_id,''), rec.facility_id, rec.total_balance, rec.oldest_due,
        v_bucket, 'active',
        case when v_days>90 then 'critical' when v_days>60 then 'high' else 'medium' end);
    end if;
    v_opened := v_opened + 1;
    v_results := v_results || jsonb_build_object('resident_id',rec.resident_id,'llc_id',rec.llc_id,
      'balance_due',rec.total_balance,'oldest_due',rec.oldest_due,'aging',v_bucket);
  end loop;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'run_date',v_run,
    'threshold_days',p_days_overdue,'opened',v_opened,'updated',v_updated,'closed',v_closed,
    'opened_cases',v_results);
end; $function$
