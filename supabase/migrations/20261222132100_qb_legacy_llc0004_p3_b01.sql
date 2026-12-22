-- QuickBooks legacy import, Golden Legacy Elderly Care (CRM LLC-0004), batch QB-LEGACY-2026-12-LLC0004-P3-B01: 13 former residents billed in this
-- company's old QuickBooks and not yet in the CRM for this company. Migration version stamp: set at merge time (later than the live ledger max).
-- Independent of the other P3 batches of this company (no shared invoice suffix, placeholder or QuickBooks number of the same person).
-- People not in the CRM: a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id
-- update, so they never appear in this public repository; 1901-01-01 stands in for the date of birth), stay history (not current),
-- one ended profile per payer (never billed by the CRM), one internal note (no contact details or record numbers).
-- People already in the CRM under another company: NO resident is created and no existing row is changed; the block checks the
-- resident by fixed id and placeholder fingerprint, adds a billing-only stay for this company, and a checksum of every row the
-- person already has must be identical before and after.
--   Su.Jb.: 2 invoices $5,500.00 (2 lines), 1 payment rows $2,667.00, write-offs $2,833.00, 1 profile(s), home #22, open balance $0.00.
--   Pt.Gc.: 2 invoices $3,400.00 (2 lines), 0 payment rows $0.00, write-offs $3,400.00, 1 profile(s), home #22, open balance $0.00.
--   Vn.Hr.: 1 invoices $2,441.00 (2 lines), 0 payment rows $0.00, write-offs $2,441.00, 1 profile(s), home #4, open balance $0.00.
--   Bt.Yz.: 5 invoices $15,000.00 (5 lines), 5 payment rows $15,000.00, 1 profile(s), home #4, open balance $0.00.
--   Rt.Pd.: 8 invoices $32,000.00 (8 lines), 8 payment rows $32,000.00, PNI: 2 rows (purchases $20.00, deposits $20.00), 1 profile(s), home #21, open balance $0.00.
--   El.On.: 4 invoices $14,000.00 (4 lines), 4 payment rows $14,000.00, 1 profile(s), home #21, open balance $0.00.
--   Gk.Kf.: 9 invoices $36,000.00 (9 lines), 9 payment rows $36,000.00, 1 profile(s), home #21, open balance $0.00.
--   Mq.Nb.: 13 invoices $52,000.00 (13 lines), 16 payment rows $52,000.00, 1 profile(s), home #21, open balance $0.00.
--   Ax.Bn.: 4 invoices $14,001.00 (4 lines), 5 payment rows $14,001.00, 1 profile(s), home #4, open balance $0.00.
--   Th.Dn.: 7 invoices $19,833.00 (8 lines), 7 payment rows $19,833.00, PNI: 2 rows (purchases $19.51, deposits $19.51), 1 profile(s), home #4, open balance $0.00.
--   Dv.Mg.: 4 invoices $10,513.00 (4 lines), 4 payment rows $10,513.00, 1 profile(s), home #4, open balance $0.00.
--   Bd.Wl.: 4 invoices $15,333.00 (4 lines), 4 payment rows $15,333.00, 1 profile(s), home #22, open balance $0.00.
--   Ma.Cr.: 1 invoices $6,500.00 (1 lines), 1 payment rows $6,500.00, 1 profile(s), home #4, open balance $0.00.
-- Payer: existing Private Pay (Full); no payer is created. Every imported invoice was paid in QuickBooks, or cleared to
-- QuickBooks "Allowance for Bad Debts" (imported as written off); nothing old and unpaid is imported.
-- Left out: $0.00, netted-to-zero and voided invoices. Held (see REPORT.md): one invoice and the part of one payment that paid it.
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
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'e0c26237-b796-4fd8-8a3f-782647bca9ed';
  v_res uuid := '3f613ad4-0527-52e5-bd05-1bea370c3900';
  v_stay uuid := 'ef7412ed-b50f-5399-b705-d48bc2dcf5c3';
  v_note uuid := '61986242-a344-5b5d-a778-44bf25dd12c7';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 79';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2022-08-01", "e": "2022-09-03", "rt": "monthly", "id": "ab3aaf83-c21c-56d6-8714-10f0bb7f47f8", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 79). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "414001", "num": "414001-SJ", "dt": "2022-08-31", "due": "2022-09-30", "ps": "2022-08-01", "pe": "2022-08-31", "tot": 5000.0, "paid": 2667.0, "wo": 2333.0, "st": "paid", "qid": "1218", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 414001 (id 1218), billed to Private Pay (Full). Written off: QuickBooks applied a payment from \"Allowance for Bad Debts\" (QB payment 1239, 2023-11-24), which is a write-off, not cash. 2,333.00 of 5,000.00 written off; 2,667.00 paid by check."}, {"lf": false, "leg": "414002", "num": "414002-SJ", "dt": "2022-09-30", "due": "2022-10-30", "ps": "2022-09-01", "pe": "2022-09-03", "tot": 500.0, "paid": 0.0, "wo": 500.0, "st": "write_off", "qid": "1220", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 414002 (id 1220), billed to Private Pay (Full). Written off: QuickBooks applied a payment from \"Allowance for Bad Debts\" (QB payment 1239, 2023-11-24), which is a write-off, not cash. Fully written off."}]'::jsonb;
  j_line jsonb := '[{"num": "414001-SJ", "d": "Private room with level of care - August 2022", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2022-08-01", "pe": "2022-08-31"}, {"num": "414002-SJ", "d": "Private room with level of care - September 1-3, 2022", "ct": "room_and_board", "q": 1, "u": 500, "a": 500, "ps": "2022-09-01", "pe": "2022-09-03"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1219", "num": "414001-SJ", "a": 2667, "d": "2022-12-31", "m": "check", "ref": "1193", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='su.|jb.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('e9a9b122697f55e06b39013fd99a557e','a6ad280ca609d37fc8aebf34d5c69157')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Su.', 'Jb.', '1901-01-01', 'su.|jb.|1901-01-01', 'discharged', v_llc, '2022-07-18', '2022-09-03',
          'Former resident, created from the QuickBooks legacy import. Stayed 2022-07-18 to 2022-09-03 (QuickBooks customer notes).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2022-07-18', '2022-09-03', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #22 (2710 Eastern Avenue)). Stayed 2022-07-18 to 2022-09-03 (QuickBooks customer notes).');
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

