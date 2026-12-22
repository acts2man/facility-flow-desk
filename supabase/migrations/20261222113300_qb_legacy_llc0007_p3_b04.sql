-- QuickBooks legacy import, Legacy Senior Care (CRM LLC-0007), batch QB-LEGACY-2026-12-LLC0007-P3-B04: twelve former residents.
-- Migration version stamp: 20261222113300 (later than the live ledger max).
-- All twelve are new INACTIVE legacy residents (placeholder initials; real names are filled afterwards by one exact-id update, so
-- they never appear in this public repository; 1901-01-01 stands in for the date of birth) with stay history #1 (not current).
-- Each person: one ended profile per payer (never billed by the CRM), one internal note with the QuickBooks customer notes (no
-- names or contact details), and the QuickBooks invoices and payments:
--   Aa.Bs.: 1 invoices $3,600.00 (1 lines), 1 payment rows $3,600.00, 1 profile(s), home not recorded in QuickBooks, open balance $0.00.
--   Rb.Ld.: 1 invoices $3,500.00 (1 lines), 1 payment rows $3,500.00, 1 profile(s), home not recorded in QuickBooks, open balance $0.00.
--   Ee.Mn.: 1 invoices $3,233.12 (1 lines), 1 payment rows $3,233.12, 1 profile(s), home #27 Legacy Senior Care II, open balance $0.00.
--   Hn.Mo.: 9 invoices $33,870.38 (9 lines), 9 payment rows $33,870.38, 2 profile(s), home #27 Legacy Senior Care II, open balance $0.00.
--   Is.Le.: 5 invoices $9,542.99 (6 lines), 5 payment rows $9,542.99, 2 profile(s), home #26 Legacy Senior Care, open balance $0.00.
--   Js.Ay.: 4 invoices $12,730.41 (4 lines), 6 payment rows $12,730.41, 1 profile(s), home #26 Legacy Senior Care, open balance $0.00.
--   Jm.Wn.: 3 invoices $7,274.52 (3 lines), 4 payment rows $7,274.52, 1 profile(s), home #26 Legacy Senior Care, open balance $0.00.
--   Ma.Bn.: 5 invoices $13,740.76 (5 lines), 5 payment rows $13,740.76, 1 profile(s), home #26 Legacy Senior Care, open balance $0.00.
--   Sn.Co.: 6 invoices $18,783.37 (6 lines), 6 payment rows $18,783.37, 1 profile(s), home not recorded in QuickBooks, open balance $0.00.
--   Tr.Wl.: 3 invoices $10,424.77 (6 lines), 3 payment rows $10,424.77, 1 profile(s), home #26 Legacy Senior Care, open balance $0.00.
--   Vn.Ha.: 1 invoices $3,667.00 (1 lines), 1 payment rows $3,667.00, 1 profile(s), home not recorded in QuickBooks, open balance $0.00.
--   Wm.St.: 1 invoices $1,666.60 (1 lines), 1 payment rows $1,666.60, 1 profile(s), home not recorded in QuickBooks, open balance $0.00.
-- Payers: existing Private Pay (Full), Private Pay (Resident's Portion), MasterCare Recuperative and Kaiser; no payer is created.
-- Every imported invoice was paid in full in QuickBooks; nothing old and unpaid is imported. Kaiser early-payment fees are credit
-- lines on their invoices. Held for review (not imported): two "clearing out overpayments of retired account" invoices (3,667.00
-- and 3,333.40) and the payment amounts they absorbed. Left out: $0.00 voided invoices and payments. Due dates are QuickBooks's
-- own. No late fee, no PNI. Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Five people have no
-- Legacy home recorded in QuickBooks: their stay and invoices carry no facility (LLC-0007 only).
-- Each block is guarded and all-or-nothing: an existing id, name fingerprint, placeholder key, invoice number (bare, legacy or any
-- suffix, in any company; commas, spaces and leading zeros ignored), QuickBooks payment id, same reference and date, an
-- overlapping invoice of the same payer type, a missing payer, or any post-check mismatch rolls that block back with a WARNING
-- (never fails the deploy; re-running writes nothing). Proof: local Postgres 16 (b04/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := null;
  v_res uuid := '673d4819-1e0f-5999-8fe9-4bb49872eafc';
  v_stay uuid := '58c7b6a9-f250-51de-82c8-6fcc48885965';
  v_note uuid := '13ad1508-5109-5334-8990-8e5df9335929';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 41';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 200, "s": "2024-12-12", "e": "2024-12-30", "rt": "daily", "id": "0ff73028-b092-5a8c-8f8e-19883680d02d", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 41). MasterCare Recuperative; daily rate 200.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100821", "num": "100821-AB", "dt": "2024-12-30", "due": "2024-12-30", "ps": "2024-12-12", "pe": "2024-12-30", "tot": 3600.0, "paid": 3600.0, "wo": 0.0, "st": "paid", "qid": "556", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100821 (id 556), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. QB memo \"December (12/12-12/30)\", 18 days billed. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,821)."}]'::jsonb;
  j_line jsonb := '[{"num": "100821-AB", "d": "Recuperative care - 2024-12-12 to 2024-12-30 (18 days x 200.00, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3600, "a": 3600, "ps": "2024-12-12", "pe": "2024-12-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "603", "num": "100821-AB", "a": 3600, "d": "2025-02-10", "m": "ach", "ref": "", "n": "QB memo \"Paid ACH 2.12.25 release date\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='aa.|bs.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('95ef3f1c9178435a39f8ea8ccfd3599e','5ddaedd1b1d71af04a8ea8fa12b4ff7c','a372c4cab7e0a84d3b920bfe6c4d96a4')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Aa.', 'Bs.', '1901-01-01', 'aa.|bs.|1901-01-01', 'discharged', v_llc, '2024-12-12', '2024-12-30', 'Former resident, created from the QuickBooks legacy import. MasterCare Recuperative from 2024-12-12; QuickBooks notes say she moved to another care home; QuickBooks billed through 2024-12-30.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-12-12', '2024-12-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home not recorded in QuickBooks). MasterCare Recuperative from 2024-12-12; QuickBooks notes say she moved to another care home; QuickBooks billed through 2024-12-30.');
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

Date of admission 12/12/2024, MasterCare Recuperative at $200 a day (QuickBooks notes: long term yes, respite no). QuickBooks notes say she moved to another care home (Vita Bella). QuickBooks does not record which Legacy home she lived in.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3600.0 or (v_out->>'pay_total')::numeric <> 3600.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3600.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Aa.Bs. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Aa.Bs. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := null;
  v_res uuid := 'b1c79bfb-c2d5-595d-b820-71cd80d0d80a';
  v_stay uuid := 'c68eeecf-0b13-5b49-85e9-7dc4599e577e';
  v_note uuid := '3bfc47ee-7ae6-54d9-b66a-88f267a4d3a5';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 13';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2024-02-01", "e": "2024-02-29", "rt": "monthly", "id": "5f8aa868-a023-5a20-b243-30bb2037521c", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 13). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1001", "num": "1001-BL", "dt": "2024-02-01", "due": "2024-03-02", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "1", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1001 (id 1), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1001-BL", "d": "Private room with level of care - February 2024", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-02-01", "pe": "2024-02-29"}]'::jsonb;
  j_pay jsonb := '[{"qb": "302", "num": "1001-BL", "a": 3500, "d": "2024-02-02", "m": "other", "ref": "", "n": "QB shows no method and no reference."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='rb.|ld.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('8d18d174a005ce4b745a2c2462da45f9','2cc39a19c9a285b33f78d7994f41a16b','f441e9d0cf4fc296db0f59716c57d38c','c60c3c85880668b754bcca2e41eaef2c','2a944983239f36b543c941fc5d3c875f')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Rb.', 'Ld.', '1901-01-01', 'rb.|ld.|1901-01-01', 'discharged', v_llc, '2024-02-01', '2024-02-29', 'Former resident, created from the QuickBooks legacy import. Admitted 2024-02-01 (QuickBooks customer notes); QuickBooks billed only February 2024, the move-out date is not recorded.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-02-01', '2024-02-29', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home not recorded in QuickBooks). Admitted 2024-02-01 (QuickBooks customer notes); QuickBooks billed only February 2024, the move-out date is not recorded.');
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

