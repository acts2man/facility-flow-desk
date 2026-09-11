-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.generate_disbursement_batch(p_period_start date, p_period_end date, p_llc_id text DEFAULT NULL::text, p_mark_paid boolean DEFAULT false, p_dry_run boolean DEFAULT true)
 RETURNS jsonb LANGUAGE plpgsql AS $fix$
declare
  v_batch_id uuid; rec record; arec record;
  v_rate numeric; v_type text; v_llc text; v_facname text; v_name text;
  v_gross numeric; v_factor numeric;
  v_total numeric := 0; v_count int := 0; v_entries jsonb := '[]'::jsonb;
  v_seq int := 0; v_entry_id uuid;
  v_adj_sum numeric; v_adj_ids uuid[]; v_adj_lines jsonb;
  v_adj_total numeric := 0; v_applied int := 0;
begin
  if p_period_start is null or p_period_end is null or p_period_start > p_period_end then
    return jsonb_build_object('ok',false,'error','invalid period');
  end if;

  if not p_dry_run then
    insert into disbursement_batch (period_start, period_end, llc_id, status)
    values (p_period_start, p_period_end, p_llc_id, 'draft') returning id into v_batch_id;
  end if;

  for rec in
    select t.staff_id, t.facility_id, sum(coalesce(t.pay_days, 1.0))::numeric as days
    from timecard t
    where t.status='approved' and t.is_time_off=false and coalesce(t.pay_code,'regular')='regular'
      and t.work_date between p_period_start and p_period_end
    group by t.staff_id, t.facility_id
  loop
    select coalesce(sra.pay_rate, s.pay_rate), coalesce(sra.pay_rate_type, s.pay_rate_type),
           s.first_name||' '||s.last_name
      into v_rate, v_type, v_name
    from staff s
    left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id
    where s.id = rec.staff_id;

    if coalesce(v_type,'daily') <> 'daily' then continue; end if;

    select f.llc_id, f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    v_gross := round(coalesce(v_rate,0) * rec.days, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, v_name, 'daily', v_rate, rec.days, v_gross, 0, v_gross)
      returning id into v_entry_id;
      if p_mark_paid then
        update timecard set status='paid', disbursement_batch_id=v_batch_id
        where staff_id=rec.staff_id and facility_id=rec.facility_id and status='approved'
          and is_time_off=false and coalesce(pay_code,'regular')='regular'
          and work_date between p_period_start and p_period_end;
      end if;
    end if;
    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',v_name,'facility',v_facname,'llc',v_llc,
      'basis','daily','rate',v_rate,'days',rec.days,'gross',v_gross,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',v_gross);
  end loop;

  for rec in
    select s.id as staff_id, s.first_name||' '||s.last_name as name, s.pay_frequency,
           sra.facility_id, coalesce(sra.pay_rate, s.pay_rate) as rate
    from staff s
    join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary and sra.status='active'
    where s.status='active' and coalesce(sra.pay_rate_type, s.pay_rate_type) = 'monthly'
  loop
    select f.llc_id, f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    v_factor := case rec.pay_frequency when 'semimonthly' then 0.5 when 'biweekly' then 12.0/26.0
                  when 'one_time' then 1 else 1 end;
    v_gross := round(coalesce(rec.rate,0) * v_factor, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, rec.name, 'monthly', rec.rate, null, v_gross, 0, v_gross)
      returning id into v_entry_id;
    end if;
    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',rec.name,'facility',v_facname,'llc',v_llc,
      'basis','monthly','rate',rec.rate,'factor',v_factor,'gross',v_gross,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',v_gross);
  end loop;

  for arec in
    select distinct on (r.staff_id, r.llc)
           r.seq, r.staff_id, r.llc, r.entry_id, r.gross
      from jsonb_to_recordset(v_entries)
        as r(seq int, entry_id uuid, staff_id uuid, llc text, gross numeric)
     where r.llc is not null and r.staff_id is not null
     order by r.staff_id, r.llc, r.gross desc, r.seq
  loop
    select coalesce(sum(a.amount), 0),
           coalesce(array_agg(a.id order by a.created_at, a.id), '{}'::uuid[]),
           coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'type', a.adjustment_type, 'amount', a.amount,
             'description', a.description, 'period_start', a.period_start,
             'period_end', a.period_end, 'taxable_1099', a.taxable_1099
           ) order by a.created_at, a.id), '[]'::jsonb)
      into v_adj_sum, v_adj_ids, v_adj_lines
      from staff_payroll_adjustment a
     where a.applied = false
       and a.staff_id = arec.staff_id
       and a.llc_id   = arec.llc
       and a.period_start <= p_period_end;

    if coalesce(array_length(v_adj_ids, 1), 0) = 0 then continue; end if;

    v_adj_total := v_adj_total + v_adj_sum;

    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'adjustments'], to_jsonb(round(v_adj_sum, 2)));
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'adjustment_lines'], v_adj_lines);
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'net'], to_jsonb(round(arec.gross + v_adj_sum, 2)));

    if not p_dry_run then
      update disbursement_entry
         set adjustments_total = round(v_adj_sum, 2),
             net_disbursement  = round(gross_disbursement + v_adj_sum, 2)
       where id = arec.entry_id;

      update staff_payroll_adjustment
         set applied = true, applied_at = now(), applied_batch_id = v_batch_id
       where id = any(v_adj_ids) and applied = false;

      v_applied := v_applied + coalesce(array_length(v_adj_ids, 1), 0);
    end if;
  end loop;

  if not p_dry_run then
    update disbursement_batch
       set total_gross = v_total, total_adjustments = round(v_adj_total, 2),
           total_net = round(v_total + v_adj_total, 2), entry_count = v_count
     where id = v_batch_id;
  end if;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'batch_id',v_batch_id,
    'period_start',p_period_start,'period_end',p_period_end,'llc_id',p_llc_id,
    'entry_count',v_count,
    'total_gross',round(v_total,2),
    'total_adjustments',round(v_adj_total,2),
    'total_net',round(v_total + v_adj_total,2),
    'adjustments_applied',v_applied,
    'negative_net_entries',(
      select coalesce(jsonb_agg(jsonb_build_object('staff',x.staff,'llc',x.llc,'gross',x.gross,'net',x.net)), '[]'::jsonb)
        from jsonb_to_recordset(v_entries) as x(staff text, llc text, gross numeric, net numeric)
       where x.net < 0),
    'entries',v_entries);
end; $fix$;