Private pay, private room, $5,000 a month, home #22. QuickBooks notes: 07/18/22 - 09/03/22. QuickBooks books start in August 2022, so July 2022 is not in QuickBooks. August was paid 2,667.00 by check (12/31/2022); the rest (2,333.00 of August and the 500.00 September charge) was cleared to "Allowance for Bad Debts" on 11/24/2023 and is imported as written off.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 5500.0 or (v_out->>'pay_total')::numeric <> 2667.0
     or (v_out->>'inv_wo')::numeric <> 2833.0 or (v_out->>'inv_wo_count')::int <> 1 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 5500.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Su.Jb. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Su.Jb. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'e0c26237-b796-4fd8-8a3f-782647bca9ed';
  v_res uuid := 'b7643d9b-9567-5237-a859-bdc29999d2a1';
  v_stay uuid := '2170dbc9-f345-58f3-8d6e-403e597cdcf8';
  v_note uuid := 'bc70099c-2b1c-5610-9d6a-bb2dd2097d21';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 80';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3000, "s": "2022-11-01", "e": "2022-12-03", "rt": "monthly", "id": "1d2adb43-97d3-59a1-8359-7cd1db266f0a", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 80). Private Pay (Full); monthly rate 3,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "460001", "num": "460001-PGA", "dt": "2022-11-30", "due": "2022-12-30", "ps": "2022-11-01", "pe": "2022-11-30", "tot": 3000.0, "paid": 0.0, "wo": 3000.0, "st": "write_off", "qid": "1221", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460001 (id 1221), billed to Private Pay (Full). Written off: QuickBooks applied a payment from \"Allowance for Bad Debts\" (QB payment 1238, 2023-11-24), which is a write-off, not cash. Fully written off."}, {"lf": false, "leg": "460002", "num": "460002-PGA", "dt": "2022-12-31", "due": "2023-01-30", "ps": "2022-12-01", "pe": "2022-12-03", "tot": 400.0, "paid": 0.0, "wo": 400.0, "st": "write_off", "qid": "1222", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460002 (id 1222), billed to Private Pay (Full). Written off: QuickBooks applied a payment from \"Allowance for Bad Debts\" (QB payment 1238, 2023-11-24), which is a write-off, not cash. Fully written off."}]'::jsonb;
  j_line jsonb := '[{"num": "460001-PGA", "d": "Shared room with level of care - November 2022", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2022-11-01", "pe": "2022-11-30"}, {"num": "460002-PGA", "d": "Shared room with level of care - December 1-3, 2022", "ct": "room_and_board", "q": 1, "u": 400, "a": 400, "ps": "2022-12-01", "pe": "2022-12-03"}]'::jsonb;
  j_pay jsonb := '[]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='pt.|gc.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('23099a0451d812057a77c6f0d7bfb875')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Pt.', 'Gc.', '1901-01-01', 'pt.|gc.|1901-01-01', 'discharged', v_llc, '2022-10-08', '2022-12-03',
          'Former resident, created from the QuickBooks legacy import. Stayed 2022-10-08 to 2022-12-03, moved to a skilled nursing facility (QuickBooks customer notes).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2022-10-08', '2022-12-03', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #22 (2710 Eastern Avenue)). Stayed 2022-10-08 to 2022-12-03, moved to a skilled nursing facility (QuickBooks customer notes).');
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

Private pay, shared room, $3,000 a month, home #22. QuickBooks notes: 10/08/22 - 12/03/22, moved to a skilled nursing facility; the family would only pay $2,400. QuickBooks has no October 2022 invoice. Both invoices (November 3,000.00, December 1-3 400.00) were cleared to "Allowance for Bad Debts" on 11/24/2023 and are imported as written off; no money was received.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 3400.0 or (v_out->>'pay_total')::numeric <> 0.0
     or (v_out->>'inv_wo')::numeric <> 3400.0 or (v_out->>'inv_wo_count')::int <> 2 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3400.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 0
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Pt.Gc. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Pt.Gc. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := '8469bcf2-7054-5e12-980d-4409c0e204ad';
  v_stay uuid := 'b7436bda-379a-55a2-a9d6-e13cb925c53d';
  v_note uuid := '1fe8c380-8fb0-5831-91e7-2e1e0f40fec7';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 81';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 2275, "s": "2022-06-01", "e": "2022-09-30", "rt": "monthly", "id": "75de079e-b3a1-504c-958e-40e19b8c323e", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 81). Private Pay (Full); monthly rate 2,275.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "460,003", "num": "460003-VEH", "dt": "2022-12-01", "due": "2022-12-31", "ps": "2022-06-01", "pe": "2022-09-30", "tot": 2441.0, "paid": 0.0, "wo": 2441.0, "st": "write_off", "qid": "1223", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460,003 (id 1223), billed to Private Pay (Full). Written off: QuickBooks applied a payment from \"Allowance for Bad Debts\" (QB payment 1240, 2023-11-24), which is a write-off, not cash. Fully written off. QB memo \"Debts for 2022\"; the period covers June to September 2022. QuickBooks shows the number as 460,003."}]'::jsonb;
  j_line jsonb := '[{"num": "460003-VEH", "d": "Private room with level of care - June 2022 missing payment", "ct": "room_and_board", "q": 1, "u": 2275, "a": 2275, "ps": "2022-06-01", "pe": "2022-09-30"}, {"num": "460003-VEH", "d": "Private room with level of care - September 2022 underpayment", "ct": "room_and_board", "q": 1, "u": 166, "a": 166, "ps": "2022-06-01", "pe": "2022-09-30"}]'::jsonb;
  j_pay jsonb := '[]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident (another company): fixed id AND placeholder-name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('fb47b1bd89c8051cb8a53c2e76428501')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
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
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));


  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2021-07-05', '2022-10-10', 'other', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Billing-only stay on a resident who is already in the CRM under another company. At home #4 from 2021-07-05 until his move to home #24 (another company) on 2022-10-11 (QuickBooks customer notes). No assignment, bed or occupancy.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) (imported 12/22/2026)

