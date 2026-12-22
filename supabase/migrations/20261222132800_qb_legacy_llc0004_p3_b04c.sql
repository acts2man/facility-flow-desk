-- QuickBooks legacy import, Golden Legacy Elderly Care (CRM LLC-0004), batch QB-LEGACY-2026-12-LLC0004-P3-B05 (piece B04c): 6 former residents billed in
-- this company's old QuickBooks and not in the CRM under any company (name variants checked live 2026-12-22).
-- Migration version stamp: set at merge time (later than the live ledger max).
-- Each person: a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update, so they
-- never appear in this public repository; 1901-01-01 stands in for the date of birth), one stay (not current; no assignment, bed or
-- occupancy row), one ended profile (never billed by the CRM, recurring off), one internal note (no contact details or record numbers).
--   person MAA: 5 invoices $13,942.83 (5 lines), 7 payment rows $13,942.83, 1 profile(s), home #4, open balance $0.00.
--   person MP: 3 invoices $6,466.24 (3 lines), 3 payment rows $6,466.24, 1 profile(s), home #21, open balance $0.00.
--   person NM: 7 invoices $31,500.00 (7 lines), 7 payment rows $31,500.00, 1 profile(s), home #22, open balance $0.00.
--   person JP: 1 invoices $5,000.00 (1 lines), 1 payment rows $5,000.00, 1 profile(s), home not recorded in QuickBooks, open balance $0.00.
--   person LA: 3 invoices $7,398.94 (4 lines), 2 payment rows $5,392.72, write-offs $2,006.22, 1 profile(s), home not recorded in QuickBooks, open balance $0.00.
--   person DK: 3 invoices $15,535.71 (4 lines), 2 payment rows $10,000.00, write-offs $5,535.71, 1 profile(s), home not recorded in QuickBooks, open balance $0.00.
-- Payers: existing MasterCare Recuperative and Private Pay (Full); no payer or customer is created. Every imported invoice was paid
-- in QuickBooks, or cleared there by a credit memo "to adjust balance for deletion" (imported as written off); nothing open is imported.
-- Held / not imported (REPORT.md, GL-Q4c1): person MAA QB invoice 434795 (03/31-04/15/2025, $3,233.12) and QB payment 3665, the only
-- payment applied to it (dated 01/15/2025, before admission, no method, keyed in a clean-up session). Left to another piece (REMAINING.txt):
-- two more people of the B04/B05 list.
-- Due dates are QuickBooks's own. Nothing here bills, schedules or emails.
-- Each block is guarded and all-or-nothing: an existing id, placeholder key or real-name fingerprint, invoice number (bare, legacy or
-- any suffix, in any company and status; commas, spaces and leading zeros ignored; no exemptions needed, live replay 0 rows),
-- QuickBooks payment id (as id or as reference), same reference and date, a CRM payment of the person with the same check number or
-- amount within 3 days, an invoice of the same person and payer type over an overlapping period (any company; a NULL or impossible
-- period end counts as the end of its start month), a missing payer, or any post-check mismatch rolls that block back with a WARNING
-- (never fails the deploy; re-running writes nothing). Attribution: System. Proof: b04c/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B05';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := '298ed9f2-03d4-5e15-87c1-e67e8c4437d6';
  v_stay uuid := '76b221b8-65b0-53b1-bd34-5f00d58d6fa7';
  v_note uuid := 'ab75dfda-3210-5416-b129-05b6bd927cb1';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 208';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-03-08", "e": "2025-05-31", "rt": "daily", "id": "8445ca81-435e-575b-a4dc-3eab950ee4d5", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 208). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "434759", "num": "434759-MAA", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-08", "pe": "2025-03-15", "tot": 1616.56, "paid": 1616.56, "wo": 0.0, "st": "paid", "qid": "3504", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434759 (id 3504), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "434760", "num": "434760-MAA", "dt": "2025-03-15", "due": "2025-04-14", "ps": "2025-03-16", "pe": "2025-03-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "3505", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434760 (id 3505), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "434798", "num": "434798-MAA", "dt": "2025-04-30", "due": "2025-05-15", "ps": "2025-04-16", "pe": "2025-04-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "3595", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434798 (id 3595), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "434832", "num": "434832-MAA", "dt": "2025-05-14", "due": "2025-06-13", "ps": "2025-05-01", "pe": "2025-05-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "3768", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434832 (id 3768), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "434856", "num": "434856-MAA", "dt": "2025-05-30", "due": "2025-06-14", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "3816", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434856 (id 3816), billed to MasterCare Recuperative. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "434759-MAA", "d": "MasterCare Recuperative, 03/08/2025-03/15/2025 (8 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 1616.56, "a": 1616.56, "ps": "2025-03-08", "pe": "2025-03-15"}, {"num": "434760-MAA", "d": "MasterCare Recuperative, 03/16/2025-03/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-16", "pe": "2025-03-30"}, {"num": "434798-MAA", "d": "MasterCare Recuperative, 04/16/2025-04/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-04-16", "pe": "2025-04-30"}, {"num": "434832-MAA", "d": "MasterCare Recuperative, 05/01/2025-05/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-05-01", "pe": "2025-05-15"}, {"num": "434856-MAA", "d": "MasterCare Recuperative, 05/16/2025-05/31/2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3582", "num": "434759-MAA", "a": 1616.56, "d": "2025-04-15", "m": "ach", "ref": "", "n": "QuickBooks payment method ACH. 1,616.56 of a 1,716.56 payment over 2 invoices (QB memo \"4.15.25\")."}, {"qb": "3582", "num": "434760-MAA", "a": 100.0, "d": "2025-04-15", "m": "ach", "ref": "", "n": "QuickBooks payment method ACH. 100.00 of a 1,716.56 payment over 2 invoices (QB memo \"4.15.25\")."}, {"qb": "3690", "num": "434760-MAA", "a": 2828.98, "d": "2025-04-15", "m": "other", "ref": "", "n": "QuickBooks names no payment method. Keyed in QuickBooks on 05/07/2025."}, {"qb": "3849", "num": "434760-MAA", "a": 102.07, "d": "2025-06-09", "m": "ach", "ref": "", "n": "QuickBooks payment method ACH."}, {"qb": "3856", "num": "434798-MAA", "a": 3031.05, "d": "2025-06-09", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "3884", "num": "434832-MAA", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": "QuickBooks payment method ACH."}, {"qb": "3929", "num": "434856-MAA", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": "QuickBooks payment method ACH."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='mr.|an.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('6fa48954441b7aa7f4adaafda69563fa','f078e27b673255b47989df9ea033e404','e564b91b05fc00baf41e5f993df2867a','ea12502a217fd957fc25a44aabb5b75c')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg)
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  -- overlap guard: same person, same payer TYPE, overlapping period, any company, not void. A NULL or impossible period_end
  -- (before period_start, or a typo year) counts as the end of its period_start month.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date) join payer_alias px on px.id=x.pa
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=split_part(px.canonical,'_',1) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch and a.period_start is not null and a.period_start<=x.pe
               and (case when a.period_end is null or a.period_end<a.period_start or a.period_end>date '2100-01-01' then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end)>=x.ps)
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the person's CRM payments (any company, soft-deleted too): same check number, or same amount within 3 days
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text)
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3)))
    then raise exception 'ABORT a CRM payment of this person matches a QuickBooks payment (check number, or amount within 3 days)'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into s0 from resident_stay where resident_id=v_res; select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into g0 from assignment where resident_id=v_res;
  v_ck0 := 'new resident';

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Mr.', 'An.', '1901-01-01', 'mr.|an.|1901-01-01', 'discharged', v_llc, '2025-03-08', '2025-05-31',
          'Former resident, created from the QuickBooks legacy import. Admitted 2025-03-08 (QuickBooks customer notes); move-out not recorded, last billed day 2025-05-31.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-03-08', '2025-05-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Admitted 2025-03-08 (QuickBooks customer notes); move-out not recorded, last billed day 2025-05-31.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/22/2026)

