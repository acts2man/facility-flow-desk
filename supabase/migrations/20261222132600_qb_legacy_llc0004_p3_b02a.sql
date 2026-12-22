-- QuickBooks legacy import, Golden Legacy Elderly Care (CRM LLC-0004), batch QB-LEGACY-2026-12-LLC0004-P3-B02 (piece b02a): 5 former residents billed in this
-- company's old QuickBooks and not yet in the CRM for this company. Migration version stamp: set at merge time (later than the live ledger max).
-- Independent of the other P3 batches of this company (no shared invoice suffix, placeholder or QuickBooks number of the same person).
-- People not in the CRM: a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id
-- update, so they never appear in this public repository; 1901-01-01 stands in for the date of birth), stay history (not current),
-- one ended profile per payer (never billed by the CRM), one internal note (no contact details or record numbers).
-- The other B02 people are built in later pieces with the same batch id (see b02a/REMAINING.txt); none of them is touched here.
--   Mk.Fl.: 1 invoices $3,850.00 (1 lines), 4 payment rows $3,449.00, write-offs $401.00, PNI: 2 rows (purchases $41.96, deposits $41.96), 1 profile(s), home #4, open balance $0.00.
--   Rb.Nv.: 2 invoices $8,050.00 (3 lines), 2 payment rows $8,050.00, PNI: 2 rows (purchases $150.00, deposits $150.00), 1 profile(s), home #4, open balance $0.00.
--   Ph.Gv.: 2 invoices $4,767.90 (4 lines), 2 payment rows $4,767.90, 1 profile(s), home #4, open balance $0.00.
--   Dn.Ht.: 3 invoices $7,362.07 (3 lines), 3 payment rows $7,362.07, 1 profile(s), home #4, open balance $0.00.
--   Tm.Ed.: 4 invoices $5,922.52 (4 lines), 4 payment rows $5,915.55, write-offs $6.97, 2 profile(s), home #4, open balance $0.00.
-- Payers: existing Private Pay (Full) and existing ASC (one person); no payer is created. Every imported invoice was paid in QuickBooks, or cleared to
-- QuickBooks "Allowance for Bad Debts" (imported as written off); nothing old and unpaid is imported.
-- Left out: voided $0.00 invoices; one ASC overpayment (3,156.45) that QuickBooks cleared by an expense (REPORT.md, GL-Q2a2).
-- Transportation lines (150.00, 41.96) are moved to PNI as a purchase plus a deposit from the check that paid them.
-- Due dates are QuickBooks's own due dates. Nothing here bills, schedules or emails. No assignment, bed or occupancy row.
-- Each block is guarded and all-or-nothing: an existing id, name fingerprint, invoice number (bare, legacy or any suffix, in any
-- company; commas, spaces and leading zeros ignored, except listed rows of other people), QuickBooks payment id (as id or as
-- reference), same reference and date, a CRM payment of the person with the same check number or amount within 3 days, an
-- invoice of the same person and payer type over an overlapping period (any company), a missing payer, or any post-check
-- mismatch rolls that block back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16
-- (migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B02';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := '18bf364b-2929-559d-b66b-b61f2ab0239e';
  v_stay uuid := '7b7e7713-00f1-562e-a5eb-4c2f3c53f7fa';
  v_note uuid := 'c0120067-0cf9-5707-8eb4-0e2f3cd5e049';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 92';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 175, "s": "2023-12-13", "e": "2024-01-03", "rt": "daily", "id": "73f6b6b5-8cdc-5c74-b396-e70f19b2096b", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 92). Private Pay (Full); daily rate 175.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "460,015", "num": "460015-MAF", "dt": "2023-12-15", "due": "2024-01-10", "ps": "2023-12-13", "pe": "2024-01-03", "tot": 3850.0, "paid": 3449.0, "wo": 401.0, "st": "paid", "qid": "1281", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460,015 (id 1281), billed to Private Pay (Full). QB memo \"Bill is only for two weeks, please adjust if stayed longer\". QB line \"Transportation - With an escort\" 41.96 moved to PNI. 401.00 written off: QuickBooks applied a payment from \"Allowance for Bad Debts\" (QB payment 2028, 05/15/2024), which is a write-off, not cash; 3,449.00 paid. QuickBooks shows the number as 460,015."}]'::jsonb;
  j_line jsonb := '[{"num": "460015-MAF", "d": "Shared room with level of care - 12/13/23 to 01/03/24 (22 days x $175.00)", "ct": "room_and_board", "q": 1, "u": 3850, "a": 3850, "ps": "2023-12-13", "pe": "2024-01-03"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1291", "num": "460015-MAF", "a": 1999, "d": "2023-12-18", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account (4521)."}, {"qb": "1292", "num": "460015-MAF", "a": 1, "d": "2023-12-18", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account (4521)."}, {"qb": "1425", "num": "460015-MAF", "a": 449, "d": "2023-12-19", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account (4521). 449.00 of a 490.96 payment (entered in QuickBooks 01/03/2024); 41.96 is a PNI deposit for the transportation line."}, {"qb": "1431", "num": "460015-MAF", "a": 1000, "d": "2024-01-04", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method). QB reference \"Mike\", memo \"1k zelle\"."}]'::jsonb;
  j_pni jsonb := '[{"k": "QB invoice 460015 line \"Transportation\"", "t": "purchase", "a": 41.96, "d": "2023-12-15", "ds": "Transportation (with an escort)", "src": "QuickBooks legacy", "ref": "460015", "m": "other", "n": "Was a 41.96 line on QB invoice 460,015 (id 1281); moved to PNI as a purchase.", "wd": null, "wr": null}, {"k": "QB pmt 1425 PNI", "t": "deposit", "a": 41.96, "d": "2023-12-19", "ds": "Transportation (with an escort)", "src": "Payee", "ref": null, "m": "other", "n": "41.96 of QB payment 1425 (490.96, no method) that QB applied to invoice 460,015; the allocation to this line is an assumption (QB applied all payments to the whole invoice).", "wd": null, "wr": null}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='mk.|fl.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('16417e1503ed31fbc1fae4435b4af4a9','5b62fdf454a6fe691bafd078e144c073','a3a3223dda121af385a06ea3587ee83a')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Mk.', 'Fl.', '1901-01-01', 'mk.|fl.|1901-01-01', 'discharged', v_llc, '2023-12-13', '2024-01-03',
          'Former resident, created from the QuickBooks legacy import. Stayed 2023-12-13 to 2024-01-03 (QuickBooks customer notes; the notes say "Left 01/03/2023", read as 2024).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-12-13', '2024-01-03', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Stayed 2023-12-13 to 2024-01-03 (QuickBooks customer notes; the notes say "Left 01/03/2023", read as 2024).');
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

Private pay (self), shared room, $175 a day, home #4. QuickBooks notes: move-in 12/13/23, left 01/03 (written as 2023, read as 2024). One invoice, 12/13/23 to 01/03/24 (22 days, 3,850.00), plus a 41.96 transportation (escort) line, moved to PNI. Paid 3,490.96 in four payments (1.00 + 1,999.00 on 12/18/23, 490.96 on 12/19/23, 1,000.00 Zelle on 01/04/24); the last 401.00 was cleared to "Allowance for Bad Debts" on 05/15/2024 and is imported as written off.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3850.0 or (v_out->>'pay_total')::numeric <> 3449.0
     or (v_out->>'inv_wo')::numeric <> 401.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3850.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 2 or (v_out->>'pni_deposits')::numeric <> 41.96 or (v_out->>'pni_purchases')::numeric <> 41.96 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Mk.Fl. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Mk.Fl. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B02';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := 'c3646654-442f-52ae-b356-f029930a774a';
  v_stay uuid := 'd23c8fcb-ec00-5906-8da1-132933787c18';
  v_note uuid := 'bc838411-b217-504f-95fb-78d95207c6c3';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 60';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4500, "s": "2023-09-08", "e": "2023-10-31", "rt": "monthly", "id": "d3f46794-eaa9-51e6-a8b7-12f5a6684fbf", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 60). Private Pay (Full); monthly rate 4,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1,124,0021", "num": "11240021-RNV", "dt": "2023-09-11", "due": "2023-09-25", "ps": "2023-09-08", "pe": "2023-09-30", "tot": 3450.0, "paid": 3450.0, "wo": 0.0, "st": "paid", "qid": "889", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,0021 (id 889), billed to Private Pay (Full). QB line \"Transportation\" 150.00 moved to PNI; the period start 09/08 is the admission date in the QB notes. Paid in full in QuickBooks. QuickBooks shows the number as 1,124,0021."}, {"lf": true, "leg": "1,124,0043", "num": "11240043-RNV", "dt": "2023-09-20", "due": "2023-10-10", "ps": "2023-10-01", "pe": "2023-10-31", "tot": 4600.0, "paid": 4600.0, "wo": 0.0, "st": "paid", "qid": "934", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,0043 (id 934), billed to Private Pay (Full). Carries a 100.00 late fee. Paid in full in QuickBooks. QuickBooks shows the number as 1,124,0043."}]'::jsonb;
  j_line jsonb := '[{"num": "11240021-RNV", "d": "Shared room with level of care - September 8-30, 2023 prorated (23 days)", "ct": "room_and_board", "q": 1, "u": 3450, "a": 3450, "ps": "2023-09-08", "pe": "2023-09-30"}, {"num": "11240043-RNV", "d": "Shared room with level of care - October 2023", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2023-10-01", "pe": "2023-10-31"}, {"num": "11240043-RNV", "d": "Late fee (QB line \"Flat fee - Applied on Oct 11, 2023\")", "ct": "other", "q": 1, "u": 100, "a": 100, "ps": "2023-10-01", "pe": "2023-10-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "895", "num": "11240021-RNV", "a": 3450, "d": "2023-09-12", "m": "check", "ref": "3019", "n": "QuickBooks payment method check. 3,450.00 of a 3,600.00 check; 150.00 is a PNI deposit for the transportation line. Deposited to Undeposited Funds."}, {"qb": "992", "num": "11240043-RNV", "a": 4600, "d": "2023-10-13", "m": "check", "ref": "1031", "n": "QuickBooks payment method check. Deposited to Undeposited Funds."}]'::jsonb;
  j_pni jsonb := '[{"k": "QB invoice 11240021 line \"Transportation\"", "t": "purchase", "a": 150.0, "d": "2023-09-11", "ds": "Transportation", "src": "QuickBooks legacy", "ref": "11240021", "m": "other", "n": "Was a 150.00 line on QB invoice 1,124,0021 (id 889); moved to PNI as a purchase.", "wd": null, "wr": null}, {"k": "QB pmt 895 PNI", "t": "deposit", "a": 150.0, "d": "2023-09-12", "ds": "Transportation", "src": "Payee", "ref": "3019", "m": "other", "n": "150.00 of QB payment 895 (check 3019, 3,600.00) that QB applied to invoice 1,124,0021.", "wd": null, "wr": null}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='rb.|nv.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('7cbf6d24340ef050451347edb68545fb','0030791caae1c65fe716d70c5d71b559','cb4efc6a343300280d76344b704fcef0')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Rb.', 'Nv.', '1901-01-01', 'rb.|nv.|1901-01-01', 'discharged', v_llc, '2023-09-08', '2023-10-31',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-09-08 (QuickBooks customer notes); move-out not recorded, last billed month October 2023.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-09-08', '2023-10-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Admitted 2023-09-08 (QuickBooks customer notes); move-out not recorded, last billed month October 2023.');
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