Date of admission 2/1/2024, private room $3,500 a month (QuickBooks notes). QuickBooks billed only February 2024; the move-out date and the Legacy home are not recorded there. QuickBooks invoice number 1001 is also used by its Sample Customer (test) and by other companies for other people.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3500.0 or (v_out->>'pay_total')::numeric <> 3500.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3500.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Rb.Ld. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Rb.Ld. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf';
  v_res uuid := '63a1f058-be36-5662-a451-5d2b0a90af0e';
  v_stay uuid := '174a8479-6286-50cc-8aea-96cf2d7f07ee';
  v_note uuid := '81ea1cc3-6adc-58ad-a2de-17a719679b52';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 54';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-05-16", "e": "2025-05-31", "rt": "daily", "id": "dc266302-224c-5d73-92cb-329e8d47f815", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 54). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100919", "num": "100919-EN", "dt": "2025-05-28", "due": "2025-06-10", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "901", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100919 (id 901), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,919)."}]'::jsonb;
  j_line jsonb := '[{"num": "100919-EN", "d": "Recuperative care - 2025-05-16 to 2025-05-31 (16 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1080", "num": "100919-EN", "a": 3233.12, "d": "2025-06-24", "m": "other", "ref": "", "n": "QB shows no method."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ee.|mn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('7bce48fff82b4bed2caa121d183bf19b','47c94aabbd64e08ec7184b301be4d14a','f502edb80340b7eee92f02caa16b6f69')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ee.', 'Mn.', '1901-01-01', 'ee.|mn.|1901-01-01', 'deceased', v_llc, '2025-05-16', '2025-06-24', 'Former resident, created from the QuickBooks legacy import. QuickBooks notes: moved from home 10 to home 27 on 2025-05-16, transitioned MasterCare in June 2025 and passed away 2025-06-24 (QuickBooks customers "(MC)" and "(PP)", which carry no transactions); QuickBooks billed only 2025-05-16 to 2025-05-31.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-05-16', '2025-06-24', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home #27 Legacy Senior Care II (3624 Owens Way)). QuickBooks notes: moved from home 10 to home 27 on 2025-05-16, transitioned MasterCare in June 2025 and passed away 2025-06-24 (QuickBooks customers "(MC)" and "(PP)", which carry no transactions); QuickBooks billed only 2025-05-16 to 2025-05-31.');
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