MasterCare Recuperative, $202.07 a day. QuickBooks notes: date of admission 03/08/2025; the address in QuickBooks (7695 Sun River Dr) is read as home #4 (7695 River Village Drive). Billed twice a month from 03/08 to 05/31/2025. Imported 5 invoices, all paid by MasterCare. NOT imported (question): the 03/31-04/15/2025 invoice ($3,233.12): the only payment QuickBooks applied to it is dated 01/15/2025 (before he arrived), has no method and was keyed during a clean-up session, so it may not be real money. Move-out date not in QuickBooks.',v_llc,false,'app_manager');
  end if;

  v_ck1 := 'new resident';
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'checksum_existing', v_ck1,
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res and id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='purchase'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 13942.83 or (v_out->>'pay_total')::numeric <> 13942.83
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 13942.83 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 5}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person MAA committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person MAA skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B05';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c';
  v_res uuid := '3f0bd2f5-56d3-5530-8a2f-24584e612358';
  v_stay uuid := 'fa1ab813-0f5c-5485-94da-ca3ac0b8f8b3';
  v_note uuid := '22c01226-fb18-540f-b1a8-d1312b443d0d';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 207';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-03-07", "e": "2025-04-07", "rt": "daily", "id": "738d92de-92d9-55ae-9c2e-49c3ff098df4", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 207). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "434756", "num": "434756-MP", "dt": "2025-03-10", "due": "2025-03-25", "ps": "2025-03-07", "pe": "2025-03-15", "tot": 1818.63, "paid": 1818.63, "wo": 0.0, "st": "paid", "qid": "3500", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434756 (id 3500), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "434761", "num": "434761-MP", "dt": "2025-03-30", "due": "2025-04-14", "ps": "2025-03-16", "pe": "2025-03-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "3506", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434761 (id 3506), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "434834", "num": "434834-MP", "dt": "2025-05-14", "due": "2025-05-29", "ps": "2025-03-31", "pe": "2025-04-07", "tot": 1616.56, "paid": 1616.56, "wo": 0.0, "st": "paid", "qid": "3770", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434834 (id 3770), billed to MasterCare Recuperative. QB memo \"Final Billing 03/31/25-04/07/25\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "434756-MP", "d": "MasterCare Recuperative, 03/07/2025-03/15/2025 (9 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 1818.63, "a": 1818.63, "ps": "2025-03-07", "pe": "2025-03-15"}, {"num": "434761-MP", "d": "MasterCare Recuperative, 03/16/2025-03/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-16", "pe": "2025-03-30"}, {"num": "434834-MP", "d": "MasterCare Recuperative, 03/31/2025-04/07/2025 (8 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 1616.56, "a": 1616.56, "ps": "2025-03-31", "pe": "2025-04-07"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3855", "num": "434756-MP", "a": 1818.63, "d": "2025-06-09", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "3857", "num": "434761-MP", "a": 3031.05, "d": "2025-06-09", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "3858", "num": "434834-MP", "a": 1616.56, "d": "2025-06-09", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='mg.|pr.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('78b2b0784d2fd28f272307a9602b6e14','3cca86ff2147e78a8789cff85db2df40','3dd8b3d3e612a6ae7b22fedd80ceac9e')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg)
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  -- overlap guard: same person, same payer TYPE, overlapping period, any company, not void. A NULL or impossible period_end
  -- (before period_start, or a typo year) counts as the end of its period_start month.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date) join payer_alias px on px.id=x.pa
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=split_part(px.canonical,'_',1) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch and a.period_start is not null and a.period_start<=x.pe
               and (case when a.period_end is null or a.period_end<a.period_start or a.period_end>date '2100-01-01' then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end)>=x.ps)
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the person's CRM payments (any company, soft-deleted too): same check number, or same amount within 3 days
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text)
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3)))
    then raise exception 'ABORT a CRM payment of this person matches a QuickBooks payment (check number, or amount within 3 days)'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into s0 from resident_stay where resident_id=v_res; select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into g0 from assignment where resident_id=v_res;
  v_ck0 := 'new resident';

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Mg.', 'Pr.', '1901-01-01', 'mg.|pr.|1901-01-01', 'discharged', v_llc, '2025-03-07', '2025-04-07',
          'Former resident, created from the QuickBooks legacy import. Admitted 2025-03-07 and moved out 2025-04-07 (QuickBooks customer notes).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-03-07', '2025-04-07', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #21 (1986 Leford Way)). Admitted 2025-03-07 and moved out 2025-04-07 (QuickBooks customer notes).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/22/2026)

