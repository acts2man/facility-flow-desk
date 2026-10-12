-- generate_disbursement_batch VERBATIM from production (pg_get_functiondef,
-- read 2026-10-12, md5 97c5cda80121b433f4de5f24d70241e8). Loaded and
-- md5-checked by scripts/verify-close-payout-functions-sql.sh. Do not edit.
CREATE OR REPLACE FUNCTION public.generate_disbursement_batch(p_period_start date, p_period_end date, p_llc_id text DEFAULT NULL::text, p_mark_paid boolean DEFAULT false, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_batch_id uuid; rec record; arec record;
  v_rate numeric; v_type text; v_llc text; v_facname text; v_name text;
  v_gross numeric; v_factor numeric; v_fac uuid;
  v_total numeric := 0; v_count int := 0; v_entries jsonb := '[]'::jsonb;
  v_seq int := 0; v_entry_id uuid;
  v_adj_sum numeric; v_adj_ids uuid[]; v_adj_lines jsonb;
  v_adj_total numeric := 0; v_applied int := 0; v_adj_only int := 0;
begin
  if p_period_start is null or p_period_end is null or p_period_start > p_period_end then
    return jsonb_build_object('ok',false,'error','invalid period');
  end if;

  if not p_dry_run then
    insert into disbursement_batch (period_start, period_end, llc_id, status)
    values (p_period_start, p_period_end, p_llc_id, 'draft') returning id into v_batch_id;
  end if;

  for rec in
    -- THE RATE AND ITS BASIS, from the shared definitions:
    -- public.payout_rate_at_home (the one #846 gave both payout screens) and
    -- public.payout_rate_type_at_home. Each returns EXACTLY ONE ROW per
    -- (worker, home): active rows only, aggregated before anything joins to
    -- them, falling back to the staff record. So these joins cannot fan out
    -- the day count, cannot read a TERMINATED role row, and cannot disagree
    -- with the screens that authorise this run.
    --
    -- Hoisted out of the loop on purpose. This used to be a per-iteration
    -- lookup; a set-returning helper called once per iteration would be work
    -- squared, so the days are aggregated first and the rate joined once.
    with worked as (
      select t.staff_id, t.facility_id, sum(coalesce(t.pay_days, 1.0))::numeric as days
      from timecard t
      where t.status='approved' and t.is_time_off=false and coalesce(t.pay_code,'regular')='regular'
        and t.work_date between p_period_start and p_period_end
      group by t.staff_id, t.facility_id
    )
    select w.staff_id, w.facility_id, w.days,
           r.pay_rate       as eff_rate,
           ty.pay_rate_type as eff_type,
           s.first_name||' '||s.last_name as eff_name
    from worked w
    left join staff s on s.id = w.staff_id
    left join public.payout_rate_at_home() r
           on r.staff_id = w.staff_id and r.facility_id = w.facility_id
    left join public.payout_rate_type_at_home() ty
           on ty.staff_id = w.staff_id and ty.facility_id = w.facility_id
    order by w.staff_id, w.facility_id
  loop
    v_rate := rec.eff_rate; v_type := rec.eff_type; v_name := rec.eff_name;

    if coalesce(v_type,'daily') <> 'daily' then continue; end if;

    select public.payout_paying_llc(rec.staff_id, rec.facility_id), f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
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
    -- ONE ROW PER WORKER, not one per primary role row. The direct join this
    -- replaces produced a loop iteration -- and therefore a disbursement_entry
    -- -- for EVERY matching row, so two active is_primary rows for one worker
    -- PAID THEM TWICE. Aggregated first, exactly like the rate: the primary
    -- home is the highest-paid active primary role row, ties broken by
    -- facility_id so the choice is deterministic.
    with primary_home as (
      select sra.staff_id,
             (array_agg(sra.facility_id
                        order by sra.pay_rate desc nulls last, sra.facility_id))[1] as facility_id
        from staff_role_assignment sra
       where sra.is_primary and sra.status='active' and sra.staff_id is not null
       group by sra.staff_id
    )
    select s.id as staff_id, s.first_name||' '||s.last_name as name, s.pay_frequency,
           ph.facility_id, r.pay_rate as rate
    from staff s
    join primary_home ph on ph.staff_id = s.id
    left join public.payout_rate_at_home() r
           on r.staff_id = s.id and r.facility_id = ph.facility_id
    left join public.payout_rate_type_at_home() ty
           on ty.staff_id = s.id and ty.facility_id = ph.facility_id
    where s.status='active' and ty.pay_rate_type = 'monthly'
    order by s.id
  loop
    select public.payout_paying_llc(rec.staff_id, rec.facility_id), f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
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

  -- ── PASS 3: ADJUSTMENT-ONLY LINES ─────────────────────────────────────────
  -- Passes 1 and 2 build a payment line only from APPROVED WORK. An adjustment
  -- then attaches to an existing line. So a caregiver with money owed to them at
  -- an LLC where they logged no approved days in this period had that money
  -- silently dropped: no line to attach to, the adjustment stayed unapplied, and
  -- it rolled forward forever. That is exactly the case an Extra Days Payout
  -- creates ("take the weekend, we'll pay you") — the person did not work, which
  -- is the entire point.
  --
  -- POSITIVE SUMS ONLY, deliberately. Money owed TO a contractor can always be
  -- paid on a zero-work line. Money owed BY them cannot be collected from a check
  -- that does not exist, so a net-negative orphan is left unapplied to roll
  -- forward to a period where they actually earn something. Those are reported
  -- under 'unpayable_deductions' rather than disappearing.
  for rec in
    select a.staff_id, a.llc_id, sum(a.amount) as adj_sum
      from staff_payroll_adjustment a
     where a.applied = false
       and a.period_start <= p_period_end
       and (p_llc_id is null or a.llc_id = p_llc_id)
       and not exists (
             select 1 from jsonb_to_recordset(v_entries) as r(staff_id uuid, llc text)
              where r.staff_id = a.staff_id and r.llc = a.llc_id)
     group by a.staff_id, a.llc_id
    having sum(a.amount) > 0
  loop
    select s.first_name||' '||s.last_name into v_name from staff s where s.id = rec.staff_id;

    -- Show it against a real home in that LLC so the line is readable on the
    -- payout screens: their own assigned home if it belongs to this LLC, else
    -- the home they hold a role at, else any active home of the LLC.
    select f.id, f.name into v_fac, v_facname
      from facility f
     where f.llc_id = rec.llc_id and coalesce(f.status,'active') = 'active'
     order by (f.id = (select assigned_facility_id from staff where id = rec.staff_id)) desc,
              (exists (select 1 from staff_role_assignment sra
                        where sra.staff_id = rec.staff_id and sra.facility_id = f.id
                          and sra.status = 'active')) desc,
              f.home_number
     limit 1;

    v_count := v_count + 1; v_adj_only := v_adj_only + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, v_fac, rec.llc_id, v_name, 'adjustment_only', null, 0, 0, 0, 0)
      returning id into v_entry_id;
    end if;

    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',v_name,'facility',v_facname,'llc',rec.llc_id,
      'basis','adjustment_only','rate',null,'days',0,'gross',0,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',0);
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
    'adjustment_only_entries',v_adj_only,
    'total_gross',round(v_total,2),
    'total_adjustments',round(v_adj_total,2),
    'total_net',round(v_total + v_adj_total,2),
    'adjustments_applied',v_applied,
    'negative_net_entries',(
      select coalesce(jsonb_agg(jsonb_build_object('staff',x.staff,'llc',x.llc,'gross',x.gross,'net',x.net)), '[]'::jsonb)
        from jsonb_to_recordset(v_entries) as x(staff text, llc text, gross numeric, net numeric)
       where x.net < 0),
    'unpayable_deductions',(
      select coalesce(jsonb_agg(jsonb_build_object(
               'staff', s.first_name||' '||s.last_name, 'llc', d.llc_id, 'amount', round(d.adj_sum,2),
               'note','no earnings at this LLC this period - rolls forward')), '[]'::jsonb)
        from (select a.staff_id, a.llc_id, sum(a.amount) as adj_sum
                from staff_payroll_adjustment a
               where a.applied = false and a.period_start <= p_period_end
                 and (p_llc_id is null or a.llc_id = p_llc_id)
                 and not exists (
                       select 1 from jsonb_to_recordset(v_entries) as r(staff_id uuid, llc text)
                        where r.staff_id = a.staff_id and r.llc = a.llc_id)
               group by a.staff_id, a.llc_id having sum(a.amount) <= 0) d
        join staff s on s.id = d.staff_id),
    'entries',v_entries);
end; $function$;
