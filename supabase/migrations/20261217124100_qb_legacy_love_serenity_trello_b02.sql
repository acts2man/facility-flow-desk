-- QuickBooks legacy import, Love and Serenity Home Care (CRM LLC-0008, home #2): former resident B.S., in QuickBooks
-- and on the Trello #2 board but not in the CRM. Batch QB-LEGACY-2026-12-LLC0008-TRELLO-B02.
--   New INACTIVE legacy resident (placeholder initials; real name and QuickBooks notes are filled afterwards by one exact-id
--   update, so they never appear in this public repository; no DOB in QuickBooks, so 1901-01-01 stays), stay history #1 at
--   home #2 (7/29/2025 - 11/21/2025), one ended MasterCare Recuperative profile, 6 historical invoices $24,013.20
--   (11 lines incl. five $100 MasterCare late fees), 6 MasterCare ACH payments $24,013.20, open balance $0.00.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Guarded and all-or-nothing: any existing
-- id, name fingerprint, invoice number or QuickBooks payment id, or any post-check mismatch, rolls the block back with a
-- WARNING (never fails the deploy; re-running writes nothing). Proof: rolled-back run on a local Postgres 16 copy.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-TRELLO-B02';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := '82b67464-5e84-4b30-910b-5636250d088e';
  v_stay uuid := 'b46376e1-3fc4-4cea-8fa2-8b351b2e060c';
  v_bp uuid := '87fa74f0-24f1-44c2-ba4e-a254905f351d';
  v_note uuid := '4c55d5a2-fed9-4a78-b9c8-739faed7baee';
  v_pa uuid := '4ed10c09-bb96-4097-a3a7-c1602e15a875';
  v_cu uuid := 'e1714c99-35bc-4215-a5e0-0d79ea661e1a';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Love and Serenity Home Care QB customer 290';
  j_inv jsonb := '[{"leg": "100234", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-07-29", "pe": "2025-08-31", "tot": 6891.8, "qid": "3187", "terms": "Net 60", "num": "100234-BS"}, {"leg": "100243", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6181.0, "qid": "3754", "terms": "Net 60", "num": "100243-BS"}, {"leg": "100245", "dt": "2025-10-16", "due": "2025-12-15", "ps": "2025-10-01", "pe": "2025-10-15", "tot": 3140.5, "qid": "3826", "terms": "Net 60", "num": "100245-BS"}, {"leg": "100252", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-16", "pe": "2025-10-31", "tot": 3343.2, "qid": "3859", "terms": "Net 60", "num": "100252-BS"}, {"leg": "100253", "dt": "2025-11-15", "due": "2026-01-14", "ps": "2025-11-01", "pe": "2025-11-15", "tot": 3140.5, "qid": "3902", "terms": "Net 60", "num": "100253-BS"}, {"leg": "100261", "dt": "2025-11-24", "due": "2026-01-08", "ps": "2025-11-16", "pe": "2025-11-21", "tot": 1316.2, "qid": "3918", "terms": "Net 45", "num": "100261-BS"}]'::jsonb;
  j_line jsonb := '[{"leg": "100234", "d": "Board & Care 07/29/2025 - 08/31/2025 (34 days at $202.70)", "ct": "room_and_board", "q": 34, "u": 202.7, "a": 6891.8, "ps": "2025-07-29", "pe": "2025-08-31"}, {"leg": "100243", "d": "Board & Care 09/01/2025 - 09/30/2025 (30 days at $202.70)", "ct": "room_and_board", "q": 30, "u": 202.7, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"leg": "100243", "d": "Late fee (applied Nov 30, 2025)", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"leg": "100245", "d": "Board & Care 10/01/2025 - 10/15/2025 (15 days at $202.70)", "ct": "room_and_board", "q": 15, "u": 202.7, "a": 3040.5, "ps": "2025-10-01", "pe": "2025-10-15"}, {"leg": "100245", "d": "Late fee (applied Dec 16, 2025)", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-10-01", "pe": "2025-10-15"}, {"leg": "100252", "d": "Board & Care 10/16/2025 - 10/31/2025 (16 days at $202.70)", "ct": "room_and_board", "q": 16, "u": 202.7, "a": 3243.2, "ps": "2025-10-16", "pe": "2025-10-31"}, {"leg": "100252", "d": "Late fee (applied Dec 31, 2025)", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-10-16", "pe": "2025-10-31"}, {"leg": "100253", "d": "Reauth Board & Care 11/01/2025 - 11/15/2025 (15 days at $202.70)", "ct": "room_and_board", "q": 15, "u": 202.7, "a": 3040.5, "ps": "2025-11-01", "pe": "2025-11-15"}, {"leg": "100253", "d": "Late fee (applied Jan 15, 2026)", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-11-01", "pe": "2025-11-15"}, {"leg": "100261", "d": "Final Board & Care 11/16/2025 - 11/21/2025 (6 days at $202.70)", "ct": "room_and_board", "q": 6, "u": 202.7, "a": 1216.2, "ps": "2025-11-16", "pe": "2025-11-21"}, {"leg": "100261", "d": "Late fee (applied Jan 9, 2026)", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-11-16", "pe": "2025-11-21"}]'::jsonb;
  j_pay jsonb := '[{"qb": "4141", "leg": "100234", "a": 6891.8, "d": "2026-02-11", "m": "ach", "ref": "", "n": "MasterCare ACH received in the Sacramento Senior Care bed lease bank account (x1053) on 02/11/2026"}, {"qb": "4142", "leg": "100261", "a": 1316.2, "d": "2026-02-11", "m": "ach", "ref": "", "n": "MasterCare ACH received in the Sacramento Senior Care bed lease bank account (x1053) on 02/11/2026"}, {"qb": "4143", "leg": "100243", "a": 6181.0, "d": "2026-02-11", "m": "ach", "ref": "", "n": "MasterCare ACH received in the Sacramento Senior Care bed lease bank account (x1053) on 02/11/2026"}, {"qb": "4144", "leg": "100245", "a": 3140.5, "d": "2026-02-11", "m": "ach", "ref": "", "n": "MasterCare ACH received in the Sacramento Senior Care bed lease bank account (x1053) on 02/11/2026"}, {"qb": "4145", "leg": "100252", "a": 3343.2, "d": "2026-02-11", "m": "ach", "ref": "", "n": "MasterCare ACH received in the Sacramento Senior Care bed lease bank account (x1053) on 02/11/2026"}, {"qb": "4146", "leg": "100253", "a": 3140.5, "d": "2026-02-11", "m": "ach", "ref": "", "n": "MasterCare ACH received in the Sacramento Senior Care bed lease bank account (x1053) on 02/11/2026"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='b.|s.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name))='a91ef694ae460a74b1be7b11493df6a8') then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.status<>'void' and (a.number = x.num or (a.llc_id=v_llc and (a.number = x.leg or a.legacy_qb_invoice_number in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'B.', 'S.', '1901-01-01', 'b.|s.|1901-01-01', 'discharged', v_llc, '2025-07-29', '2025-11-21',
          'Former resident, created from the QuickBooks legacy import. Move-in 7/29/2025 and move-out 11/21/2025 from the QuickBooks customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-07-29', '2025-11-21', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008). Home #2 = the company home on the Trello #2 board; dates from the QuickBooks customer notes (move-in 7/29/2025, moved out 11/21/2025).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'MasterCare Recuperative', 'mastercare_recuperative', 'recuperative', 'daily', 202.7, 'net_60', '2025-07-29', '2025-11-21', 'ended', false, false, true, now(),
          'Historical profile from QuickBooks legacy import (Love and Serenity Home Care). Daily rate 202.70 per QuickBooks. Never billed by the CRM.');

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,v_cu,v_res,v_bp,v_pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.tot,0,0,'paid','standard','not_sent',x.terms,x.leg = any(array['100243','100245','100252','100253','100261']::text[]),v_tag||' | QB invoice id '||x.qid,true,now(),'QB invoice '||x.leg||' (id '||x.qid||'). Paid in full in QuickBooks.','quickbooks',v_batch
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
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 24013.20 or (v_out->>'pay_total')::numeric <> 24013.20
     or (v_out->>'line_total')::numeric <> 24013.20 or (v_out->>'line_count')::int <> 11 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import B.S. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import B.S. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