MasterCare Recuperative, $202.07 a day, private room, home #21 (QuickBooks address 1986 Leford Way). QuickBooks notes: date of admission 03/07/2025, moved out 4/7/25; the notes also say "Long Term" while the QuickBooks customer and invoices are MasterCare Recuperative (question). 3 invoices, all paid on 06/09/2025 (QuickBooks names no method).',v_llc,false,'app_manager');
  end if;

  v_ck1 := 'new resident';
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'checksum_existing', v_ck1,
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res and id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='purchase'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 6466.24 or (v_out->>'pay_total')::numeric <> 6466.24
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 6466.24 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person MP committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person MP skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B05';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'e0c26237-b796-4fd8-8a3f-782647bca9ed';
  v_res uuid := 'af09af69-892f-583c-8283-41f0106c58af';
  v_stay uuid := 'a9e404a7-536f-5e5c-8aa5-f0fca52b0ffe';
  v_note uuid := '91297f3a-7364-519d-b4fd-40c26c2c9d35';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 200';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4500, "s": "2024-12-01", "e": "2025-06-30", "rt": "monthly", "id": "f3658806-4587-51b1-a5ad-b2d9e7c9b2c4", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 200). Private Pay (Full); monthly rate 4,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "434681", "num": "434681-NM", "dt": "2024-12-02", "due": "2024-12-02", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "2992", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434681 (id 2992), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "434701", "num": "434701-NM", "dt": "2024-12-18", "due": "2025-01-10", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "3088", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434701 (id 3088), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "434726", "num": "434726-NM", "dt": "2025-01-20", "due": "2025-02-10", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "3271", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434726 (id 3271), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "434748", "num": "434748-NM", "dt": "2025-02-20", "due": "2025-03-10", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "3446", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434748 (id 3446), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "434772", "num": "434772-NM", "dt": "2025-03-20", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "3526", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434772 (id 3526), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "434808", "num": "434808-NM", "dt": "2025-04-20", "due": "2025-05-10", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "3606", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434808 (id 3606), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "434847", "num": "434847-NM", "dt": "2025-05-20", "due": "2025-06-10", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "3787", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434847 (id 3787), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "434681-NM", "d": "Shared room with level of care - December 2024", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "434701-NM", "d": "Shared room with level of care - January 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "434726-NM", "d": "Shared room with level of care - February 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-02-01", "pe": "2025-02-28"}, {"num": "434748-NM", "d": "Shared room with level of care - March 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "434772-NM", "d": "Shared room with level of care - April 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "434808-NM", "d": "Shared room with level of care - May 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "434847-NM", "d": "Shared room with level of care - June 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-06-01", "pe": "2025-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3087", "num": "434681-NM", "a": 4500, "d": "2024-12-01", "m": "check", "ref": "0097", "n": "Check number from the QB invoice memo \"PIF with Check # 0097\"; the QB payment itself has no number."}, {"qb": "3195", "num": "434701-NM", "a": 4500, "d": "2025-01-02", "m": "check", "ref": "1001", "n": ""}, {"qb": "3288", "num": "434726-NM", "a": 4500, "d": "2025-01-24", "m": "check", "ref": "1002", "n": ""}, {"qb": "3467", "num": "434748-NM", "a": 4500, "d": "2025-02-26", "m": "check", "ref": "1004", "n": ""}, {"qb": "3557", "num": "434772-NM", "a": 4500, "d": "2025-03-27", "m": "check", "ref": "1009", "n": ""}, {"qb": "3658", "num": "434808-NM", "a": 4500, "d": "2025-04-26", "m": "check", "ref": "1012", "n": ""}, {"qb": "3832", "num": "434847-NM", "a": 4500, "d": "2025-06-02", "m": "check", "ref": "1017", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='nd.|mt.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('2bcac1f3fb155a290ea711347ab8167c','770b32877744c5f4b6b2b963cc15dcb6','4629ae8f2adb16ef5ca625c98e7229b0')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg)
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  -- overlap guard: same person, same payer TYPE, overlapping period, any company, not void. A NULL or impossible period_end
  -- (before period_start, or a typo year) counts as the end of its period_start month.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date) join payer_alias px on px.id=x.pa
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=split_part(px.canonical,'_',1) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch and a.period_start is not null and a.period_start<=x.pe
               and (case when a.period_end is null or a.period_end<a.period_start or a.period_end>date '2100-01-01' then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end)>=x.ps)
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the person's CRM payments (any company, soft-deleted too): same check number, or same amount within 3 days
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text)
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3)))
    then raise exception 'ABORT a CRM payment of this person matches a QuickBooks payment (check number, or amount within 3 days)'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into s0 from resident_stay where resident_id=v_res; select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into g0 from assignment where resident_id=v_res;
  v_ck0 := 'new resident';

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Nd.', 'Mt.', '1901-01-01', 'nd.|mt.|1901-01-01', 'discharged', v_llc, '2024-11-26', '2025-06-30',
          'Former resident, created from the QuickBooks legacy import. Moved in 2024-11-26 (QuickBooks customer notes); move-out not recorded, last billed month June 2025.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2024-11-26', '2025-06-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #22 (2710 Eastern Avenue)). Moved in 2024-11-26 (QuickBooks customer notes); move-out not recorded, last billed month June 2025.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/22/2026)