QuickBooks notes: moved from home 10 to home 27 on 5/16/2025; "Transitioned MC June 2025". MasterCare Recuperative at $202.07 a day. Passed away 6/24/2025 (QuickBooks notes on his MasterCare and private-pay customers, which have no invoices or payments). Legacy Senior Care QuickBooks billed only 5/16/2025 to 5/31/2025; June 2025 was never billed there.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3233.12 or (v_out->>'pay_total')::numeric <> 3233.12
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3233.12 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ee.Mn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ee.Mn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf';
  v_res uuid := 'd6c1b098-d35a-5980-9650-67f62719a90f';
  v_stay uuid := 'a99d85dc-6e81-5d32-84c4-ebce670e8357';
  v_note uuid := '57f0bcac-169c-5bf7-8846-723dbd139d3c';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 10, 46';
  j_prof jsonb := '[{"pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 4500, "s": "2024-08-19", "e": "2025-02-28", "rt": "monthly", "id": "fe6b0507-3d1d-5191-ad3d-01c664d03230", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 10, 46). Kaiser; monthly rate 4,500.00. Never billed by the CRM."}, {"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-02-20", "e": "2025-03-26", "rt": "daily", "id": "16c10f28-7a11-5ddf-b488-1b90a3401262", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 10, 46). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1018", "num": "1018-HM", "dt": "2024-08-19", "due": "2024-09-18", "ps": "2024-08-19", "pe": "2024-09-30", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "20", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 1018 (id 20), billed to Kaiser, Legacy Senior Care QuickBooks. Period from the QB memo \"August through September\" and the admission date. Paid in full in QuickBooks."}, {"lf": false, "leg": "100794", "num": "100794-HM", "dt": "2024-09-20", "due": "2024-10-10", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "401", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100794 (id 401), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,794)."}, {"lf": false, "leg": "100795", "num": "100795-HM", "dt": "2024-10-20", "due": "2024-11-10", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "402", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100795 (id 402), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,795)."}, {"lf": false, "leg": "100822", "num": "100822-HM", "dt": "2024-12-27", "due": "2025-01-10", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "561", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100822 (id 561), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,822)."}, {"lf": false, "leg": "100842", "num": "100842-HM", "dt": "2025-02-07", "due": "2025-03-09", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "601", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100842 (id 601), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,842)."}, {"lf": false, "leg": "100855", "num": "100855-HM", "dt": "2025-02-21", "due": "2025-03-10", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "622", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100855 (id 622), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,855)."}, {"lf": false, "leg": "100856", "num": "100856-HM", "dt": "2025-02-21", "due": "2025-03-08", "ps": "2025-02-20", "pe": "2025-02-28", "tot": 1616.56, "paid": 1616.56, "wo": 0.0, "st": "paid", "qid": "623", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100856 (id 623), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,856)."}, {"lf": false, "leg": "100868", "num": "100868-HM", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-01", "pe": "2025-03-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "709", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100868 (id 709), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,868)."}, {"lf": false, "leg": "100869", "num": "100869-HM", "dt": "2025-03-30", "due": "2025-04-14", "ps": "2025-03-16", "pe": "2025-03-26", "tot": 2222.77, "paid": 2222.77, "wo": 0.0, "st": "paid", "qid": "710", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100869 (id 710), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. QB memo \"Final Billing\". Paid in full in QuickBooks. QuickBooks shows the number with commas (100,869)."}]'::jsonb;
  j_line jsonb := '[{"num": "1018-HM", "d": "Room with level of care - August through September 2024 (QB memo)", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2024-08-19", "pe": "2024-09-30"}, {"num": "100794-HM", "d": "Level of care - October 2024", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "100795-HM", "d": "Level of care - November 2024", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "100822-HM", "d": "Shared room with level of care - December 2024", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "100842-HM", "d": "Shared room with level of care - January 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "100855-HM", "d": "Board and care - February 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-02-01", "pe": "2025-02-28"}, {"num": "100856-HM", "d": "Recuperative care - 2025-02-20 to 2025-02-28 (8 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 1616.56, "a": 1616.56, "ps": "2025-02-20", "pe": "2025-02-28"}, {"num": "100868-HM", "d": "Recuperative care - 2025-03-01 to 2025-03-15 (15 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-01", "pe": "2025-03-15"}, {"num": "100869-HM", "d": "Recuperative care - 2025-03-16 to 2025-03-26 (11 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 2222.77, "a": 2222.77, "ps": "2025-03-16", "pe": "2025-03-26"}]'::jsonb;
  j_pay jsonb := '[{"qb": "542", "num": "1018-HM", "a": 4500, "d": "2024-11-29", "m": "ach", "ref": "", "n": "QB memo \"Paid In Full ACH\"."}, {"qb": "559", "num": "100794-HM", "a": 4500, "d": "2024-12-27", "m": "ach", "ref": "", "n": "QB reference \"12.27.24\"."}, {"qb": "600", "num": "100795-HM", "a": 4500, "d": "2025-02-07", "m": "ach", "ref": "", "n": "QB reference \"2.7.25\"."}, {"qb": "701", "num": "100822-HM", "a": 4500, "d": "2025-03-10", "m": "ach", "ref": "", "n": ""}, {"qb": "724", "num": "100842-HM", "a": 4500, "d": "2025-03-26", "m": "ach", "ref": "", "n": "4,500.00 of a 9,000.00 ACH (January and February 2025)."}, {"qb": "724", "num": "100855-HM", "a": 4500, "d": "2025-03-26", "m": "ach", "ref": "", "n": "4,500.00 of a 9,000.00 ACH (January and February 2025)."}, {"qb": "945", "num": "100856-HM", "a": 1616.56, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "944", "num": "100868-HM", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "930", "num": "100869-HM", "a": 2222.77, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='hn.|mo.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('6c6b61689afaea6ff6dad73418f39ecf','633a7279b98bdf5b348aefe0ecf7e638','0ce9c637ce1c6b8a038209853cf6e2d6','126a21f38ed287bf3898becd078371f6')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a','4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 2 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Hn.', 'Mo.', '1901-01-01', 'hn.|mo.|1901-01-01', 'discharged', v_llc, '2024-08-19', '2025-03-26', 'Former resident, created from the QuickBooks legacy import. Admitted 2024-08-19 (Kaiser), MasterCare Recuperative from 2025-02-20, moved out 2025-03-26 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-08-19', '2025-03-26', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home #27 Legacy Senior Care II (3624 Owens Way)). Admitted 2024-08-19 (Kaiser), MasterCare Recuperative from 2025-02-20, moved out 2025-03-26 (QuickBooks customer notes).');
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