Golden Legacy (LLC-0004) part of his history: QuickBooks notes say home #4 from 07/05/21, then home #24 (Sacramento Senior Living, already in the CRM) from 10/11/22. Golden Legacy QuickBooks books start in August 2022, so only one 2022 debt invoice exists here: "Debts for 2022" (June missing payment 2,275.00 and September underpayment 166.00). It was cleared to "Allowance for Bad Debts" on 11/24/2023 and is imported as fully written off; no money was received.',v_llc,false,'app_manager');
  end if;

  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));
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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 2441.0 or (v_out->>'pay_total')::numeric <> 0.0
     or (v_out->>'inv_wo')::numeric <> 2441.0 or (v_out->>'inv_wo_count')::int <> 1 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 2441.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 0
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Vn.Hr. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Vn.Hr. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := 'f3dc7c9d-7368-560e-baa0-db26336e7236';
  v_stay uuid := '800951c4-388a-561f-92cc-01cb2ec531bb';
  v_note uuid := '6a895bf4-13bc-5a48-bc0a-9330c05338a8';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 18';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3000, "s": "2023-01-01", "e": "2023-05-31", "rt": "monthly", "id": "8bf2ec13-0665-5380-bc8c-2d3968f41da0", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 18). Private Pay (Full); monthly rate 3,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "212012", "num": "212012-BY", "dt": "2022-12-21", "due": "2023-01-01", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "275", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 212012 (id 275), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "212013", "num": "212013-BY", "dt": "2023-01-21", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "277", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 212013 (id 277), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "212014", "num": "212014-BY", "dt": "2023-02-21", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "279", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 212014 (id 279), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "212015", "num": "212015-BY", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "281", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 212015 (id 281), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "212016", "num": "212016-BY", "dt": "2023-04-24", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "6", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 212016 (id 6), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "212012-BY", "d": "Shared room with level of care - January 2023", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "212013-BY", "d": "Shared room with level of care - February 2023", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "212014-BY", "d": "Shared room with level of care - March 2023", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "212015-BY", "d": "Shared room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "212016-BY", "d": "Shared room with level of care - May 2023", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2023-05-01", "pe": "2023-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "276", "num": "212012-BY", "a": 3000, "d": "2022-12-21", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "278", "num": "212013-BY", "a": 3000, "d": "2023-01-23", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "280", "num": "212014-BY", "a": 3000, "d": "2023-02-21", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "282", "num": "212015-BY", "a": 3000, "d": "2023-03-27", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "283", "num": "212016-BY", "a": 3000, "d": "2023-03-24", "m": "other", "ref": "", "n": "QuickBooks names no payment method. Paid ahead: QuickBooks applied this 3/24/2023 payment to the May invoice."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='bt.|yz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('b0aae5a28f908ec1ef75005c8831d1aa','85efbbeefd540fb1b3e02d5b8a623cef','b0aae5a28f908ec1ef75005c8831d1aa')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Bt.', 'Yz.', '1901-01-01', 'bt.|yz.|1901-01-01', 'discharged', v_llc, '2017-01-27', '2023-06-30',
          'Former resident, created from the QuickBooks legacy import. Admitted 2017-01-27 (QuickBooks customer notes); move-out not recorded, last billed month June 2023.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2017-01-27', '2023-06-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Admitted 2017-01-27 (QuickBooks customer notes); move-out not recorded, last billed month June 2023.');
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

Private pay, shared room, $3,000 a month, home #4. QuickBooks notes: date of admission 01/27/17. The QuickBooks customer is named for the family member who paid. January to May 2023 imported (all paid; QuickBooks names no payment method). June 2023 was billed on a QuickBooks invoice that nets to $0.00 (3,000 charge minus a 3,000 "Paid" line), so it is not imported (question for Nina). Move-out date not in QuickBooks.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 15000.0 or (v_out->>'pay_total')::numeric <> 15000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 15000.0 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 5}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Bt.Yz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Bt.Yz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c';
  v_res uuid := '00e68a54-c625-5542-b66e-d116ffba0154';
  v_stay uuid := 'c9a65a42-5b28-5c92-a8df-cb15618cdff3';
  v_note uuid := '8c36dd19-d298-5f11-bc3b-0ad5a7274899';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 24';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4000, "s": "2023-01-01", "e": "2023-08-31", "rt": "monthly", "id": "004426b5-984b-52fc-9495-69b6c3c1ab68", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 24). Private Pay (Full); monthly rate 4,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "274012", "num": "274012-RPD", "dt": "2022-12-21", "due": "2023-01-01", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "322", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 274012 (id 322), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "274013", "num": "274013-RPD", "dt": "2023-01-21", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "324", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 274013 (id 324), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "274014", "num": "274014-RPD", "dt": "2023-02-21", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "326", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 274014 (id 326), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "274015", "num": "274015-RPD", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "328", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 274015 (id 328), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "274,016", "num": "274016-RPD", "dt": "2023-04-25", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "11", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 274,016 (id 11), billed to Private Pay (Full). QB line \"Medication Co-Pay - Multi-vitamins\" 20.00 moved to PNI. Paid in full in QuickBooks. QuickBooks shows the number as 274,016."}, {"lf": false, "leg": "274017", "num": "274017-RPD", "dt": "2023-05-20", "due": "2023-06-10", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "441", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 274017 (id 441), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "1,124,021", "num": "1124021-RPD", "dt": "2023-06-20", "due": "2023-07-10", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "564", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,021 (id 564), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,021."}, {"lf": false, "leg": "1,124,043", "num": "1124043-RPD", "dt": "2023-07-20", "due": "2023-08-10", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "699", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,043 (id 699), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,043."}]'::jsonb;
  j_line jsonb := '[{"num": "274012-RPD", "d": "Private room with level of care - January 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "274013-RPD", "d": "Private room with level of care - February 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "274014-RPD", "d": "Private room with level of care - March 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "274015-RPD", "d": "Private room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "274016-RPD", "d": "Private room with level of care - May 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "274017-RPD", "d": "Private room with level of care - June 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "1124021-RPD", "d": "Private room with level of care - July 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "1124043-RPD", "d": "Private room with level of care - August 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-08-01", "pe": "2023-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "323", "num": "274012-RPD", "a": 4000, "d": "2023-01-09", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "325", "num": "274013-RPD", "a": 4000, "d": "2023-02-08", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "327", "num": "274014-RPD", "a": 4000, "d": "2023-03-06", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "329", "num": "274015-RPD", "a": 4000, "d": "2023-04-07", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "431", "num": "274016-RPD", "a": 4000, "d": "2023-05-08", "m": "other", "ref": "", "n": "QuickBooks names no payment method. 4,000.00 of a 4,020.00 payment; 20.00 is a PNI deposit."}, {"qb": "560", "num": "274017-RPD", "a": 4000, "d": "2023-06-07", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "661", "num": "1124021-RPD", "a": 4000, "d": "2023-07-07", "m": "check", "ref": "2796", "n": ""}, {"qb": "786", "num": "1124043-RPD", "a": 4000, "d": "2023-08-07", "m": "check", "ref": "2797", "n": ""}]'::jsonb;
  j_pni jsonb := '[{"k": "QB invoice 274016 line \"Multi-vitamins\"", "t": "purchase", "a": 20.0, "d": "2023-04-25", "ds": "Medication co-pay (multi-vitamins)", "src": "QuickBooks legacy", "ref": "274016", "m": "other", "n": "Was a 20.00 line on QB invoice 274,016 (id 11); moved to PNI as a purchase.", "wd": null, "wr": null}, {"k": "QB pmt 431 PNI", "t": "deposit", "a": 20.0, "d": "2023-05-08", "ds": "Medication co-pay (multi-vitamins)", "src": "Payee", "ref": null, "m": "other", "n": "20.00 of QB payment 431 (4,020.00) that QB applied to invoice 274,016.", "wd": null, "wr": null}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='rt.|pd.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('37ed23a11deb4eed76abac219ba17aaa')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Rt.', 'Pd.', '1901-01-01', 'rt.|pd.|1901-01-01', 'deceased', v_llc, '2021-09-30', '2023-08-17',
          'Former resident, created from the QuickBooks legacy import. Admitted 2021-09-30 and passed away 2023-08-17 (QuickBooks customer notes).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2021-09-30', '2023-08-17', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #21 (1986 Leford Way)). Admitted 2021-09-30 and passed away 2023-08-17 (QuickBooks customer notes).');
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

