-- QuickBooks legacy import (Vita Bella, LLC-0012), batch QB-LEGACY-2026-12-LLC0012-P3-B14: two residents already in the CRM.
--   D.V. (resident 54c63819-...): 9 historical invoices $53,161.40 (4 MasterCare Recuperative 8/25-11/15/2025, 5 MasterCare
--         Long-Term 11/25/2025-3/31/2026), all paid; 9 payment rows $53,161.40; 2 ended legacy billing profiles;
--         QB payment ids on 2 existing payment rows (amount/date unchanged).
--   M.F. (resident 897341ec-...): 9 historical invoices $49,463.29 (3 MasterCare Recuperative 5/28-8/25/2025, 6 MasterCare
--         Long-Term 8/26/2025-2/28/2026, January 2026 left out), all paid; 9 payment rows $49,463.29; 2 ended legacy
--         billing profiles; QB payment ids on 3 existing payment rows (amount/date unchanged).
-- Nothing here bills, schedules or emails: legacy profiles are status 'ended', billing_active false, recurring false;
-- invoices are is_legacy_import and status 'paid'. Assignments, stays and occupancy are not touched.
-- Each resident block is GUARDED and all-or-nothing: it checks identity, that none of its invoice numbers or QB payment
-- ids exist yet (a void row of the bad MC-OPEN-20260811 batch does not count), and after writing it checks every total.
-- Any mismatch rolls that block back and leaves a WARNING, so this migration can never fail the deploy and re-running it
-- writes nothing.
-- Proof: rolled-back run on a local Postgres 16 copy of the live rows and guards (both blocks), applied twice there
-- (second run skipped), and a read-only preflight on live 2026-12-17 (0 clashing invoice numbers / QB payment ids).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B14';
  v_llc text := 'LLC-0012';
  v_fac uuid := '221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc';
  v_res uuid := '54c63819-ef88-4290-aacb-36467faf704b';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customers 304 "MC Recup", 365 "MC"';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","pn":"MasterCare Recuperative","pt":"mastercare_recuperative","bt":"recuperative","rt":"daily","rate":202.7,"s":"2025-08-25","e":"2025-11-15"},{"pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","pn":"MasterCare Long-Term","pt":"mastercare_long_term","bt":"long_term","rt":"monthly","rate":8700.0,"s":"2025-11-25","e":"2026-03-31"}]'::jsonb;
  j_inv jsonb := '[{"leg":"1139110","num":"1139110-DV","dt":"2025-10-03","ps":"2025-08-25","pe":"2025-09-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":7297.2,"paid":7297.2,"bal":0.0,"st":"paid","qid":"6381","ln":"QB invoice 1139110 (id 6381). Paid 7297.20. QB memo: Pro-rated billing."},{"leg":"220807909","num":"220807909-DV","dt":"2025-10-16","ps":"2025-10-01","pe":"2025-10-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3040.5,"paid":3040.5,"bal":0.0,"st":"paid","qid":"6531","ln":"QB invoice 220807909 (id 6531). Paid 3040.50."},{"leg":"220807946","num":"220807946-DV","dt":"2025-10-31","ps":"2025-10-16","pe":"2025-10-31","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3243.2,"paid":3243.2,"bal":0.0,"st":"paid","qid":"6671","ln":"QB invoice 220807946 (id 6671). Paid 3243.20."},{"leg":"220807954","num":"220807954-DV","dt":"2025-11-15","ps":"2025-11-01","pe":"2025-11-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3040.5,"paid":3040.5,"bal":0.0,"st":"paid","qid":"6785","ln":"QB invoice 220807954 (id 6785). Paid 3040.50."},{"leg":"220808011","num":"220808011-DV","dt":"2025-11-30","ps":"2025-11-25","pe":"2025-11-30","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":1740.0,"paid":1740.0,"bal":0.0,"st":"paid","qid":"6959","ln":"QB invoice 220808011 (id 6959). Paid 1740.00."},{"leg":"220808040","num":"220808040-DV","dt":"2025-12-31","ps":"2025-12-01","pe":"2025-12-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":8700.0,"paid":8700.0,"bal":0.0,"st":"paid","qid":"7023","ln":"QB invoice 220808040 (id 7023). Paid 8700.00."},{"leg":"220808095","num":"220808095-DV","dt":"2026-01-31","ps":"2026-01-01","pe":"2026-01-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":8700.0,"paid":8700.0,"bal":0.0,"st":"paid","qid":"7228","ln":"QB invoice 220808095 (id 7228). Paid 8700.00."},{"leg":"220808151","num":"220808151-DV","dt":"2026-02-28","ps":"2026-02-01","pe":"2026-02-28","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":8700.0,"paid":8700.0,"bal":0.0,"st":"paid","qid":"7435","ln":"QB invoice 220808151 (id 7435). Paid 8700.00."},{"leg":"220808210","num":"220808210-DV","dt":"2026-03-31","ps":"2026-03-01","pe":"2026-03-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":8700.0,"paid":8700.0,"bal":0.0,"st":"paid","qid":"7681","ln":"QB invoice 220808210 (id 7681). Paid 8700.00."}]'::jsonb;
  j_line jsonb := '[{"leg":"1139110","d":"Pro-rated billing 08/25/25-09/30/25 (36 days x 202.70)","ct":"room_and_board","a":7297.2,"ps":"2025-08-25","pe":"2025-09-30"},{"leg":"220807909","d":"Billing 10/01/25-10/15/25 (15 days x 202.70)","ct":"room_and_board","a":3040.5,"ps":"2025-10-01","pe":"2025-10-15"},{"leg":"220807946","d":"Billing 10/16/25-10/31/25 (16 days x 202.70)","ct":"room_and_board","a":3243.2,"ps":"2025-10-16","pe":"2025-10-31"},{"leg":"220807954","d":"Billing 11/01/25-11/15/25 (15 days x 202.70)","ct":"room_and_board","a":3040.5,"ps":"2025-11-01","pe":"2025-11-15"},{"leg":"220808011","d":"Billing 11/25/25-11/30/25 (6 days x 290.00)","ct":"room_and_board","a":1740.0,"ps":"2025-11-25","pe":"2025-11-30"},{"leg":"220808040","d":"Billing for December 2025","ct":"room_and_board","a":8700.0,"ps":"2025-12-01","pe":"2025-12-31"},{"leg":"220808095","d":"Billing for January 2026","ct":"room_and_board","a":8700.0,"ps":"2026-01-01","pe":"2026-01-31"},{"leg":"220808151","d":"Billing for February 2026","ct":"room_and_board","a":8700.0,"ps":"2026-02-01","pe":"2026-02-28"},{"leg":"220808210","d":"Billing for March 2026","ct":"room_and_board","a":8700.0,"ps":"2026-03-01","pe":"2026-03-31"}]'::jsonb;
  j_pay jsonb := '[{"qb":"7133","leg":"1139110","a":7297.2,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169 (bank-feed account)"},{"qb":"7134","leg":"220807909","a":3040.5,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169 (bank-feed account)"},{"qb":"7135","leg":"220807946","a":3243.2,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169 (bank-feed account)"},{"qb":"7136","leg":"220807954","a":3040.5,"d":"2026-01-21","m":"ach","ref":"Paid into Acct. 3856","n":"QB account 169 (bank-feed account)"},{"qb":"7491","leg":"220808011","a":1740.0,"d":"2026-03-11","m":"ach","ref":"","n":"one QB payment of 19140.00 split over three invoices; QB account Due From - Other LLCs, memo MasterCare paid into account 3856 03/11/26"},{"qb":"7491","leg":"220808040","a":8700.0,"d":"2026-03-11","m":"ach","ref":"","n":"one QB payment of 19140.00 split over three invoices; QB account Due From - Other LLCs, memo MasterCare paid into account 3856 03/11/26"},{"qb":"7491","leg":"220808095","a":8700.0,"d":"2026-03-11","m":"ach","ref":"","n":"one QB payment of 19140.00 split over three invoices; QB account Due From - Other LLCs, memo MasterCare paid into account 3856 03/11/26"},{"qb":"7831","leg":"220808151","a":8700.0,"d":"2026-04-17","m":"ach","ref":"015SRRFZAXYD3AD","n":"MasterCare Bill.com"},{"qb":"7832","leg":"220808210","a":8700.0,"d":"2026-04-17","m":"ach","ref":"015BHGGZOPYD3AE","n":"MasterCare Bill.com"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[{"pid":"aac32b0b-f1e5-4ca2-9067-5ae075972c66","num":"220808277-DV","a":8700.0,"qb":"8238","qd":"2026-07-16"},{"pid":"6f33a3e5-0b91-4f89-b710-9e3d117820a9","num":"220808325-DV","a":8700.0,"qb":"8304","qd":"2026-08-18"}]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='c9b4f35383a6afa0b20c68d2819d5c52') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where (a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) and not (a.status='void' and a.import_batch_id='MC-OPEN-20260811')) then raise exception 'ABORT invoice exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 304 (MC Recup, inactive): move-in 8/15/25; QB note rate $202.07 daily (the invoices bill $202.70 a day); QB note: went to the hospital 09/22/25 and hasn''t returned. QB customer 365 (MC): move-in 08/15/2025; transition to MasterCare 11/25/25; Home 18; MC rate $8,700; PP rate $500. Not billed in QuickBooks: 8/15-8/24/2025 and 11/16-11/24/2025.',v_llc,false,'app_manager') returning id into v_note;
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
  if (v_out->>'new_inv_count')::int <> 9 or (v_out->>'new_inv_total')::numeric <> 53161.40 or (v_out->>'new_pay_total')::numeric <> 53161.40
     or (v_out->>'new_inv_balance')::numeric <> 0.00 or (v_out->>'new_profiles')::int <> 2 or (v_out->>'new_line_total')::numeric <> 53161.40 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import D.V. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import D.V. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B14';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := '897341ec-30e2-491d-9284-43da4cac1664';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customers 292 "MC Recup", 337 "MC"';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","pn":"MasterCare Recuperative","pt":"mastercare_recuperative","bt":"recuperative","rt":"daily","rate":202.07,"s":"2025-05-28","e":"2025-08-25"},{"pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","pn":"MasterCare Long-Term","pt":"mastercare_long_term","bt":"long_term","rt":"monthly","rate":6000.0,"s":"2025-08-26","e":"2026-02-28"}]'::jsonb;
  j_inv jsonb := '[{"leg":"1138831","num":"1138831-MF","dt":"2025-06-16","ps":"2025-05-28","pe":"2025-06-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":6870.38,"paid":6870.38,"bal":0.0,"st":"paid","qid":"4654","ln":"QB invoice 1138831 (id 4654). Paid 6870.38."},{"leg":"1138877","num":"1138877-MF","dt":"2025-07-10","ps":"2025-07-01","pe":"2025-07-31","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":6364.17,"paid":6364.17,"bal":0.0,"st":"paid","qid":"4906","ln":"QB invoice 1138877 (id 4906). Paid 6364.17. Includes a 100.00 QB late fee applied Aug 10, 2025."},{"leg":"1138958","num":"1138958-MF","dt":"2025-08-22","ps":"2025-08-01","pe":"2025-08-25","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":5067.5,"paid":5067.5,"bal":0.0,"st":"paid","qid":"5147","ln":"QB invoice 1138958 (id 5147). Paid 5067.50. QB memo: Final bill, transitioned 8/26."},{"leg":"1139115","num":"1139115-MF","dt":"2025-08-31","ps":"2025-08-26","pe":"2025-08-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":1161.24,"paid":1161.24,"bal":0.0,"st":"paid","qid":"6387","ln":"QB invoice 1139115 (id 6387). Paid 1161.24."},{"leg":"1139116","num":"1139116-MF","dt":"2025-09-30","ps":"2025-09-01","pe":"2025-09-30","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":6000.0,"paid":6000.0,"bal":0.0,"st":"paid","qid":"6388","ln":"QB invoice 1139116 (id 6388). Paid 6000.00."},{"leg":"1139117","num":"1139117-MF","dt":"2025-10-31","ps":"2025-10-01","pe":"2025-10-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":6000.0,"paid":6000.0,"bal":0.0,"st":"paid","qid":"6389","ln":"QB invoice 1139117 (id 6389). Paid 6000.00."},{"leg":"220807988","num":"220807988-MF","dt":"2025-11-30","ps":"2025-11-01","pe":"2025-11-30","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":6000.0,"paid":6000.0,"bal":0.0,"st":"paid","qid":"6876","ln":"QB invoice 220807988 (id 6876). Paid 6000.00."},{"leg":"220808043","num":"220808043-MF","dt":"2025-12-31","ps":"2025-12-01","pe":"2025-12-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":6000.0,"paid":6000.0,"bal":0.0,"st":"paid","qid":"7026","ln":"QB invoice 220808043 (id 7026). Paid 6000.00."},{"leg":"220808155","num":"220808155-MF","dt":"2026-02-28","ps":"2026-02-01","pe":"2026-02-28","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":6000.0,"paid":6000.0,"bal":0.0,"st":"paid","qid":"7439","ln":"QB invoice 220808155 (id 7439). Paid 6000.00."}]'::jsonb;
  j_line jsonb := '[{"leg":"1138831","d":"Billing for 05/28/25-05/31/25 (4 days x 202.07)","ct":"room_and_board","a":808.28,"ps":"2025-05-28","pe":"2025-06-30"},{"leg":"1138831","d":"Billing for 06/01/25-06/15/25 (15 days x 202.07)","ct":"room_and_board","a":3031.05,"ps":"2025-05-28","pe":"2025-06-30"},{"leg":"1138831","d":"Billing for 06/16/25-06/30/25 (15 days x 202.07)","ct":"room_and_board","a":3031.05,"ps":"2025-05-28","pe":"2025-06-30"},{"leg":"1138877","d":"Billing for 07/01/25-07/31/25 (31 days x 202.07)","ct":"room_and_board","a":6264.17,"ps":"2025-07-01","pe":"2025-07-31"},{"leg":"1138877","d":"Late fee (flat, applied Aug 10, 2025)","ct":"manual_charge","a":100.0,"ps":"2025-07-01","pe":"2025-07-31"},{"leg":"1138958","d":"Billing for 08/01/25-08/25/25, final recuperative bill (25 days x 202.70)","ct":"room_and_board","a":5067.5,"ps":"2025-08-01","pe":"2025-08-25"},{"leg":"1139115","d":"Aug prorated 08/26/25-08/31/25 (6 days x 193.54)","ct":"room_and_board","a":1161.24,"ps":"2025-08-26","pe":"2025-08-31"},{"leg":"1139116","d":"Billing for September 2025","ct":"room_and_board","a":6000.0,"ps":"2025-09-01","pe":"2025-09-30"},{"leg":"1139117","d":"Billing for October 2025","ct":"room_and_board","a":6000.0,"ps":"2025-10-01","pe":"2025-10-31"},{"leg":"220807988","d":"Billing for November 2025","ct":"room_and_board","a":6000.0,"ps":"2025-11-01","pe":"2025-11-30"},{"leg":"220808043","d":"Billing for December 2025","ct":"room_and_board","a":6000.0,"ps":"2025-12-01","pe":"2025-12-31"},{"leg":"220808155","d":"Billing for February 2026","ct":"room_and_board","a":6000.0,"ps":"2026-02-01","pe":"2026-02-28"}]'::jsonb;
  j_pay jsonb := '[{"qb":"5092","leg":"1138831","a":6870.38,"d":"2025-08-12","m":"ach","ref":"","n":""},{"qb":"6848","leg":"1138877","a":6364.17,"d":"2025-11-24","m":"ach","ref":"","n":"QB account 169 (bank-feed account)"},{"qb":"7188","leg":"1138958","a":5067.5,"d":"2026-01-21","m":"ach","ref":"","n":"QB account 169 (bank-feed account)"},{"qb":"7185","leg":"1139115","a":1161.24,"d":"2026-01-21","m":"ach","ref":"","n":"QB account 169 (bank-feed account)"},{"qb":"7186","leg":"1139116","a":6000.0,"d":"2026-01-21","m":"ach","ref":"","n":"QB account 169 (bank-feed account)"},{"qb":"7187","leg":"1139117","a":6000.0,"d":"2026-01-21","m":"ach","ref":"","n":"QB account 169 (bank-feed account)"},{"qb":"7498","leg":"220807988","a":6000.0,"d":"2026-03-11","m":"ach","ref":"","n":"one QB payment of 12000.00 split over two invoices; QB account Due From - Other LLCs, memo MasterCare paid into account 3856 03/11/26"},{"qb":"7498","leg":"220808043","a":6000.0,"d":"2026-03-11","m":"ach","ref":"","n":"one QB payment of 12000.00 split over two invoices; QB account Due From - Other LLCs, memo MasterCare paid into account 3856 03/11/26"},{"qb":"7820","leg":"220808155","a":6000.0,"d":"2026-04-17","m":"ach","ref":"015ZKKXXVJYD39X","n":"MasterCare Bill.com"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[{"pid":"dc01cde7-2270-4972-9368-a99f72a026ae","num":"220808213-MF","a":6000.0,"qb":"7819","qd":"2026-04-17"},{"pid":"a2b06ac0-1560-47a5-a2d2-3c7a9af79d19","num":"220808278-MF","a":6000.0,"qb":"8200","qd":"2026-07-15"},{"pid":"f3098464-d32d-4e6e-8c21-8bc6b7014206","num":"220808326-MF","a":6000.0,"qb":"8312","qd":"2026-08-18"}]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and md5(lower(first_name||' '||last_name))='1793df1b4e2abed01cfabfc91617cc17') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where (a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) and not (a.status='void' and a.import_batch_id='MC-OPEN-20260811')) then raise exception 'ABORT invoice exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 292 (MC Recup): DOA 5/28/25; transitioned to MasterCare Long-Term 8/26/2025. QB customer 337 (MC): billing starts 08/26/25; MC rate $6,000 per month; PP rate $500 per month; approved for MC 08/12/25.',v_llc,false,'app_manager') returning id into v_note;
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
  if (v_out->>'new_inv_count')::int <> 9 or (v_out->>'new_inv_total')::numeric <> 49463.29 or (v_out->>'new_pay_total')::numeric <> 49463.29
     or (v_out->>'new_inv_balance')::numeric <> 0.00 or (v_out->>'new_profiles')::int <> 2 or (v_out->>'new_line_total')::numeric <> 49463.29 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import M.F. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import M.F. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