Date of admission 8/19/2024, shared room, Kaiser $4,500 a month (QuickBooks notes; LOA expired 2/18/2025). MasterCare Recuperative from 2/20/2025 at $202.07 a day; moved out 3/26/2025. QuickBooks billed Kaiser for the whole of February 2025 and MasterCare for 2/20/2025 to 2/28/2025; both were paid.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 9 or (v_out->>'inv_total')::numeric <> 33870.38 or (v_out->>'pay_total')::numeric <> 33870.38
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 33870.38 or (v_out->>'line_count')::int <> 9 or (v_out->>'pay_count')::int <> 9
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 2
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 6, "4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Hn.Mo. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Hn.Mo. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := '5244396a-034c-42e9-b09c-8fa7cb780dc8';
  v_res uuid := 'c08bf071-561a-51b7-aa2e-f8ea29ed0014';
  v_stay uuid := 'bdd8a8b8-f98d-516c-98a2-ad9aacd3eb2f';
  v_note uuid := 'b4f42f10-cd37-532a-a61c-925df968e772';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 1, 16';
  j_prof jsonb := '[{"pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 3950, "s": "2024-07-05", "e": "2024-09-05", "rt": "monthly", "id": "b7e1b416-e661-5d9e-ad6e-917f6a937709", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 1, 16). Kaiser; monthly rate 3,950.00. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 850, "s": "2024-07-05", "e": "2024-09-05", "rt": "monthly", "id": "91527029-604a-593f-94ba-e481668d7fce", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 1, 16). Private Pay (Resident''s Portion); monthly rate 850.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1002", "num": "1002-IL", "dt": "2024-08-05", "due": "2024-09-04", "ps": "2024-07-05", "pe": "2024-08-05", "tot": 3861.0, "paid": 3861.0, "wo": 0.0, "st": "paid", "qid": "2", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 1002 (id 2), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "1003", "num": "1003-IL", "dt": "2024-09-05", "due": "2024-10-05", "ps": "2024-08-06", "pe": "2024-09-05", "tot": 3950.0, "paid": 3950.0, "wo": 0.0, "st": "paid", "qid": "3", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 1003 (id 3), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "1004", "num": "1004-IL", "dt": "2024-07-07", "due": "2024-07-07", "ps": "2024-07-05", "pe": "2024-07-31", "tot": 740.32, "paid": 740.32, "wo": 0.0, "st": "paid", "qid": "4", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1004 (id 4), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "1005", "num": "1005-IL", "dt": "2024-07-20", "due": "2024-08-10", "ps": "2024-08-01", "pe": "2024-08-31", "tot": 850.0, "paid": 850.0, "wo": 0.0, "st": "paid", "qid": "5", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1005 (id 5), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "1006", "num": "1006-IL", "dt": "2024-08-20", "due": "2024-09-10", "ps": "2024-09-01", "pe": "2024-09-05", "tot": 141.67, "paid": 141.67, "wo": 0.0, "st": "paid", "qid": "6", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1006 (id 6), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks. Period taken as 9/1-9/5/2024 (end of the Kaiser LOA). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1002-IL", "d": "Shared room with level of care - 07/05/2024 to 08/05/2024 (Kaiser)", "ct": "room_and_board", "q": 1, "u": 3950, "a": 3950, "ps": "2024-07-05", "pe": "2024-08-05"}, {"num": "1002-IL", "d": "Kaiser Early Payment Fee (QB line)", "ct": "credit", "q": 1, "u": -89, "a": -89, "ps": "2024-07-05", "pe": "2024-08-05"}, {"num": "1003-IL", "d": "Shared room with level of care - 08/06/2024 to 09/05/2024 (Kaiser)", "ct": "room_and_board", "q": 1, "u": 3950, "a": 3950, "ps": "2024-08-06", "pe": "2024-09-05"}, {"num": "1004-IL", "d": "Resident''s portion - 07/05/2024 to 07/31/2024 (27/31 x 850)", "ct": "room_and_board", "q": 1, "u": 740.32, "a": 740.32, "ps": "2024-07-05", "pe": "2024-07-31"}, {"num": "1005-IL", "d": "Resident''s portion - August 2024", "ct": "room_and_board", "q": 1, "u": 850, "a": 850, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "1006-IL", "d": "Resident''s portion - prorated September 2024", "ct": "room_and_board", "q": 1, "u": 141.67, "a": 141.67, "ps": "2024-09-01", "pe": "2024-09-05"}]'::jsonb;
  j_pay jsonb := '[{"qb": "47", "num": "1002-IL", "a": 3861, "d": "2024-09-16", "m": "ach", "ref": "A1075015", "n": "QB method EFT; deposited through QuickBooks \"Payments to deposit\"."}, {"qb": "371", "num": "1003-IL", "a": 3950, "d": "2024-10-25", "m": "ach", "ref": "", "n": "QB reference \"ACH Payment\"."}, {"qb": "33", "num": "1004-IL", "a": 740.32, "d": "2024-09-06", "m": "ach", "ref": "", "n": "QuickBooks Payments (bank) payment ID 124-717; deposited through \"Payments to deposit\"."}, {"qb": "34", "num": "1005-IL", "a": 850, "d": "2024-09-06", "m": "ach", "ref": "", "n": "QuickBooks Payments (bank) payment ID 127-807; deposited through \"Payments to deposit\"."}, {"qb": "35", "num": "1006-IL", "a": 141.67, "d": "2024-09-06", "m": "ach", "ref": "", "n": "QuickBooks Payments (bank) payment ID 130-027; deposited through \"Payments to deposit\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='is.|le.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('96f2905d3571051037a0386ee8073e8b','c903439a37c2b34fdb85a7d8f8e12a51','7ac4d68f86cdfe0bab76180319a83434','d4d11b9531684f8abdf7ed1470358c17')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Is.', 'Le.', '1901-01-01', 'is.|le.|1901-01-01', 'discharged', v_llc, '2024-07-05', '2024-09-05', 'Former resident, created from the QuickBooks legacy import. Admitted 2024-07-05 for a two-month Kaiser LOA (QuickBooks customer notes); QuickBooks billed through 2024-09-05.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-07-05', '2024-09-05', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home #26 Legacy Senior Care (7084 Canevalley Circle)). Admitted 2024-07-05 for a two-month Kaiser LOA (QuickBooks customer notes); QuickBooks billed through 2024-09-05.');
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

Date of admission 7/5/2024, shared room, two-month Kaiser LOA. Rate $4,800 a month: Kaiser $3,950 and his own portion $850. QuickBooks billed through 9/5/2024. $0.00 voided invoices 1027 and 10070 are not imported.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 9542.99 or (v_out->>'pay_total')::numeric <> 9542.99
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 9542.99 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 2
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 2, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Is.Le. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Is.Le. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := '5244396a-034c-42e9-b09c-8fa7cb780dc8';
  v_res uuid := '4ff39840-cbda-5ffe-aa8a-aba2041fd198';
  v_stay uuid := 'd8185691-4921-5e39-953e-766e24ef4700';
  v_note uuid := 'eb16a5d8-d9b4-5875-84a5-1cc8816a1b5d';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 47';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-02-13", "e": "2025-04-15", "rt": "daily", "id": "0fab2ce3-d9e1-573a-9f1b-7c55cb05fb3d", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 47). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100860", "num": "100860-JA", "dt": "2025-02-28", "due": "2025-03-15", "ps": "2025-02-13", "pe": "2025-02-28", "tot": 3435.19, "paid": 3435.19, "wo": 0.0, "st": "paid", "qid": "627", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100860 (id 627), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,860)."}, {"lf": false, "leg": "100863", "num": "100863-JA", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-01", "pe": "2025-03-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "704", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100863 (id 704), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,863)."}, {"lf": false, "leg": "100864", "num": "100864-JA", "dt": "2025-03-30", "due": "2025-04-14", "ps": "2025-03-16", "pe": "2025-03-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "705", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100864 (id 705), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,864)."}, {"lf": false, "leg": "100883", "num": "100883-JA", "dt": "2025-04-15", "due": "2025-05-10", "ps": "2025-03-31", "pe": "2025-04-15", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "735", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100883 (id 735), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,883)."}]'::jsonb;
  j_line jsonb := '[{"num": "100860-JA", "d": "Recuperative care - 2025-02-13 to 2025-02-28 (17 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3435.19, "a": 3435.19, "ps": "2025-02-13", "pe": "2025-02-28"}, {"num": "100863-JA", "d": "Recuperative care - 2025-03-01 to 2025-03-15 (15 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-01", "pe": "2025-03-15"}, {"num": "100864-JA", "d": "Recuperative care - 2025-03-16 to 2025-03-30 (15 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-16", "pe": "2025-03-30"}, {"num": "100883-JA", "d": "Recuperative care - 2025-03-31 to 2025-04-15 (16 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-03-31", "pe": "2025-04-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "872", "num": "100860-JA", "a": 3233.12, "d": "2025-05-06", "m": "ach", "ref": "", "n": ""}, {"qb": "904", "num": "100860-JA", "a": 202.07, "d": "2025-06-09", "m": "ach", "ref": "", "n": ""}, {"qb": "874", "num": "100863-JA", "a": 3031.05, "d": "2025-05-06", "m": "ach", "ref": "", "n": "QB reference \"5.6.25\"."}, {"qb": "873", "num": "100864-JA", "a": 2828.98, "d": "2025-05-06", "m": "ach", "ref": "", "n": "QB reference \"5.6.25\"."}, {"qb": "905", "num": "100864-JA", "a": 202.07, "d": "2025-06-09", "m": "ach", "ref": "", "n": ""}, {"qb": "875", "num": "100883-JA", "a": 3233.12, "d": "2025-05-06", "m": "ach", "ref": "", "n": "QB reference \"5.6.25\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='js.|ay.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('eab7d53b0f1f7e56f1132d72bf5f36f5','e3bb00de7302e86f63b3c79406c5f3d1','eb09c6f7ae1081e4c47622af4a613c37')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Js.', 'Ay.', '1901-01-01', 'js.|ay.|1901-01-01', 'discharged', v_llc, '2025-02-13', '2025-04-15', 'Former resident, created from the QuickBooks legacy import. Admitted 2025-02-13 (QuickBooks customer notes); QuickBooks billed through 2025-04-15 (later invoices voided), the move-out date is not recorded.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-02-13', '2025-04-15', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home #26 Legacy Senior Care (7084 Canevalley Circle)). Admitted 2025-02-13 (QuickBooks customer notes); QuickBooks billed through 2025-04-15 (later invoices voided), the move-out date is not recorded.');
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