Private pay, private room, $4,000 a month, home #21. QuickBooks notes: date of admission 09/30/21, passed 08/17/23. January to August 2023 imported, all paid (August billed in full; private pay is not prorated). The May invoice carried a 20.00 medication co-pay ("Multi-vitamins"), moved to PNI.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 8 or (v_out->>'inv_total')::numeric <> 32000.0 or (v_out->>'pay_total')::numeric <> 32000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 32000.0 or (v_out->>'line_count')::int <> 8 or (v_out->>'pay_count')::int <> 8
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 2 or (v_out->>'pni_deposits')::numeric <> 20.0 or (v_out->>'pni_purchases')::numeric <> 20.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 8}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Rt.Pd. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Rt.Pd. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c';
  v_res uuid := 'd056f190-50c4-59f2-9a6c-bd7cbb30dfcc';
  v_stay uuid := '45bd03ce-2523-5463-950a-d77fadc17678';
  v_note uuid := 'fdf1a05f-5de9-5c1a-9b05-83fc096de402';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 25';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2023-01-01", "e": "2023-04-30", "rt": "monthly", "id": "90e9fb4c-732f-578d-af28-4a588fb86a9b", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 25). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "305009", "num": "305009-EO", "dt": "2022-12-21", "due": "2023-01-01", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "330", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 305009 (id 330), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "305010", "num": "305010-EO", "dt": "2023-01-21", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "332", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 305010 (id 332), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "305011", "num": "305011-EO", "dt": "2023-02-21", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "334", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 305011 (id 334), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "305012", "num": "305012-EO", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "336", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 305012 (id 336), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "305009-EO", "d": "Private room with level of care - January 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "305010-EO", "d": "Private room with level of care - February 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "305011-EO", "d": "Private room with level of care - March 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "305012-EO", "d": "Private room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-04-01", "pe": "2023-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "331", "num": "305009-EO", "a": 3500, "d": "2023-01-02", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "333", "num": "305010-EO", "a": 3500, "d": "2023-02-01", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "335", "num": "305011-EO", "a": 3500, "d": "2023-03-02", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "337", "num": "305012-EO", "a": 3500, "d": "2023-03-31", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='el.|on.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('176636c84d9f8d73caf67d58bdfbf8df','b102217e123db19a73236ddf7fe6a0ad','b5a24148cfd0c0996b9726a799217230','62fcae10a017bf6e2fa26bf88b4e0373')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'El.', 'On.', '1901-01-01', 'el.|on.|1901-01-01', 'discharged', v_llc, '2022-04-12', '2023-04-30',
          'Former resident, created from the QuickBooks legacy import. Admitted 2022-04-12 (QuickBooks customer notes); move-out not recorded, last full month billed April 2023.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2022-04-12', '2023-04-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #21 (1986 Leford Way)). Admitted 2022-04-12 (QuickBooks customer notes); move-out not recorded, last full month billed April 2023.');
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

Private pay, private room, $3,500 a month, home #21. QuickBooks notes: date of admission 04/12/22. January to April 2023 imported, all paid (QuickBooks names no payment method). A May 2023 invoice of 345.70 nets to $0.00 against a 345.70 check deposit line, so it is not imported (question for Nina). Move-out date not in QuickBooks.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 14000.0 or (v_out->>'pay_total')::numeric <> 14000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 14000.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import El.On. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import El.On. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c';
  v_res uuid := '9de16898-bbab-5b04-ae59-cddbeba5aec7';
  v_stay uuid := '6e539a57-bdfa-5805-bfab-2a9617b65378';
  v_note uuid := '19a7a8cc-543c-5910-9f72-3db417b6e220';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 26';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4000, "s": "2023-01-01", "e": "2023-09-19", "rt": "monthly", "id": "f4cffac5-5bdf-5f76-9aaf-3df0e04aa0b8", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 26). Private Pay (Full); monthly rate 4,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "277012", "num": "277012-GKF", "dt": "2022-12-21", "due": "2023-01-01", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "338", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 277012 (id 338), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "277013", "num": "277013-GKF", "dt": "2023-01-21", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "340", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 277013 (id 340), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "277014", "num": "277014-GKF", "dt": "2023-02-21", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "342", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 277014 (id 342), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "277015", "num": "277015-GKF", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "344", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 277015 (id 344), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "277,016", "num": "277016-GKF", "dt": "2023-04-25", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "13", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 277,016 (id 13), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 277,016."}, {"lf": false, "leg": "277017", "num": "277017-GKF", "dt": "2023-05-20", "due": "2023-06-10", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "444", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 277017 (id 444), billed to Private Pay (Full). QuickBooks shows it paid on the invoice itself: a \"Deposit\" line of -4,000.00 to Undeposited Funds, payment method Check, check no. 0000005078 (no separate QuickBooks payment). Paid in full in QuickBooks."}, {"lf": false, "leg": "1,124,024", "num": "1124024-GKF", "dt": "2023-06-20", "due": "2023-07-10", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "567", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,024 (id 567), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,024."}, {"lf": false, "leg": "1,124,045", "num": "1124045-GKF", "dt": "2023-07-20", "due": "2023-08-10", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "701", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,045 (id 701), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,045."}, {"lf": false, "leg": "1,124,064", "num": "1124064-GKF", "dt": "2023-08-20", "due": "2023-09-10", "ps": "2023-09-01", "pe": "2023-09-19", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "806", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,064 (id 806), billed to Private Pay (Full). Period recorded as September 1-19 because the other company bills her from 9/20/2023. Paid in full in QuickBooks. QuickBooks shows the number as 1,124,064."}]'::jsonb;
  j_line jsonb := '[{"num": "277012-GKF", "d": "Private room with level of care - January 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "277013-GKF", "d": "Private room with level of care - February 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "277014-GKF", "d": "Private room with level of care - March 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "277015-GKF", "d": "Private room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "277016-GKF", "d": "Private room with level of care - May 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "277017-GKF", "d": "Private room with level of care - June 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "1124024-GKF", "d": "Private room with level of care - July 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "1124045-GKF", "d": "Private room with level of care - August 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1124064-GKF", "d": "Private room with level of care - September 2023 (QB billed the full month; she moved 9/20/2023)", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-09-01", "pe": "2023-09-19"}]'::jsonb;
  j_pay jsonb := '[{"qb": "339", "num": "277012-GKF", "a": 4000, "d": "2023-01-02", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "341", "num": "277013-GKF", "a": 4000, "d": "2023-02-02", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "343", "num": "277014-GKF", "a": 4000, "d": "2023-03-03", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "345", "num": "277015-GKF", "a": 4000, "d": "2023-04-03", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "432", "num": "277016-GKF", "a": 4000, "d": "2023-05-03", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "inv444", "num": "277017-GKF", "a": 4000, "d": "2023-05-20", "m": "check", "ref": "0000005078", "n": "Paid on the invoice itself in QuickBooks (deposit line to Undeposited Funds); QuickBooks has no separate payment, so the payment id is inv444 (QB invoice id 444) and the date is the invoice date."}, {"qb": "630", "num": "1124024-GKF", "a": 4000, "d": "2023-07-03", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "763", "num": "1124045-GKF", "a": 4000, "d": "2023-08-01", "m": "check", "ref": "", "n": "4,000.00 of an 8,000.00 check; the other 4,000.00 paid invoice 1,124,057, which is held for review."}, {"qb": "864", "num": "1124064-GKF", "a": 4000, "d": "2023-09-01", "m": "check", "ref": "88265649", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident (another company): fixed id AND placeholder-name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('841b934243effcc9f0a065b50d6ea490')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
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
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));


  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2021-10-19', '2023-09-19', 'other', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #21 (1986 Leford Way)). Billing-only stay on a resident who is already in the CRM under another company. At home #21 from 2021-10-19 (QuickBooks customer notes) until her move to Villa Natomas (another company, already in the CRM) on 2023-09-20. No assignment, bed or occupancy.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) (imported 12/22/2026)

