-- QuickBooks legacy import, Golden Residence Senior Care (CRM LLC-0005). Batch QB-LEGACY-2026-12-LLC0005-P3-B04: FILL-IN.
-- Migration version stamp: 20261222124500.
-- People who ALREADY are CRM residents. Only QuickBooks invoices / payments the CRM does not have are added; no existing row is
-- changed or deleted, and no resident, assignment, bed, current stay or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0005); person SS (resident in LLC-0006) also gets one billing-only LLC-0005 stay, is_current false:
--   person PR: 3 invoices $15,607.90 (3 lines), 3 payment rows $15,607.90, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person RN: 6 invoices $17,432.20 (6 lines), 6 payment rows $17,432.20, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person SS: 2 invoices $10,507.64 (2 lines), 2 payment rows $10,507.64, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
-- Held / not imported (REPORT.md): person PR QB 1066 ($2,837.80, Recup 10/01-10/14/2025) + QB payment 329: CRM 1076-PR already bills Oct 2025 (GR-Q41).
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY company and ANY status (commas,
-- spaces, leading zeros ignored; only the listed rows of other people in other companies that share a QB number are exempt);
-- a CRM invoice of the same person, same payer TYPE (MasterCare / private) and an overlapping period (any company, not void); an
-- existing QuickBooks payment id (as qb_payment_id, or as a same-amount reference number) in LLC-0005, or a payment with the same
-- check / Bill.com reference and date; any post-check mismatch; and a checksum of every row the person already has (resident,
-- stays, profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations)
-- taken before and after the block, which must match. The payment trigger payment_clears_collections_queue refreshes an open
-- collection case of the same person and payer; the block puts back last_activity_at, and balance_due only when the trigger's
-- recomputation equals an unchanged open balance (fixed restore from legacylane fix7). A failed block rolls back with a WARNING
-- (never fails the deploy; re-running writes nothing). Attribution: System. Nothing here bills, schedules or emails.
-- Proof: b04/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0005-P3-B04';
  v_llc text := 'LLC-0005';
  v_fac uuid := 'f1d61413-85e3-4c62-affd-54f7503c799a';
  v_res uuid := '28fdb0e9-07c1-42b2-a027-ee8032adeb99';
  v_note uuid := '822b0bb1-1e68-58cb-950a-4e89f28c7a6d';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B04) | Golden Residence Senior Care QB customer 57 (Recup)';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-07-16", "e": "2025-09-30", "rt": "daily", "id": "b0f8edd3-7206-5aec-b519-426246dcefb7", "n": "Historical profile from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005, QB customer 57 (Recup)). MasterCare Recuperative; daily rate 202.70, 2025-07-16 to 2025-09-30. Ended; never billed by the CRM (fill-in B04)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1005", "num": "1005-PR", "dt": "2025-07-31", "due": "2025-09-29", "ps": "2025-07-16", "pe": "2025-07-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "23", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1005 (id 23), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}, {"lf": false, "leg": "1029", "num": "1029-PR", "dt": "2025-08-21", "due": "2025-10-20", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6283.7, "paid": 6283.7, "wo": 0.0, "st": "paid", "qid": "51", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1029 (id 51), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}, {"lf": false, "leg": "1062", "num": "1062-PR", "dt": "2025-09-30", "due": "2025-11-14", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6081.0, "paid": 6081.0, "wo": 0.0, "st": "paid", "qid": "125", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1062 (id 125), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1005-PR", "d": "Board & Care Services - MasterCare Recuperative, 07/16/2025-07/31/2025 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-07-16", "pe": "2025-07-31"}, {"num": "1029-PR", "d": "Board & Care Services - MasterCare Recuperative, 08/01/2025-08/31/2025 (31 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "1062-PR", "d": "Board & Care Services - MasterCare Recuperative, 09/01/2025-09/30/2025 (30 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6081.0, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "262", "num": "1005-PR", "a": 3243.2, "d": "2025-11-17", "m": "other", "ref": "", "n": "QuickBooks names no payment method and has no memo"}, {"qb": "249", "num": "1029-PR", "a": 6283.7, "d": "2025-11-17", "m": "ach", "ref": "", "n": ""}, {"qb": "328", "num": "1062-PR", "a": 6081.0, "d": "2026-01-05", "m": "ach", "ref": "", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('e96f2d864a520f38ed6241fcf3f1569f')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1002-IL' and a.resident_id='c08bf071-561a-51b7-aa2e-f8ea29ed0014') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1002-RD' and a.resident_id='a664f470-6041-5573-8280-1d4943f3f1e1') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-IL' and a.resident_id='c08bf071-561a-51b7-aa2e-f8ea29ed0014') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1009-AW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1009-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1014-PM' and a.resident_id='1cd5cff6-07b6-45cf-b9e1-ad54ce368a0b') and not (a.number='1014-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1014-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1016-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1016-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1016-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1017-KC' and a.resident_id='ce7e8e5c-4015-4adf-a23e-f2bd5dddd417') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1026-MC' and a.resident_id='81fed4f9-34db-4ed9-ac3c-5287f960d537') and not (a.number='1026-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1026-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1026-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1026-JK' and a.resident_id='172af75c-1aac-4b58-84b0-531403a477c7') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-SC' and a.resident_id='eb5f0fc8-f0f1-58fa-a79b-12f777c3081d') and not (a.number='1029-DM' and a.resident_id='cc3dfe37-a71e-59ae-8295-1a830fd93099') and not (a.number='1031-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1031-AJ' and a.resident_id='e9f1e40e-5b94-5787-8fee-aceea5a752a5') and not (a.number='1031-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1041-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1041-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1051-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1051-JK' and a.resident_id='172af75c-1aac-4b58-84b0-531403a477c7') and not (a.number='1051-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1055-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1055-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1056-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1056-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1056-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1062-AM' and a.resident_id='13cef911-cd28-4af3-a13e-040269461ff4') and not (a.number='1062-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1062-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1072-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1081-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1081-EH' and a.resident_id='b300901a-585a-4fc1-b5d5-23a8ef9ff81d') and not (a.number='1082-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1082-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1084-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1090-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1090-AJ' and a.resident_id='e9f1e40e-5b94-5787-8fee-aceea5a752a5') and not (a.number='1102-MD' and a.resident_id='3f781412-9680-44b8-b7ae-d371ef13d48b') and not (a.number='1103-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1109-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1127-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1130-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1132-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1133-EH' and a.resident_id='b300901a-585a-4fc1-b5d5-23a8ef9ff81d'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0005; a payment of this
  -- person or of LLC-0005 with the same check / Bill.com reference and date
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric) where a.llc_id=v_llc
               and (a.qb_payment_id=x.qb or (ltrim(coalesce(a.reference_number,''),'0')=x.qb and a.amount=x.a) or a.reference_number='QB Payment ID '||x.qb)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04 (imported 12/22/2026)

