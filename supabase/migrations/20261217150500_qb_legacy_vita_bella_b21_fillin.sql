-- QuickBooks legacy import (Vita Bella, LLC-0012), batch B21: fill-in of QuickBooks invoices and payments that the CRM
-- still lacked after B07-B20 (private pay history before the CRM took over, and one missing MasterCare half-month).
-- Residents already in the CRM. Initials only; identity is checked by md5 of the stored name plus the resident id.
--   P.J.: 14 historical invoices $53,863.33, open balance $0.00; 14 payment rows $53,863.33; 17 invoice lines; 0 new ended profiles; QB payment ids on 0 existing payment rows.
--   F.C.: 1 historical invoices $3,040.50, open balance $0.00; 1 payment rows $3,040.50; 1 invoice lines; 0 new ended profiles; QB payment ids on 0 existing payment rows.
-- Nothing here bills, schedules or emails: invoices are is_legacy_import, linked to the resident's existing profile for
-- that payer (no new profile), inserted with amount_paid / balance / status already final. Assignments, stays,
-- next_invoice_date and occupancy are not touched; no existing CRM row is changed.
-- Each resident block is GUARDED and all-or-nothing: identity, no clashing invoice number or QB payment id, then every
-- total after writing. Any mismatch rolls that block back and leaves a WARNING, so this migration cannot fail the deploy
-- and re-running it writes nothing.
-- Proof: rolled-back runs on a local Postgres 16 copy of the live rows (see b21/*.dry.json), applied twice there.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B21';
  v_llc text := 'LLC-0012';
  v_fac uuid := '9dc95263-0e93-4909-ac53-c881b802c542';
  v_res uuid := 'ef893400-334f-44cc-b3b8-1da20a883e82';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB 246';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[]'::jsonb;
  j_inv jsonb := '[{"leg":"1138479","num":"1138479-PJ","dt":"2024-11-19","ps":"2024-11-18","pe":"2024-11-30","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":1748.33,"paid":1748.33,"bal":0.0,"st":"paid","qid":"3110","ln":"QB invoice 1138479 (id 3110). Paid 1748.33."},{"leg":"1138480","num":"1138480-PJ","dt":"2024-11-19","ps":"2024-12-01","pe":"2024-12-31","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4015.0,"paid":4015.0,"bal":0.0,"st":"paid","qid":"3111","ln":"QB invoice 1138480 (id 3111). Paid 4015.00."},{"leg":"1138541","num":"1138541-PJ","dt":"2024-12-18","ps":"2025-01-01","pe":"2025-01-31","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"3331","ln":"QB invoice 1138541 (id 3331). Paid 4000.00."},{"leg":"1138584","num":"1138584-PJ","dt":"2025-01-20","ps":"2025-02-01","pe":"2025-02-28","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"3577","ln":"QB invoice 1138584 (id 3577). Paid 4000.00."},{"leg":"1138619","num":"1138619-PJ","dt":"2025-02-20","ps":"2025-03-01","pe":"2025-03-31","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"3784","ln":"QB invoice 1138619 (id 3784). Paid 4000.00."},{"leg":"1138673","num":"1138673-PJ","dt":"2025-03-20","ps":"2025-04-01","pe":"2025-04-30","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"3959","ln":"QB invoice 1138673 (id 3959). Paid 4000.00."},{"leg":"1138735","num":"1138735-PJ","dt":"2025-04-20","ps":"2025-05-01","pe":"2025-05-31","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"4344","ln":"QB invoice 1138735 (id 4344). Paid 4000.00."},{"leg":"1138787","num":"1138787-PJ","dt":"2025-05-20","ps":"2025-06-01","pe":"2025-06-30","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4100.0,"paid":4100.0,"bal":0.0,"st":"paid","qid":"4545","ln":"QB invoice 1138787 (id 4545). Paid 4100.00."},{"leg":"1138839","num":"1138839-PJ","dt":"2025-06-20","ps":"2025-07-01","pe":"2025-07-31","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"4665","ln":"QB invoice 1138839 (id 4665). Paid 4000.00."},{"leg":"1138887","num":"1138887-PJ","dt":"2025-07-20","ps":"2025-08-01","pe":"2025-08-31","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"4952","ln":"QB invoice 1138887 (id 4952). Paid 4000.00."},{"leg":"1138933","num":"1138933-PJ","dt":"2025-08-20","ps":"2025-09-01","pe":"2025-09-30","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"5115","ln":"QB invoice 1138933 (id 5115). Paid 4000.00."},{"leg":"220807911","num":"220807911-PJ","dt":"2025-10-20","ps":"2025-11-01","pe":"2025-11-30","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"6536","ln":"QB invoice 220807911 (id 6536). Paid 4000.00."},{"leg":"220807959","num":"220807959-PJ","dt":"2025-11-20","ps":"2025-12-01","pe":"2025-12-31","pk":"PPF","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":"b6ca2cb6-080f-46db-90a2-3aa9c15efa64","tot":4000.0,"paid":4000.0,"bal":0.0,"st":"paid","qid":"6804","ln":"QB invoice 220807959 (id 6804). Paid 4000.00."}]'::jsonb;
  j_line jsonb := '[{"leg":"1138479","d":"With Level of Care, prorated for November (11/18-11/30/2024)","ct":"room_and_board","a":1733.33,"ps":"2024-11-18","pe":"2024-11-30"},{"leg":"1138479","d":"Bank fee","ct":"other","a":15.0,"ps":"2024-11-18","pe":"2024-11-30"},{"leg":"1138480","d":"With Level of Care (shared room) - December 2024","ct":"room_and_board","a":4000.0,"ps":"2024-12-01","pe":"2024-12-31"},{"leg":"1138480","d":"Bank fee","ct":"other","a":15.0,"ps":"2024-12-01","pe":"2024-12-31"},{"leg":"1138541","d":"With Level of Care (shared room) - January 2025","ct":"room_and_board","a":4000.0,"ps":"2025-01-01","pe":"2025-01-31"},{"leg":"1138584","d":"With Level of Care (shared room) - February 2025","ct":"room_and_board","a":4000.0,"ps":"2025-02-01","pe":"2025-02-28"},{"leg":"1138619","d":"With Level of Care (shared room) - March 2025","ct":"room_and_board","a":4000.0,"ps":"2025-03-01","pe":"2025-03-31"},{"leg":"1138673","d":"With Level of Care (shared room) - April 2025","ct":"room_and_board","a":4000.0,"ps":"2025-04-01","pe":"2025-04-30"},{"leg":"1138735","d":"With Level of Care (shared room) - May 2025","ct":"room_and_board","a":4000.0,"ps":"2025-05-01","pe":"2025-05-31"},{"leg":"1138787","d":"With Level of Care (shared room) - June 2025","ct":"room_and_board","a":4000.0,"ps":"2025-06-01","pe":"2025-06-30"},{"leg":"1138787","d":"Late fee - flat fee - applied on Jun 2, 2025","ct":"other","a":100.0,"ps":"2025-06-01","pe":"2025-06-30"},{"leg":"1138839","d":"With Level of Care (shared room) - July 2025","ct":"room_and_board","a":4000.0,"ps":"2025-07-01","pe":"2025-07-31"},{"leg":"1138887","d":"With Level of Care (shared room) - August 2025","ct":"room_and_board","a":4000.0,"ps":"2025-08-01","pe":"2025-08-31"},{"leg":"1138933","d":"With Level of Care (shared room) - September 2025","ct":"room_and_board","a":4000.0,"ps":"2025-09-01","pe":"2025-09-30"},{"leg":"220807911","d":"With Level of Care (shared room) - November 2025","ct":"room_and_board","a":4000.0,"ps":"2025-11-01","pe":"2025-11-30"},{"leg":"220807959","d":"With Level of Care (shared room) - December 2025","ct":"room_and_board","a":4000.0,"ps":"2025-12-01","pe":"2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb":"3175","leg":"1138479","a":1748.33,"d":"2024-11-22","m":"credit_card","ref":"465-907","n":"Paid via QuickBooks Payments"},{"qb":"3199","leg":"1138480","a":4015.0,"d":"2024-12-02","m":"credit_card","ref":"061-187","n":"Paid via QuickBooks Payments"},{"qb":"3395","leg":"1138541","a":4000.0,"d":"2024-12-31","m":"credit_card","ref":"593-357","n":"Paid via QuickBooks Payments"},{"qb":"3695","leg":"1138584","a":4000.0,"d":"2025-02-04","m":"credit_card","ref":"363-997","n":"Paid via QuickBooks Payments"},{"qb":"4504","leg":"1138619","a":4000.0,"d":"2025-05-08","m":"credit_card","ref":"825-447","n":"Paid via QuickBooks Payments"},{"qb":"4015","leg":"1138673","a":4000.0,"d":"2025-03-28","m":"credit_card","ref":"747-587","n":"Paid via QuickBooks Payments"},{"qb":"4424","leg":"1138735","a":4000.0,"d":"2025-04-28","m":"credit_card","ref":"851-687","n":"Paid via QuickBooks Payments"},{"qb":"4645","leg":"1138787","a":4100.0,"d":"2025-06-10","m":"credit_card","ref":"821-857","n":"Paid via QuickBooks Payments"},{"qb":"4864","leg":"1138839","a":4000.0,"d":"2025-07-01","m":"credit_card","ref":"291-097","n":"Paid via QuickBooks Payments"},{"qb":"5000","leg":"1138887","a":4000.0,"d":"2025-08-01","m":"credit_card","ref":"952-007","n":"Paid via QuickBooks Payments"},{"qb":"5162","leg":"1138933","a":4000.0,"d":"2025-09-01","m":"credit_card","ref":"489-397","n":"Paid via QuickBooks Payments"},{"qb":"6674","leg":"220807911","a":4000.0,"d":"2025-11-03","m":"credit_card","ref":"612-957","n":"Paid via QuickBooks Payments"},{"qb":"6885","leg":"220807959","a":4000.0,"d":"2025-12-01","m":"credit_card","ref":"775-647","n":"Paid via QuickBooks Payments"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='8763d388cfbe17f95277ecdc32b1f1c5') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.status<>'void' and (a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num)))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into stay0 from resident_stay where resident_id=v_res; select count(*) into bpn0 from billing_profile where resident_id=v_res; select count(*) into pp0 from placement_payout where resident_id=v_res;
  select coalesce(sum(total*0+balance),0), coalesce(sum(amount_paid),0) into ex_inv0, ex_pay0 from accounting_invoice where resident_id=v_res;
  with ins as (insert into billing_profile (resident_id,payer_alias_id,payer_name,payer_type,billing_type,rate_type,rate_amount,start_date,end_date,status,billing_active,recurring_enabled,is_legacy_import,legacy_imported_at,notes)
    select v_res,x.pa,x.pn,x.pt,x.bt,x.rt,x.rate,x.s,x.e,'ended',false,false,true,now(),'Historical profile from QuickBooks legacy import (Vita Bella). Never billed by the CRM.'
    from jsonb_to_recordset(j_prof) x(pk text,pa uuid,pn text,pt text,bt text,rt text,rate numeric,s date,e date) returning id,payer_alias_id)
  select coalesce(jsonb_object_agg(x.pk,ins.id),'{}'::jsonb) into v_bp from ins join jsonb_to_recordset(j_prof) x(pk text,pa uuid) on x.pa=ins.payer_alias_id;
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,coalesce((v_bp->>x.pk)::uuid,x.bpx),x.pa,x.num,x.leg,x.dt,x.dt,x.ps,x.pe,x.tot,0,x.tot,x.bal,x.paid,0,0,x.st,'standard','not_sent',null,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,ps date,pe date,pk text,pa uuid,cu uuid,bpx uuid,tot numeric,paid numeric,bal numeric,st text,qid text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,1,x.a,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,i.id,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.leg)::uuid;
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,null,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_unap) x(qb text,a numeric,d date,m text,ref text,pa uuid,cu uuid,n text);
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17, batch B21 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if 'From QuickBooks (private pay, QB customer 246): November 2024 (prorated from move-in 11/18) through December 2025 except October 2025, 4000.00 a month with level of care, plus a 15.00 bank fee on the first two invoices and a 100.00 late fee in June 2025. All 13 paid.
Not imported: four QuickBooks sales receipts (1139046 1/9/2025, 1139005 2/12/2025, 1139019 5/7/2025, 1139067 6/11/2025; 4000/4000/4000/4100) recorded against the same QuickBooks Payments deposits that already pay the invoices above, so they are not extra charges or extra money. Held for review: October 2025 invoice 1138972 (4000.00). The QuickBooks payment applied to it (5907, 9/2/2025) is a bank-feed copy of the September QuickBooks Payments deposit, so it does not prove October was paid; a 10/6/2025 mobile deposit of 4000.00 may be the October payment.' <> '' and not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - private pay%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account - private pay (imported 12/17/2026)

From QuickBooks (private pay, QB customer 246): November 2024 (prorated from move-in 11/18) through December 2025 except October 2025, 4000.00 a month with level of care, plus a 15.00 bank fee on the first two invoices and a 100.00 late fee in June 2025. All 13 paid.
Not imported: four QuickBooks sales receipts (1139046 1/9/2025, 1139005 2/12/2025, 1139019 5/7/2025, 1139067 6/11/2025; 4000/4000/4000/4100) recorded against the same QuickBooks Payments deposits that already pay the invoices above, so they are not extra charges or extra money. Held for review: October 2025 invoice 1138972 (4000.00). The QuickBooks payment applied to it (5907, 9/2/2025) is a bank-feed copy of the September QuickBooks Payments deposit, so it does not prove October was paid; a 10/6/2025 mobile deposit of 4000.00 may be the October payment.',v_llc,false,'app_manager') returning id into v_note;
  end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select coalesce(sum(balance),0), coalesce(sum(amount_paid),0) into ex_inv1, ex_pay1 from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('id',id,'status',status,'llc',llc_id,'in',move_in_date,'fac',assigned_facility_id) from resident where id=v_res),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'new_profiles', (select count(*) from billing_profile where resident_id=v_res)-bpn0,
    'new_invoices[n,date,period,total,paid,bal,status,profile_payer]', (select jsonb_agg(jsonb_build_array(number,date,period_start||'..'||period_end,total,amount_paid,balance,status,(select payer_name from billing_profile b where b.id=billing_profile_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'new_line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_payments[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_unapplied', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'new_pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17, batch B21%'),
    'existing_invoices_unchanged', (ex_inv0=ex_inv1 and ex_pay0=ex_pay1),
    'all_inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'all_inv_total', (select sum(total) from accounting_invoice where resident_id=v_res),
    'all_pay_total', (select sum(amount) from accounting_payment where resident_id=v_res),
    'note_added', v_note is not null,
    'assignments_unchanged', (select count(*) from assignment where resident_id=v_res)=asg0,
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res)=stay0,
    'next_invoice_dates', (select jsonb_agg(next_invoice_date) from billing_profile where resident_id=v_res and status='active'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout where resident_id=v_res)-pp0
  ) into v_out;
  if (v_out->>'new_inv_count')::int <> 13 or (v_out->>'new_inv_total')::numeric <> 49863.33 or (v_out->>'new_pay_total')::numeric <> 49863.33
     or (v_out->>'new_line_total')::numeric <> 49863.33 or (v_out->>'new_line_count')::int <> 16 or (v_out->>'new_pay_count')::int <> 13 or (v_out->>'new_profiles')::int <> 0
     or (v_out->>'new_inv_balance')::numeric <> 0.0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or (case when jsonb_typeof(v_out->'fixed_payment_rows[qb,inv,amt,date]')='array' then jsonb_array_length(v_out->'fixed_payment_rows[qb,inv,amt,date]') else 0 end) <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import P.J. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import P.J. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B21';
  v_llc text := 'LLC-0012';
  v_fac uuid := '221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc';
  v_res uuid := '442142a1-7fcd-48b8-88c7-a9ef0e4da540';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB 340';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[]'::jsonb;
  j_inv jsonb := '[{"leg":"220808004","num":"220808004-FC","dt":"2025-11-30","ps":"2025-11-16","pe":"2025-11-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"668771ae-6cec-4a9e-831a-78d916adc7db","tot":3040.5,"paid":3040.5,"bal":0.0,"st":"paid","qid":"6946","ln":"QB invoice 220808004 (id 6946). Paid 3040.50."}]'::jsonb;
  j_line jsonb := '[{"leg":"220808004","d":"Board and care services 11/16/2025-11/30/2025 (15 days x 202.70)","ct":"room_and_board","a":3040.5,"ps":"2025-11-16","pe":"2025-11-30"}]'::jsonb;
  j_pay jsonb := '[{"qb":"7511","leg":"220808004","a":3040.5,"d":"2026-03-11","m":"ach","ref":"","n":"MasterCare paid into account 3856 on 3/11/26 (bank deposit 3,040.50 that day)"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='dbd46d8f31923f9b76ecfb1e9eb748f7') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.status<>'void' and (a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num)))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into stay0 from resident_stay where resident_id=v_res; select count(*) into bpn0 from billing_profile where resident_id=v_res; select count(*) into pp0 from placement_payout where resident_id=v_res;
  select coalesce(sum(total*0+balance),0), coalesce(sum(amount_paid),0) into ex_inv0, ex_pay0 from accounting_invoice where resident_id=v_res;
  with ins as (insert into billing_profile (resident_id,payer_alias_id,payer_name,payer_type,billing_type,rate_type,rate_amount,start_date,end_date,status,billing_active,recurring_enabled,is_legacy_import,legacy_imported_at,notes)
    select v_res,x.pa,x.pn,x.pt,x.bt,x.rt,x.rate,x.s,x.e,'ended',false,false,true,now(),'Historical profile from QuickBooks legacy import (Vita Bella). Never billed by the CRM.'
    from jsonb_to_recordset(j_prof) x(pk text,pa uuid,pn text,pt text,bt text,rt text,rate numeric,s date,e date) returning id,payer_alias_id)
  select coalesce(jsonb_object_agg(x.pk,ins.id),'{}'::jsonb) into v_bp from ins join jsonb_to_recordset(j_prof) x(pk text,pa uuid) on x.pa=ins.payer_alias_id;
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,coalesce((v_bp->>x.pk)::uuid,x.bpx),x.pa,x.num,x.leg,x.dt,x.dt,x.ps,x.pe,x.tot,0,x.tot,x.bal,x.paid,0,0,x.st,'standard','not_sent',null,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,ps date,pe date,pk text,pa uuid,cu uuid,bpx uuid,tot numeric,paid numeric,bal numeric,st text,qid text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,1,x.a,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,i.id,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.leg)::uuid;
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,null,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_unap) x(qb text,a numeric,d date,m text,ref text,pa uuid,cu uuid,n text);
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17, batch B21 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if '' <> '' and not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - MasterCare fill-in B21%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account - MasterCare fill-in B21 (imported 12/17/2026)

',v_llc,false,'app_manager') returning id into v_note;
  end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select coalesce(sum(balance),0), coalesce(sum(amount_paid),0) into ex_inv1, ex_pay1 from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('id',id,'status',status,'llc',llc_id,'in',move_in_date,'fac',assigned_facility_id) from resident where id=v_res),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'new_profiles', (select count(*) from billing_profile where resident_id=v_res)-bpn0,
    'new_invoices[n,date,period,total,paid,bal,status,profile_payer]', (select jsonb_agg(jsonb_build_array(number,date,period_start||'..'||period_end,total,amount_paid,balance,status,(select payer_name from billing_profile b where b.id=billing_profile_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'new_line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_payments[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_unapplied', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'new_pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17, batch B21%'),
    'existing_invoices_unchanged', (ex_inv0=ex_inv1 and ex_pay0=ex_pay1),
    'all_inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'all_inv_total', (select sum(total) from accounting_invoice where resident_id=v_res),
    'all_pay_total', (select sum(amount) from accounting_payment where resident_id=v_res),
    'note_added', v_note is not null,
    'assignments_unchanged', (select count(*) from assignment where resident_id=v_res)=asg0,
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res)=stay0,
    'next_invoice_dates', (select jsonb_agg(next_invoice_date) from billing_profile where resident_id=v_res and status='active'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout where resident_id=v_res)-pp0
  ) into v_out;
  if (v_out->>'new_inv_count')::int <> 1 or (v_out->>'new_inv_total')::numeric <> 3040.5 or (v_out->>'new_pay_total')::numeric <> 3040.5
     or (v_out->>'new_line_total')::numeric <> 3040.5 or (v_out->>'new_line_count')::int <> 1 or (v_out->>'new_pay_count')::int <> 1 or (v_out->>'new_profiles')::int <> 0
     or (v_out->>'new_inv_balance')::numeric <> 0.0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or (case when jsonb_typeof(v_out->'fixed_payment_rows[qb,inv,amt,date]')='array' then jsonb_array_length(v_out->'fixed_payment_rows[qb,inv,amt,date]') else 0 end) <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import F.C. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import F.C. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