Golden Legacy (LLC-0004) part of her history: private pay, private room, $4,000 a month, home #21, date of admission 10/19/21 (QuickBooks notes). She moved on 9/20/2023 to the other company already in the CRM. January to September 2023 imported, all paid. September 2023 was billed in full here (4,000.00) and is recorded as September 1-19 because the other company bills from 9/20 (question for Nina). June 2023 (QB invoice 277,017) was paid on the invoice itself by check 0000005078 (a 4,000.00 deposit line to Undeposited Funds) and is imported with that check as its payment. A second August invoice (1,124,057, 4,000.00, paid with August by one 8,000.00 check) is HELD for review: QuickBooks does not say which month it covers.',v_llc,false,'app_manager');
  end if;

  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));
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
  if (v_out->>'inv_count')::int <> 9 or (v_out->>'inv_total')::numeric <> 36000.0 or (v_out->>'pay_total')::numeric <> 36000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 36000.0 or (v_out->>'line_count')::int <> 9 or (v_out->>'pay_count')::int <> 9
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 9}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Gk.Kf. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Gk.Kf. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c';
  v_res uuid := 'b1a2a6e7-160b-5abd-b56f-a97263bfaef6';
  v_stay uuid := 'd252d125-5657-5640-8e44-b4d4a30d66d0';
  v_note uuid := '2683e3cb-d841-5c83-ae97-302c2f3151fe';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 27';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4000, "s": "2023-01-01", "e": "2024-01-31", "rt": "monthly", "id": "5ec8c6c3-8c28-533d-8166-22c4803db61c", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 27). Private Pay (Full); monthly rate 4,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "307007", "num": "307007-MN", "dt": "2022-12-21", "due": "2023-01-01", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "346", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 307007 (id 346), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "307008", "num": "307008-MN", "dt": "2023-01-21", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "348", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 307008 (id 348), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "307009", "num": "307009-MN", "dt": "2023-02-21", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "350", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 307009 (id 350), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "307010", "num": "307010-MN", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "352", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 307010 (id 352), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "307,011", "num": "307011-MN", "dt": "2023-04-25", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "14", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 307,011 (id 14), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 307,011."}, {"lf": false, "leg": "307,012", "num": "307012-MN", "dt": "2023-05-20", "due": "2023-06-10", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "438", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 307,012 (id 438), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 307,012."}, {"lf": false, "leg": "1,124,034", "num": "1124034-MN", "dt": "2023-06-20", "due": "2023-07-10", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "577", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,034 (id 577), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,034."}, {"lf": false, "leg": "1,124,041", "num": "1124041-MN", "dt": "2023-07-20", "due": "2023-08-10", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "697", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,041 (id 697), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,041."}, {"lf": false, "leg": "1,124,060", "num": "1124060-MN", "dt": "2023-08-20", "due": "2023-09-10", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "802", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,060 (id 802), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,060."}, {"lf": false, "leg": "1,124,0023", "num": "11240023-MN", "dt": "2023-09-20", "due": "2023-10-10", "ps": "2023-10-01", "pe": "2023-10-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "900", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,0023 (id 900), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,0023."}, {"lf": false, "leg": "1,124,0046", "num": "11240046-MN", "dt": "2023-10-20", "due": "2023-11-10", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "994", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,0046 (id 994), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,0046."}, {"lf": false, "leg": "1,124,0070", "num": "11240070-MN", "dt": "2023-11-27", "due": "2023-12-12", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1113", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,0070 (id 1113), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,0070."}, {"lf": false, "leg": "460,005", "num": "460005-MN", "dt": "2023-12-20", "due": "2024-01-10", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1271", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 460,005 (id 1271), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 460,005."}]'::jsonb;
  j_line jsonb := '[{"num": "307007-MN", "d": "Private room with level of care - January 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "307008-MN", "d": "Private room with level of care - February 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "307009-MN", "d": "Private room with level of care - March 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "307010-MN", "d": "Private room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "307011-MN", "d": "Private room with level of care - May 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "307012-MN", "d": "Private room with level of care - June 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "1124034-MN", "d": "Private room with level of care - July 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "1124041-MN", "d": "Private room with level of care - August 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1124060-MN", "d": "Private room with level of care - September 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-09-01", "pe": "2023-09-30"}, {"num": "11240023-MN", "d": "Private room with level of care - October 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-10-01", "pe": "2023-10-31"}, {"num": "11240046-MN", "d": "Private room with level of care - November 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "11240070-MN", "d": "Private room with level of care - December 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "460005-MN", "d": "Private room with level of care - January 2024", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2024-01-01", "pe": "2024-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "347", "num": "307007-MN", "a": 4000, "d": "2022-12-30", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "349", "num": "307008-MN", "a": 4000, "d": "2023-01-30", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "351", "num": "307009-MN", "a": 4000, "d": "2023-03-06", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "353", "num": "307010-MN", "a": 4000, "d": "2023-03-30", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "434", "num": "307011-MN", "a": 4000, "d": "2023-05-02", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "662", "num": "307012-MN", "a": 4000, "d": "2023-07-08", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method). 4,000.00 of an 8,000.00 payment over two invoices."}, {"qb": "662", "num": "1124034-MN", "a": 4000, "d": "2023-07-08", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method). 4,000.00 of an 8,000.00 payment over two invoices."}, {"qb": "764", "num": "1124041-MN", "a": 4000, "d": "2023-08-01", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "863", "num": "1124060-MN", "a": 4000, "d": "2023-09-01", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method). QB memo \"3500+500\"."}, {"qb": "1032", "num": "11240023-MN", "a": 4000, "d": "2023-10-04", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "1243", "num": "11240046-MN", "a": 3500, "d": "2023-10-30", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account."}, {"qb": "1244", "num": "11240046-MN", "a": 500, "d": "2023-11-01", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account."}, {"qb": "1245", "num": "11240070-MN", "a": 3500, "d": "2023-11-30", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account."}, {"qb": "1246", "num": "11240070-MN", "a": 500, "d": "2023-12-08", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account."}, {"qb": "1424", "num": "460005-MN", "a": 3500, "d": "2024-01-02", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account."}, {"qb": "1461", "num": "460005-MN", "a": 500, "d": "2024-01-10", "m": "other", "ref": "", "n": "QuickBooks names no payment method; deposited to the Wells Fargo checking account."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='mq.|nb.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('8ea20bec8993ae1a5757510cdecc0b11')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Mq.', 'Nb.', '1901-01-01', 'mq.|nb.|1901-01-01', 'deceased', v_llc, '2022-05-20', '2024-01-14',
          'Former resident, created from the QuickBooks legacy import. Admitted 2022-05-20 and passed away 2024-01-14 on hospice (QuickBooks customer notes).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2022-05-20', '2024-01-14', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #21 (1986 Leford Way)). Admitted 2022-05-20 and passed away 2024-01-14 on hospice (QuickBooks customer notes).');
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