Private pay, shared room, $4,500 a month, home #22. QuickBooks notes: move-in 11/26/24. December 2024 to June 2025 imported (7 invoices), all paid by check. QuickBooks has no invoice for 11/26-11/30/2024. Move-out date not in QuickBooks; last billed month June 2025.',v_llc,false,'app_manager');
  end if;

  v_ck1 := 'new resident';
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'checksum_existing', v_ck1,
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res and id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='purchase'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 31500.0 or (v_out->>'pay_total')::numeric <> 31500.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 31500.0 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person NM committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person NM skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B05';
  v_llc text := 'LLC-0004';
  v_fac uuid := null;
  v_res uuid := '11b1f219-bf01-5abe-8180-5026aa7f0519';
  v_stay uuid := 'e918710d-393b-5b55-8684-61eee0c7d104';
  v_note uuid := '1474a7ac-964d-53b2-bf75-8cadf2014f73';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 205';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2025-01-01", "e": "2025-01-31", "rt": "monthly", "id": "11f84c19-c125-579c-b604-065ef0d75d9d", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 205). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "434730", "num": "434730-JP", "dt": "2025-01-28", "due": "2025-02-27", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "3340", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434730 (id 3340), billed to Private Pay (Full). QB line \"January\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "434730-JP", "d": "Room with level of care - January 2025", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2025-01-01", "pe": "2025-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3341", "num": "434730-JP", "a": 5000, "d": "2025-01-28", "m": "check", "ref": "4753", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='jn.|pt.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('b1568a09d0db099eab6a7212a808e8aa','58b42346eea238f168764d5598a1b73c','8bf681bad62a0a1489eb2cbe278ab22b')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg)
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  -- overlap guard: same person, same payer TYPE, overlapping period, any company, not void. A NULL or impossible period_end
  -- (before period_start, or a typo year) counts as the end of its period_start month.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date) join payer_alias px on px.id=x.pa
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=split_part(px.canonical,'_',1) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch and a.period_start is not null and a.period_start<=x.pe
               and (case when a.period_end is null or a.period_end<a.period_start or a.period_end>date '2100-01-01' then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end)>=x.ps)
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the person's CRM payments (any company, soft-deleted too): same check number, or same amount within 3 days
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text)
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3)))
    then raise exception 'ABORT a CRM payment of this person matches a QuickBooks payment (check number, or amount within 3 days)'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into s0 from resident_stay where resident_id=v_res; select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into g0 from assignment where resident_id=v_res;
  v_ck0 := 'new resident';

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Jn.', 'Pt.', '1901-01-01', 'jn.|pt.|1901-01-01', 'deceased', v_llc, '2025-01-01', '2025-01-31',
          'Former resident, created from the QuickBooks legacy import. QuickBooks billed January 2025 only; QuickBooks notes say hospice, passed away (no dates); the stay dates are the billed month, not confirmed move-in or passing dates.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-01-01', '2025-01-31', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home not recorded in QuickBooks). QuickBooks billed January 2025 only; QuickBooks notes say hospice, passed away (no dates); the stay dates are the billed month, not confirmed move-in or passing dates.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/22/2026)