Date of admission 2/13/2025, MasterCare Recuperative at $202.07 a day. QuickBooks billed through 4/15/2025; the invoices for 4/16-4/30 and 5/1-5/15/2025 were voided ($0.00, not imported). Move-out date not recorded in QuickBooks.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 12730.41 or (v_out->>'pay_total')::numeric <> 12730.41
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 12730.41 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Js.Ay. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Js.Ay. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := '5244396a-034c-42e9-b09c-8fa7cb780dc8';
  v_res uuid := '6c5b2edc-0cda-5c06-a9ca-fb38c4519cd9';
  v_stay uuid := 'ece70d35-2b7a-526e-b972-4a478b14c803';
  v_note uuid := '115a5a12-3ad2-5e7d-a285-1b7d8f0aa409';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 49';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-04-04", "e": "2025-05-09", "rt": "daily", "id": "ad9e54fa-10c3-5c1c-9f11-b7a89ca7b77e", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 49). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100885", "num": "100885-JI", "dt": "2025-04-15", "due": "2025-04-30", "ps": "2025-04-04", "pe": "2025-04-15", "tot": 2424.84, "paid": 2424.84, "wo": 0.0, "st": "paid", "qid": "737", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100885 (id 737), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,885)."}, {"lf": false, "leg": "100891", "num": "100891-JI", "dt": "2025-04-30", "due": "2025-05-15", "ps": "2025-04-16", "pe": "2025-04-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "852", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100891 (id 852), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,891)."}, {"lf": false, "leg": "100907", "num": "100907-JI", "dt": "2025-05-15", "due": "2025-06-10", "ps": "2025-05-01", "pe": "2025-05-09", "tot": 1818.63, "paid": 1818.63, "wo": 0.0, "st": "paid", "qid": "887", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100907 (id 887), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. QB memo \"Final Billing\". Paid in full in QuickBooks. QuickBooks shows the number with commas (100,907)."}]'::jsonb;
  j_line jsonb := '[{"num": "100885-JI", "d": "Recuperative care - 2025-04-04 to 2025-04-15 (12 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 2424.84, "a": 2424.84, "ps": "2025-04-04", "pe": "2025-04-15"}, {"num": "100891-JI", "d": "Recuperative care - 2025-04-16 to 2025-04-30 (15 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-04-16", "pe": "2025-04-30"}, {"num": "100907-JI", "d": "Recuperative care - 2025-05-01 to 2025-05-09 (9 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 1818.63, "a": 1818.63, "ps": "2025-05-01", "pe": "2025-05-09"}]'::jsonb;
  j_pay jsonb := '[{"qb": "870", "num": "100885-JI", "a": 2222.77, "d": "2025-05-01", "m": "ach", "ref": "", "n": "QB reference \"5.6.25\"."}, {"qb": "910", "num": "100885-JI", "a": 202.07, "d": "2025-06-09", "m": "ach", "ref": "", "n": ""}, {"qb": "1083", "num": "100891-JI", "a": 3031.05, "d": "2025-06-24", "m": "other", "ref": "", "n": "QB shows no method."}, {"qb": "934", "num": "100907-JI", "a": 1818.63, "d": "2025-06-24", "m": "other", "ref": "", "n": "QB shows no method."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jm.|wn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('7f848fc5492532a4775ae438715971cd','cdf0065f145c9ec54d1a7c86ff5dd96f','de88548ac2b41c80e24b63f84a072ff7')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Jm.', 'Wn.', '1901-01-01', 'jm.|wn.|1901-01-01', 'deceased', v_llc, '2025-04-04', '2025-05-09', 'Former resident, created from the QuickBooks legacy import. Admitted 2025-04-04 and passed away 2025-05-09 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-04-04', '2025-05-09', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home #26 Legacy Senior Care (7084 Canevalley Circle)). Admitted 2025-04-04 and passed away 2025-05-09 (QuickBooks customer notes).');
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