Private pay, private room, $4,000 a month, home #21. QuickBooks notes: date of admission 05/20/22, passed away 1/14/2024 (hospice). January 2023 to January 2024 imported, all paid (January 2024 billed in full). Most payments were Zelle; from October 2023 each month was paid in two parts (3,500.00 + 500.00) deposited to the Wells Fargo checking account.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 13 or (v_out->>'inv_total')::numeric <> 52000.0 or (v_out->>'pay_total')::numeric <> 52000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 52000.0 or (v_out->>'line_count')::int <> 13 or (v_out->>'pay_count')::int <> 16
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 13}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Mq.Nb. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Mq.Nb. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := 'b26a7260-d841-5d12-a3ad-9c2099a12cf1';
  v_stay uuid := 'cb7e2f30-b9ea-5a42-99f0-a1b6f224eb1d';
  v_note uuid := 'eb1a5dac-2290-5237-92a5-5549c169c085';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 19';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2023-01-02", "e": "2023-04-30", "rt": "monthly", "id": "9547d02a-2c2c-51a8-9756-a002f18a2ba4", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 19). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "506000", "num": "506000-AB", "dt": "2023-01-02", "due": "2023-01-02", "ps": "2023-01-02", "pe": "2023-01-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "284", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 506000 (id 284), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "506001", "num": "506001-AB", "dt": "2023-01-21", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "286", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 506001 (id 286), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "506002", "num": "506002-AB", "dt": "2023-02-21", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "288", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 506002 (id 288), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "506003", "num": "506003-AB", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 3501.0, "paid": 3501.0, "wo": 0.0, "st": "paid", "qid": "290", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 506003 (id 290), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "506000-AB", "d": "Shared room with level of care - January 2-31, 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-01-02", "pe": "2023-01-31"}, {"num": "506001-AB", "d": "Shared room with level of care - February 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "506002-AB", "d": "Shared room with level of care - March 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "506003-AB", "d": "Shared room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 3501, "a": 3501, "ps": "2023-04-01", "pe": "2023-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "285", "num": "506000-AB", "a": 3500, "d": "2023-01-02", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "287", "num": "506001-AB", "a": 3500, "d": "2023-01-30", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "289", "num": "506002-AB", "a": 3499, "d": "2023-02-21", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "664", "num": "506002-AB", "a": 1, "d": "2023-07-08", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "291", "num": "506003-AB", "a": 3501, "d": "2023-03-30", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='ax.|bn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('b9a808fe3c64ac76f1e772a0f32f6956','29145009a5da8ce6a691867ebfc2038d')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Ax.', 'Bn.', '1901-01-01', 'ax.|bn.|1901-01-01', 'discharged', v_llc, '2023-01-02', '2023-04-30',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-01-02 (QuickBooks customer notes); move-out not recorded, last billed month April 2023.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-01-02', '2023-04-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Admitted 2023-01-02 (QuickBooks customer notes); move-out not recorded, last billed month April 2023.');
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

