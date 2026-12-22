-- QuickBooks legacy import, Abounding Peace Elderly Care (CRM LLC-0001). Batch QB-LEGACY-2026-12-LLC0001-P3-B05: FILL-IN.
-- Migration version stamp: placeholder, the committer picks it (later than the live ledger max).
-- People who ALREADY are CRM residents. Only QuickBooks invoices / payments the CRM does not have are added; no existing row is
-- changed or deleted, and no resident, assignment, bed, current stay or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0001), and for each a billing-only, closed LLC-0001 stay (is_current false):
--   person MR: 6 invoices $28,960.00 (6 lines), 6 payment rows $28,960.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person DF: 7 invoices $22,700.00 (7 lines), 7 payment rows $22,700.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JMO: 4 invoices $20,000.00 (4 lines), 5 payment rows $20,000.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JMI: 5 invoices $18,048.64 (5 lines), 5 payment rows $18,048.64, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
-- MR: HELD QB invoices 1116901R (id 381) and 1,169,015 (id 445), both July 2023 $4,960.00, paid by QB payments 586 and 606 (both $4,960.00 dated
-- 10/27/2023): a double charge for one month after QuickBooks notes "LOA 6/30/23". HELD QB invoice 1169016 (id 569, Aug 2023, $4,960.00) and payment
-- 607: LLC-0010 bills MasterCare Long-Term from 08/11/2023 and no Abounding Peace bank deposit was found. See DESIREE_SECTION.md / REPORT.md.
-- JMO: not imported: QB clearing invoice 155297 ($0.80, 10/13/2025) and the $0.80 of QB payment 4368 applied to it (QuickBooks booked a $0.80
-- overpayment by check 6249 against a dummy invoice). Home not recorded in QuickBooks: #20 assumed (REPORT.md).
-- JMI: HELD QB invoices 155122 (private pay Jul 2025, $1,911.60) and 155189 (private pay Aug 2025, $1,911.60) and QB payments 6679 ($1,338.12, 11/14/2025)
-- and 6782 ($2,485.08 check 007113539, 11/24/2025): Aug 2025 private pay is also billed and paid in LLC-0009 (9221096, check 0007115804), and 6782 pays
-- both months, so the pair is held together. Aug 2025 MasterCare Long-Term (155156) is imported: no other company bills MasterCare for Aug 2025.
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY company and ANY status (commas,
-- spaces, leading zeros ignored; only the listed rows of other people in other companies that share a QB number are exempt);
-- a CRM invoice of the same person, same payer TYPE (MasterCare / private pay) and an overlapping period (any company, not void; a missing, backwards or typo
-- period end counts as the period-start month); a payment of the person (any company, soft-deleted too) with the same check
-- number, or the same amount within 3 days; an existing QuickBooks payment id in LLC-0001 (as qb_payment_id, or as a reference
-- number; exact rows of other people exempt), or a payment with the same check reference and date; any post-check mismatch; and a checksum of every row the person already has (resident,
-- stays, profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations)
-- taken before and after the block, which must match. The payment trigger payment_clears_collections_queue refreshes an open
-- collection case of the same person and payer; the block puts back last_activity_at, and balance_due only when the trigger's
-- recomputation equals an unchanged open balance (fixed restore from legacylane fix7). A failed block rolls back with a WARNING
-- (never fails the deploy; re-running writes nothing). Attribution: System. Nothing here bills, schedules or emails.
-- Proof: b05/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B05';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := '78656cf0-dfbb-4e9f-bfae-910324d2c726';
  v_note uuid := '14bfd298-59f8-50cd-a201-56f5e3515d6b';
  v_stay uuid := '782e08b5-2c93-59a4-aacb-81a768d0fea0';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Abounding Peace Elderly Care QB customer 29 (Dignity, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "pn": "Dignity Health", "pt": "other", "bt": "other", "rate": 160.0, "s": "2023-01-01", "e": "2023-06-30", "rt": "daily", "id": "496acb42-3e3f-5e6d-a100-77c06b14728e", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 29 (Dignity, deleted in QuickBooks)). Dignity Health; daily rate 160.00, 2023-01-01 to 2023-06-30. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1169007", "num": "1169007-MR", "dt": "2023-01-31", "due": "2023-01-31", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 4960.0, "paid": 4960.0, "wo": 0.0, "st": "paid", "qid": "177", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1169007 (id 177), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (fill-in B05). QuickBooks number \"1,169,007\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1169010", "num": "1169010-MR", "dt": "2023-02-28", "due": "2023-02-28", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 4480.0, "paid": 4480.0, "wo": 0.0, "st": "paid", "qid": "179", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1169010 (id 179), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (fill-in B05). QuickBooks number \"1,169,010\"; line says \"transportation included\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1169009", "num": "1169009-MR", "dt": "2023-03-31", "due": "2023-03-31", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 4960.0, "paid": 4960.0, "wo": 0.0, "st": "paid", "qid": "181", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1169009 (id 181), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (fill-in B05). QuickBooks number \"1,169,009\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1169011", "num": "1169011-MR", "dt": "2023-04-30", "due": "2023-04-30", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "st": "paid", "qid": "183", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1169011 (id 183), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (fill-in B05). QuickBooks number \"1,169,011\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1169012", "num": "1169012-MR", "dt": "2023-05-31", "due": "2023-05-31", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 4960.0, "paid": 4960.0, "wo": 0.0, "st": "paid", "qid": "184", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1169012 (id 184), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (fill-in B05). QuickBooks number \"1,169,012\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1169014", "num": "1169014-MR", "dt": "2023-07-01", "due": "2023-07-16", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "st": "paid", "qid": "305", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1169014 (id 305), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (fill-in B05). QuickBooks number \"1,169,014\"; line says \"June\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1169007-MR", "d": "Board & Care Services - Dignity Health, Jan 2023", "ct": "room_and_board", "q": 1, "u": 4960.0, "a": 4960.0, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "1169010-MR", "d": "Board & Care Services - Dignity Health, Feb 2023", "ct": "room_and_board", "q": 1, "u": 4480.0, "a": 4480.0, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "1169009-MR", "d": "Board & Care Services - Dignity Health, Mar 2023", "ct": "room_and_board", "q": 1, "u": 4960.0, "a": 4960.0, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "1169011-MR", "d": "Board & Care Services - Dignity Health, Apr 2023", "ct": "room_and_board", "q": 1, "u": 4800.0, "a": 4800.0, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "1169012-MR", "d": "Board & Care Services - Dignity Health, May 2023", "ct": "room_and_board", "q": 1, "u": 4960.0, "a": 4960.0, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "1169014-MR", "d": "Board & Care Services - Dignity Health, Jun 2023", "ct": "room_and_board", "q": 1, "u": 4800.0, "a": 4800.0, "ps": "2023-06-01", "pe": "2023-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "178", "num": "1169007-MR", "a": 4960.0, "d": "2023-02-28", "m": "ach", "ref": "", "n": "QuickBooks payment 178, method EFT, recorded to Undeposited Funds (account since deleted in QuickBooks)."}, {"qb": "180", "num": "1169010-MR", "a": 4480.0, "d": "2023-02-28", "m": "ach", "ref": "", "n": "QuickBooks payment 180, method EFT, recorded to Undeposited Funds (account since deleted in QuickBooks)."}, {"qb": "182", "num": "1169009-MR", "a": 4960.0, "d": "2023-03-31", "m": "ach", "ref": "", "n": "QuickBooks payment 182, method EFT, recorded to Undeposited Funds (account since deleted in QuickBooks)."}, {"qb": "332", "num": "1169011-MR", "a": 4800.0, "d": "2023-07-12", "m": "ach", "ref": "", "n": "QuickBooks payment 332, method EFT, recorded to Undeposited Funds (account since deleted in QuickBooks) (QuickBooks payment total $9,760.00; $4,800.00 applied to this invoice)."}, {"qb": "332", "num": "1169012-MR", "a": 4960.0, "d": "2023-07-12", "m": "ach", "ref": "", "n": "QuickBooks payment 332, method EFT, recorded to Undeposited Funds (account since deleted in QuickBooks) (QuickBooks payment total $9,760.00; $4,960.00 applied to this invoice)."}, {"qb": "605", "num": "1169014-MR", "a": 4800.0, "d": "2023-09-27", "m": "ach", "ref": "", "n": "QuickBooks payment 605, method EFT, recorded to Undeposited Funds (account since deleted in QuickBooks)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('91a42ce80e584ddb8a848f1287e0dee2')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and llc_id='LLC-0001' and move_in_date<='2023-06-30' and coalesce(discharge_date,'9999-12-31')>='2023-01-01') then raise exception 'ABORT a LLC-0001 stay of this person already covers these dates'; end if;
  if (select count(*) from payer_alias where id in ('66666666-7777-4888-8999-aaaaaaaaaaaa')) <> 1 or (select count(*) from accounting_customer where id in ('11111111-2222-4333-8444-555555555555')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg)
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'la',c.last_activity_at,'bd',c.balance_due::text,'st',c.status,
    'op',(select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
           and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null)::text)),'[]'::jsonb)
    into v_cc from collection_case c where c.resident_id=v_res;

  select coalesce(max(stay_number),0)+1 into v_sno from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, v_sno, '2023-01-01', '2023-06-30', 'other', v_fac, v_llc, 'in_house', false, 'Billing-only stay from the Abounding Peace QuickBooks (fill-in B05): billed by LLC-0001 at home #20 to Dignity Health from 01/2023 to 06/2023 (QuickBooks notes: admitted 06/02/2022, "LOA 6/30/23"; QuickBooks has no invoices before 01/2023). Not a placement; the current stay is unchanged.');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (Abounding Peace QuickBooks, home #20, billed to Dignity Health before LLC-0010 / LLC-0012). Added: a billing-only LLC-0001 stay 01/01/2023 to 06/30/2023 and Dignity Health Jan to Jun 2023 (6 invoices, $160.00 a day, $28,960.00), all paid in QuickBooks (EFT, recorded to Undeposited Funds). Held: two July 2023 invoices and an Aug 2023 invoice with their payments, see the import report.',v_llc,false,'app_manager');
  end if;
  -- The payment trigger payment_clears_collections_queue runs on every new payment row: on each NOT-closed collection case of
  -- this person with the same payer alias it sets last_activity_at = now() and balance_due = the open balance of that payer
  -- (sum of invoice.balance, status not paid/void). On live the stored balance_due of such a case is often not that sum (it
  -- carries only part of the open invoices), so the trigger rewrote it and the old block aborted. Put back exactly what the
  -- trigger wrote: last_activity_at, and balance_due ONLY when (a) it is unchanged in value, or (b) it now equals the trigger's
  -- recomputation, that open balance is the same before and after this block (the new invoices are all paid), the case is still
  -- in the status it had and is not closed. Any other change (a case closed, a real balance change, notes, efforts, worklist)
  -- is not touched and fails the checksum below.
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid
     and (c.balance_due is not distinct from (x->>'bd')::numeric
          or (c.status is not distinct from x->>'st' and coalesce(c.status,'')<>'closed' and c.payer_alias_id is not null
              and c.balance_due = greatest((x->>'op')::numeric,0)
              and (x->>'op')::numeric = (select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id
                     and ai.payer_alias_id=c.payer_alias_id and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
                     and ai.voided_at is null)))
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and coalesce(a.period_start,a.period_end)<=i.period_end and coalesce(a.period_end,a.period_start)>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 28960.0 or (v_out->>'pay_total')::numeric <> 28960.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 28960.0 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2023-01-01'::date,'2023-06-30'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 28960.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"66666666-7777-4888-8999-aaaaaaaaaaaa": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person MR committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person MR skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B05';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := 'e3add56f-6e1a-4d25-a061-556722980134';
  v_note uuid := '6aaeae51-b8e2-5c5a-9028-a623c1a1295c';
  v_stay uuid := 'c6f32af5-da18-5d75-a1ee-6c2f3aff161c';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Abounding Peace Elderly Care QB customer 205 (private pay, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3000.0, "s": "2024-04-01", "e": "2024-10-31", "rt": "monthly", "id": "3d6aa62b-a5c9-586c-ab60-694faa95fda8", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 205 (private pay, deleted in QuickBooks)). Private Pay (Full Private Pay); monthly rate 3,000.00, 2024-04-01 to 2024-10-31. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "418161", "num": "418161-DF", "dt": "2024-03-20", "due": "2024-04-01", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "1457", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 418161 (id 1457), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (fill-in B05). QuickBooks number \"418,161\". Paid in full in QuickBooks."}, {"lf": false, "leg": "12131", "num": "12131-DF", "dt": "2024-04-20", "due": "2024-05-01", "ps": "2024-05-01", "pe": "2024-05-31", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "1648", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 12131 (id 1648), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "12178", "num": "12178-DF", "dt": "2024-05-20", "due": "2024-06-01", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "1871", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 12178 (id 1871), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "12219", "num": "12219-DF", "dt": "2024-06-20", "due": "2024-07-01", "ps": "2024-07-01", "pe": "2024-07-31", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "2063", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 12219 (id 2063), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "12253", "num": "12253-DF", "dt": "2024-07-20", "due": "2024-08-01", "ps": "2024-08-01", "pe": "2024-08-31", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "2249", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 12253 (id 2249), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "12291", "num": "12291-DF", "dt": "2024-08-20", "due": "2024-09-10", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "2425", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 12291 (id 2425), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "12334", "num": "12334-DF", "dt": "2024-09-20", "due": "2024-10-10", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 4700.0, "paid": 4700.0, "wo": 0.0, "st": "paid", "qid": "2575", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 12334 (id 2575), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (fill-in B05). New rate $4,700.00 from 10/01/2024 (VA aid, per QuickBooks notes); billed for the full month although QuickBooks notes the resident died 10/11/2024. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "418161-DF", "d": "Board & Care Services - Private Pay (Full Private Pay), Apr 2024", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2024-04-01", "pe": "2024-04-30"}, {"num": "12131-DF", "d": "Board & Care Services - Private Pay (Full Private Pay), May 2024", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2024-05-01", "pe": "2024-05-31"}, {"num": "12178-DF", "d": "Board & Care Services - Private Pay (Full Private Pay), Jun 2024", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "12219-DF", "d": "Board & Care Services - Private Pay (Full Private Pay), Jul 2024", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "12253-DF", "d": "Board & Care Services - Private Pay (Full Private Pay), Aug 2024", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "12291-DF", "d": "Board & Care Services - Private Pay (Full Private Pay), Sep 2024", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "12334-DF", "d": "Board & Care Services - Private Pay (Full Private Pay), Oct 2024", "ct": "room_and_board", "q": 1, "u": 4700.0, "a": 4700.0, "ps": "2024-10-01", "pe": "2024-10-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1521", "num": "418161-DF", "a": 3000.0, "d": "2024-04-02", "m": "check", "ref": "101", "n": "QuickBooks payment 1521, method check 101, deposited to WF Checking (x2233)."}, {"qb": "1759", "num": "12131-DF", "a": 3000.0, "d": "2024-05-03", "m": "check", "ref": "102", "n": "QuickBooks payment 1759, method check 102, deposited to WF Checking (x2233)."}, {"qb": "1961", "num": "12178-DF", "a": 3000.0, "d": "2024-06-06", "m": "check", "ref": "104", "n": "QuickBooks payment 1961, method check 104, deposited to WF Checking (x2233)."}, {"qb": "2084", "num": "12219-DF", "a": 3000.0, "d": "2024-07-08", "m": "check", "ref": "105", "n": "QuickBooks payment 2084, method check 105, deposited to WF Checking (x2233)."}, {"qb": "2356", "num": "12253-DF", "a": 3000.0, "d": "2024-08-05", "m": "check", "ref": "106", "n": "QuickBooks payment 2356, method check 106, deposited to WF Checking (x2233)."}, {"qb": "2509", "num": "12291-DF", "a": 3000.0, "d": "2024-09-06", "m": "check", "ref": "107", "n": "QuickBooks payment 2509, method check 107, deposited to WF Checking (x2233)."}, {"qb": "2795", "num": "12334-DF", "a": 4700.0, "d": "2024-10-01", "m": "check", "ref": "9990", "n": "QuickBooks payment 2795, method check 9990, deposited to WF Checking (x2233). QuickBooks reference/memo: \"PIF with Check # 9990\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('1a9bd675cced1a0a315d8ffc567cc1bc')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and llc_id='LLC-0001' and move_in_date<='2024-10-11' and coalesce(discharge_date,'9999-12-31')>='2024-04-01') then raise exception 'ABORT a LLC-0001 stay of this person already covers these dates'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg)
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'la',c.last_activity_at,'bd',c.balance_due::text,'st',c.status,
    'op',(select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
           and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null)::text)),'[]'::jsonb)
    into v_cc from collection_case c where c.resident_id=v_res;

  select coalesce(max(stay_number),0)+1 into v_sno from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, v_sno, '2024-04-01', '2024-10-11', 'other', v_fac, v_llc, 'in_house', false, 'Billing-only stay from the Abounding Peace QuickBooks (fill-in B05): billed by LLC-0001 at home #20 from 04/2024 to 10/2024 (LLC-0012 billed 02-03/2024; QuickBooks notes the resident died 10/11/2024). Not a placement; the current stay is unchanged.');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (Abounding Peace QuickBooks, home #20, billed by LLC-0001 after LLC-0012). Added: a billing-only LLC-0001 stay 04/01/2024 to 10/11/2024 and Private Pay (Full) Apr to Oct 2024 (7 invoices, $3,000.00 a month, $4,700.00 for Oct 2024; $22,700.00), all paid by check. QuickBooks voided $0.00 invoice 12196 skipped.',v_llc,false,'app_manager');
  end if;
  -- The payment trigger payment_clears_collections_queue runs on every new payment row: on each NOT-closed collection case of
  -- this person with the same payer alias it sets last_activity_at = now() and balance_due = the open balance of that payer
  -- (sum of invoice.balance, status not paid/void). On live the stored balance_due of such a case is often not that sum (it
  -- carries only part of the open invoices), so the trigger rewrote it and the old block aborted. Put back exactly what the
  -- trigger wrote: last_activity_at, and balance_due ONLY when (a) it is unchanged in value, or (b) it now equals the trigger's
  -- recomputation, that open balance is the same before and after this block (the new invoices are all paid), the case is still
  -- in the status it had and is not closed. Any other change (a case closed, a real balance change, notes, efforts, worklist)
  -- is not touched and fails the checksum below.
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid
     and (c.balance_due is not distinct from (x->>'bd')::numeric
          or (c.status is not distinct from x->>'st' and coalesce(c.status,'')<>'closed' and c.payer_alias_id is not null
              and c.balance_due = greatest((x->>'op')::numeric,0)
              and (x->>'op')::numeric = (select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id
                     and ai.payer_alias_id=c.payer_alias_id and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
                     and ai.voided_at is null)))
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and coalesce(a.period_start,a.period_end)<=i.period_end and coalesce(a.period_end,a.period_start)>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 22700.0 or (v_out->>'pay_total')::numeric <> 22700.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 22700.0 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-04-01'::date,'2024-10-11'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 22700.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DF committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DF skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B05';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := '9a2cfa20-7295-421b-9656-d9001ac4851e';
  v_note uuid := '15a1bda1-0e82-5160-8fee-8b52fe911f4b';
  v_stay uuid := '5c4383e6-f3d2-553d-ab52-347f39d63d2c';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Abounding Peace Elderly Care QB customer 299 (ASC, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "pn": "ASC", "pt": "asc", "bt": "long_term", "rate": 5000.0, "s": "2024-12-01", "e": "2025-03-31", "rt": "monthly", "id": "fb6af5a1-e105-5694-8943-71be29ccf762", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 299 (ASC, deleted in QuickBooks)). ASC; monthly rate 5,000.00, 2024-12-01 to 2025-03-31. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "154764", "num": "154764-JMO", "dt": "2024-11-19", "due": "2024-12-10", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "3116", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 154764 (id 3116), billed to ASC, Abounding Peace Elderly Care QuickBooks (fill-in B05). Line: \"With Level of Care December\". Paid in full in QuickBooks."}, {"lf": false, "leg": "154798", "num": "154798-JMO", "dt": "2024-12-18", "due": "2025-01-01", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "3271", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 154798 (id 3271), billed to ASC, Abounding Peace Elderly Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "154877", "num": "154877-JMO", "dt": "2025-01-20", "due": "2025-02-01", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "3541", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 154877 (id 3541), billed to ASC, Abounding Peace Elderly Care QuickBooks (fill-in B05). Memo \"CAL AIMS BILLING\". Paid in full in QuickBooks."}, {"lf": false, "leg": "154967", "num": "154967-JMO", "dt": "2025-03-31", "due": "2025-04-01", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "3963", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 154967 (id 3963), billed to ASC, Abounding Peace Elderly Care QuickBooks (fill-in B05). Line: March. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "154764-JMO", "d": "Board & Care Services - ASC, Dec 2024", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "154798-JMO", "d": "Board & Care Services - ASC, Jan 2025", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "154877-JMO", "d": "Board & Care Services - ASC, Feb 2025", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-02-01", "pe": "2025-02-28"}, {"num": "154967-JMO", "d": "Board & Care Services - ASC, Mar 2025", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-03-01", "pe": "2025-03-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3236", "num": "154764-JMO", "a": 5000.0, "d": "2024-12-13", "m": "check", "ref": "6075", "n": "QuickBooks payment 3236, method check 6075, deposited to WF Checking (x2233). QuickBooks reference/memo: \"PIF with Check #6075\"."}, {"qb": "3660", "num": "154798-JMO", "a": 5000.0, "d": "2025-02-10", "m": "check", "ref": "6249", "n": "QuickBooks payment 3660, method check 6249, deposited to WF Checking (x2233) (QuickBooks payment total $5,000.80; $5,000.00 applied to this invoice). QuickBooks reference/memo: \"PIF with check #6249\"."}, {"qb": "3660", "num": "154877-JMO", "a": 0.8, "d": "2025-02-10", "m": "check", "ref": "6249", "n": "QuickBooks payment 3660, method check 6249, deposited to WF Checking (x2233) (QuickBooks payment total $5,000.80; $0.80 applied to this invoice). QuickBooks reference/memo: \"PIF with check #6249\"."}, {"qb": "4368", "num": "154877-JMO", "a": 4999.2, "d": "2025-03-25", "m": "check", "ref": "6333", "n": "QuickBooks payment 4368, method check 6333, deposited to WF Checking (x2233) (QuickBooks payment total $5,000.00; $4,999.20 applied to this invoice)."}, {"qb": "4183", "num": "154967-JMO", "a": 5000.0, "d": "2025-04-21", "m": "check", "ref": "6405", "n": "QuickBooks payment 4183, method check 6405, deposited to WF Checking (x2233). QuickBooks reference/memo: \"PIF with Check #6405\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('b747e43b7a827ca9a58650baf7744126')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and llc_id='LLC-0001' and move_in_date<='2025-03-31' and coalesce(discharge_date,'9999-12-31')>='2024-12-01') then raise exception 'ABORT a LLC-0001 stay of this person already covers these dates'; end if;
  if (select count(*) from payer_alias where id in ('56c79940-9718-4031-9f38-6e6f1ab00283')) <> 1 or (select count(*) from accounting_customer where id in ('f8361d76-7253-4dfc-a4b0-f8079f1c21df')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg)
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'la',c.last_activity_at,'bd',c.balance_due::text,'st',c.status,
    'op',(select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
           and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null)::text)),'[]'::jsonb)
    into v_cc from collection_case c where c.resident_id=v_res;

  select coalesce(max(stay_number),0)+1 into v_sno from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, v_sno, '2024-12-01', '2025-03-31', 'other', v_fac, v_llc, 'in_house', false, 'Billing-only stay from the Abounding Peace QuickBooks (fill-in B05): billed by LLC-0001 to ASC from 12/2024 to 03/2025 (LLC-0012 billed 09/30-11/30/2024). QuickBooks records no home address; home #20 is an assumption. Not a placement; the current stay is unchanged.');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (Abounding Peace QuickBooks, billed by LLC-0001 after LLC-0012). Added: a billing-only LLC-0001 stay 12/01/2024 to 03/31/2025 and ASC Dec 2024 to Mar 2025 (4 invoices, $5,000.00 a month, $20,000.00), all paid by check. Not added: QuickBooks invoice 155297 ($0.80, "clearing overpayment", dated 10/13/2025) and the $0.80 of payment 4368 applied to it; voided $0.00 invoices 154718 (Nov 2024, billed by LLC-0012) and 154836 skipped. The home is not recorded in QuickBooks; home #20 was assumed (see the import report).',v_llc,false,'app_manager');
  end if;
  -- The payment trigger payment_clears_collections_queue runs on every new payment row: on each NOT-closed collection case of
  -- this person with the same payer alias it sets last_activity_at = now() and balance_due = the open balance of that payer
  -- (sum of invoice.balance, status not paid/void). On live the stored balance_due of such a case is often not that sum (it
  -- carries only part of the open invoices), so the trigger rewrote it and the old block aborted. Put back exactly what the
  -- trigger wrote: last_activity_at, and balance_due ONLY when (a) it is unchanged in value, or (b) it now equals the trigger's
  -- recomputation, that open balance is the same before and after this block (the new invoices are all paid), the case is still
  -- in the status it had and is not closed. Any other change (a case closed, a real balance change, notes, efforts, worklist)
  -- is not touched and fails the checksum below.
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid
     and (c.balance_due is not distinct from (x->>'bd')::numeric
          or (c.status is not distinct from x->>'st' and coalesce(c.status,'')<>'closed' and c.payer_alias_id is not null
              and c.balance_due = greatest((x->>'op')::numeric,0)
              and (x->>'op')::numeric = (select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id
                     and ai.payer_alias_id=c.payer_alias_id and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
                     and ai.voided_at is null)))
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and coalesce(a.period_start,a.period_end)<=i.period_end and coalesce(a.period_end,a.period_start)>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 20000.0 or (v_out->>'pay_total')::numeric <> 20000.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 20000.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-12-01'::date,'2025-03-31'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 20000.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"56c79940-9718-4031-9f38-6e6f1ab00283": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JMO committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JMO skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B05';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := '3407f4ed-3830-419b-8bbe-fd988264299e';
  v_note uuid := '3b306fb2-8ae9-5639-82be-fa6cb26f75f4';
  v_stay uuid := 'ae60c00e-ea87-512a-8e70-cce4f606926b';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Abounding Peace Elderly Care QB customer 335 (MasterCare Recuperative, deleted), 346 (MasterCare, deleted) and 347 (private pay)';
  j_prof jsonb := '[{"pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-05-08", "e": "2025-06-09", "rt": "daily", "id": "e90c0451-4c39-5b64-b5ae-d9f3d924bd45", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 335 (MasterCare Recuperative, deleted), 346 (MasterCare, deleted) and 347 (private pay)). MasterCare Recuperative; daily rate 202.07, 2025-05-08 to 2025-06-09. Ended; never billed by the CRM (fill-in B05)."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 4888.4, "s": "2025-06-10", "e": "2025-08-31", "rt": "monthly", "id": "2a8dafd2-b5f0-5cae-9df4-c7533f289b10", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 335 (MasterCare Recuperative, deleted), 346 (MasterCare, deleted) and 347 (private pay)). MasterCare Long-Term; monthly rate 4,888.40, 2025-06-10 to 2025-08-31. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "155020", "num": "155020-JMI", "dt": "2025-05-14", "due": "2025-06-13", "ps": "2025-05-08", "pe": "2025-05-15", "tot": 1616.56, "paid": 1616.56, "wo": 0.0, "st": "paid", "qid": "4283", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 155020 (id 4283), billed to MasterCare Recuperative, Abounding Peace Elderly Care QuickBooks (fill-in B05). 8 days x $202.07. Paid in full in QuickBooks."}, {"lf": false, "leg": "155064", "num": "155064-JMI", "dt": "2025-05-28", "due": "2025-06-27", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "4354", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 155064 (id 4354), billed to MasterCare Recuperative, Abounding Peace Elderly Care QuickBooks (fill-in B05). 16 days x $202.07. Paid in full in QuickBooks."}, {"lf": false, "leg": "155082", "num": "155082-JMI", "dt": "2025-06-17", "due": "2025-07-17", "ps": "2025-06-10", "pe": "2025-06-30", "tot": 3422.16, "paid": 3422.16, "wo": 0.0, "st": "paid", "qid": "4539", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 155082 (id 4539), billed to MasterCare Long-Term, Abounding Peace Elderly Care QuickBooks (fill-in B05). Prorated June, 21 days x $162.96 (transitioned to MasterCare Long-Term 06/10/2025). Paid in full in QuickBooks."}, {"lf": false, "leg": "155110", "num": "155110-JMI", "dt": "2025-06-20", "due": "2025-07-20", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 4888.4, "paid": 4888.4, "wo": 0.0, "st": "paid", "qid": "4570", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 155110 (id 4570), billed to MasterCare Long-Term, Abounding Peace Elderly Care QuickBooks (fill-in B05). \"with Level of Care\", invoice dated 06/20/2025 for July. Paid in full in QuickBooks."}, {"lf": false, "leg": "155156", "num": "155156-JMI", "dt": "2025-07-20", "due": "2025-08-19", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 4888.4, "paid": 4888.4, "wo": 0.0, "st": "paid", "qid": "4787", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 155156 (id 4787), billed to MasterCare Long-Term, Abounding Peace Elderly Care QuickBooks (fill-in B05). \"with Level of Care\", invoice dated 07/20/2025 for August; QuickBooks notes a move to home 11 on 08/07/2025 (LLC-0009 bills private pay from 08/07/2025, MasterCare from 09/2025). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "155020-JMI", "d": "Board & Care Services - MasterCare Recuperative, 05/08/2025-05/15/2025", "ct": "room_and_board", "q": 1, "u": 1616.56, "a": 1616.56, "ps": "2025-05-08", "pe": "2025-05-15"}, {"num": "155064-JMI", "d": "Board & Care Services - MasterCare Recuperative, 05/16/2025-05/31/2025", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "155082-JMI", "d": "Board & Care Services - MasterCare Long-Term, 06/10/2025-06/30/2025", "ct": "room_and_board", "q": 1, "u": 3422.16, "a": 3422.16, "ps": "2025-06-10", "pe": "2025-06-30"}, {"num": "155110-JMI", "d": "Board & Care Services - MasterCare Long-Term, Jul 2025", "ct": "room_and_board", "q": 1, "u": 4888.4, "a": 4888.4, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "155156-JMI", "d": "Board & Care Services - MasterCare Long-Term, Aug 2025", "ct": "room_and_board", "q": 1, "u": 4888.4, "a": 4888.4, "ps": "2025-08-01", "pe": "2025-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "4532", "num": "155020-JMI", "a": 1616.56, "d": "2025-06-17", "m": "ach", "ref": "", "n": "QuickBooks payment 4532, method ACH, deposited to WF Checking (x2233)."}, {"qb": "4624", "num": "155064-JMI", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": "QuickBooks payment 4624, method ACH, deposited to WF Checking (x2233)."}, {"qb": "4747", "num": "155082-JMI", "a": 3422.16, "d": "2025-07-21", "m": "ach", "ref": "", "n": "QuickBooks payment 4747, method ACH, deposited to WF Checking (x2233)."}, {"qb": "5059", "num": "155110-JMI", "a": 4888.4, "d": "2025-09-08", "m": "ach", "ref": "", "n": "QuickBooks payment 5059, method none named in QuickBooks (recorded as ACH), recorded in the bank-feed account \"WF Checking\"."}, {"qb": "6370", "num": "155156-JMI", "a": 4888.4, "d": "2025-10-16", "m": "ach", "ref": "", "n": "QuickBooks payment 6370, method ACH, deposited to WF Checking (x2233)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('f304989e1660c9098e112a22dfd5a97e')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and llc_id='LLC-0001' and move_in_date<='2025-08-06' and coalesce(discharge_date,'9999-12-31')>='2025-05-08') then raise exception 'ABORT a LLC-0001 stay of this person already covers these dates'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg)
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0') and not (a.resident_id='ef6e88c1-a74b-4bab-a54b-530d8e7faaf9' and a.qb_payment_id in ('6201'))) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'la',c.last_activity_at,'bd',c.balance_due::text,'st',c.status,
    'op',(select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
           and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null)::text)),'[]'::jsonb)
    into v_cc from collection_case c where c.resident_id=v_res;

  select coalesce(max(stay_number),0)+1 into v_sno from resident_stay where resident_id=v_res;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, v_sno, '2025-05-08', '2025-08-06', 'other', v_fac, v_llc, 'in_house', false, 'Billing-only stay from the Abounding Peace QuickBooks (fill-in B05): at home #20 from 05/08/2025 (after LLC-0012) to the move to home 11 on 08/07/2025 (LLC-0009), per QuickBooks notes. Not a placement; the current stay is unchanged.');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (Abounding Peace QuickBooks, home #20, between LLC-0012 and LLC-0009). Added: a billing-only LLC-0001 stay 05/08/2025 to 08/06/2025, MasterCare Recuperative 05/08-05/31/2025 (2 invoices, $4,849.68) and MasterCare Long-Term 06/10/2025 to Aug 2025 (3 invoices, $13,198.96), all paid (ACH). Held: Private Pay (Resident''s Portion) Jul and Aug 2025 ($1,911.60 each) and the two checks that paid them, see the import report.',v_llc,false,'app_manager');
  end if;
  -- The payment trigger payment_clears_collections_queue runs on every new payment row: on each NOT-closed collection case of
  -- this person with the same payer alias it sets last_activity_at = now() and balance_due = the open balance of that payer
  -- (sum of invoice.balance, status not paid/void). On live the stored balance_due of such a case is often not that sum (it
  -- carries only part of the open invoices), so the trigger rewrote it and the old block aborted. Put back exactly what the
  -- trigger wrote: last_activity_at, and balance_due ONLY when (a) it is unchanged in value, or (b) it now equals the trigger's
  -- recomputation, that open balance is the same before and after this block (the new invoices are all paid), the case is still
  -- in the status it had and is not closed. Any other change (a case closed, a real balance change, notes, efforts, worklist)
  -- is not touched and fails the checksum below.
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid
     and (c.balance_due is not distinct from (x->>'bd')::numeric
          or (c.status is not distinct from x->>'st' and coalesce(c.status,'')<>'closed' and c.payer_alias_id is not null
              and c.balance_due = greatest((x->>'op')::numeric,0)
              and (x->>'op')::numeric = (select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id
                     and ai.payer_alias_id=c.payer_alias_id and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
                     and ai.voided_at is null)))
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and coalesce(a.period_start,a.period_end)<=i.period_end and coalesce(a.period_end,a.period_start)>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 18048.64 or (v_out->>'pay_total')::numeric <> 18048.64
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18048.64 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2025-05-08'::date,'2025-08-06'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18048.64 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 2, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JMI committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JMI skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