Date of admission 4/4/2025, MasterCare Recuperative at $202.07 a day. Passed away 5/9/2025 (QuickBooks notes). A $0.00 voided payment is not imported.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 7274.52 or (v_out->>'pay_total')::numeric <> 7274.52
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 7274.52 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Jm.Wn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Jm.Wn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := '5244396a-034c-42e9-b09c-8fa7cb780dc8';
  v_res uuid := '50e581b9-db94-53d1-a703-f83a3972fc8a';
  v_stay uuid := '2ef99a2b-d62a-537d-a2cd-797684dd1647';
  v_note uuid := '899e93d9-e564-5c9e-bc32-256abfd152db';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 43';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-01-16", "e": "2025-03-25", "rt": "daily", "id": "cc434c70-67d2-5ea1-9f50-bca666bd17ce", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 43). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100838", "num": "100838-MB", "dt": "2025-01-16", "due": "2025-01-30", "ps": "2025-01-16", "pe": "2025-01-30", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "591", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100838 (id 591), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,838)."}, {"lf": false, "leg": "100846", "num": "100846-MB", "dt": "2025-02-15", "due": "2025-03-02", "ps": "2025-01-31", "pe": "2025-02-15", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "610", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100846 (id 610), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,846)."}, {"lf": false, "leg": "100858", "num": "100858-MB", "dt": "2025-02-28", "due": "2025-03-15", "ps": "2025-02-16", "pe": "2025-02-28", "tot": 2424.84, "paid": 2424.84, "wo": 0.0, "st": "paid", "qid": "625", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100858 (id 625), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,858)."}, {"lf": false, "leg": "100867", "num": "100867-MB", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-01", "pe": "2025-03-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "708", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100867 (id 708), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,867)."}, {"lf": false, "leg": "100887", "num": "100887-MB", "dt": "2025-04-10", "due": "2025-04-25", "ps": "2025-03-16", "pe": "2025-03-25", "tot": 1818.63, "paid": 1818.63, "wo": 0.0, "st": "paid", "qid": "739", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100887 (id 739), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks. QB memo \"Final Billing\". Paid in full in QuickBooks. QuickBooks shows the number with commas (100,887)."}]'::jsonb;
  j_line jsonb := '[{"num": "100838-MB", "d": "Recuperative care - 2025-01-16 to 2025-01-30 (16 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-01-16", "pe": "2025-01-30"}, {"num": "100846-MB", "d": "Recuperative care - 2025-01-31 to 2025-02-15 (16 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-01-31", "pe": "2025-02-15"}, {"num": "100858-MB", "d": "Recuperative care - 2025-02-16 to 2025-02-28 (12 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 2424.84, "a": 2424.84, "ps": "2025-02-16", "pe": "2025-02-28"}, {"num": "100867-MB", "d": "Recuperative care - 2025-03-01 to 2025-03-15 (15 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-01", "pe": "2025-03-15"}, {"num": "100887-MB", "d": "Recuperative care - 2025-03-16 to 2025-03-25 (9 days x 202.07, QuickBooks quantity)", "ct": "room_and_board", "q": 1, "u": 1818.63, "a": 1818.63, "ps": "2025-03-16", "pe": "2025-03-25"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1519", "num": "100838-MB", "a": 3233.12, "d": "2025-11-14", "m": "ach", "ref": "", "n": ""}, {"qb": "880", "num": "100846-MB", "a": 3233.12, "d": "2025-05-06", "m": "ach", "ref": "", "n": "Part of a 10,507.64 ACH (four invoices)."}, {"qb": "880", "num": "100858-MB", "a": 2424.84, "d": "2025-05-06", "m": "ach", "ref": "", "n": "Part of a 10,507.64 ACH (four invoices)."}, {"qb": "880", "num": "100867-MB", "a": 3031.05, "d": "2025-05-06", "m": "ach", "ref": "", "n": "Part of a 10,507.64 ACH (four invoices)."}, {"qb": "880", "num": "100887-MB", "a": 1818.63, "d": "2025-05-06", "m": "ach", "ref": "", "n": "Part of a 10,507.64 ACH (four invoices)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ma.|bn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('b935af8d429db6e37091dd4be5107266','47d0d540299e6c2b6b422542762a820a','4b20566ca31e2b7387dad9423b07f81b','1d7ff64a15bf48f336d1db68828b86bc')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ma.', 'Bn.', '1901-01-01', 'ma.|bn.|1901-01-01', 'deceased', v_llc, '2025-01-16', '2025-03-21', 'Former resident, created from the QuickBooks legacy import. Admitted 2025-01-16 and passed away 2025-03-21 (QuickBooks customer notes); QuickBooks billed MasterCare through 2025-03-25.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-01-16', '2025-03-21', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home #26 Legacy Senior Care (7084 Canevalley Circle)). Admitted 2025-01-16 and passed away 2025-03-21 (QuickBooks customer notes); QuickBooks billed MasterCare through 2025-03-25.');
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

Date of admission 1/16/2025, MasterCare Recuperative at $202.07 a day. Passed away 3/21 (QuickBooks notes); the final MasterCare invoice covers 3/16/2025 to 3/25/2025 (9 days billed).',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 13740.76 or (v_out->>'pay_total')::numeric <> 13740.76
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 13740.76 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 5}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ma.Bn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ma.Bn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := null;
  v_res uuid := 'eb5f0fc8-f0f1-58fa-a79b-12f777c3081d';
  v_stay uuid := '4627e410-ca36-5496-a94b-41c36dc5d452';
  v_note uuid := '7edcd670-7506-561c-8efe-95c9977db90e';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 25';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2024-09-20", "e": "2025-02-28", "rt": "monthly", "id": "28fa6c27-cd17-59bf-8358-3b04a24f8583", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 25). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1028", "num": "1028-SC", "dt": "2024-09-20", "due": "2024-09-20", "ps": "2024-09-20", "pe": "2024-09-30", "tot": 1283.37, "paid": 1283.37, "wo": 0.0, "st": "paid", "qid": "40", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1028 (id 40), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "1029", "num": "1029-SC", "dt": "2024-09-24", "due": "2024-10-10", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "41", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1029 (id 41), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Month taken from the order of invoices (QB line has no month). Paid in full in QuickBooks."}, {"lf": false, "leg": "100800", "num": "100800-SC", "dt": "2024-10-20", "due": "2024-11-10", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "415", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100800 (id 415), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,800)."}, {"lf": false, "leg": "100803", "num": "100803-SC", "dt": "2024-11-20", "due": "2024-12-20", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "423", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100803 (id 423), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,803)."}, {"lf": false, "leg": "100813", "num": "100813-SC", "dt": "2024-12-18", "due": "2025-01-01", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "548", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100813 (id 548), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,813)."}, {"lf": false, "leg": "100832", "num": "100832-SC", "dt": "2025-01-20", "due": "2025-02-10", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "585", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100832 (id 585), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Month taken from the order of invoices (QB line has no month). Paid in full in QuickBooks. QuickBooks shows the number with commas (100,832)."}]'::jsonb;
  j_line jsonb := '[{"num": "1028-SC", "d": "Shared room - prorated September 2024 (11 days x 116.67)", "ct": "room_and_board", "q": 1, "u": 1283.37, "a": 1283.37, "ps": "2024-09-20", "pe": "2024-09-30"}, {"num": "1029-SC", "d": "Shared room with level of care - October 2024", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "100800-SC", "d": "Shared room with level of care - November 2024", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "100803-SC", "d": "Shared room with level of care - December 2024", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "100813-SC", "d": "Shared room with level of care - January 2025", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "100832-SC", "d": "Shared room with level of care - February 2025", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2025-02-01", "pe": "2025-02-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "43", "num": "1029-SC", "a": 3500, "d": "2024-09-24", "m": "check", "ref": "348", "n": "Deposited through QuickBooks \"Payments to deposit\"."}, {"qb": "315", "num": "1028-SC", "a": 1283.37, "d": "2024-10-03", "m": "check", "ref": "349", "n": ""}, {"qb": "416", "num": "100800-SC", "a": 3500, "d": "2024-11-08", "m": "check", "ref": "322", "n": "Deposited through QuickBooks \"Payments to deposit\" (bank deposit 11/27/2024)."}, {"qb": "533", "num": "100803-SC", "a": 3500, "d": "2024-12-04", "m": "check", "ref": "350", "n": ""}, {"qb": "570", "num": "100813-SC", "a": 3500, "d": "2025-01-10", "m": "check", "ref": "351", "n": ""}, {"qb": "602", "num": "100832-SC", "a": 3500, "d": "2025-02-07", "m": "check", "ref": "352", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='sn.|co.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('128b18bf376b01146b9a82c3a409c8ff','3e0aeded4b162b0008b510870e091623','f18c96b0c0a6adb00c675247774bc3fc')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Sn.', 'Co.', '1901-01-01', 'sn.|co.|1901-01-01', 'discharged', v_llc, '2024-09-20', '2025-02-11', 'Former resident, created from the QuickBooks legacy import. First billed 2024-09-20 (11 prorated days); moved out 2025-02-11 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-09-20', '2025-02-11', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home not recorded in QuickBooks). First billed 2024-09-20 (11 prorated days); moved out 2025-02-11 (QuickBooks customer notes).');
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