Private pay, shared room, $4,500 a month, home #4. QuickBooks notes: date of admission 09/08/23. September 8-30 (prorated 3,450.00) and October 2023 (4,500.00 + 100.00 late fee) imported, both paid by check. The September invoice carried a 150.00 transportation line (moved to PNI). Move-out date not in QuickBooks.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 8050.0 or (v_out->>'pay_total')::numeric <> 8050.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 8050.0 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 2 or (v_out->>'pni_deposits')::numeric <> 150.0 or (v_out->>'pni_purchases')::numeric <> 150.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Rb.Nv. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Rb.Nv. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B02';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := '3688980d-81c5-5fbe-b861-65c4e9076985';
  v_stay uuid := '933a57f1-a364-53fe-a9ed-d6881d5d46c4';
  v_note uuid := '59a9dd46-dede-5995-bb5a-4325023601e7';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 152';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2024-03-22", "e": "2024-04-30", "rt": "monthly", "id": "a035a878-9d8a-5cd0-a4e8-99a26a015b46", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 152). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "460,081", "num": "460081-PGL", "dt": "2024-03-22", "due": "2024-04-10", "ps": "2024-03-22", "pe": "2024-03-31", "tot": 1162.9, "paid": 1162.9, "wo": 0.0, "st": "paid", "qid": "1812", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460,081 (id 1812), billed to Private Pay (Full). QB memo \"March\"; QB line \"Level of care - 03/22/24 - 03/31/24\". Paid in full in QuickBooks. QuickBooks shows the number as 460,081."}, {"lf": false, "leg": "460,082", "num": "460082-PGL", "dt": "2024-03-22", "due": "2024-03-31", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 3605.0, "paid": 3605.0, "wo": 0.0, "st": "paid", "qid": "1813", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460,082 (id 1813), billed to Private Pay (Full). QB line \"With Level of Care\" carries no month; read as April 2024 (dated with the March invoice, moved out 4/26). Paid in full in QuickBooks. QuickBooks shows the number as 460,082."}]'::jsonb;
  j_line jsonb := '[{"num": "460081-PGL", "d": "Shared room with level of care - March 22-31, 2024 prorated", "ct": "room_and_board", "q": 1, "u": 1129.03, "a": 1129.03, "ps": "2024-03-22", "pe": "2024-03-31"}, {"num": "460081-PGL", "d": "Online payment fee 3% (QB \"Online Fee 3%\")", "ct": "manual_charge", "q": 1, "u": 33.87, "a": 33.87, "ps": "2024-03-22", "pe": "2024-03-31"}, {"num": "460082-PGL", "d": "Shared room with level of care - April 2024", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-04-01", "pe": "2024-04-30"}, {"num": "460082-PGL", "d": "Online payment fee 3% (QB \"Online Fee 3%\")", "ct": "manual_charge", "q": 1, "u": 105, "a": 105, "ps": "2024-04-01", "pe": "2024-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1820", "num": "460081-PGL", "a": 1162.9, "d": "2024-03-25", "m": "credit_card", "ref": "", "n": "QuickBooks payment method \"QuickBooks Payments - Credit Card\"; paid online through QuickBooks Payments (QB Payment ID 025974), deposited to \"Payments to deposit\". No second copy of this money exists in QuickBooks (searched by amount and the deposits/sales receipts of 03/20-04/10/2024)."}, {"qb": "1821", "num": "460082-PGL", "a": 3605, "d": "2024-03-25", "m": "credit_card", "ref": "", "n": "QuickBooks payment method \"QuickBooks Payments - Credit Card\"; paid online through QuickBooks Payments (QB Payment ID 025163), deposited to \"Payments to deposit\". No second copy of this money exists in QuickBooks (searched by amount and the deposits/sales receipts of 03/20-04/10/2024)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='ph.|gv.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('f42a0c5f219e6fbe3181865b4c0ab354','af590d29f42851374a8ec0be77b9f040','5d29f5b4adbff4614b5aae0084b8e490')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Ph.', 'Gv.', '1901-01-01', 'ph.|gv.|1901-01-01', 'discharged', v_llc, '2024-03-22', '2024-04-26',
          'Former resident, created from the QuickBooks legacy import. Stayed 2024-03-22 to 2024-04-26 (QuickBooks customer notes).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2024-03-22', '2024-04-26', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Stayed 2024-03-22 to 2024-04-26 (QuickBooks customer notes).');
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