Private pay, shared room, $3,500 a month, home #4. QuickBooks notes: date of admission 01/02/23. January to April 2023 imported, all paid (Zelle). March was paid 3,499.00 plus a 1.00 payment on 7/8/2023; the April invoice is 3,501.00. Move-out date not in QuickBooks; two later invoices are voided ($0.00).',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 14001.0 or (v_out->>'pay_total')::numeric <> 14001.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 14001.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ax.Bn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ax.Bn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := '35bff884-5d9f-587a-8612-17f78defe7fc';
  v_stay uuid := 'd03cf028-8aa8-5128-8599-add646ed177f';
  v_note uuid := '5ba6f0a4-1c2a-569a-9e38-4f05e7f15e32';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 21';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3200, "s": "2023-02-27", "e": "2023-09-30", "rt": "monthly", "id": "811d7d3a-1c01-5778-909f-e9485ba75a2e", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 21). Private Pay (Full); monthly rate 3,200.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "522001", "num": "522001-TD", "dt": "2023-02-27", "due": "2023-03-01", "ps": "2023-02-27", "pe": "2023-02-28", "tot": 533.0, "paid": 533.0, "wo": 0.0, "st": "paid", "qid": "309", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 522001 (id 309), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "522000", "num": "522000-TD", "dt": "2023-02-27", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 3200.0, "paid": 3200.0, "wo": 0.0, "st": "paid", "qid": "307", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 522000 (id 307), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "522002", "num": "522002-TD", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 3200.0, "paid": 3200.0, "wo": 0.0, "st": "paid", "qid": "311", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 522002 (id 311), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "522,003", "num": "522003-TD", "dt": "2023-04-24", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 3200.0, "paid": 3200.0, "wo": 0.0, "st": "paid", "qid": "8", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 522,003 (id 8), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 522,003."}, {"lf": false, "leg": "1,124,027", "num": "1124027-TD", "dt": "2023-06-20", "due": "2023-07-10", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 3200.0, "paid": 3200.0, "wo": 0.0, "st": "paid", "qid": "570", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,027 (id 570), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,027."}, {"lf": false, "leg": "1,124,048", "num": "1124048-TD", "dt": "2023-07-20", "due": "2023-08-10", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 3200.0, "paid": 3200.0, "wo": 0.0, "st": "paid", "qid": "704", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,048 (id 704), billed to Private Pay (Full). QB line \"Medication\" 19.51 moved to PNI. Paid in full in QuickBooks. QuickBooks shows the number as 1,124,048."}, {"lf": true, "leg": "1,124,067", "num": "1124067-TD", "dt": "2023-08-20", "due": "2023-09-10", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 3300.0, "paid": 3300.0, "wo": 0.0, "st": "paid", "qid": "809", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,067 (id 809), billed to Private Pay (Full). Carries a 100.00 late fee. Paid in full in QuickBooks. QuickBooks shows the number as 1,124,067."}]'::jsonb;
  j_line jsonb := '[{"num": "522001-TD", "d": "Shared room with level of care - February 27-28, 2023 prorated", "ct": "room_and_board", "q": 1, "u": 533, "a": 533, "ps": "2023-02-27", "pe": "2023-02-28"}, {"num": "522000-TD", "d": "Shared room with level of care - March 2023", "ct": "room_and_board", "q": 1, "u": 3200, "a": 3200, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "522002-TD", "d": "Shared room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 3200, "a": 3200, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "522003-TD", "d": "Shared room with level of care - May 2023", "ct": "room_and_board", "q": 1, "u": 3200, "a": 3200, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "1124027-TD", "d": "Shared room with level of care - July 2023", "ct": "room_and_board", "q": 1, "u": 3200, "a": 3200, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "1124048-TD", "d": "Shared room with level of care - August 2023", "ct": "room_and_board", "q": 1, "u": 3200, "a": 3200, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1124067-TD", "d": "Shared room with level of care - September 2023", "ct": "room_and_board", "q": 1, "u": 3200, "a": 3200, "ps": "2023-09-01", "pe": "2023-09-30"}, {"num": "1124067-TD", "d": "Late fee (QB line \"Flat fee - Applied on Sep 11, 2023\")", "ct": "other", "q": 1, "u": 100, "a": 100, "ps": "2023-09-01", "pe": "2023-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "310", "num": "522001-TD", "a": 533, "d": "2023-03-02", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "308", "num": "522000-TD", "a": 3200, "d": "2023-02-27", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "312", "num": "522002-TD", "a": 3200, "d": "2023-03-29", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "422", "num": "522003-TD", "a": 3200, "d": "2023-05-01", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method)."}, {"qb": "657", "num": "1124027-TD", "a": 3200, "d": "2023-07-05", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "796", "num": "1124048-TD", "a": 3200, "d": "2023-08-01", "m": "other", "ref": "", "n": "QuickBooks payment method Zelle (the CRM has no Zelle method). 3,200.00 of a 3,219.51 payment; 19.51 is a PNI deposit."}, {"qb": "1030", "num": "1124067-TD", "a": 3300, "d": "2023-10-19", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}]'::jsonb;
  j_pni jsonb := '[{"k": "QB invoice 1124048 line \"Medication\"", "t": "purchase", "a": 19.51, "d": "2023-07-20", "ds": "Medication", "src": "QuickBooks legacy", "ref": "1124048", "m": "other", "n": "Was a 19.51 line on QB invoice 1,124,048 (id 704); moved to PNI as a purchase.", "wd": null, "wr": null}, {"k": "QB pmt 796 PNI", "t": "deposit", "a": 19.51, "d": "2023-08-01", "ds": "Medication", "src": "Payee", "ref": null, "m": "other", "n": "19.51 of QB payment 796 (3,219.51, Zelle) that QB applied to invoice 1,124,048.", "wd": null, "wr": null}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='th.|dn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('2e005f6e0c13105c6b4ae32eb09cd2cc','4414d92762624e2e001e53dd5a4179ba')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Th.', 'Dn.', '1901-01-01', 'th.|dn.|1901-01-01', 'discharged', v_llc, '2023-02-27', '2023-09-30',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-02-27 (QuickBooks customer notes); move-out not recorded, last billed month September 2023.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-02-27', '2023-09-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Admitted 2023-02-27 (QuickBooks customer notes); move-out not recorded, last billed month September 2023.');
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

Private pay, shared room, $3,200 a month, home #4. QuickBooks notes: date of admission 02/27/23. February (prorated 533.00) to September 2023 imported, all paid. June 2023 nets to $0.00 in QuickBooks (3,200 + 29.17 co-pay minus a 3,229.17 "Payment" line), so it is not imported (question for Nina). The August invoice carried a 19.51 medication charge (moved to PNI); the September invoice carries a 100.00 late fee. Move-out date not in QuickBooks.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 19833.0 or (v_out->>'pay_total')::numeric <> 19833.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 19833.0 or (v_out->>'line_count')::int <> 8 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 2 or (v_out->>'pni_deposits')::numeric <> 19.51 or (v_out->>'pni_purchases')::numeric <> 19.51 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Th.Dn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Th.Dn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := '01a52a55-e924-531b-b7c9-d70387f682d5';
  v_stay uuid := '5c7db2ad-3386-53c8-9a03-3236edf16926';
  v_note uuid := '6b081234-4809-5d70-8a51-be489e4bc70f';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 22';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3800, "s": "2023-03-24", "e": "2023-07-15", "rt": "monthly", "id": "d0168001-23c1-5c37-96ae-d7342f7a020b", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 22). Private Pay (Full); monthly rate 3,800.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "530001", "num": "530001-DMG", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-03-24", "pe": "2023-03-31", "tot": 1013.0, "paid": 1013.0, "wo": 0.0, "st": "paid", "qid": "315", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 530001 (id 315), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "530000", "num": "530000-DMG", "dt": "2023-03-24", "due": "2023-03-24", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "313", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 530000 (id 313), billed to Private Pay (Full). QB dates this invoice 3/24/2023 with service date 3/24; the March days are on 530001, so it is read as April. Paid in full in QuickBooks."}, {"lf": false, "leg": "530,002", "num": "530002-DMG", "dt": "2023-04-25", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "9", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 530,002 (id 9), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 530,002."}, {"lf": false, "leg": "1,124,020", "num": "1124020-DMG", "dt": "2023-06-20", "due": "2023-07-10", "ps": "2023-07-01", "pe": "2023-07-15", "tot": 1900.0, "paid": 1900.0, "wo": 0.0, "st": "paid", "qid": "563", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,020 (id 563), billed to Private Pay (Full). QB does not name the period; 1,900.00 is half the monthly rate. Paid in full in QuickBooks. QuickBooks shows the number as 1,124,020."}]'::jsonb;
  j_line jsonb := '[{"num": "530001-DMG", "d": "Shared room with level of care - March 24-31, 2023 prorated", "ct": "room_and_board", "q": 1, "u": 1013, "a": 1013, "ps": "2023-03-24", "pe": "2023-03-31"}, {"num": "530000-DMG", "d": "Shared room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "530002-DMG", "d": "Shared room with level of care - May 2023", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "1124020-DMG", "d": "Shared room with level of care - July 1-15, 2023 (half month)", "ct": "room_and_board", "q": 1, "u": 1900, "a": 1900, "ps": "2023-07-01", "pe": "2023-07-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "314", "num": "530000-DMG", "a": 3800, "d": "2023-03-27", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "316", "num": "530001-DMG", "a": 1013, "d": "2023-04-07", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "317", "num": "530002-DMG", "a": 3800, "d": "2023-05-04", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "665", "num": "1124020-DMG", "a": 1900, "d": "2023-07-10", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='dv.|mg.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('fd75cf8f066da8e2cc0269bcc2a2a778','6ea6c241213051e9ed8579d91f1b1ba5')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Dv.', 'Mg.', '1901-01-01', 'dv.|mg.|1901-01-01', 'discharged', v_llc, '2023-03-24', '2023-07-15',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-03-24 (QuickBooks customer notes); move-out not recorded, last billed July 2023 (1,900.00, read as July 1-15).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-03-24', '2023-07-15', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Admitted 2023-03-24 (QuickBooks customer notes); move-out not recorded, last billed July 2023 (1,900.00, read as July 1-15).');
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