Private pay, shared room, $3,500 a month, paid by personal checks. First invoice prorated 11 days of September 2024 at $116.67. Moved out 2/11/2025 (QuickBooks notes); QuickBooks billed and was paid the full month of February 2025. The Legacy home is not recorded in QuickBooks. A $0.00 voided invoice (100849) is not imported.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 18783.37 or (v_out->>'pay_total')::numeric <> 18783.37
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18783.37 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Sn.Co. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Sn.Co. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := '5244396a-034c-42e9-b09c-8fa7cb780dc8';
  v_res uuid := '040e91b7-4a0f-5d0b-a1e9-ea949814dafe';
  v_stay uuid := '1ee45ac3-f70f-5d73-b47c-8c012d172140';
  v_note uuid := '02b291a5-d0e2-5081-971a-b1795f2029d6';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 34';
  j_prof jsonb := '[{"pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 5000, "s": "2024-04-24", "e": "2024-06-30", "rt": "monthly", "id": "2d41b206-fbd7-5516-bde9-f547f9e4cfe1", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 34). Kaiser; monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "10389", "num": "10389-TE", "dt": "2024-04-24", "due": "2024-05-24", "ps": "2024-04-24", "pe": "2024-04-30", "tot": 1139.77, "paid": 1139.77, "wo": 0.0, "st": "paid", "qid": "50", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 10389 (id 50), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "10390", "num": "10390-TE", "dt": "2024-05-27", "due": "2024-06-26", "ps": "2024-05-01", "pe": "2024-05-31", "tot": 4875.0, "paid": 4875.0, "wo": 0.0, "st": "paid", "qid": "53", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 10390 (id 53), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "10391", "num": "10391-TE", "dt": "2024-06-12", "due": "2024-07-10", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 4410.0, "paid": 4410.0, "wo": 0.0, "st": "paid", "qid": "55", "pk": "KA", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 10391 (id 55), billed to Kaiser, Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "10389-TE", "d": "Shared room - 04/24/2024 to 04/30/2024 (Kaiser)", "ct": "room_and_board", "q": 1, "u": 1169, "a": 1169, "ps": "2024-04-24", "pe": "2024-04-30"}, {"num": "10389-TE", "d": "Kaiser Early Payment Fee (QB line)", "ct": "credit", "q": 1, "u": -29.23, "a": -29.23, "ps": "2024-04-24", "pe": "2024-04-30"}, {"num": "10390-TE", "d": "Shared room - May 2024 (Kaiser)", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2024-05-01", "pe": "2024-05-31"}, {"num": "10390-TE", "d": "Kaiser Early Payment Fee (QB line)", "ct": "credit", "q": 1, "u": -125, "a": -125, "ps": "2024-05-01", "pe": "2024-05-31"}, {"num": "10391-TE", "d": "Shared room - June 2024 (Kaiser, final invoice; rate 4,500)", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "10391-TE", "d": "Kaiser Early Payment Fee (QB line)", "ct": "credit", "q": 1, "u": -90, "a": -90, "ps": "2024-06-01", "pe": "2024-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "52", "num": "10389-TE", "a": 1139.77, "d": "2024-05-13", "m": "check", "ref": "24020365", "n": "Deposited through QuickBooks \"Payments to deposit\"."}, {"qb": "54", "num": "10390-TE", "a": 4875, "d": "2024-06-12", "m": "check", "ref": "24178660", "n": "Deposited through QuickBooks \"Payments to deposit\"."}, {"qb": "56", "num": "10391-TE", "a": 4410, "d": "2024-08-05", "m": "check", "ref": "24353722", "n": "Deposited through QuickBooks \"Payments to deposit\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='tr.|wl.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('1765ef79a79ade707aa1ed5e54694c2f','1b08c8a1f04b8f26b1136a3c3632fbd4','8e2915d8165f5a7bd7faee32b6fd057c','c004d89d2ee3743dd53885efea578263')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Tr.', 'Wl.', '1901-01-01', 'tr.|wl.|1901-01-01', 'discharged', v_llc, '2024-04-24', '2024-07-03', 'Former resident, created from the QuickBooks legacy import. Admitted 2024-04-24, transitioned to another (room and board) home 2024-07-03 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-04-24', '2024-07-03', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home #26 Legacy Senior Care (7084 Canevalley Circle)). Admitted 2024-04-24, transitioned to another (room and board) home 2024-07-03 (QuickBooks customer notes).');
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