Fill-in B04 (QuickBooks MasterCare Recuperative). Added: 1005, 1029, 1062 (07/16-09/30/2025). NOT imported (question): 1066 (10/01-10/14/2025, $2,837.80) and QuickBooks payment 329, because CRM 1076-PR (MasterCare Long-Term) already covers all of Oct 2025.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start<=i.period_end and a.period_end>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 15607.9 or (v_out->>'pay_total')::numeric <> 15607.9
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 15607.9 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 15607.9 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person PR committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person PR skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0005-P3-B04';
  v_llc text := 'LLC-0005';
  v_fac uuid := '007b37f7-b48d-4602-b690-d558a4fffca4';
  v_res uuid := 'e54bb516-6b1f-478b-83bd-c0bfb7b22288';
  v_note uuid := '3fffa8ba-fe33-5671-a1e7-bad1f6e770b8';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B04) | Golden Residence Senior Care QB customer 81 (Recup)';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-10-22", "e": "2026-01-15", "rt": "daily", "id": "e28dccb5-1021-5e87-add6-701aa93bbfd3", "n": "Historical profile from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005, QB customer 81 (Recup)). MasterCare Recuperative; daily rate 202.70, 2025-10-22 to 2026-01-15. Ended; never billed by the CRM (fill-in B04)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1082", "num": "1082-RN", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-22", "pe": "2025-10-31", "tot": 2027.0, "paid": 2027.0, "wo": 0.0, "st": "paid", "qid": "218", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1082 (id 218), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}, {"lf": false, "leg": "1084", "num": "1084-RN", "dt": "2025-11-15", "due": "2026-01-14", "ps": "2025-11-01", "pe": "2025-11-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "236", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1084 (id 236), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}, {"lf": false, "leg": "1103", "num": "1103-RN", "dt": "2025-12-01", "due": "2026-01-15", "ps": "2025-11-16", "pe": "2025-11-30", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "272", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1103 (id 272), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}, {"lf": false, "leg": "1109", "num": "1109-RN", "dt": "2025-12-15", "due": "2026-01-29", "ps": "2025-12-01", "pe": "2025-12-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "292", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1109 (id 292), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}, {"lf": false, "leg": "1132", "num": "1132-RN", "dt": "2025-12-31", "due": "2026-02-14", "ps": "2025-12-16", "pe": "2025-12-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "318", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1132 (id 318), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}, {"lf": false, "leg": "1133", "num": "1133-RN", "dt": "2026-01-15", "due": "2026-03-01", "ps": "2026-01-01", "pe": "2026-01-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "357", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1133 (id 357), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1082-RN", "d": "Board & Care Services - MasterCare Recuperative, 10/22/2025-10/31/2025 (10 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 2027.0, "a": 2027.0, "ps": "2025-10-22", "pe": "2025-10-31"}, {"num": "1084-RN", "d": "Board & Care Services - MasterCare Recuperative, 11/01/2025-11/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-11-01", "pe": "2025-11-15"}, {"num": "1103-RN", "d": "Board & Care Services - MasterCare Recuperative, 11/16/2025-11/30/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-11-16", "pe": "2025-11-30"}, {"num": "1109-RN", "d": "Board & Care Services - MasterCare Recuperative, 12/01/2025-12/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-12-01", "pe": "2025-12-15"}, {"num": "1132-RN", "d": "Board & Care Services - MasterCare Recuperative, 12/16/2025-12/31/2025 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-12-16", "pe": "2025-12-31"}, {"num": "1133-RN", "d": "Board & Care Services - MasterCare Recuperative, 01/01/2026-01/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-01-01", "pe": "2026-01-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "332", "num": "1082-RN", "a": 2027.0, "d": "2026-01-05", "m": "ach", "ref": "", "n": ""}, {"qb": "331", "num": "1084-RN", "a": 3040.5, "d": "2026-01-05", "m": "ach", "ref": "", "n": ""}, {"qb": "330", "num": "1103-RN", "a": 3040.5, "d": "2026-01-05", "m": "ach", "ref": "", "n": ""}, {"qb": "514", "num": "1109-RN", "a": 3040.5, "d": "2026-02-27", "m": "ach", "ref": "", "n": "MasterCare Bill.com TRN 0573297031TC (one deposit of 6,283.70 split over 1109 and 1132)"}, {"qb": "514", "num": "1132-RN", "a": 3243.2, "d": "2026-02-27", "m": "ach", "ref": "", "n": "MasterCare Bill.com TRN 0573297031TC (one deposit of 6,283.70 split over 1109 and 1132)"}, {"qb": "531", "num": "1133-RN", "a": 3040.5, "d": "2026-02-27", "m": "ach", "ref": "", "n": "MasterCare trace 021000023297117"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('3ecd8e47c9a17ca6d551672224d90cdc')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1002-IL' and a.resident_id='c08bf071-561a-51b7-aa2e-f8ea29ed0014') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1002-RD' and a.resident_id='a664f470-6041-5573-8280-1d4943f3f1e1') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-IL' and a.resident_id='c08bf071-561a-51b7-aa2e-f8ea29ed0014') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1009-AW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1009-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1014-PM' and a.resident_id='1cd5cff6-07b6-45cf-b9e1-ad54ce368a0b') and not (a.number='1014-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1014-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1016-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1016-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1016-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1017-KC' and a.resident_id='ce7e8e5c-4015-4adf-a23e-f2bd5dddd417') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1026-MC' and a.resident_id='81fed4f9-34db-4ed9-ac3c-5287f960d537') and not (a.number='1026-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1026-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1026-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1026-JK' and a.resident_id='172af75c-1aac-4b58-84b0-531403a477c7') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-SC' and a.resident_id='eb5f0fc8-f0f1-58fa-a79b-12f777c3081d') and not (a.number='1029-DM' and a.resident_id='cc3dfe37-a71e-59ae-8295-1a830fd93099') and not (a.number='1031-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1031-AJ' and a.resident_id='e9f1e40e-5b94-5787-8fee-aceea5a752a5') and not (a.number='1031-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1041-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1041-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1051-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1051-JK' and a.resident_id='172af75c-1aac-4b58-84b0-531403a477c7') and not (a.number='1051-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1055-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1055-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1056-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1056-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1056-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1062-AM' and a.resident_id='13cef911-cd28-4af3-a13e-040269461ff4') and not (a.number='1062-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1062-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1072-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1081-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1081-EH' and a.resident_id='b300901a-585a-4fc1-b5d5-23a8ef9ff81d') and not (a.number='1082-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1082-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1084-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1090-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1090-AJ' and a.resident_id='e9f1e40e-5b94-5787-8fee-aceea5a752a5') and not (a.number='1102-MD' and a.resident_id='3f781412-9680-44b8-b7ae-d371ef13d48b') and not (a.number='1103-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1109-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1127-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1130-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1132-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1133-EH' and a.resident_id='b300901a-585a-4fc1-b5d5-23a8ef9ff81d'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0005; a payment of this
  -- person or of LLC-0005 with the same check / Bill.com reference and date
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric) where a.llc_id=v_llc
               and (a.qb_payment_id=x.qb or (ltrim(coalesce(a.reference_number,''),'0')=x.qb and a.amount=x.a) or a.reference_number='QB Payment ID '||x.qb)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04 (imported 12/22/2026)