Private pay, shared room, $3,800 a month, home #4. QuickBooks notes: date of admission 03/24/23. March (prorated 1,013.00), April, May and July 2023 imported, all paid (QuickBooks names no payment method). June 2023 nets to $0.00 (3,040 charge minus a "paid" line), not imported. The last invoice (1,900.00, dated 6/20/2023) is half a month and is recorded as July 1-15 (question for Nina). Move-out date not in QuickBooks.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 10513.0 or (v_out->>'pay_total')::numeric <> 10513.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 10513.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Dv.Mg. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Dv.Mg. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'e0c26237-b796-4fd8-8a3f-782647bca9ed';
  v_res uuid := 'ee3ff2dd-050a-5fc8-bcec-6ed79dbd8b0b';
  v_stay uuid := '0f768dd9-3f0a-5f98-a395-c1ed5a94ccf0';
  v_note uuid := '4aec48de-6515-5b67-860a-8b181bdea26f';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 32';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2023-03-29", "e": "2023-06-30", "rt": "monthly", "id": "0533a8fe-80af-5a7a-8284-692377bd9826", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 32). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "535000", "num": "535000-BWI", "dt": "2023-03-29", "due": "2023-03-29", "ps": "2023-03-29", "pe": "2023-03-31", "tot": 333.0, "paid": 333.0, "wo": 0.0, "st": "paid", "qid": "387", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 535000 (id 387), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "535001", "num": "535001-BWI", "dt": "2023-03-29", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "388", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 535001 (id 388), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "235,001", "num": "235001-BWI", "dt": "2023-04-25", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "19", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 235,001 (id 19), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 235,001."}, {"lf": false, "leg": "535012", "num": "535012-BWI", "dt": "2023-05-20", "due": "2023-06-10", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "452", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 535012 (id 452), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "535000-BWI", "d": "Private room with level of care - March 29-31, 2023 prorated", "ct": "room_and_board", "q": 1, "u": 333, "a": 333, "ps": "2023-03-29", "pe": "2023-03-31"}, {"num": "535001-BWI", "d": "Private room with level of care - April 2023", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "235001-BWI", "d": "Private room with level of care - May 2023", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "535012-BWI", "d": "Private room with level of care - June 2023", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-06-01", "pe": "2023-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "389", "num": "535001-BWI", "a": 5000, "d": "2023-03-29", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "449", "num": "235001-BWI", "a": 5000, "d": "2023-05-08", "m": "other", "ref": "", "n": "QuickBooks names no payment method."}, {"qb": "663", "num": "535000-BWI", "a": 333, "d": "2023-07-08", "m": "other", "ref": "", "n": "QuickBooks names no payment method. 333.00 of a 5,333.00 payment over two invoices."}, {"qb": "663", "num": "535012-BWI", "a": 5000, "d": "2023-07-08", "m": "other", "ref": "", "n": "QuickBooks names no payment method. 5,000.00 of a 5,333.00 payment over two invoices."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='bd.|wl.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('d9d5a1160da55bc736b5249fe38cc963','bb3b4f7e397e7ae4fc79631fb3654a2a')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Bd.', 'Wl.', '1901-01-01', 'bd.|wl.|1901-01-01', 'discharged', v_llc, '2023-03-29', '2023-06-30',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-03-29 (QuickBooks customer notes); move-out not recorded, last billed month June 2023.', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-03-29', '2023-06-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #22 (2710 Eastern Avenue)). Admitted 2023-03-29 (QuickBooks customer notes); move-out not recorded, last billed month June 2023.');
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

Private pay, private room, $5,000 a month, home #22. QuickBooks notes: date of admission 03/29/23. March (prorated 333.00) to June 2023 imported, all paid (QuickBooks names no payment method). QuickBooks numbers the May invoice 235,001 (not 535,001). Move-out date not in QuickBooks.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 15333.0 or (v_out->>'pay_total')::numeric <> 15333.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 15333.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Bd.Wl. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Bd.Wl. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B01';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := 'd03a91ee-3979-5a81-8a12-9e6f22293841';
  v_stay uuid := '968d39ce-4489-5192-853e-19519b3f1835';
  v_note uuid := 'b09272d9-045c-5802-a822-6efc7999ab1a';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; s0 int; cs0 int; n0 int; g0 int; v_sn int; v_ck0 text; v_ck1 text;
  v_tag text := 'QB legacy import 2026-12-22 | Golden Legacy QB customer 55';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 6500, "s": "2023-06-20", "e": "2023-07-19", "rt": "monthly", "id": "f0a73df1-e218-5ea8-8adf-ecb8f60701b3", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 55). Private Pay (Full); monthly rate 6,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1,124,039", "num": "1124039-MCO", "dt": "2023-06-20", "due": "2023-07-10", "ps": "2023-06-20", "pe": "2023-07-19", "tot": 6500.0, "paid": 6500.0, "wo": 0.0, "st": "paid", "qid": "658", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1,124,039 (id 658), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number as 1,124,039."}]'::jsonb;
  j_line jsonb := '[{"num": "1124039-MCO", "d": "Private room with level of care - June 20 to July 19, 2023", "ct": "room_and_board", "q": 1, "u": 6500, "a": 6500, "ps": "2023-06-20", "pe": "2023-07-19"}]'::jsonb;
  j_pay jsonb := '[{"qb": "659", "num": "1124039-MCO", "a": 6500, "d": "2023-06-20", "m": "check", "ref": "1877", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where lower(resident_match_key)='ma.|cr.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('5266a4a42b30aaea40b47ee8fa037e95')) then raise exception 'ABORT a resident with this name already exists'; end if;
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
  values (v_res, 'Ma.', 'Cr.', '1901-01-01', 'ma.|cr.|1901-01-01', 'deceased', v_llc, '2023-06-20', '2023-07-04',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-06-20 and passed away 2023-07-04 (QuickBooks customer notes).', 'in_house', null);
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-06-20', '2023-07-04', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, home #4 (7695 River Village Drive)). Admitted 2023-06-20 and passed away 2023-07-04 (QuickBooks customer notes).');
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

Private pay, private room, $6,500 a month, home #4. QuickBooks notes: admitted 06/20 (2023), passed away 7/4/2023. One invoice (6,500.00 from 6/20/2023) paid by check.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 6500.0 or (v_out->>'pay_total')::numeric <> 6500.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 6500.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> s0+1 or (v_out->>'current_stays')::int <> cs0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> g0 or (v_out->>'notes')::int <> n0+1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ma.Cr. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ma.Cr. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