Date of admission 4/24/2024; transitioned to a room-and-board home 7/3/2024 (QuickBooks notes). Kaiser full contribution: $5,000 a month for April and May 2024, decreased to $4,500 for June 2024. Kaiser invoices less the Kaiser early-payment fee. Not assumed to be the same person as any other CRM resident with a similar name.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 10424.77 or (v_out->>'pay_total')::numeric <> 10424.77
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 10424.77 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Tr.Wl. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Tr.Wl. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := null;
  v_res uuid := '5db23fd0-00c5-5fab-9451-4e83bd4c45e2';
  v_stay uuid := 'f986abb4-e1d9-53d2-bc61-30b05803c85c';
  v_note uuid := '9e255643-b0d6-54d2-97b2-9ef3c713a2bc';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 2';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3667, "s": "2024-09-01", "e": "2024-09-30", "rt": "monthly", "id": "b7f3ec98-142f-5ae3-b5bd-4ba7eeeaf9c1", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 2). Private Pay (Full); monthly rate 3,667.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1011", "num": "1011-VH", "dt": "2024-08-20", "due": "2024-09-10", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 3667.0, "paid": 3667.0, "wo": 0.0, "st": "paid", "qid": "13", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1011 (id 13), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1011-VH", "d": "Private room with level of care - prorated September 2024", "ct": "room_and_board", "q": 1, "u": 3667, "a": 3667, "ps": "2024-09-01", "pe": "2024-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "37", "num": "1011-VH", "a": 3667, "d": "2024-09-03", "m": "other", "ref": "", "n": "3,667.00 of a 5,000.00 payment (QB method zelle, reference \"ACH\"; deposited through \"Payments to deposit\", bank deposit 10/31/2024); 1,333.00 of it is held for review."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='vn.|ha.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('9e2c78366d60f1b62d1ad8ba1a8798a9','d7ae1ddac69423b7c29eb94a1b0ed251','6bae63a5398d9559bdd09655c7e85a48','712af804221abad160dd50c6d5c947e1')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Vn.', 'Ha.', '1901-01-01', 'vn.|ha.|1901-01-01', 'discharged', v_llc, '2024-09-01', '2024-09-30', 'Former resident, created from the QuickBooks legacy import. QuickBooks billed only a prorated September 2024; billing-only dates, move-in and move-out not recorded.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-09-01', '2024-09-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home not recorded in QuickBooks). QuickBooks billed only a prorated September 2024; billing-only dates, move-in and move-out not recorded.');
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

Private pay. QuickBooks has one rent invoice (1011, private room with level of care, prorated September 2024, $3,667.00); the move-in and move-out dates, the monthly rate and the Legacy home are not recorded. Held for review (not imported): QB invoice 100826 (3,667.00, 1/8/2025, "CLEARING OUT OVERPAYMENTS OF RETIRED ACCOUNT"), paid by the other 1,333.00 of ACH/Zelle payment 37 (5,000.00, 9/3/2024) and Zelle payment 489 (2,334.00, 12/3/2024).',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3667.0 or (v_out->>'pay_total')::numeric <> 3667.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3667.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Vn.Ha. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Vn.Ha. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B04';
  v_llc text := 'LLC-0007';
  v_fac uuid := null;
  v_res uuid := 'c8c0e7ec-02bf-5753-865f-8235996bbbcf';
  v_stay uuid := 'c98f59b9-ccb9-5e81-bf98-ea7c1c1a8844';
  v_note uuid := '992ab038-5718-569f-a0ab-b76030e35729';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; ns0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Legacy Senior Care QB customer 26, 27';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2024-09-20", "e": "2024-09-30", "rt": "monthly", "id": "18456930-ecf8-5065-8707-b5eb6ed9e01e", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 26, 27). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1030", "num": "1030-WS", "dt": "2024-09-25", "due": "2024-09-25", "ps": "2024-09-21", "pe": "2024-09-30", "tot": 1666.6, "paid": 1666.6, "wo": 0.0, "st": "paid", "qid": "44", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1030 (id 44), billed to Private Pay (Full), Legacy Senior Care QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1030-WS", "d": "Level of care, private - prorated September 2024 (10 days x 166.66)", "ct": "room_and_board", "q": 1, "u": 1666.6, "a": 1666.6, "ps": "2024-09-21", "pe": "2024-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "46", "num": "1030-WS", "a": 1666.6, "d": "2024-09-25", "m": "check", "ref": "120994", "n": "1,666.60 of a 5,000.00 check (QB memo \"Passed Away 09/25/24\"); 3,333.40 of it is held for review. Deposited through QuickBooks \"Payments to deposit\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='wm.|st.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('0e582295d7872354a34de0b68b5d81cf','b97c037ddb92b1db7df62b4544d6c96b','f433b3c5a9bd1f75c1916d806c53723f','cc84e5b9a00c8d47275490e059d77c26')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of different people in other companies that share a 4-digit QB number.
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1028-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1004-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1028-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1003-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1030-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1004-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1028-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1028-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1030-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1003-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1004-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1030-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1004-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1001-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1003-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer type (MasterCare / private pay), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Wm.', 'St.', '1901-01-01', 'wm.|st.|1901-01-01', 'deceased', v_llc, '2024-09-20', '2024-09-25', 'Former resident, created from the QuickBooks legacy import. Admitted 2024-09-20 on hospice and passed away 2024-09-25 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-09-20', '2024-09-25', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, home not recorded in QuickBooks). Admitted 2024-09-20 on hospice and passed away 2024-09-25 (QuickBooks customer notes).');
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

Date of admission 9/20/2024, hospice, private pay $5,000 a month (QuickBooks notes). Passed away 9/25/2024. QuickBooks billed 10 prorated days of September (9/21-9/30) at $166.66. The Legacy home is not recorded in QuickBooks. Held for review (not imported): QB invoice 100825 (3,333.40, 1/8/2025, "CLEARING OUT OVERPAYMENT OF RETIRED ACCOUNT") and the 3,333.40 part of check payment 46 (5,000.00, check 120994, 9/25/2024) that it absorbs. A voided $0.00 payment on a second QB customer and a $0.00 voided October invoice (1031) are not imported.',v_llc,false,'app_manager');
  end if;
  -- a payment trigger may touch the person's collection case in another company; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'this_stay', (select count(*) from resident_stay where id=v_stay and resident_id=v_res and not is_current and llc_id=v_llc),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 1666.6 or (v_out->>'pay_total')::numeric <> 1666.6
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 1666.6 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles_new') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Wm.St. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Wm.St. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