Private pay, shared room, $3,500 a month, home #4. QuickBooks notes: date of admission 03/22/2024, moved out 4/26. March 22-31 (1,129.03) and April 2024 (3,500.00), each with a 3% online payment fee (33.87 and 105.00); both paid by card through QuickBooks Payments on 03/25/2024. QuickBooks also holds six voided $0.00 invoices for this customer (460,098, 460,116, 460,141, 460,163, 460,183, 434613); not imported. April was billed in full although the stay ended 4/26 (no refund in QuickBooks).',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 4767.9 or (v_out->>'pay_total')::numeric <> 4767.9
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 4767.9 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ph.Gv. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ph.Gv. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B02';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := '782f082c-2a93-5f53-9aaf-3a4c659dbb2c';
  v_stay uuid := '4bb5c983-0d1c-52d3-9997-eaabb85f0d4f';
  v_note uuid := 'e1216de1-9b82-5bbc-95ef-6fdb8a06b033';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 137';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2024-02-27", "e": "2024-04-30", "rt": "monthly", "id": "6417cb87-acfa-5e99-9115-49222255f376", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 137). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "460,063", "num": "460063-DH", "dt": "2024-02-29", "due": "2024-03-10", "ps": "2024-02-27", "pe": "2024-02-29", "tot": 362.07, "paid": 362.07, "wo": 0.0, "st": "paid", "qid": "1713", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460,063 (id 1713), billed to Private Pay (Full). QB memo \"February\". Paid in full in QuickBooks. QuickBooks shows the number as 460,063."}, {"lf": false, "leg": "460,062", "num": "460062-DH", "dt": "2024-02-29", "due": "2024-02-29", "ps": "2024-03-01", "pe": "2024-03-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "1712", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460,062 (id 1712), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 460,062."}, {"lf": false, "leg": "460,070", "num": "460070-DH", "dt": "2024-03-20", "due": "2024-04-10", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "1788", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460,070 (id 1788), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 460,070."}]'::jsonb;
  j_line jsonb := '[{"num": "460063-DH", "d": "Shared room with level of care - February 27-29, 2024 prorated", "ct": "room_and_board", "q": 1, "u": 362.07, "a": 362.07, "ps": "2024-02-27", "pe": "2024-02-29"}, {"num": "460062-DH", "d": "Shared room with level of care - March 2024", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-03-01", "pe": "2024-03-31"}, {"num": "460070-DH", "d": "Shared room with level of care - April 2024", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-04-01", "pe": "2024-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1689", "num": "460062-DH", "a": 3500, "d": "2024-02-26", "m": "check", "ref": "1231", "n": "QuickBooks payment method check. QB memo \"Paid in person - Deposit for 1st month\"; QB applied it to the March invoice."}, {"qb": "1811", "num": "460063-DH", "a": 362.07, "d": "2024-03-22", "m": "check", "ref": "5608", "n": "QuickBooks payment method check. 362.07 of a 3,862.07 check (memo \"Mar + Feb ... by the POA\"); the other 3,500.00 paid April (460,070)."}, {"qb": "1811", "num": "460070-DH", "a": 3500, "d": "2024-03-22", "m": "check", "ref": "5608", "n": "QuickBooks payment method check. 3,500.00 of a 3,862.07 check; the other 362.07 paid February (460,063)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='dn.|ht.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('f8e69fee13a5cadadb912a7abd913a8b','c5917685c861d415d4c5a3595f016cf2')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Dn.', 'Ht.', '1901-01-01', 'dn.|ht.|1901-01-01', 'discharged', v_llc, '2024-02-27', '2024-04-30',
          'Former resident, created from the QuickBooks legacy import. Admitted 2024-02-27 (QuickBooks customer notes); move-out not recorded, last billed month April 2024.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2024-02-27', '2024-04-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Admitted 2024-02-27 (QuickBooks customer notes); move-out not recorded, last billed month April 2024.');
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

