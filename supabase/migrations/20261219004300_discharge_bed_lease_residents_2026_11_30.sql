-- Discharge the remaining active bed lease residents as of 2026-11-30.
--
-- Leadership decision (2026-12-18): every remaining active bed lease resident is
-- discharged effective 2026-11-30, discharge note "Permanently transferring to the
-- bed lease facility as of November 30, 2026 per MasterCare". The one active
-- resident at the Room and Board home (Dorothy Hisatake - Room and Board) is NOT a
-- bed lease resident and is left exactly as he is; this file never names his row.
--
-- How: the CRM's own discharge path, public.discharge_resident(), once per
-- resident, with the same arguments the Discharge dialog on the resident page
-- sends (date, type, bill-through = date, reason). That function and its triggers
-- end the assignment, free the bed, deactivate and end-date the billing profiles,
-- set status / discharge fields, close holds, resolve the resident's open alerts,
-- open the accounting "Verify final billing" task, and stop bed lease payouts after
-- the discharge date. Then, as the Discharge dialog's audit step does, one
-- billing_audit_log row per resident and per profile it deactivated (performed by
-- "System"), and the resident's current stay row is closed with the same date and
-- note.
--
-- Guards:
--   * Exact resident ids only. A row is touched only while it is still active (not
--     discharged / deceased), not soft deleted, and placement_type = 'bed_lease';
--     otherwise it is skipped (re-running this file is a no-op).
--   * Money: if discharge_resident would CREATE any invoice for these residents,
--     the whole file fails and nothing is written. (Read before writing: every
--     MasterCare Long-Term profile here is already invoiced through 2026-11-30, and
--     private pay / charity profiles are skipped at discharge, so none is expected.)
--   * Invoices already issued or paid are not changed: the file asserts that every
--     existing invoice row of these residents is identical before and after.

do $$
declare
  c_date   constant date := date '2026-11-30';
  c_type   constant text := 'transferred';
  c_note   constant text := 'Permanently transferring to the bed lease facility as of November 30, 2026 per MasterCare';
  c_ids    constant uuid[] := array[
    '0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63',  -- WH, Gian Senior Living
    'f0b358ee-ca78-4800-8661-9417001b4711',  -- LS, Gian Senior Living
    '9ed17829-c287-4ec0-9f58-4b3add70c02a',  -- DA, Good Hope Care Home
    'e39c64ef-ba7f-492e-b296-20ebed86141b',  -- JL, Senior Guest Home
    '21b2851a-c4b2-4554-a9ab-a342bb8961bc',  -- SD, Share The Care
    '195624ba-0a7f-4f68-ae69-a51190db44d3',  -- OS, Share The Care
    '3f781412-9680-44b8-b7ae-d371ef13d48b',  -- MD, Sherry's RCFE - Wildrose
    '18294945-0185-4500-8f23-df8465e6cb38',  -- SB, Sumerlin Guest Home
    'ed450ad8-5319-4bee-a13d-0c2faa018fe0'   -- RS, Sumerlin Guest Home
  ]::uuid[];
  v_id         uuid;
  v_res        record;
  v_prof       record;
  v_result     jsonb;
  v_before     jsonb;
  v_inv_before text;
  v_inv_after  text;
  v_inv_count0 int;
  v_inv_count1 int;
  v_done       int := 0;
  v_skipped    int := 0;
begin
  select count(*), md5(coalesce(string_agg(i::text, '|' order by i.id), ''))
    into v_inv_count0, v_inv_before
    from public.accounting_invoice i where i.resident_id = any(c_ids);

  foreach v_id in array c_ids loop
    select * into v_res from public.resident r where r.id = v_id for update;

    if not found
       or v_res.status in ('discharged', 'deceased')
       or coalesce(v_res.is_soft_deleted, false)
       or coalesce(v_res.placement_type, '') <> 'bed_lease' then
      raise notice 'skip %: not an active bed lease resident (status %, placement %)',
        v_id, v_res.status, v_res.placement_type;
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- Profiles the discharge is about to close (for the audit rows, as the dialog does).
    select coalesce(jsonb_agg(jsonb_build_object('id', bp.id, 'payer_name', bp.payer_name, 'status', bp.status,
             'billing_active', bp.billing_active, 'end_date', bp.end_date, 'payer_alias_id', bp.payer_alias_id)), '[]'::jsonb)
      into v_before
      from public.billing_profile bp
     where bp.resident_id = v_id and bp.status = 'active';

    v_result := public.discharge_resident(v_id, c_date, c_type, c_date, c_note);

    if coalesce((v_result->>'success')::boolean, false) is not true then
      raise exception 'discharge_resident failed for %: %', v_id, v_result;
    end if;
    if exists (select 1 from jsonb_array_elements(coalesce(v_result->'invoices', '[]'::jsonb)) e
                where coalesce((e->'result'->>'created')::boolean, false)) then
      raise exception 'discharge of % would create a final invoice (%); stopping, nothing written', v_id, v_result->'invoices';
    end if;

    -- Close the current stay with the same date and note.
    update public.resident_stay s
       set discharge_date = c_date, discharge_reason = c_note, is_current = false, updated_at = now()
     where s.resident_id = v_id and s.is_current;

    -- Audit rows, same shape as src/lib/dischargeAudit.js, attributed to System.
    insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, performed_by, performed_at, notes, field_changes)
    values (v_id::text, 'Resident', v_id::text, 'discharged', 'System', now(),
      format('Resident discharged %s — type: %s — reason: %s — status %s → %s — %s billing profile(s) deactivated — no final invoice generated.',
             c_date, c_type, c_note, v_res.status, v_result->>'status_set', v_result->>'profiles_deactivated'),
      jsonb_build_object(
        'status',           jsonb_build_object('old', v_res.status, 'new', v_result->>'status_set'),
        'discharge_date',   jsonb_build_object('old', null, 'new', c_date),
        'discharge_type',   jsonb_build_object('old', null, 'new', c_type),
        'discharge_reason', jsonb_build_object('old', null, 'new', c_note))::text);

    for v_prof in select * from jsonb_array_elements(v_before) loop
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, performed_by, performed_at, notes, field_changes)
      values (v_id::text, 'BillingProfile', v_prof.value->>'id', 'edited', 'System', now(),
        format('Billing profile deactivated by discharge — payer: %s. End date set to %s; status active → inactive; billing stopped.',
               coalesce(v_prof.value->>'payer_name', 'Unnamed payer'), c_date),
        jsonb_build_object(
          'status',         jsonb_build_object('old', v_prof.value->'status', 'new', 'inactive'),
          'billing_active', jsonb_build_object('old', v_prof.value->'billing_active', 'new', false),
          'end_date',       jsonb_build_object('old', v_prof.value->'end_date', 'new', c_date),
          'payer_alias_id', v_prof.value->'payer_alias_id')::text);
    end loop;

    raise notice 'discharged %: %', v_id, v_result;
    v_done := v_done + 1;
  end loop;

  select count(*), md5(coalesce(string_agg(i::text, '|' order by i.id), ''))
    into v_inv_count1, v_inv_after
    from public.accounting_invoice i where i.resident_id = any(c_ids);
  if v_inv_count1 <> v_inv_count0 or v_inv_after <> v_inv_before then
    raise exception 'invoices of these residents changed (% -> % rows); stopping, nothing written', v_inv_count0, v_inv_count1;
  end if;

  raise notice 'bed lease discharge 2026-11-30: % discharged, % skipped', v_done, v_skipped;
end $$;