Fill-in B04 (QuickBooks MasterCare Recuperative). Added: 1082, 1084, 1103, 1109, 1132, 1133 (10/22/2025-01/15/2026), paid by ACH 01/05/2026 and 02/27/2026.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start<=i.period_end and a.period_end>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 17432.2 or (v_out->>'pay_total')::numeric <> 17432.2
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 17432.2 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 17432.2 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person RN committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person RN skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0005-P3-B04';
  v_llc text := 'LLC-0005';
  v_fac uuid := 'f1d61413-85e3-4c62-affd-54f7503c799a';
  v_res uuid := '5207f242-2690-4861-ad14-7e901f79f191';
  v_note uuid := '41ab0aa1-b505-5a2e-9b70-0cd7be52a024';
  v_stay uuid := 'd3556706-1b88-56f8-9443-05594cf7a4d8';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B04) | Golden Residence Senior Care QB customer 42 (Recup)';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-07-11", "e": "2025-08-31", "rt": "daily", "id": "9dafb867-ef9b-586c-9139-5e3c975753a5", "n": "Historical profile from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005, QB customer 42 (Recup)). MasterCare Recuperative; daily rate 202.07, 2025-07-11 to 2025-08-31. Ended; never billed by the CRM (fill-in B04)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1002", "num": "1002-SS", "dt": "2025-07-31", "due": "2025-09-29", "ps": "2025-07-11", "pe": "2025-07-31", "tot": 4243.47, "paid": 4243.47, "wo": 0.0, "st": "paid", "qid": "17", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1002 (id 17), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}, {"lf": false, "leg": "1031", "num": "1031-SS", "dt": "2025-08-22", "due": "2025-09-21", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6264.17, "paid": 6264.17, "wo": 0.0, "st": "paid", "qid": "53", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1031 (id 53), billed to MasterCare Recuperative, Golden Residence Senior Care QuickBooks (fill-in B04). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1002-SS", "d": "Board & Care Services - MasterCare Recuperative, 07/11/2025-07/31/2025 (21 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 4243.47, "a": 4243.47, "ps": "2025-07-11", "pe": "2025-07-31"}, {"num": "1031-SS", "d": "Board & Care Services - MasterCare Recuperative, 08/01/2025-08/31/2025 (31 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 6264.17, "a": 6264.17, "ps": "2025-08-01", "pe": "2025-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "241", "num": "1002-SS", "a": 4243.47, "d": "2025-11-17", "m": "ach", "ref": "", "n": ""}, {"qb": "247", "num": "1031-SS", "a": 6264.17, "d": "2025-11-17", "m": "ach", "ref": "", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('1b5b6c7352770d66c1198443bbb314c0')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and llc_id='LLC-0005' and move_in_date<='2025-08-31' and coalesce(discharge_date,'9999-12-31')>='2025-07-11') then raise exception 'ABORT a LLC-0005 stay of this person already covers these dates'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1002-IL' and a.resident_id='c08bf071-561a-51b7-aa2e-f8ea29ed0014') and not (a.number='1002-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1002-RD' and a.resident_id='a664f470-6041-5573-8280-1d4943f3f1e1') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-IL' and a.resident_id='c08bf071-561a-51b7-aa2e-f8ea29ed0014') and not (a.number='1005-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1009-AW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1009-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1014-PM' and a.resident_id='1cd5cff6-07b6-45cf-b9e1-ad54ce368a0b') and not (a.number='1014-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1014-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1016-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1016-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1016-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1017-KC' and a.resident_id='ce7e8e5c-4015-4adf-a23e-f2bd5dddd417') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1026-MC' and a.resident_id='81fed4f9-34db-4ed9-ac3c-5287f960d537') and not (a.number='1026-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1026-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1026-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1026-JK' and a.resident_id='172af75c-1aac-4b58-84b0-531403a477c7') and not (a.number='1029-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1029-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1029-SC' and a.resident_id='eb5f0fc8-f0f1-58fa-a79b-12f777c3081d') and not (a.number='1029-DM' and a.resident_id='cc3dfe37-a71e-59ae-8295-1a830fd93099') and not (a.number='1031-JE' and a.resident_id='e0575883-6e93-4b16-babf-9846118581b6') and not (a.number='1031-AJ' and a.resident_id='e9f1e40e-5b94-5787-8fee-aceea5a752a5') and not (a.number='1031-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1041-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1041-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1051-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1051-JK' and a.resident_id='172af75c-1aac-4b58-84b0-531403a477c7') and not (a.number='1051-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1055-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1055-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1056-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1056-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1056-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1062-AM' and a.resident_id='13cef911-cd28-4af3-a13e-040269461ff4') and not (a.number='1062-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1062-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1072-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1081-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1081-EH' and a.resident_id='b300901a-585a-4fc1-b5d5-23a8ef9ff81d') and not (a.number='1082-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1082-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1084-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1090-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1090-AJ' and a.resident_id='e9f1e40e-5b94-5787-8fee-aceea5a752a5') and not (a.number='1102-MD' and a.resident_id='3f781412-9680-44b8-b7ae-d371ef13d48b') and not (a.number='1103-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1109-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1127-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1130-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1132-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1133-EH' and a.resident_id='b300901a-585a-4fc1-b5d5-23a8ef9ff81d'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0005; a payment of this
  -- person or of LLC-0005 with the same check / Bill.com reference and date
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric) where a.llc_id=v_llc
               and (a.qb_payment_id=x.qb or (ltrim(coalesce(a.reference_number,''),'0')=x.qb and a.amount=x.a) or a.reference_number='QB Payment ID '||x.qb)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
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
    values (v_stay, v_res, v_sno, '2025-07-11', '2025-08-31', 'other', v_fac, v_llc, 'in_house', false, 'Billing-only stay for the Golden Residence QuickBooks invoices 1002 and 1031 (MasterCare Recuperative 07/11-08/31/2025). History only; home not recorded in QuickBooks (question GR-Q42).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04 (imported 12/22/2026)

Fill-in B04 (QuickBooks MasterCare Recuperative, Golden Residence). The resident is in LLC-0006; these are the earlier LLC-0005 bills: 1002 (07/11-07/31/2025) and 1031 (08/01-08/31/2025), paid by ACH 11/17/2025. A billing-only LLC-0005 stay (not current) was added for 07/11-08/31/2025.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start<=i.period_end and a.period_end>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B04%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 10507.64 or (v_out->>'pay_total')::numeric <> 10507.64
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 10507.64 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2025-07-11'::date,'2025-08-31'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 10507.64 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SS committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SS skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