Private pay, shared room, $3,500 a month, home #4. QuickBooks notes: date of admission 02/27/24. February 27-29 (362.07), March and April 2024 imported, all paid by check. The May 2024 invoice (460,115) is voided $0.00 in QuickBooks and not imported. Move-out date not in QuickBooks.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 7362.07 or (v_out->>'pay_total')::numeric <> 7362.07
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 7362.07 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Dn.Ht. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Dn.Ht. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B02';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := '0b3b979e-3f58-575f-832b-b11f9c682f04';
  v_stay uuid := '46875f76-7c42-5615-88f2-f87070c317d2';
  v_note uuid := 'cc669fdd-7dbd-59f3-be56-df1f8b3b8152';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 71 (ASC) and 72 (private pay)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 850, "s": "2023-11-13", "e": "2023-12-12", "rt": "monthly", "id": "a70f4109-2d9c-5233-949b-0d28773eed1b", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 71 (ASC) and 72 (private pay)). Private Pay (Full); monthly rate 850.00. Never billed by the CRM."}, {"pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "pn": "ASC", "pt": "asc", "bt": "long_term", "rate": 5150, "s": "2023-11-13", "e": "2023-12-12", "rt": "monthly", "id": "ebaeb879-9124-56a7-ba50-192bf1abee6a", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 71 (ASC) and 72 (private pay)). ASC (A Senior Connection); monthly rate 5,150.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1,124,0093", "num": "11240093-TE", "dt": "2023-11-20", "due": "2023-12-10", "ps": "2023-11-13", "pe": "2023-11-30", "tot": 509.94, "paid": 502.97, "wo": 6.97, "st": "paid", "qid": "1209", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,0093 (id 1209), billed to Private Pay (Full). QB memo \"Billing info needs updated; created from the 11/9/23 billing note\". 6.97 written off: QuickBooks applied a payment from \"Allowance for Bad Debts\" (QB payment 1596, 02/08/2024), which is a write-off, not cash; 502.97 paid. QuickBooks shows the number as 1,124,0093."}, {"lf": false, "leg": "1,124,0069", "num": "11240069-TE", "dt": "2023-11-14", "due": "2023-11-29", "ps": "2023-12-01", "pe": "2023-12-12", "tot": 329.03, "paid": 329.03, "wo": 0.0, "st": "paid", "qid": "1111", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,0069 (id 1111), billed to Private Pay (Full). QB line \"With Level of Care - PRORATED DEC\" (dated 11/14/2023). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,0069."}, {"lf": false, "leg": "1,124,0095", "num": "11240095-TE", "dt": "2023-12-06", "due": "2023-12-20", "ps": "2023-11-13", "pe": "2023-11-30", "tot": 3090.0, "paid": 3090.0, "wo": 0.0, "st": "paid", "qid": "1213", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 1,124,0095 (id 1213), billed to ASC (A Senior Connection). QB memo \"Bill calculated using the move-in date\". Paid in full in QuickBooks. QuickBooks shows the number as 1,124,0095."}, {"lf": false, "leg": "1,124,0094", "num": "11240094-TE", "dt": "2023-12-06", "due": "2023-12-20", "ps": "2023-12-01", "pe": "2023-12-12", "tot": 1993.55, "paid": 1993.55, "wo": 0.0, "st": "paid", "qid": "1212", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 1,124,0094 (id 1212), billed to ASC (A Senior Connection). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,0094."}]'::jsonb;
  j_line jsonb := '[{"num": "11240093-TE", "d": "Shared room with level of care - November 13-30, 2023 prorated, family share (18 days x $28.33)", "ct": "room_and_board", "q": 1, "u": 509.94, "a": 509.94, "ps": "2023-11-13", "pe": "2023-11-30"}, {"num": "11240069-TE", "d": "Shared room with level of care - December 1-12, 2023 prorated, family share (last day 12/12/23)", "ct": "room_and_board", "q": 1, "u": 329.03, "a": 329.03, "ps": "2023-12-01", "pe": "2023-12-12"}, {"num": "11240095-TE", "d": "Shared room with level of care - November 13-30, 2023 prorated, ASC share (18 days)", "ct": "room_and_board", "q": 1, "u": 3090, "a": 3090, "ps": "2023-11-13", "pe": "2023-11-30"}, {"num": "11240094-TE", "d": "Shared room with level of care - December 1-12, 2023 prorated, ASC share (last day 12/12/23)", "ct": "room_and_board", "q": 1, "u": 1993.55, "a": 1993.55, "ps": "2023-12-01", "pe": "2023-12-12"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1112", "num": "11240069-TE", "a": 329.03, "d": "2023-11-14", "m": "check", "ref": "2553", "n": "QuickBooks payment method check. 329.03 of an 832.00 family check; the other 502.97 paid November (1,124,0093)."}, {"qb": "1112", "num": "11240093-TE", "a": 502.97, "d": "2023-11-14", "m": "check", "ref": "2553", "n": "QuickBooks payment method check. 502.97 of an 832.00 family check; the other 329.03 paid December (1,124,0069)."}, {"qb": "1286", "num": "11240095-TE", "a": 3090, "d": "2023-12-18", "m": "check", "ref": "5255", "n": "QuickBooks payment method check. 3,090.00 of an 8,240.00 ASC check; 1,993.55 paid December (1,124,0094) and the 3,156.45 overpayment was cleared in QuickBooks by expense \"OUTSIDE\" (id 1595, 02/08/2024); not imported."}, {"qb": "1286", "num": "11240094-TE", "a": 1993.55, "d": "2023-12-18", "m": "check", "ref": "5255", "n": "QuickBooks payment method check. 1,993.55 of an 8,240.00 ASC check; 3,090.00 paid November (1,124,0095) and the 3,156.45 overpayment was cleared in QuickBooks by expense \"OUTSIDE\" (id 1595, 02/08/2024); not imported."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='tm.|ed.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('54203d884e4fe51f78708460c8894964','c9808cb378a99d774c13195106e83b7e','c35551312579896c7976a8b3b688648a')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629','56c79940-9718-4031-9f38-6e6f1ab00283')) <> 2 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558','f8361d76-7253-4dfc-a4b0-f8079f1c21df')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  values (v_res, 'Tm.', 'Ed.', '1901-01-01', 'tm.|ed.|1901-01-01', 'discharged', v_llc, '2023-11-13', '2023-12-12',
          'Former resident, created from the QuickBooks legacy import. Stayed 2023-11-13 to 2023-12-12, hospitalized (QuickBooks customer notes).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-11-13', '2023-12-12', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Stayed 2023-11-13 to 2023-12-12, hospitalized (QuickBooks customer notes).');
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

Shared room, $6,000 a month in all, home #4: the family paid $850 a month (QuickBooks customer 72, private pay) and ASC (A Senior Connection) the difference, $5,150 (customer 71, "bill Cassie the difference"; LOA on file in QuickBooks). QuickBooks notes: moved in 11/13/23, hospitalized and left 12/12/23. Four prorated invoices imported: Nov 13-30 and Dec 1-12 for each payer. Family check 2553 (832.00) paid both family invoices except 6.97, which was cleared to "Allowance for Bad Debts" on 02/08/2024 (imported as written off). ASC check 5255 was 8,240.00 for 5,083.55 of invoices; the overpayment of 3,156.45 was cleared in QuickBooks on 02/08/2024 by an expense from the Wells Fargo account to A/R (doc "OUTSIDE", memo "outside payment"); only the 5,083.55 applied to the invoices is imported (question for Nina).',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 5922.52 or (v_out->>'pay_total')::numeric <> 5915.55
     or (v_out->>'inv_wo')::numeric <> 6.97 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 5922.52 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 2, "56c79940-9718-4031-9f38-6e6f1ab00283": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Tm.Ed. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Tm.Ed. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
