-- QuickBooks legacy import, Legacy Senior Care (CRM LLC-0007, home #6): former resident J.T., in QuickBooks and on the
-- Trello board but not in the CRM. Batch QB-LEGACY-2026-12-LLC0007-TRELLO-B03.
--   New INACTIVE legacy resident (placeholder initials; real name and QuickBooks notes are filled afterwards by one exact-id
--   update, so they never appear in this public repository; 1901-01-01 stays as DOB), stay history #1 at home #6
--   (02/04/2026 - 04/01/2026), one ended MasterCare Recuperative profile, 4 historical invoices $11,351.20,
--   4 payments $11,351.20 (MasterCare Bill.com, 06/11/2026), open balance $0.00. Nothing held.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Guarded and all-or-nothing: any existing
-- id, name fingerprint, invoice number or QuickBooks payment id, or any post-check mismatch, rolls the block back with a
-- WARNING (never fails the deploy; re-running writes nothing). Proof: rolled-back run on a local Postgres 16 copy.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-TRELLO-B03';
  v_llc text := 'LLC-0007';
  v_fac uuid := '2e08ac8e-735f-421e-a2ed-3ee02fe905a7';
  v_res uuid := '021a996e-170c-49b5-a82e-cde75e3a5123';
  v_stay uuid := 'f39916af-11d6-4823-8f52-2fecb0094973';
  v_note uuid := '8a1ac976-9163-4dcd-9af8-30baa2fb9094';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Legacy Senior Care QB customer 126';
  j_inv jsonb := '[{"leg": "101120", "dt": "2026-02-16", "due": "2026-04-02", "ps": "2026-02-04", "pe": "2026-02-15", "tot": 2432.4, "qid": "1785", "terms": "net_45", "bp": "7823ada2-6054-4dcd-9e38-8285846ec958", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "num": "101120-JT"}, {"leg": "101145", "dt": "2026-02-28", "due": "2026-04-14", "ps": "2026-02-16", "pe": "2026-02-28", "tot": 2635.1, "qid": "1834", "terms": "net_45", "bp": "7823ada2-6054-4dcd-9e38-8285846ec958", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "num": "101145-JT"}, {"leg": "101151", "dt": "2026-03-15", "due": "2026-04-29", "ps": "2026-03-01", "pe": "2026-03-15", "tot": 3040.5, "qid": "1848", "terms": "net_45", "bp": "7823ada2-6054-4dcd-9e38-8285846ec958", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "num": "101151-JT"}, {"leg": "101174", "dt": "2026-03-31", "due": "2026-05-15", "ps": "2026-03-16", "pe": "2026-03-31", "tot": 3243.2, "qid": "1885", "terms": "net_45", "bp": "7823ada2-6054-4dcd-9e38-8285846ec958", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "num": "101174-JT"}]'::jsonb;
  j_line jsonb := '[{"leg": "101120", "d": "MasterCare Recuperative - 12 days x 202.70 - 02/04/2026 - 02/15/2026 (QB memo: Billing for 02/04/2026-02/15/2026)", "ct": "room_and_board", "q": 12, "u": 202.7, "a": 2432.4, "ps": "2026-02-04", "pe": "2026-02-15"}, {"leg": "101145", "d": "MasterCare Recuperative - 13 days x 202.70 - 02/16/2026 - 02/28/2026 (QB memo: Billing for 02/16/2026-02/28/2026)", "ct": "room_and_board", "q": 13, "u": 202.7, "a": 2635.1, "ps": "2026-02-16", "pe": "2026-02-28"}, {"leg": "101151", "d": "MasterCare Recuperative - 15 days x 202.70 - 03/01/2026 - 03/15/2026 (QB memo: Billing for 03/01/2026-03/15/2026)", "ct": "room_and_board", "q": 15, "u": 202.7, "a": 3040.5, "ps": "2026-03-01", "pe": "2026-03-15"}, {"leg": "101174", "d": "MasterCare Recuperative - 16 days x 202.70 - 03/16/2026 - 03/31/2026 (QB memo: Billing for 03/16/26-03/31/26)", "ct": "room_and_board", "q": 16, "u": 202.7, "a": 3243.2, "ps": "2026-03-16", "pe": "2026-03-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1999", "leg": "101120", "a": 2432.4, "d": "2026-06-11", "m": "ach", "ref": "016TCQILO11HC8D", "n": "MasterCare Bill.com ACH per QuickBooks (method ACH), deposited 06/11/2026 to the LLC operating account; reference = Bill.com id from the QuickBooks memo", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a"}, {"qb": "2002", "leg": "101145", "a": 2635.1, "d": "2026-06-11", "m": "ach", "ref": "016UFUOBC11HC8G", "n": "MasterCare Bill.com ACH per QuickBooks (method ACH), deposited 06/11/2026 to the LLC operating account; reference = Bill.com id from the QuickBooks memo", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a"}, {"qb": "2009", "leg": "101151", "a": 3040.5, "d": "2026-06-11", "m": "ach", "ref": "016ZJFIPK11HC8O", "n": "MasterCare Bill.com ACH per QuickBooks (method ACH), deposited 06/11/2026 to the LLC operating account; reference = Bill.com id from the QuickBooks memo", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a"}, {"qb": "2080", "leg": "101174", "a": 3243.2, "d": "2026-06-11", "m": "ach", "ref": "016BTPKEF11HC8R", "n": "MasterCare Bill.com ACH per QuickBooks (method ACH), deposited 06/11/2026 to the LLC operating account; reference = Bill.com id from the QuickBooks memo", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a"}]'::jsonb;
  j_prof jsonb := '[{"bp": "7823ada2-6054-4dcd-9e38-8285846ec958", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "payer_name": "MasterCare Recuperative", "payer_type": "mastercare_recuperative", "billing_type": "recuperative", "rate_type": "daily", "rate": 202.7, "terms_profile": "net_45", "start": "2026-02-04", "end": "2026-03-31", "note": "Historical profile from QuickBooks legacy import (Legacy Senior Care, QB customer 126). Daily rate 202.70 as billed (QuickBooks notes say 202.07), terms Net 45 per QuickBooks. Never billed by the CRM."}]'::jsonb;
  j_hold_inv jsonb := '[]'::jsonb;
  j_hold_pay jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='j.|t.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('10cdb167c38a03db4d6dfb72285a3c2e','010769074360c49d4cea3da67899f1b0')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.leg||'-JT' as num from jsonb_to_recordset(j_inv) x(leg text) union select h, h||'-JT' from jsonb_array_elements_text(j_hold_inv) h) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(a.legacy_qb_invoice_number,',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select x.qb from jsonb_to_recordset(j_pay) x(qb text) union select h from jsonb_array_elements_text(j_hold_pay) h) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'J.', 'T.', '1901-01-01', 'j.|t.|1901-01-01', 'discharged', v_llc, '2026-02-04', '2026-04-01',
          'Former resident, created from the QuickBooks legacy import. Moved out 04/01/2026 per the QuickBooks customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2026-02-04', '2026-04-01', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007). Home #6 per the QuickBooks customer notes and billing address. MasterCare Recuperative billed at 202.70/day (the QuickBooks notes say 202.07). Move-in 02/04/2026 and move-out 04/01/2026 per the QuickBooks notes; billed through 03/31/2026.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.bp, v_res, x.pa, x.payer_name, x.payer_type, x.billing_type, x.rate_type, x.rate, x.terms_profile, x.start, x.end, 'ended', false, false, true, now(), x.note
    from jsonb_to_recordset(j_prof) x(bp uuid, pa uuid, payer_name text, payer_type text, billing_type text, rate_type text, rate numeric, terms_profile text, start date, "end" date, note text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,x.bp,x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.tot,0,0,'paid','standard','not_sent',x.terms,x.leg = any(array[]::text[]),v_tag||' | QB invoice id '||x.qid,true,now(),'QB invoice '||x.leg||' (id '||x.qid||'). Paid in full in QuickBooks.','quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,qid text,terms text,bp uuid,pa uuid,cu uuid) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.leg)::uuid,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text,pa uuid,cu uuid);
  insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role)
  values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)'||chr(10)||chr(10)||'(QuickBooks notes are added by a follow-up update.)',v_llc,false,'app_manager');

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and b.payer_alias_id<>i.payer_alias_id),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.payer_alias_id<>i.payer_alias_id),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 11351.20 or (v_out->>'pay_total')::numeric <> 11351.20
     or (v_out->>'line_total')::numeric <> 11351.20 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import J.T. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import J.T. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