Private pay, $5,000 a month. QuickBooks notes: hospice, passed away (no dates recorded). One invoice, January 2025, paid by check. The home is not recorded in QuickBooks and the stay dates are the billed month only (question).',v_llc,false,'app_manager');
  end if;

  v_ck1 := 'new resident';
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'checksum_existing', v_ck1,
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res and id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='purchase'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 5000.0 or (v_out->>'pay_total')::numeric <> 5000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 5000.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JP committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JP skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B05';
  v_llc text := 'LLC-0004';
  v_fac uuid := null;
  v_res uuid := '66a1170f-4487-500d-98ad-930448756d48';
  v_stay uuid := 'ba1752af-c4f6-5cf5-b53a-8dd355d3f545';
  v_note uuid := '0071b3d5-4894-530e-ae9f-7dfd77c30c7a';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 206';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3200, "s": "2025-02-08", "e": "2025-04-17", "rt": "monthly", "id": "a70df647-74ae-5845-beb5-a708f493202c", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 206). Private Pay (Full); monthly rate 3,200.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "434752", "num": "434752-LA", "dt": "2025-02-21", "due": "2025-02-21", "ps": "2025-02-08", "pe": "2025-02-28", "tot": 2285.72, "paid": 2285.72, "wo": 0.0, "st": "paid", "qid": "3453", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434752 (id 3453), billed to Private Pay (Full). QB memo \"Feb. Prorated\" (2,285.72). Paid in full in QuickBooks."}, {"lf": false, "leg": "434753", "num": "434753-LA", "dt": "2025-02-21", "due": "2025-03-01", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 3200.0, "paid": 3107.0, "wo": 93.0, "st": "paid", "qid": "3454", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434753 (id 3454), billed to Private Pay (Full). Written off: in March 2026 QuickBooks cleared the open balance with a credit memo \"Created by QB Online to adjust balance for deletion\" (QB credit memo 5833); no money was received for it. Imported as a write-off, the same way as earlier reviewed imports (question in REPORT.md). 93.00 of 3,200.00 written off; 3,107.00 paid by check."}, {"lf": true, "leg": "434831", "num": "434831-LA", "dt": "2025-05-12", "due": "2025-06-11", "ps": "2025-04-01", "pe": "2025-04-17", "tot": 1913.22, "paid": 0.0, "wo": 1913.22, "st": "write_off", "qid": "3759", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434831 (id 3759), billed to Private Pay (Full). Written off: in March 2026 QuickBooks cleared the open balance with a credit memo \"Created by QB Online to adjust balance for deletion\" (QB credit memo 5833); no money was received for it. Imported as a write-off, the same way as earlier reviewed imports (question in REPORT.md). Fully written off."}]'::jsonb;
  j_line jsonb := '[{"num": "434752-LA", "d": "Shared room with level of care - February 2025, prorated from admission", "ct": "room_and_board", "q": 1, "u": 2285.72, "a": 2285.72, "ps": "2025-02-08", "pe": "2025-02-28"}, {"num": "434753-LA", "d": "Shared room with level of care - March 2025", "ct": "room_and_board", "q": 1, "u": 3200, "a": 3200, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "434831-LA", "d": "Shared room with level of care - April 1-17, 2025 final billing (17 days x $106.66)", "ct": "room_and_board", "q": 1, "u": 1813.22, "a": 1813.22, "ps": "2025-04-01", "pe": "2025-04-17"}, {"num": "434831-LA", "d": "Late fee (QB line \"Flat fee - Applied on Jun 12, 2025\")", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-04-01", "pe": "2025-04-17"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3493", "num": "434752-LA", "a": 2285.72, "d": "2025-03-03", "m": "check", "ref": "5184", "n": ""}, {"qb": "3494", "num": "434753-LA", "a": 3107.0, "d": "2025-03-03", "m": "check", "ref": "5183", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='lb.|at.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('71e4bc877912c04eef3e7983f6dc6ff8','c186acf5ac65d74ffcddfd558e44749b','a43ac28a0fdacc26d73c4e6288cb7556')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg)
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  -- overlap guard: same person, same payer TYPE, overlapping period, any company, not void. A NULL or impossible period_end
  -- (before period_start, or a typo year) counts as the end of its period_start month.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date) join payer_alias px on px.id=x.pa
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=split_part(px.canonical,'_',1) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch and a.period_start is not null and a.period_start<=x.pe
               and (case when a.period_end is null or a.period_end<a.period_start or a.period_end>date '2100-01-01' then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end)>=x.ps)
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the person's CRM payments (any company, soft-deleted too): same check number, or same amount within 3 days
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text)
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3)))
    then raise exception 'ABORT a CRM payment of this person matches a QuickBooks payment (check number, or amount within 3 days)'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into s0 from resident_stay where resident_id=v_res; select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into g0 from assignment where resident_id=v_res;
  v_ck0 := 'new resident';

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Lb.', 'At.', '1901-01-01', 'lb.|at.|1901-01-01', 'discharged', v_llc, '2025-02-08', '2025-04-17',
          'Former resident, created from the QuickBooks legacy import. Admitted 2025-02-08 (QuickBooks customer notes); final billing ends 2025-04-17.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-02-08', '2025-04-17', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home not recorded in QuickBooks). Admitted 2025-02-08 (QuickBooks customer notes); final billing ends 2025-04-17.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/22/2026)

