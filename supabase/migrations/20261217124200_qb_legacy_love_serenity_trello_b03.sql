-- QuickBooks legacy import, Love and Serenity Home Care (CRM LLC-0008, home #2): former resident B.M., in QuickBooks
-- and on the Trello #2 board but not in the CRM. Batch QB-LEGACY-2026-12-LLC0008-TRELLO-B03.
--   New INACTIVE legacy resident (placeholder initials; real name and QuickBooks notes are filled afterwards by one exact-id
--   update, so they never appear in this public repository; no DOB in QuickBooks, so 1901-01-01 stays), stay history #1 at
--   home #2 (5/23/2025 - 9/30/2025), one ended MasterCare Recuperative profile, 2 historical invoices $7,880.73
--   (May and June 2025), 2 MasterCare payments $7,880.73, open balance $0.00. July and August 2025 invoices and their
--   two payments are HELD (one bank deposit for two QuickBooks payments; accountant to confirm).
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Guarded and all-or-nothing: any existing
-- id, name fingerprint, invoice number or QuickBooks payment id, or any post-check mismatch, rolls the block back with a
-- WARNING (never fails the deploy; re-running writes nothing). Proof: rolled-back run on a local Postgres 16 copy.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-TRELLO-B03';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'd5a3cf45-3a1f-4f27-b068-3fbe0b27f80b';
  v_stay uuid := 'ba8a86ad-6277-4c26-801a-9583f7028791';
  v_bp uuid := '72d32223-e78c-46f3-a57a-c193e9866587';
  v_note uuid := 'ce4cf820-db80-4201-95bf-4b54de330ba3';
  v_pa uuid := '4ed10c09-bb96-4097-a3a7-c1602e15a875';
  v_cu uuid := 'e1714c99-35bc-4215-a5e0-0d79ea661e1a';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Love and Serenity Home Care QB customer 285';
  j_inv jsonb := '[{"leg": "100195", "dt": "2025-05-30", "due": "2025-06-15", "ps": "2025-05-23", "pe": "2025-05-31", "tot": 1818.63, "qid": "2996", "terms": "Net 13", "num": "100195-BM"}, {"leg": "100198", "dt": "2025-06-16", "due": "2025-06-29", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6062.1, "qid": "3013", "terms": "Net 13", "num": "100198-BM"}]'::jsonb;
  j_line jsonb := '[{"leg": "100195", "d": "Board & Care 05/23/2025 - 05/31/2025 (9 days at $202.07)", "ct": "room_and_board", "q": 9, "u": 202.07, "a": 1818.63, "ps": "2025-05-23", "pe": "2025-05-31"}, {"leg": "100198", "d": "Board & Care 06/01/2025 - 06/15/2025 (15 days at $202.07)", "ct": "room_and_board", "q": 15, "u": 202.07, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-15"}, {"leg": "100198", "d": "Board & Care 06/16/2025 - 06/30/2025 (15 days at $202.07)", "ct": "room_and_board", "q": 15, "u": 202.07, "a": 3031.05, "ps": "2025-06-16", "pe": "2025-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3024", "leg": "100195", "a": 1818.63, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare payment deposited to Chase x3557 per QuickBooks (06/24/2025)"}, {"qb": "3174", "leg": "100198", "a": 6062.1, "d": "2025-08-12", "m": "ach", "ref": "", "n": "MasterCare payment deposited to Chase x3557 per QuickBooks (08/12/2025)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='b.|m.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name))='e580c9e15fd19a34d9c2f541a69fcd03') then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.status<>'void' and (a.number = x.num or (a.llc_id=v_llc and (a.number = x.leg or a.legacy_qb_invoice_number in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'B.', 'M.', '1901-01-01', 'b.|m.|1901-01-01', 'discharged', v_llc, '2025-05-23', '2025-09-30',
          'Former resident, created from the QuickBooks legacy import. Move-in 5/23/2025 and move-out 9/30/2025 from the QuickBooks customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-05-23', '2025-09-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008). Home #2 = the company home on the Trello #2 board; dates from the QuickBooks customer notes (move-in 5/23/2025, moved out 9/30/2025). QuickBooks notes say September 2025 could not be billed and was only logged for records.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'MasterCare Recuperative', 'mastercare_recuperative', 'recuperative', 'daily', 202.07, 'net_45', '2025-05-23', '2025-09-30', 'ended', false, false, true, now(),
          'Historical profile from QuickBooks legacy import (Love and Serenity Home Care). Daily rate 202.07 per QuickBooks. Never billed by the CRM. July 2025 (QB 100211) and August 2025 (QB 100233) invoices are HELD for an accountant check: QuickBooks shows both paid (payment 3905 dated 11/14/2025 with a memo saying it was received 02/11/2026, payment 4147 dated 02/11/2026), but the bank shows one $6,264.17 MasterCare deposit on 02/11/2026.');

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,v_cu,v_res,v_bp,v_pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.tot,0,0,'paid','standard','not_sent',x.terms,x.leg = any(array[]::text[]),v_tag||' | QB invoice id '||x.qid,true,now(),'QB invoice '||x.leg||' (id '||x.qid||'). Paid in full in QuickBooks.','quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,qid text,terms text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.leg)::uuid,v_cu,v_res,v_pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text);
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 7880.73 or (v_out->>'pay_total')::numeric <> 7880.73
     or (v_out->>'line_total')::numeric <> 7880.73 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import B.M. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import B.M. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
