-- QuickBooks legacy import, Love and Serenity Home Care (CRM LLC-0008, home #2): one former resident, D.P., who is in
-- QuickBooks and on the Trello home board but not in the CRM. Batch QB-LEGACY-2026-12-LLC0008-TRELLO-B01.
--   D.P.: new INACTIVE legacy resident (placeholder initials; the real name, date of birth and QuickBooks notes are
--   filled afterwards by one exact-id update, so they never appear in this public repository), stay history #1 at
--   home #2 (11/26/2025 - 12/31/2025, from the QuickBooks billing span), one ended MasterCare Recuperative profile,
--   3 historical invoices $7,497.20 (5 lines, two $100 MasterCare late fees), 3 MasterCare ACH payments $7,497.20,
--   open balance $0.00.
-- Nothing here bills, schedules or emails: the profile is status 'ended', billing_active false, recurring false;
-- invoices are is_legacy_import, inserted with amount_paid / balance / status already final. No assignment, bed or
-- occupancy row is written. The block is GUARDED and all-or-nothing: the resident id, the name fingerprint, the
-- invoice numbers and the QuickBooks payment ids must all be new, and every total is checked after writing. Any
-- mismatch rolls the block back and leaves a WARNING, so this migration cannot fail the deploy and re-running it
-- writes nothing.
-- Proof: rolled-back run on a local Postgres 16 copy (kept with the import working files), applied twice.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-TRELLO-B01';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := '935c9dfb-d519-41d3-8683-27729bc38741';
  v_stay uuid := '09b32f94-3cb5-4ee0-ac0a-00fdfef53687';
  v_bp uuid := '251fe4f3-0e19-4e08-83e0-a8cdb25123b6';
  v_note uuid := '63fa51de-2de4-449e-9366-50560d8eb4f0';
  v_pa uuid := '4ed10c09-bb96-4097-a3a7-c1602e15a875';
  v_cu uuid := 'e1714c99-35bc-4215-a5e0-0d79ea661e1a';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Love and Serenity Home Care QB customer 317';
  j_inv jsonb := '[
    {"leg":"100265","num":"100265-DP","dt":"2025-12-02","due":"2026-01-16","ps":"2025-11-26","pe":"2025-11-30","tot":1113.50,"qid":"3983"},
    {"leg":"100268","num":"100268-DP","dt":"2025-12-15","due":"2026-01-29","ps":"2025-12-01","pe":"2025-12-15","tot":3140.50,"qid":"4006"},
    {"leg":"100276","num":"100276-DP","dt":"2025-12-31","due":"2026-02-14","ps":"2025-12-16","pe":"2025-12-31","tot":3243.20,"qid":"4088"}]'::jsonb;
  j_line jsonb := '[
    {"leg":"100265","d":"Board & Care 11/26/2025 - 11/30/2025 (5 days at $202.70)","ct":"room_and_board","q":5,"u":202.70,"a":1013.50,"ps":"2025-11-26","pe":"2025-11-30"},
    {"leg":"100265","d":"Late fee (applied Jan 17, 2026)","ct":"other","q":1,"u":100.00,"a":100.00,"ps":"2025-11-26","pe":"2025-11-30"},
    {"leg":"100268","d":"Board & Care 12/01/2025 - 12/15/2025 (15 days at $202.70)","ct":"room_and_board","q":15,"u":202.70,"a":3040.50,"ps":"2025-12-01","pe":"2025-12-15"},
    {"leg":"100268","d":"Late fee (applied Jan 30, 2026)","ct":"other","q":1,"u":100.00,"a":100.00,"ps":"2025-12-01","pe":"2025-12-15"},
    {"leg":"100276","d":"Board & Care 12/16/2025 - 12/31/2025 (16 days at $202.70)","ct":"room_and_board","q":16,"u":202.70,"a":3243.20,"ps":"2025-12-16","pe":"2025-12-31"}]'::jsonb;
  j_pay jsonb := '[
    {"qb":"4148","leg":"100265","a":1113.50,"d":"2026-02-11"},
    {"qb":"4149","leg":"100268","a":3140.50,"d":"2026-02-11"},
    {"qb":"4150","leg":"100276","a":3243.20,"d":"2026-02-11"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='d.|p.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name))='57b1789a1fd745e2f230fd04adf17c2b') then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.status<>'void' and (a.number = x.num or (a.llc_id=v_llc and (a.number = x.leg or a.legacy_qb_invoice_number in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'D.', 'P.', '1901-01-01', 'd.|p.|1901-01-01', 'discharged', v_llc, '2025-11-26', '2025-12-31',
          'Former resident, created from the QuickBooks legacy import. Dates are the QuickBooks billing span (last billed day 12/31/2025).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-11-26', '2025-12-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008). Home #2 and move-in 11/26/2025 from the QuickBooks customer notes; end date = last billed day in QuickBooks.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'MasterCare Recuperative', 'mastercare_recuperative', 'recuperative', 'daily', 202.70, 'net_45', '2025-11-26', '2025-12-31', 'ended', false, false, true, now(),
          'Historical profile from QuickBooks legacy import (Love and Serenity Home Care). Daily rate 202.70 per QuickBooks. Never billed by the CRM.');

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,v_cu,v_res,v_bp,v_pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.tot,0,0,'paid','standard','not_sent','Net 45',x.leg in ('100265','100268'),v_tag||' | QB invoice id '||x.qid,true,now(),'QB invoice '||x.leg||' (id '||x.qid||'). Paid '||x.tot||' on 2026-02-11.','quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,qid text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.leg)::uuid,v_cu,v_res,v_pa,x.a,x.d,'ach',null,'completed',v_tag||' | QB payment '||x.qb||' | MasterCare ACH received in the Sacramento Senior Care bed lease bank account (x1053) on 02/11/2026',true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date);
  insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role)
  values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)'||chr(10)||chr(10)||'(QuickBooks notes are added by a follow-up update.)',v_llc,false,'app_manager');

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount)) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method) order by qb_payment_id) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 7497.20 or (v_out->>'pay_total')::numeric <> 7497.20
     or (v_out->>'line_total')::numeric <> 7497.20 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import D.P. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import D.P. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