Private pay, shared room, $3,200 a month. QuickBooks notes: date of admission 02/08/2025; final billing 04/01-04/17/2025. Home not recorded in QuickBooks. February (prorated) paid by check; March paid 3,107.00 of 3,200.00 by check; the 93.00 left on March and the whole final invoice (1,813.22 plus a 100.00 late fee) were cleared in QuickBooks in March 2026 by a credit memo for 2,006.22 "to adjust balance for deletion" and are imported as written off (question).',v_llc,false,'app_manager');
  end if;

  v_ck1 := 'new resident';
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'checksum_existing', v_ck1,
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res and id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='purchase'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 7398.94 or (v_out->>'pay_total')::numeric <> 5392.72
     or (v_out->>'inv_wo')::numeric <> 2006.22 or (v_out->>'inv_wo_count')::int <> 1 or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 7398.94 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person LA committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person LA skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B05';
  v_llc text := 'LLC-0004';
  v_fac uuid := null;
  v_res uuid := 'ed52fe17-49f7-5963-9cbb-c69e0add331f';
  v_stay uuid := 'dca474b0-d436-5e9a-9685-e23cd4bca53a';
  v_note uuid := '7f4eef20-6de8-5b1e-b0b4-348d2f65298d';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 215';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2025-02-26", "e": "2025-05-31", "rt": "monthly", "id": "a7041329-515e-5190-8698-1c5c4c7160f5", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 215). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "434790", "num": "434790-DK", "dt": "2025-03-24", "due": "2025-04-08", "ps": "2025-02-26", "pe": "2025-03-31", "tot": 5535.71, "paid": 0.0, "wo": 5535.71, "st": "write_off", "qid": "3549", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434790 (id 3549), billed to Private Pay (Full). Written off: in March 2026 QuickBooks cleared the open balance with a credit memo \"Created by QB Online to adjust balance for deletion\" (QB credit memo 5831); no money was received for it. Imported as a write-off, the same way as earlier reviewed imports (question in REPORT.md). Fully written off."}, {"lf": false, "leg": "434791", "num": "434791-DK", "dt": "2025-03-24", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "3550", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434791 (id 3550), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "434809", "num": "434809-DK", "dt": "2025-04-20", "due": "2025-05-20", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "3607", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 434809 (id 3607), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "434790-DK", "d": "Private room with level of care - February 26-28, 2025 prorated (3 days x $178.57)", "ct": "room_and_board", "q": 1, "u": 535.71, "a": 535.71, "ps": "2025-02-26", "pe": "2025-03-31"}, {"num": "434790-DK", "d": "Private room with level of care - March 2025", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2025-02-26", "pe": "2025-03-31"}, {"num": "434791-DK", "d": "Private room with level of care - April 2025", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "434809-DK", "d": "Private room with level of care - May 2025", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2025-05-01", "pe": "2025-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3569", "num": "434791-DK", "a": 5000, "d": "2025-03-25", "m": "check", "ref": "151500", "n": ""}, {"qb": "3652", "num": "434809-DK", "a": 5000, "d": "2025-04-23", "m": "check", "ref": "152381", "n": "QB memo \"PIF with check #1552381\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='dv.|kz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('a4d08509d44f0191aa3b9b697c0db659','d9736363000c34b29105cfe7f9b69594','85c89b8db8705a7fdca9db6a452b7a70')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg)
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  -- overlap guard: same person, same payer TYPE, overlapping period, any company, not void. A NULL or impossible period_end
  -- (before period_start, or a typo year) counts as the end of its period_start month.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date) join payer_alias px on px.id=x.pa
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=split_part(px.canonical,'_',1) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch and a.period_start is not null and a.period_start<=x.pe
               and (case when a.period_end is null or a.period_end<a.period_start or a.period_end>date '2100-01-01' then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end)>=x.ps)
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the person's CRM payments (any company, soft-deleted too): same check number, or same amount within 3 days
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text)
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3)))
    then raise exception 'ABORT a CRM payment of this person matches a QuickBooks payment (check number, or amount within 3 days)'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into s0 from resident_stay where resident_id=v_res; select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into g0 from assignment where resident_id=v_res;
  v_ck0 := 'new resident';

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Dv.', 'Kz.', '1901-01-01', 'dv.|kz.|1901-01-01', 'discharged', v_llc, '2025-02-26', '2025-05-31',
          'Former resident, created from the QuickBooks legacy import. Admitted 2025-02-26 (QuickBooks customer notes); move-out not recorded, last billed month May 2025.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-02-26', '2025-05-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home not recorded in QuickBooks). Admitted 2025-02-26 (QuickBooks customer notes); move-out not recorded, last billed month May 2025.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/22/2026)

Private room, $5,000 a month, paid by the county (QuickBooks customer "- APS"; the CRM has no APS payer, so imported under Private Pay (Full); question). QuickBooks notes: date of admission 2/26/2025. Home not recorded in QuickBooks. April and May 2025 paid by county check. The first invoice (February 26-28 prorated plus March, 5,535.71) was never paid: QuickBooks cleared it in March 2026 by a credit memo "to adjust balance for deletion"; imported as written off (question). Move-out date not in QuickBooks.',v_llc,false,'app_manager');
  end if;

  v_ck1 := 'new resident';
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'checksum_existing', v_ck1,
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res and id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res and invoice_id in (select id from accounting_invoice where import_batch_id=v_batch)),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and txn_type='purchase'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%' and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 15535.71 or (v_out->>'pay_total')::numeric <> 10000.0
     or (v_out->>'inv_wo')::numeric <> 5535.71 or (v_out->>'inv_wo_count')::int <> 1 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 15535.71 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DK committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DK skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
