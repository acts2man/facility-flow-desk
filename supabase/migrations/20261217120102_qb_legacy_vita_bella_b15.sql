-- QuickBooks legacy import (Vita Bella, LLC-0012), batch B15: residents already in the CRM; add only what QuickBooks has
-- and the CRM lacks. Initials only; identity is checked by md5 of the stored name plus the resident id.
--   M.R.: 10 historical invoices $37,522.01, all paid; payment rows $37,522.01; QB payment ids on 6 existing payment rows.
--   A.C.: 14 historical invoices $38,441.89, all paid; payment rows $38,441.89; QB payment ids on 1 existing payment rows.
--   C.P.: 4 historical invoices $10,481.93, all paid; payment rows $10,481.93; QB payment ids on 10 existing payment rows.
--   H.W.: 4 historical invoices $2,642.20, all paid; payment rows $2,642.20; QB payment ids on 4 existing payment rows.
--   H.W.: also 2 PNI rows (purchase $10.86, deposit $10.86) for a QB invoice that was a PNI purchase.
--   G.R.: 0 historical invoices $0.00, all paid; payment rows $0.00; QB payment ids on 3 existing payment rows.
-- Nothing here bills, schedules or emails: new legacy profiles are status 'ended', billing_active false, recurring false;
-- invoices are is_legacy_import, inserted with amount_paid / balance / status already final. Assignments, stays and
-- occupancy are not touched. Existing CRM payment rows only gain a QB payment id and a dated note (amount/date unchanged).
-- Each resident block is GUARDED and all-or-nothing: identity, no clashing invoice number or QB payment id, the exact
-- fix rows, then every total after writing. Any mismatch rolls that block back and leaves a WARNING, so this migration
-- cannot fail the deploy and re-running it writes nothing.
-- Proof: rolled-back runs on a local Postgres 16 copy of the live rows (see b15/*.dry.json), applied twice there.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B15';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := '78656cf0-dfbb-4e9f-bfae-910324d2c726';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customers 272 (MC Recup) / 413 (MC)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[]'::jsonb;
  j_inv jsonb := '[{"leg":"1138669","num":"1138669-MR","dt":"2025-03-30","ps":"2025-02-27","pe":"2025-03-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":3435.19,"paid":3435.19,"bal":0.0,"st":"paid","qid":"3927","ln":"QB invoice 1138669 (id 3927). Paid 3435.19."},{"leg":"1138670","num":"1138670-MR","dt":"2025-03-30","ps":"2025-03-16","pe":"2025-03-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":3031.05,"paid":3031.05,"bal":0.0,"st":"paid","qid":"3928","ln":"QB invoice 1138670 (id 3928). Paid 3031.05."},{"leg":"1138722","num":"1138722-MR","dt":"2025-04-15","ps":"2025-04-01","pe":"2025-04-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":3031.05,"paid":3031.05,"bal":0.0,"st":"paid","qid":"4090","ln":"QB invoice 1138722 (id 4090). Paid 3031.05."},{"leg":"1138726","num":"1138726-MR","dt":"2025-04-30","ps":"2025-04-16","pe":"2025-04-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":3031.05,"paid":3031.05,"bal":0.0,"st":"paid","qid":"4333","ln":"QB invoice 1138726 (id 4333). Paid 3031.05."},{"leg":"1138781","num":"1138781-MR","dt":"2025-05-14","ps":"2025-05-01","pe":"2025-05-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":3031.05,"paid":3031.05,"bal":0.0,"st":"paid","qid":"4523","ln":"QB invoice 1138781 (id 4523). Paid 3031.05."},{"leg":"1138824","num":"1138824-MR","dt":"2025-05-30","ps":"2025-05-16","pe":"2025-05-31","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":3233.12,"paid":3233.12,"bal":0.0,"st":"paid","qid":"4590","ln":"QB invoice 1138824 (id 4590). Paid 3233.12."},{"leg":"1138834","num":"1138834-MR","dt":"2025-06-16","ps":"2025-06-01","pe":"2025-06-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":6062.1,"paid":6062.1,"bal":0.0,"st":"paid","qid":"4657","ln":"QB invoice 1138834 (id 4657). Paid 6062.10."},{"leg":"1138880","num":"1138880-MR","dt":"2025-07-10","ps":"2025-07-01","pe":"2025-07-31","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":6383.7,"paid":6383.7,"bal":0.0,"st":"paid","qid":"4909","ln":"QB invoice 1138880 (id 4909). Paid 6383.70."},{"leg":"220808062","num":"220808062-MR","dt":"2026-01-15","ps":"2026-01-01","pe":"2026-01-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":3040.5,"paid":3040.5,"bal":0.0,"st":"paid","qid":"7091","ln":"QB invoice 220808062 (id 7091). Paid 3040.50."},{"leg":"220808114","num":"220808114-MR","dt":"2026-01-31","ps":"2026-01-16","pe":"2026-01-31","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"322ae08d-fb69-482d-ab73-a075192124f6","tot":3243.2,"paid":3243.2,"bal":0.0,"st":"paid","qid":"7256","ln":"QB invoice 220808114 (id 7256). Paid 3243.20."}]'::jsonb;
  j_line jsonb := '[{"leg":"1138669","d":"Billing for 02/27/2025-03/15/2025","ct":"room_and_board","a":3435.19,"ps":"2025-02-27","pe":"2025-03-15"},{"leg":"1138670","d":"Billing for 03/16/2025-03/30/2025","ct":"room_and_board","a":3031.05,"ps":"2025-03-16","pe":"2025-03-30"},{"leg":"1138722","d":"Billing for 04/01/2025-04/15/2025","ct":"room_and_board","a":3031.05,"ps":"2025-04-01","pe":"2025-04-15"},{"leg":"1138726","d":"Billing for 04/16/2025-04/30/2025","ct":"room_and_board","a":3031.05,"ps":"2025-04-16","pe":"2025-04-30"},{"leg":"1138781","d":"Billing for 05/01/2025-05/15/2025","ct":"room_and_board","a":3031.05,"ps":"2025-05-01","pe":"2025-05-15"},{"leg":"1138824","d":"Billing for 05/16/2025-05/31/2025","ct":"room_and_board","a":3233.12,"ps":"2025-05-16","pe":"2025-05-31"},{"leg":"1138834","d":"Billing for 06/01/2025-06/30/2025","ct":"room_and_board","a":6062.1,"ps":"2025-06-01","pe":"2025-06-30"},{"leg":"1138880","d":"Billing for 07/01/2025-07/31/2025","ct":"room_and_board","a":6383.7,"ps":"2025-07-01","pe":"2025-07-31"},{"leg":"220808062","d":"Billing for 01/01/2026-01/15/2026","ct":"room_and_board","a":3040.5,"ps":"2026-01-01","pe":"2026-01-15"},{"leg":"220808114","d":"Billing for 01/16/2026-01/31/2026","ct":"room_and_board","a":3243.2,"ps":"2026-01-16","pe":"2026-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb":"4456","leg":"1138669","a":3435.19,"d":"2025-05-02","m":"ach","ref":"","n":"QB account 155; one payment of 9295.22 over three invoices"},{"qb":"4456","leg":"1138670","a":2828.98,"d":"2025-05-02","m":"ach","ref":"","n":"QB account 155; one payment of 9295.22 over three invoices"},{"qb":"4456","leg":"1138722","a":3031.05,"d":"2025-05-02","m":"ach","ref":"","n":"QB account 155; one payment of 9295.22 over three invoices"},{"qb":"4623","leg":"1138670","a":202.07,"d":"2025-06-09","m":"ach","ref":"","n":""},{"qb":"4701","leg":"1138824","a":3233.12,"d":"2025-06-24","m":"ach","ref":"","n":""},{"qb":"4731","leg":"1138726","a":3031.05,"d":"2025-06-24","m":"ach","ref":"","n":""},{"qb":"4732","leg":"1138781","a":3031.05,"d":"2025-06-24","m":"ach","ref":"","n":""},{"qb":"5098","leg":"1138834","a":6062.1,"d":"2025-08-13","m":"ach","ref":"","n":""},{"qb":"7152","leg":"1138880","a":6383.7,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169"},{"qb":"7518","leg":"220808062","a":3040.5,"d":"2026-03-11","m":"ach","ref":"MasterCare paid into account 3856 3/11/26","n":"QB account 170; no payment method in QB; one payment of 6283.70 over two invoices"},{"qb":"7518","leg":"220808114","a":3243.2,"d":"2026-03-11","m":"ach","ref":"MasterCare paid into account 3856 3/11/26","n":"QB account 170; no payment method in QB; one payment of 6283.70 over two invoices"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[{"pid":"ec77b53b-9c4c-4446-8143-3a1a01498e95","num":"220808167-MR","a":2635.1,"qb":"8219","qd":"2026-07-16"},{"pid":"33fb0f15-3f64-49d1-b3e1-1ae5012dbdeb","num":"220808180-MR","a":3040.5,"qb":"8223","qd":"2026-07-16"},{"pid":"ae718835-e6d2-454c-ac91-624b381dcdfa","num":"220808229-MR","a":1418.9,"qb":"8217","qd":"2026-07-16"},{"pid":"13b9d734-cf3b-404a-9edb-7e1734c17721","num":"220808234-MR","a":2090.32,"qb":"8206","qd":"2026-07-15"},{"pid":"a6551ecd-d246-477f-89d0-34e8643643c6","num":"220808276-MR","a":7200.0,"qb":"8197","qd":"2026-07-15"},{"pid":"fb1ee1ad-ec4b-464a-b5e3-77bd597ba394","num":"220808324-MR","a":7200.0,"qb":"8305","qd":"2026-08-18"}]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='91a42ce80e584ddb8a848f1287e0dee2') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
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
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if 'QB customer 272 (MC Recup): DOA 02/27/2025; recuperative, billed daily (QB note says 202.07 daily), billed on the 15th and 30th. QB customer 413 (MC): authorized 03/23/26; home 14; MC rate $7200; charity $500. QB has no invoices for August to December 2025.' <> '' and not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 272 (MC Recup): DOA 02/27/2025; recuperative, billed daily (QB note says 202.07 daily), billed on the 15th and 30th. QB customer 413 (MC): authorized 03/23/26; home 14; MC rate $7200; charity $500. QB has no invoices for August to December 2025.',v_llc,false,'app_manager') returning id into v_note;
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
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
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
  if (v_out->>'new_inv_count')::int <> 10 or (v_out->>'new_inv_total')::numeric <> 37522.01 or (v_out->>'new_pay_total')::numeric <> 37522.01
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or jsonb_array_length(coalesce(v_out->'fixed_payment_rows[qb,inv,amt,date]','[]'::jsonb)) <> 6
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import M.R. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import M.R. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B15';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := 'ada5275b-dcfd-404a-8ae0-ed5d481e5328';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customers 303 (MC Recup) / 399 (MC) / 362 (PP)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","pn":"MasterCare Recuperative","pt":"mastercare_recuperative","bt":"recuperative","rt":"daily","rate":202.7,"s":"2025-07-31","e":"2025-10-29"},{"pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","pn":"MasterCare Long-Term","pt":"mastercare_long_term","bt":"long_term","rt":"monthly","rate":6263.75,"s":"2026-02-06","e":"2026-03-31"},{"pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","pn":"Private Pay (Resident''s Portion)","pt":"PrivatePay","bt":"private_pay","rt":"monthly","rate":1086.24,"s":"2025-11-01","e":"2026-06-30"}]'::jsonb;
  j_inv jsonb := '[{"leg":"1138926","num":"1138926-AC","dt":"2025-08-01","ps":"2025-07-31","pe":"2025-08-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":6383.7,"paid":6383.7,"bal":0.0,"st":"paid","qid":"5002","ln":"QB invoice 1138926 (id 5002). Paid 6383.70."},{"leg":"1139029","num":"1139029-AC","dt":"2025-09-30","ps":"2025-09-01","pe":"2025-09-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":6081.0,"paid":6081.0,"bal":0.0,"st":"paid","qid":"5935","ln":"QB invoice 1139029 (id 5935). Paid 6081.00."},{"leg":"220807907","num":"220807907-AC","dt":"2025-10-16","ps":"2025-10-01","pe":"2025-10-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3040.5,"paid":3040.5,"bal":0.0,"st":"paid","qid":"6529","ln":"QB invoice 220807907 (id 6529). Paid 3040.50."},{"leg":"220807944","num":"220807944-AC","dt":"2025-10-31","ps":"2025-10-16","pe":"2025-10-29","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":2837.8,"paid":2837.8,"bal":0.0,"st":"paid","qid":"6669","ln":"QB invoice 220807944 (id 6669). Paid 2837.80."},{"leg":"220808116","num":"220808116-AC","dt":"2026-02-28","ps":"2026-02-06","pe":"2026-02-28","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":5145.22,"paid":5145.22,"bal":0.0,"st":"paid","qid":"7284","ln":"QB invoice 220808116 (id 7284). Paid 5145.22."},{"leg":"220808225","num":"220808225-AC","dt":"2026-03-31","ps":"2026-03-01","pe":"2026-03-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":6263.75,"paid":6263.75,"bal":0.0,"st":"paid","qid":"7696","ln":"QB invoice 220808225 (id 7696). Paid 6263.75."},{"leg":"220808000","num":"220808000-AC","dt":"2025-12-15","ps":"2025-11-01","pe":"2025-11-30","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1086.24,"paid":1086.24,"bal":0.0,"st":"paid","qid":"6934","ln":"QB invoice 220808000 (id 6934). Paid 1086.24."},{"leg":"220808001","num":"220808001-AC","dt":"2025-12-15","ps":"2025-12-01","pe":"2025-12-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1086.24,"paid":1086.24,"bal":0.0,"st":"paid","qid":"6935","ln":"QB invoice 220808001 (id 6935). Paid 1086.24."},{"leg":"220808016","num":"220808016-AC","dt":"2025-12-20","ps":"2026-01-01","pe":"2026-01-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1086.24,"paid":1086.24,"bal":0.0,"st":"paid","qid":"6973","ln":"QB invoice 220808016 (id 6973). Paid 1086.24."},{"leg":"220808067","num":"220808067-AC","dt":"2026-01-20","ps":"2026-02-01","pe":"2026-02-28","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1086.24,"paid":1086.24,"bal":0.0,"st":"paid","qid":"7107","ln":"QB invoice 220808067 (id 7107). Paid 1086.24."},{"leg":"220808125","num":"220808125-AC","dt":"2026-02-20","ps":"2026-03-01","pe":"2026-03-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1086.24,"paid":1086.24,"bal":0.0,"st":"paid","qid":"7327","ln":"QB invoice 220808125 (id 7327). Paid 1086.24."},{"leg":"220808184","num":"220808184-AC","dt":"2026-03-20","ps":"2026-04-01","pe":"2026-04-30","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1086.24,"paid":1086.24,"bal":0.0,"st":"paid","qid":"7598","ln":"QB invoice 220808184 (id 7598). Paid 1086.24."},{"leg":"220808237","num":"220808237-AC","dt":"2026-04-20","ps":"2026-05-01","pe":"2026-05-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1086.24,"paid":1086.24,"bal":0.0,"st":"paid","qid":"7774","ln":"QB invoice 220808237 (id 7774). Paid 1086.24."},{"leg":"220808294","num":"220808294-AC","dt":"2026-05-20","ps":"2026-06-01","pe":"2026-06-30","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1086.24,"paid":1086.24,"bal":0.0,"st":"paid","qid":"7967","ln":"QB invoice 220808294 (id 7967). Paid 1086.24."}]'::jsonb;
  j_line jsonb := '[{"leg":"1138926","d":"Billing 07/31/25-08/30/25","ct":"room_and_board","a":6383.7,"ps":"2025-07-31","pe":"2025-08-30"},{"leg":"1139029","d":"Billing 09/01/25-09/30/25","ct":"room_and_board","a":6081.0,"ps":"2025-09-01","pe":"2025-09-30"},{"leg":"220807907","d":"Billing 10/01/25-10/15/25","ct":"room_and_board","a":3040.5,"ps":"2025-10-01","pe":"2025-10-15"},{"leg":"220807944","d":"Billing 10/16/25-10/29/25","ct":"room_and_board","a":2837.8,"ps":"2025-10-16","pe":"2025-10-29"},{"leg":"220808116","d":"Prorated billing from 02/06/26 through 02/28/26","ct":"room_and_board","a":5145.22,"ps":"2026-02-06","pe":"2026-02-28"},{"leg":"220808225","d":"March 2026","ct":"room_and_board","a":6263.75,"ps":"2026-03-01","pe":"2026-03-31"},{"leg":"220808000","d":"Nov.","ct":"room_and_board","a":1086.24,"ps":"2025-11-01","pe":"2025-11-30"},{"leg":"220808001","d":"Dec.","ct":"room_and_board","a":1086.24,"ps":"2025-12-01","pe":"2025-12-31"},{"leg":"220808016","d":"Jan.","ct":"room_and_board","a":1086.24,"ps":"2026-01-01","pe":"2026-01-31"},{"leg":"220808067","d":"February","ct":"room_and_board","a":1086.24,"ps":"2026-02-01","pe":"2026-02-28"},{"leg":"220808125","d":"March","ct":"room_and_board","a":1086.24,"ps":"2026-03-01","pe":"2026-03-31"},{"leg":"220808184","d":"April","ct":"room_and_board","a":1086.24,"ps":"2026-04-01","pe":"2026-04-30"},{"leg":"220808237","d":"May","ct":"room_and_board","a":1086.24,"ps":"2026-05-01","pe":"2026-05-31"},{"leg":"220808294","d":"June","ct":"room_and_board","a":1086.24,"ps":"2026-06-01","pe":"2026-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb":"7137","leg":"1138926","a":6383.7,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169"},{"qb":"7138","leg":"1139029","a":6081.0,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169"},{"qb":"7139","leg":"220807907","a":3040.5,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169"},{"qb":"7140","leg":"220807944","a":2837.8,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169"},{"qb":"7814","leg":"220808116","a":5145.22,"d":"2026-04-17","m":"ach","ref":"015GPGNKRZYD39P","n":"MasterCare Bill.com"},{"qb":"7821","leg":"220808225","a":6263.75,"d":"2026-04-17","m":"ach","ref":"015TFDTJPJYD39Z","n":"MasterCare Bill.com"},{"qb":"7014","leg":"220808000","a":1086.24,"d":"2025-12-30","m":"check","ref":"220808000","n":""},{"qb":"7015","leg":"220808001","a":1086.24,"d":"2025-12-30","m":"check","ref":"220808001","n":""},{"qb":"7067","leg":"220808016","a":1086.24,"d":"2026-01-12","m":"check","ref":"90-103/1211","n":"no payment method in QB"},{"qb":"7345","leg":"220808067","a":1086.24,"d":"2026-02-20","m":"check","ref":"270031626","n":""},{"qb":"7631","leg":"220808125","a":1086.24,"d":"2026-03-25","m":"check","ref":"0000005001","n":"one check of 2172.48 over two invoices"},{"qb":"7631","leg":"220808184","a":1086.24,"d":"2026-03-25","m":"check","ref":"0000005001","n":"one check of 2172.48 over two invoices"},{"qb":"7957","leg":"220808237","a":1086.24,"d":"2026-05-18","m":"check","ref":"0076932292","n":""},{"qb":"8111","leg":"220808294","a":1086.24,"d":"2026-06-12","m":"check","ref":"0082505571","n":""}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[{"pid":"6af6488c-6493-43d6-9054-c5a95c8d4538","num":"220808290-AC","a":6263.75,"qb":"8232","qd":"2026-07-16"}]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='48b346ba865f9e2811300fec7843f414') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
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
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if 'QB customer 303 (MC Recup): DOA 7/31/25; rate $202.07 daily per QB note; billing starts 7/31/25. QB customer 399 (MC): transitioned to MC 02/06/26; home 14; MC rate $6263.75; PP rate 1086.25. QB customer 362 (PP): home 14 Vita Bella Elderly Care.' <> '' and not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 303 (MC Recup): DOA 7/31/25; rate $202.07 daily per QB note; billing starts 7/31/25. QB customer 399 (MC): transitioned to MC 02/06/26; home 14; MC rate $6263.75; PP rate 1086.25. QB customer 362 (PP): home 14 Vita Bella Elderly Care.',v_llc,false,'app_manager') returning id into v_note;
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
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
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
  if (v_out->>'new_inv_count')::int <> 14 or (v_out->>'new_inv_total')::numeric <> 38441.89 or (v_out->>'new_pay_total')::numeric <> 38441.89
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or jsonb_array_length(coalesce(v_out->'fixed_payment_rows[qb,inv,amt,date]','[]'::jsonb)) <> 1
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import A.C. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import A.C. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B15';
  v_llc text := 'LLC-0012';
  v_fac uuid := '9dc95263-0e93-4909-ac53-c881b802c542';
  v_res uuid := 'a28126f5-9486-4611-b36e-3c8f41453900';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customers 355 (MC Recup) / 416 (MC) / 417 + 418 (PP)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","pn":"Private Pay (Resident''s Portion)","pt":"PrivatePay","bt":"private_pay","rt":"monthly","rate":1765.83,"s":"2026-05-01","e":"2026-05-31"}]'::jsonb;
  j_inv jsonb := '[{"leg":"220807958","num":"220807958-CP","dt":"2025-11-18","ps":"2025-11-03","pe":"2025-11-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"2217f86f-72c8-41aa-b917-ab1b5ca19625","tot":2635.1,"paid":2635.1,"bal":0.0,"st":"paid","qid":"6793","ln":"QB invoice 220807958 (id 6793). Paid 2635.10."},{"leg":"220807998","num":"220807998-CP","dt":"2025-12-01","ps":"2025-11-16","pe":"2025-11-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"2217f86f-72c8-41aa-b917-ab1b5ca19625","tot":3040.5,"paid":3040.5,"bal":0.0,"st":"paid","qid":"6891","ln":"QB invoice 220807998 (id 6891). Paid 3040.50."},{"leg":"220808007","num":"220808007-CP","dt":"2025-12-16","ps":"2025-12-01","pe":"2025-12-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":"2217f86f-72c8-41aa-b917-ab1b5ca19625","tot":3040.5,"paid":3040.5,"bal":0.0,"st":"paid","qid":"6949","ln":"QB invoice 220808007 (id 6949). Paid 3040.50."},{"leg":"220808266","num":"220808266-CP","dt":"2026-04-22","ps":"2026-05-01","pe":"2026-05-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1765.83,"paid":1765.83,"bal":0.0,"st":"paid","qid":"7847","ln":"QB invoice 220808266 (id 7847). Paid 1765.83."}]'::jsonb;
  j_line jsonb := '[{"leg":"220807958","d":"Pro-rated billing 11/03/25-11/15/25","ct":"room_and_board","a":2635.1,"ps":"2025-11-03","pe":"2025-11-15"},{"leg":"220807998","d":"Billing for 11/15/25-11/30/25","ct":"room_and_board","a":3040.5,"ps":"2025-11-16","pe":"2025-11-30"},{"leg":"220808007","d":"Billing for 12/01/2025-12/15/2025","ct":"room_and_board","a":3040.5,"ps":"2025-12-01","pe":"2025-12-15"},{"leg":"220808266","d":"May","ct":"room_and_board","a":1765.83,"ps":"2026-05-01","pe":"2026-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb":"7131","leg":"220807958","a":2635.1,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169"},{"qb":"7132","leg":"220807998","a":3040.5,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169"},{"qb":"7515","leg":"220808007","a":3040.5,"d":"2026-03-11","m":"ach","ref":"MasterCare paid into account 3856 3/11/26","n":"QB account 170; same QB payment (6283.70) also paid 220808054-CP"},{"qb":"7933","leg":"220808266","a":1765.83,"d":"2026-05-08","m":"check","ref":"1417492","n":"check of 5154.35 made out for several residents"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[{"pid":"2bf1eb88-587b-4e46-b0eb-6768cf6d5224","num":"220808054-CP","a":3243.2,"qb":"7515","qd":"2026-03-11"},{"pid":"4001761b-0f76-41f9-9143-0217c483e363","num":"220808111-CP","a":3243.2,"qb":"7516","qd":"2026-03-11"},{"pid":"09075133-ebfc-4a9e-955f-d8a0e127a9f0","num":"220808064-CP","a":3040.5,"qb":"7516","qd":"2026-03-11"},{"pid":"b023ed55-a72d-4436-b54a-2afb42bc3c35","num":"220808181-CP","a":3040.5,"qb":"8164","qd":"2026-07-02"},{"pid":"a5f27b0d-2e7e-4400-8490-62d66e1de2dc","num":"220808121-CP","a":3040.5,"qb":"8224","qd":"2026-07-16"},{"pid":"717ccc30-d8cc-4733-9513-60ba853d3638","num":"220808168-CP","a":2635.1,"qb":"8220","qd":"2026-07-16"},{"pid":"6dd214de-8923-44ff-a91d-aef1c656851a","num":"220808264-CP","a":2533.33,"qb":"8218","qd":"2026-07-16"},{"pid":"40d1a7ee-9261-4350-8f58-78c7a616af49","num":"220808323-CP","a":6334.2,"qb":"8308","qd":"2026-08-18"},{"pid":"1c467842-3ad8-4ba4-bddf-19936584b77d","num":"220808265-CP","a":588.33,"qb":"7874","qd":"2026-04-20"},{"pid":"8527f85a-134a-439d-9321-b3269ec058ef","num":"220808295-CP","a":1765.8,"qb":"8063","qd":"2026-06-05"}]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='79e9324d412bb892b3c6a9b6cbd4e5aa') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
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
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if 'QB customer 355 (MC Recup): move-in 11/03/25; home 23; MC rate $202.70 daily. QB customer 417 (PP, CEPS): transition date 04/21/2026; home 23; PP 500 until new SBA; MC 7600.00. QB customer 418 held second copies of the April and June private-pay invoices (220808271, 220808314); not imported.' <> '' and not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 355 (MC Recup): move-in 11/03/25; home 23; MC rate $202.70 daily. QB customer 417 (PP, CEPS): transition date 04/21/2026; home 23; PP 500 until new SBA; MC 7600.00. QB customer 418 held second copies of the April and June private-pay invoices (220808271, 220808314); not imported.',v_llc,false,'app_manager') returning id into v_note;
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
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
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
  if (v_out->>'new_inv_count')::int <> 4 or (v_out->>'new_inv_total')::numeric <> 10481.93 or (v_out->>'new_pay_total')::numeric <> 10481.93
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or jsonb_array_length(coalesce(v_out->'fixed_payment_rows[qb,inv,amt,date]','[]'::jsonb)) <> 10
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import C.P. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import C.P. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B15';
  v_llc text := 'LLC-0012';
  v_fac uuid := '9dc95263-0e93-4909-ac53-c881b802c542';
  v_res uuid := '3ad99d55-95d7-4933-a613-ef9b1fa9fbbd';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customers 374 (ceps) / 373 (MC)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","pn":"Private Pay (Resident''s Portion)","pt":"PrivatePay","bt":"private_pay","rt":"monthly","rate":660.55,"s":"2026-03-01","e":"2026-06-30"}]'::jsonb;
  j_inv jsonb := '[{"leg":"220808146","num":"220808146-HW","dt":"2026-02-20","ps":"2026-03-01","pe":"2026-03-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":660.55,"paid":660.55,"bal":0.0,"st":"paid","qid":"7416","ln":"QB invoice 220808146 (id 7416). Paid 660.55."},{"leg":"220808194","num":"220808194-HW","dt":"2026-03-20","ps":"2026-04-01","pe":"2026-04-30","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":660.55,"paid":660.55,"bal":0.0,"st":"paid","qid":"7608","ln":"QB invoice 220808194 (id 7608). Paid 660.55."},{"leg":"220808245","num":"220808245-HW","dt":"2026-04-20","ps":"2026-05-01","pe":"2026-05-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":660.55,"paid":660.55,"bal":0.0,"st":"paid","qid":"7782","ln":"QB invoice 220808245 (id 7782). Paid 660.55."},{"leg":"220808303","num":"220808303-HW","dt":"2026-05-20","ps":"2026-06-01","pe":"2026-06-30","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":660.55,"paid":660.55,"bal":0.0,"st":"paid","qid":"7976","ln":"QB invoice 220808303 (id 7976). Paid 660.55."}]'::jsonb;
  j_line jsonb := '[{"leg":"220808146","d":"March","ct":"room_and_board","a":660.55,"ps":"2026-03-01","pe":"2026-03-31"},{"leg":"220808194","d":"April","ct":"room_and_board","a":660.55,"ps":"2026-04-01","pe":"2026-04-30"},{"leg":"220808245","d":"May","ct":"room_and_board","a":660.55,"ps":"2026-05-01","pe":"2026-05-31"},{"leg":"220808303","d":"June","ct":"room_and_board","a":660.55,"ps":"2026-06-01","pe":"2026-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb":"7455","leg":"220808146","a":660.55,"d":"2026-03-02","m":"check","ref":"1409755","n":""},{"qb":"7710","leg":"220808194","a":660.55,"d":"2026-04-02","m":"check","ref":"1413378","n":""},{"qb":"7932","leg":"220808245","a":660.55,"d":"2026-05-08","m":"check","ref":"1417492","n":"check of 5154.35 made out for several residents"},{"qb":"8068","leg":"220808303","a":660.55,"d":"2026-06-05","m":"check","ref":"1419777","n":""}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[{"pid":"aaceb457-0650-4e78-9a2a-841ea391cf4c","num":"220808110-HW","a":660.0,"qb":"7246","qd":"2026-02-02"},{"pid":"52e65d4a-11b2-4f99-b6b8-ce73f3f26ba7","num":"220808220-HW","a":8139.45,"qb":"7830","qd":"2026-04-17"},{"pid":"19775cbc-df41-4d66-8fb5-9b0b895964c7","num":"220808286-HW","a":8139.45,"qb":"8196","qd":"2026-07-16"},{"pid":"db8fcaea-149d-4f7f-81a5-582686a53821","num":"220808334-HW","a":8139.45,"qb":"8302","qd":"2026-08-18"}]'::jsonb;
  j_pni jsonb := '[{"k":"QB invoice 220808315","t":"purchase","a":10.86,"d":"2026-05-21","ds":"PNI Purchase (coloring book)","src":"QuickBooks legacy","ref":"220808315","m":"check","n":"Was billed as QB invoice 220808315 (id 7992, 5/21/2026, line \"PNI Purchase (coloring book)\") on the CEPS private-pay account; moved to PNI as a purchase (brief rule 5)."},{"k":"QB pmt 8000 PNI","t":"deposit","a":10.86,"d":"2026-05-21","ds":"PNI","src":"CEPS","ref":"1418757","m":"check","n":"QB payment 8000, check 1418757 (10.86), that QB applied to invoice 220808315, now a PNI deposit."}]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='2d6b61ded695a83f6c2fd02e798c6090') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.resident_id=v_res and t.notes like '%'||x.k||'.%') then raise exception 'ABORT pni row exists'; end if;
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
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if 'QB customer 374 (ceps): home 23; MC rate $8,139.45; PP rate $660.55 (CEPS). QB customer 373 (MC): MasterCare long-term.' <> '' and not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 374 (ceps): home 23; MC rate $8,139.45; PP rate $660.55 (CEPS). QB customer 373 (MC): MasterCare long-term.',v_llc,false,'app_manager') returning id into v_note;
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
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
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
  ) || jsonb_build_object('new_pni[type,amt,date,desc,ref]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,reference_number) order by txn_type desc) from pni_transaction where resident_id=v_res and notes like '%'||v_batch||'%'),
    'new_pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like '%'||v_batch||'%'),
    'new_pni_purchase', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like '%'||v_batch||'%' and txn_type='purchase'),
    'new_pni_deposit', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like '%'||v_batch||'%' and txn_type='deposit')) into v_out;
  if (v_out->>'new_inv_count')::int <> 4 or (v_out->>'new_inv_total')::numeric <> 2642.2 or (v_out->>'new_pay_total')::numeric <> 2642.2
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or jsonb_array_length(coalesce(v_out->'fixed_payment_rows[qb,inv,amt,date]','[]'::jsonb)) <> 4
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0
     or (v_out->>'new_pni_count')::int <> 2 or (v_out->>'new_pni_purchase')::numeric <> 10.86 or (v_out->>'new_pni_deposit')::numeric <> 10.86 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import H.W. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import H.W. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B15';
  v_llc text := 'LLC-0012';
  v_fac uuid := '9dc95263-0e93-4909-ac53-c881b802c542';
  v_res uuid := '6ef088e9-ecb0-4c97-980e-fc1a02785d71';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customer 405 (MC)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[]'::jsonb;
  j_inv jsonb := '[]'::jsonb;
  j_line jsonb := '[]'::jsonb;
  j_pay jsonb := '[]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[{"pid":"e54d7dd4-91d7-4403-9100-4fa57fc83708","num":"220808164-GR","a":5328.0,"qb":"8229","qd":"2026-07-16"},{"pid":"45d0026b-4c8b-4d9b-8264-362dd9d06c25","num":"220808224-GR","a":5328.0,"qb":"8230","qd":"2026-07-16"},{"pid":"21425b78-6ad6-47c9-a547-b65dfad396b8","num":"220808289-GR","a":5328.0,"qb":"8231","qd":"2026-07-16"}]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='9afe277fd8fc799c287565375791e3eb') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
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
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if '' <> '' and not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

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
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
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
  if (v_out->>'new_inv_count')::int <> 0 or (v_out->>'new_inv_total')::numeric <> 0 or (v_out->>'new_pay_total')::numeric <> 0
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or jsonb_array_length(coalesce(v_out->'fixed_payment_rows[qb,inv,amt,date]','[]'::jsonb)) <> 3
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import G.R. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import G.R. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
