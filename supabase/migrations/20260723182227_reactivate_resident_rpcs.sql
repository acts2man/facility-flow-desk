-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

-- Suggest a billing rate for a resident+payer from prior full-calendar-month invoices, with provenance
create or replace function public.suggest_billing_rate(p_resident_id uuid, p_payer_alias_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $fn$
declare v_ids uuid[]; v_rate numeric; v_src text; v_n int;
begin
  select array_agg(id) into v_ids from billing_profile
   where resident_id = p_resident_id and payer_alias_id = p_payer_alias_id and is_soft_deleted = false;
  if v_ids is null then
    return jsonb_build_object('rate', null, 'requires_manual_entry', true,
      'source', 'No prior billing profile for this payer.');
  end if;

  select count(*) into v_n from accounting_invoice
   where resident_id = p_resident_id and billing_profile_id = any(v_ids) and is_soft_deleted = false
     and period_start = date_trunc('month', period_start)::date
     and period_end   = (date_trunc('month', period_start) + interval '1 month - 1 day')::date;

  select total, 'Invoice ' || number || ' (' || period_start || ' to ' || period_end || ')'
    into v_rate, v_src
   from accounting_invoice
   where resident_id = p_resident_id and billing_profile_id = any(v_ids) and is_soft_deleted = false
     and period_start = date_trunc('month', period_start)::date
     and period_end   = (date_trunc('month', period_start) + interval '1 month - 1 day')::date
   order by period_end desc limit 1;

  if v_rate is null then
    return jsonb_build_object('rate', null, 'requires_manual_entry', true,
      'source', 'No full-month invoice history found. Enter the rate manually.');
  end if;
  return jsonb_build_object('rate', v_rate, 'requires_manual_entry', false,
    'source', v_src, 'full_month_invoices_found', v_n);
end $fn$;

grant execute on function public.suggest_billing_rate(uuid, uuid) to authenticated;


-- Reactivate a discharged resident. Atomic; supports dry-run preview.
-- p_profiles: jsonb array. Reactivate existing: {"billing_profile_id":"...","rate_amount":6500,"is_primary":true}
--             New payer:         {"payer_alias_id":"...","payer_name":"...","rate_amount":1200,"rate_type":"monthly"}
create or replace function public.reactivate_resident(
  p_resident_id uuid,
  p_move_in_date date,
  p_facility_id uuid,
  p_profiles jsonb default '[]'::jsonb,
  p_move_in_time time default null,
  p_bed_id uuid default null,
  p_notes text default null,
  p_dry_run boolean default true
) returns jsonb language plpgsql security definer set search_path to 'public' as $fn$
declare
  v_res record; v_llc text; v_fac_name text; v_stay_no int;
  v_prof jsonb; v_pid uuid; v_created int := 0; v_reactivated int := 0;
  v_actions jsonb := '[]'::jsonb; v_result jsonb;
begin
  -- Gate: admins and RSC (resident_services) only
  if not exists (
    select 1 from user_profile
     where id = auth.uid() and is_active = true
       and (is_admin = true or role in ('admin','app_manager') or department in ('admin','resident_services'))
  ) then
    raise exception 'Not authorized: reactivation requires an admin or resident services role.';
  end if;

  select * into v_res from resident where id = p_resident_id and is_soft_deleted = false;
  if not found then raise exception 'Resident not found.'; end if;
  if p_move_in_date is null then raise exception 'Move-in date is required.'; end if;

  select llc_id, name into v_llc, v_fac_name from facility where id = p_facility_id;
  if v_llc is null then raise exception 'Facility not found.'; end if;

  select coalesce(max(stay_number),0) + 1 into v_stay_no from resident_stay where resident_id = p_resident_id;

  begin
    -- Close prior stay(s)
    update resident_stay
       set is_current = false,
           discharge_date = coalesce(discharge_date, v_res.discharge_date),
           notes = coalesce(notes,'') || ' | closed by reactivation ' || p_move_in_date
     where resident_id = p_resident_id and is_current;

    -- Open new stay
    insert into resident_stay (resident_id, stay_number, move_in_date, move_in_time, facility_id,
                               llc_id, placement_type, is_current, created_by, notes)
    values (p_resident_id, v_stay_no, p_move_in_date, p_move_in_time, p_facility_id,
            v_llc, v_res.placement_type, true, auth.uid(), p_notes);

    -- Reactivate resident
    update resident
       set status = 'active', move_in_date = p_move_in_date, discharge_date = null,
           assigned_facility_id = p_facility_id, llc_id = v_llc
     where id = p_resident_id;

    -- Billing profiles
    for v_prof in select * from jsonb_array_elements(coalesce(p_profiles,'[]'::jsonb)) loop
      if (v_prof->>'billing_profile_id') is not null then
        v_pid := (v_prof->>'billing_profile_id')::uuid;
        update billing_profile
           set status='active', billing_active=true, recurring_enabled=coalesce((v_prof->>'recurring_enabled')::boolean, true),
               recurring_frequency=coalesce(v_prof->>'recurring_frequency', recurring_frequency, 'monthly'),
               rate_amount=coalesce((v_prof->>'rate_amount')::numeric, rate_amount),
               rate_type=coalesce(v_prof->>'rate_type', rate_type),
               start_date=p_move_in_date, end_date=null,
               next_invoice_date=coalesce((v_prof->>'next_invoice_date')::date, next_invoice_date),
               is_primary=coalesce((v_prof->>'is_primary')::boolean, is_primary),
               billing_setup_complete=true, hold_services=false
         where id = v_pid and resident_id = p_resident_id;
        v_reactivated := v_reactivated + 1;
        v_actions := v_actions || jsonb_build_object('action','reactivated_profile','billing_profile_id',v_pid);
      else
        insert into billing_profile (resident_id, payer_alias_id, payer_name, rate_type, rate_amount,
                                     status, billing_active, recurring_enabled, recurring_frequency,
                                     start_date, next_invoice_date, is_primary, billing_setup_complete)
        values (p_resident_id, (v_prof->>'payer_alias_id')::uuid, v_prof->>'payer_name',
                coalesce(v_prof->>'rate_type','monthly'), (v_prof->>'rate_amount')::numeric,
                'active', true, coalesce((v_prof->>'recurring_enabled')::boolean, true),
                coalesce(v_prof->>'recurring_frequency','monthly'),
                p_move_in_date, (v_prof->>'next_invoice_date')::date,
                coalesce((v_prof->>'is_primary')::boolean, false), true)
        returning id into v_pid;
        v_created := v_created + 1;
        v_actions := v_actions || jsonb_build_object('action','created_profile','billing_profile_id',v_pid,
                                                    'warning','New profile creation may trigger catch-up invoicing.');
      end if;
    end loop;

    v_result := jsonb_build_object(
      'ok', true, 'dry_run', p_dry_run,
      'resident', jsonb_build_object('id', p_resident_id,
        'name', coalesce(v_res.first_name,'') || ' ' || coalesce(v_res.last_name,''),
        'previous_status', v_res.status, 'new_status','active',
        'previous_move_in', v_res.move_in_date, 'new_move_in', p_move_in_date,
        'previous_discharge', v_res.discharge_date,
        'facility', v_fac_name, 'llc_id', v_llc),
      'stay_number', v_stay_no,
      'profiles_reactivated', v_reactivated, 'profiles_created', v_created,
      'actions', v_actions);

    if p_dry_run then
      raise exception 'DRYRUN:%', v_result::text;
    end if;
  exception when others then
    if SQLERRM like 'DRYRUN:%' then
      return substring(SQLERRM from 8)::jsonb;   -- writes rolled back, preview returned
    else
      raise;
    end if;
  end;

  return v_result;
end $fn$;

grant execute on function public.reactivate_resident(uuid, date, uuid, jsonb, time, uuid, text, boolean) to authenticated;
;
