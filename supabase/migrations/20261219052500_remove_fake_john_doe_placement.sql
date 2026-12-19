-- Remove the fake test placement "john doe" (lead + resident + bed occupancy + billing setup +
-- placement payout + the alerts and tasks it created). Requested by leadership 2026-12-18.
-- Exact ids only. If anything real is attached (a payment, a collection case, a payout payment ...)
-- or the rows no longer look like the test records, the whole block does nothing and warns.
-- Any error also leaves everything untouched (warning only), so this can never stop a deploy.
do $$
declare
  v_res   constant uuid := '519833a7-8fe6-4752-8a6a-4aac2e369ff1';
  v_lead  constant uuid := '2b6e49bd-d720-493b-bec8-f069bb42c66f';
  v_asg   constant uuid := 'd52e5d6f-a7ba-4365-9e35-bc009fe3f5ee';
  v_bed   constant uuid := '9ebf9aad-a180-408e-8952-98d279cf0de3';
  v_bp    constant uuid := 'a1821174-1a16-4a4e-9d10-3023ba8c9a03';
  v_inv   constant uuid := '99710c71-7b37-4be0-9281-e8c3f8c8928b';
  v_alert constant uuid := '0e7722c2-6735-4aa0-912c-b3e3d3139a2b';
  v_tasks constant uuid[] := array[
    'c68fa54b-fa50-46c6-9faf-f185fa5365a4','3d625d4d-c5b9-4774-8638-6a14eb2d1efb',
    'ffd12fc0-ed2b-4413-8ea6-3a2cb353aecb','54f8fcd7-f939-475b-8666-3ba4418cf949',
    '38787577-33ca-4b9d-89e3-eef8aad3489e','5b431a92-a8bd-43d6-8f48-b3d427eb0aa5']::uuid[];
  n int;
  v_pay uuid[];
begin
  begin
    -- 1. The rows must still be the test records.
    if not exists (select 1 from resident where id = v_res and lower(btrim(first_name)) = 'john'
                   and lower(btrim(last_name)) = 'doe' and status = 'active') then
      raise warning 'john doe cleanup skipped: resident not found or no longer the test record';
      return;
    end if;
    if not exists (select 1 from lead where id = v_lead and lower(btrim(first_name)) = 'john'
                   and lower(btrim(last_name)) = 'doe' and converted_resident_id = v_res) then
      raise warning 'john doe cleanup skipped: lead not found or not linked to the test resident';
      return;
    end if;
    if (select count(*) from assignment where resident_id = v_res) <> 1
       or not exists (select 1 from assignment where id = v_asg and bed_id = v_bed)
       or (select count(*) from billing_profile where resident_id = v_res) <> 1
       or not exists (select 1 from billing_profile where id = v_bp)
       or (select count(*) from accounting_invoice where resident_id = v_res) <> 1
       or not exists (select 1 from accounting_invoice where id = v_inv and status = 'open'
                      and total = 5166.67) then
      raise warning 'john doe cleanup skipped: billing or bed rows differ from what was reviewed';
      return;
    end if;

    -- 2. Nothing real may be attached anywhere (every no-action / restrict reference).
    select (select count(*) from accounting_payment where resident_id = v_res or invoice_id = v_inv)
         + (select count(*) from collection_case where resident_id = v_res)
         + (select count(*) from collection_effort where resident_id = v_res or invoice_id = v_inv)
         + (select count(*) from collection_payment_plan where resident_id = v_res)
         + (select count(*) from collections_reminder_log where invoice_id = v_inv)
         + (select count(*) from invoice_delivery_log where invoice_id = v_inv)
         + (select count(*) from invoice_pending_payment where invoice_id = v_inv)
         + (select count(*) from invoice_pay_link where invoice_id = v_inv)
         + (select count(*) from returned_payment_event where invoice_id = v_inv)
         + (select count(*) from mastercare_remittance where matched_invoice_id = v_inv)
         + (select count(*) from accounting_invoice where applied_to_invoice_id = v_inv)
         + (select count(*) from pcp_home_gap where resident_id = v_res)
         + (select count(*) from pni_payment where resident_id = v_res)
         + (select count(*) from resident_cash_refund where resident_id = v_res)
         + (select count(*) from weekly_insurance_check where resident_id = v_res)
         + (select count(*) from resident_autopay where billing_profile_id = v_bp)
         + (select count(*) from autopay_enroll_link where billing_profile_id = v_bp)
         + (select count(*) from resident_hold_event where billing_profile_id = v_bp)
      into n;
    if n <> 0 then
      raise warning 'john doe cleanup skipped: % real record(s) are attached', n;
      return;
    end if;
    select coalesce(array_agg(id), '{}') into v_pay from placement_payout
      where resident_id = v_res or lead_id = v_lead;
    if exists (select 1 from placement_payout_payment where payout_id = any (v_pay))
       or exists (select 1 from placement_payout_line where payout_id = any (v_pay)
                  and (check_register_id is not null or contractor_payment_id is not null))
       or exists (select 1 from placement_company_item where payout_id = any (v_pay)
                  and (check_register_id is not null or contractor_payment_id is not null)) then
      raise warning 'john doe cleanup skipped: a placement payout has a recorded payment';
      return;
    end if;

    -- 3. Alerts and tasks the fake placement created.
    delete from task where id = any (v_tasks)
      and task_type = 'mc_lt_followup' and description ilike '%/leads/2b6e49bd%'
       or id = any (v_tasks) and task_type = 'mc_lt_followup' and description ilike '%john%doe%';
    delete from system_alert where resident_id = v_res or id = v_alert;

    -- 4. Placement payout owed for the fake move-in.
    delete from placement_payout where id = any (v_pay);

    -- 5. Billing setup, occupancy and bed.
    delete from invoice_line_item where invoice_id = v_inv;
    delete from accounting_invoice where id = v_inv;
    delete from billing_profile where id = v_bp;
    delete from assignment where id = v_asg;
    update bed set status = 'vacant'
      where id = v_bed and not exists (select 1 from assignment a where a.bed_id = v_bed
                                       and a.status = 'active');

    -- 6. The people records (stays, notes, documents, lead history and track go with them).
    delete from lead where id = v_lead;
    delete from resident where id = v_res;
    -- the lead/resident links can re-trigger the payout sync; sweep once more.
    delete from placement_payout where resident_id = v_res or lead_id = v_lead;

    raise notice 'john doe cleanup done';
  exception when others then
    raise warning 'john doe cleanup rolled back, nothing removed: %', sqlerrm;
  end;
end $$;
