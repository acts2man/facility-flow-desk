-- QuickBooks legacy import, Legacy Lane Senior Living (CRM LLC-0006). Batch QB-LEGACY-2026-12-LLC0006-P3-B05: FILL-IN.
-- Migration version stamp: 20261222114000.
-- Nine people who ALREADY have LLC-0006 billing in the CRM. Only QuickBooks invoices / payments the CRM does not have are added;
-- no existing row is changed or deleted, and no resident, stay, assignment, bed or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0006):
--   person CD: 7 invoices $28,729.78 (8 lines), 7 payment rows $28,729.78, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person CM: 6 invoices $18,445.70 (6 lines), 6 payment rows $18,445.70, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person EM: 6 invoices $18,594.22 (7 lines), 6 payment rows $18,594.22, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person HJ: 4 invoices $18,994.58 (5 lines), 4 payment rows $18,994.58, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JL: 2 invoices $10,000.00 (2 lines), 2 payment rows $10,000.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person PR: 4 invoices $24,326.27 (4 lines), 4 payment rows $24,326.27, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person SL: 6 invoices $18,040.30 (6 lines), 6 payment rows $18,040.30, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person SS: 6 invoices $17,847.80 (6 lines), 6 payment rows $17,847.80, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person FM: 7 invoices $21,407.18 (7 lines), 7 payment rows $21,407.18, 0 write-offs $0.00, 3 ended profiles, 0 PNI rows, open balance $0.00.
-- Held (not imported, see REPORT.md, LN-Q51 / LN-Q52): QB 117407 + its $1,212.42 share of payment 2282 (SL); QB 1369 + payment 1896 (SS).
-- Old unpaid MasterCare / ILS invoices stay out (REPORT.md, For Desiree).
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY company and ANY status (commas,
-- spaces, leading zeros ignored; only the listed rows of other people in other companies that share a QB number are exempt);
-- a CRM invoice of the same person, same payer TYPE (MasterCare / private) and an overlapping period (any company, not void); an
-- existing QuickBooks payment id (as qb_payment_id, or as a same-amount reference number) in LLC-0006, or a payment with the same
-- check / Bill.com reference and date; any post-check mismatch; and a checksum of every row the person already has (resident,
-- stays, profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations)
-- taken before and after the block, which must match. The payment trigger refreshes last_activity_at on an open collection case
-- of the same person; the block puts the old value back. A failed block rolls back with a WARNING (never fails the deploy;
-- re-running writes nothing). Attribution: System. Nothing here bills, schedules or emails. Proof: b05/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := 'b5957305-1d19-431e-83c7-616bcdb8e807';
  v_note uuid := '947121ab-de8b-502d-9fca-1099c847914b';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer 36 (MasterCare Recuperative) and 64 (MasterCare Long-Term)';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-03-12", "e": "2025-06-30", "rt": "daily", "id": "7f551d28-c9d4-56d9-9cef-b3f2026d6239", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 36 (MasterCare Recuperative) and 64 (MasterCare Long-Term)). MasterCare Recuperative; daily rate 202.07, 2025-03-12 to 2025-06-30. Ended; never billed by the CRM (fill-in B05)."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 6300.01, "s": "2025-09-01", "e": "2025-09-30", "rt": "monthly", "id": "846f90c8-146b-5abe-b19f-4b36e0e76355", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 36 (MasterCare Recuperative) and 64 (MasterCare Long-Term)). MasterCare Long-Term; monthly rate 6,300.01, 2025-09-01 to 2025-09-30. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1077", "num": "1077-CD", "dt": "2025-04-02", "due": "2025-05-02", "ps": "2025-03-12", "pe": "2025-03-31", "tot": 4041.4, "paid": 4041.4, "wo": 0.0, "st": "paid", "qid": "201", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1077 (id 201), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1091", "num": "1091-CD", "dt": "2025-04-15", "due": "2025-04-30", "ps": "2025-04-01", "pe": "2025-04-15", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "216", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1091 (id 216), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). QB quantity 16 for a 15-day period; 1099 bills 14 days for 04/16-04/30, together 30 days for April. Paid in full in QuickBooks."}, {"lf": false, "leg": "1099", "num": "1099-CD", "dt": "2025-04-30", "due": "2025-05-30", "ps": "2025-04-16", "pe": "2025-04-30", "tot": 2828.98, "paid": 2828.98, "wo": 0.0, "st": "paid", "qid": "228", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1099 (id 228), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). QB quantity 14 for a 15-day period (see 1091). Paid in full in QuickBooks."}, {"lf": false, "leg": "1118", "num": "1118-CD", "dt": "2025-05-14", "due": "2025-05-29", "ps": "2025-05-01", "pe": "2025-05-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "284", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1118 (id 284), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1142", "num": "1142-CD", "dt": "2025-05-28", "due": "2025-06-27", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "315", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1142 (id 315), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1153", "num": "1153-CD", "dt": "2025-06-16", "due": "2025-07-16", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6062.1, "paid": 6062.1, "wo": 0.0, "st": "paid", "qid": "351", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1153 (id 351), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). QB memo says 06/16-06/23; the two QB lines cover 06/01-06/15 and 06/16-06/30. Paid in full in QuickBooks."}, {"lf": false, "leg": "1236", "num": "1236-CD", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6300.01, "paid": 6300.01, "wo": 0.0, "st": "paid", "qid": "887", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1236 (id 887), billed to MasterCare Long-Term, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1077-CD", "d": "Board & Care Services - MasterCare Recuperative, 03/12/2025-03/31/2025 (20 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 4041.4, "a": 4041.4, "ps": "2025-03-12", "pe": "2025-03-31"}, {"num": "1091-CD", "d": "Board & Care Services - MasterCare Recuperative, 04/01/2025-04/15/2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-04-01", "pe": "2025-04-15"}, {"num": "1099-CD", "d": "Board & Care Services - MasterCare Recuperative, 04/16/2025-04/30/2025 (14 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 2828.98, "a": 2828.98, "ps": "2025-04-16", "pe": "2025-04-30"}, {"num": "1118-CD", "d": "Board & Care Services - MasterCare Recuperative, 05/01/2025-05/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-05-01", "pe": "2025-05-15"}, {"num": "1142-CD", "d": "Board & Care Services - MasterCare Recuperative, 05/16/2025-05/31/2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "1153-CD", "d": "Board & Care Services - MasterCare Recuperative, 06/01/2025-06/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "1153-CD", "d": "Board & Care Services - MasterCare Recuperative, 06/16/2025-06/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "1236-CD", "d": "Board & Care Services - MasterCare Long-Term, Sep 2025, with level of care", "ct": "room_and_board", "q": 1, "u": 6300.01, "a": 6300.01, "ps": "2025-09-01", "pe": "2025-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "374", "num": "1077-CD", "a": 4041.4, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "401", "num": "1091-CD", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "402", "num": "1099-CD", "a": 2828.98, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "403", "num": "1118-CD", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "404", "num": "1142-CD", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "807", "num": "1153-CD", "a": 6062.1, "d": "2025-08-14", "m": "ach", "ref": "", "n": ""}, {"qb": "1904", "num": "1236-CD", "a": 6300.01, "d": "2026-01-09", "m": "ach", "ref": "", "n": "ACH paid into acct 9090"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('2a5c408942689583210a7b84c65eec6e')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QB customers 36 MasterCare Recuperative, 64 MasterCare Long-Term; charity customer 117 not imported). Added: MasterCare Recuperative 03/12/2025-06/30/2025 (1077, 1091, 1099, 1118, 1142, 1153) and MasterCare Long-Term Sep 2025 (1236, $6,300.01 "with level of care"). April 2025 is billed as 16 days (1091, 04/01-04/15) plus 14 days (1099, 04/16-04/30) = 30 days; 1153 memo says 06/16-06/23 but its lines cover 06/01-06/30 (question).',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 28729.78 or (v_out->>'pay_total')::numeric <> 28729.78
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 28729.78 or (v_out->>'line_count')::int <> 8 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 28729.78 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 6, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person CD committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person CD skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'ebf47aef-5504-4508-885a-2b23a82b0018';
  v_res uuid := '506841a2-8f67-4d50-b541-361af5b04af4';
  v_note uuid := '23ae3ba3-075a-5958-b553-f8decb85ce35';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer MasterCare Recuperative';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-11-17", "e": "2026-02-15", "rt": "daily", "id": "e90cfe0c-86d0-5930-8170-35e4438b74d0", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare Recuperative). MasterCare Recuperative; daily rate 202.70, 2025-11-17 to 2026-02-15. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1366", "num": "1366-CM", "dt": "2025-11-30", "due": "2026-01-14", "ps": "2025-11-17", "pe": "2025-11-30", "tot": 2837.8, "paid": 2837.8, "wo": 0.0, "st": "paid", "qid": "1775", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1366 (id 1775), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "117369", "num": "117369-CM", "dt": "2025-12-15", "due": "2026-01-29", "ps": "2025-12-01", "pe": "2025-12-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "1806", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117369 (id 1806), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,369)."}, {"lf": false, "leg": "117405", "num": "117405-CM", "dt": "2026-01-02", "due": "2026-02-01", "ps": "2025-12-16", "pe": "2025-12-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "1858", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117405 (id 1858), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,405)."}, {"lf": false, "leg": "117411", "num": "117411-CM", "dt": "2026-01-15", "due": "2026-03-01", "ps": "2026-01-01", "pe": "2026-01-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "1961", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117411 (id 1961), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,411)."}, {"lf": false, "leg": "117448", "num": "117448-CM", "dt": "2026-01-31", "due": "2026-03-17", "ps": "2026-01-16", "pe": "2026-01-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "2022", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117448 (id 2022), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,448)."}, {"lf": false, "leg": "117451", "num": "117451-CM", "dt": "2026-02-16", "due": "2026-04-02", "ps": "2026-02-01", "pe": "2026-02-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2202", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117451 (id 2202), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,451)."}]'::jsonb;
  j_line jsonb := '[{"num": "1366-CM", "d": "Board & Care Services - MasterCare Recuperative, 11/17/2025-11/30/2025 (14 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 2837.8, "a": 2837.8, "ps": "2025-11-17", "pe": "2025-11-30"}, {"num": "117369-CM", "d": "Board & Care Services - MasterCare Recuperative, 12/01/2025-12/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-12-01", "pe": "2025-12-15"}, {"num": "117405-CM", "d": "Board & Care Services - MasterCare Recuperative, 12/16/2025-12/31/2025 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-12-16", "pe": "2025-12-31"}, {"num": "117411-CM", "d": "Board & Care Services - MasterCare Recuperative, 01/01/2026-01/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-01-01", "pe": "2026-01-15"}, {"num": "117448-CM", "d": "Board & Care Services - MasterCare Recuperative, 01/16/2026-01/31/2026 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2026-01-16", "pe": "2026-01-31"}, {"num": "117451-CM", "d": "Board & Care Services - MasterCare Recuperative, 02/01/2026-02/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-02-01", "pe": "2026-02-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1880", "num": "1366-CM", "a": 2837.8, "d": "2026-01-07", "m": "ach", "ref": "", "n": ""}, {"qb": "2283", "num": "117369-CM", "a": 3040.5, "d": "2026-03-06", "m": "ach", "ref": "", "n": "MasterCare payment $12,567.40 for 117369, 117405, 117411 and 117448, received in the Vita Bella bank 03/04/2026 (QB \"Due From - Other LLC''s\"); not recorded in Vita Bella''s CRM"}, {"qb": "2283", "num": "117405-CM", "a": 3243.2, "d": "2026-03-06", "m": "ach", "ref": "", "n": "MasterCare payment $12,567.40 for 117369, 117405, 117411 and 117448, received in the Vita Bella bank 03/04/2026 (QB \"Due From - Other LLC''s\"); not recorded in Vita Bella''s CRM"}, {"qb": "2283", "num": "117411-CM", "a": 3040.5, "d": "2026-03-06", "m": "ach", "ref": "", "n": "MasterCare payment $12,567.40 for 117369, 117405, 117411 and 117448, received in the Vita Bella bank 03/04/2026 (QB \"Due From - Other LLC''s\"); not recorded in Vita Bella''s CRM"}, {"qb": "2283", "num": "117448-CM", "a": 3243.2, "d": "2026-03-06", "m": "ach", "ref": "", "n": "MasterCare payment $12,567.40 for 117369, 117405, 117411 and 117448, received in the Vita Bella bank 03/04/2026 (QB \"Due From - Other LLC''s\"); not recorded in Vita Bella''s CRM"}, {"qb": "2505", "num": "117451-CM", "a": 3040.5, "d": "2026-05-22", "m": "check", "ref": "", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('3955341a76aac68685bebc28af5d0db7')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QuickBooks MasterCare Recuperative). Added: MasterCare Recuperative 11/17/2025-02/15/2026 (1366, 117369, 117405, 117411, 117448, 117451). Not added: 287-CM (already in the CRM, $203.23 still open; also open in QuickBooks, listed for Desiree).',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 18445.7 or (v_out->>'pay_total')::numeric <> 18445.7
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18445.7 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18445.7 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person CM committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person CM skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := 'bfe96330-eaaa-4669-af3f-c25375ac7733';
  v_note uuid := 'd4aa4706-190a-52f9-8dde-d7c1b5990f52';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer MasterCare Recuperative';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-04-06", "e": "2025-07-06", "rt": "daily", "id": "49d572dd-7cb5-5ab4-8f61-7f58c6da9b44", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare Recuperative). MasterCare Recuperative; daily rate 202.07, 2025-04-06 to 2025-07-06. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1113", "num": "1113-EM", "dt": "2025-03-01", "due": "2025-03-31", "ps": "2025-04-06", "pe": "2025-04-15", "tot": 2020.7, "paid": 2020.7, "wo": 0.0, "st": "paid", "qid": "279", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1113 (id 279), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). QB invoice date 03/01/2025 is before the period. Paid in full in QuickBooks."}, {"lf": false, "leg": "1114", "num": "1114-EM", "dt": "2025-03-01", "due": "2025-03-31", "ps": "2025-04-16", "pe": "2025-04-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "280", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1114 (id 280), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). QB invoice date 03/01/2025 is before the period. Paid in full in QuickBooks."}, {"lf": false, "leg": "1116", "num": "1116-EM", "dt": "2025-05-14", "due": "2025-05-29", "ps": "2025-05-01", "pe": "2025-05-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "282", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1116 (id 282), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1140", "num": "1140-EM", "dt": "2025-05-28", "due": "2025-06-27", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "313", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1140 (id 313), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1152", "num": "1152-EM", "dt": "2025-06-16", "due": "2025-07-16", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6062.1, "paid": 6062.1, "wo": 0.0, "st": "paid", "qid": "350", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1152 (id 350), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1190", "num": "1190-EM", "dt": "2025-07-31", "due": "2025-09-29", "ps": "2025-07-01", "pe": "2025-07-06", "tot": 1216.2, "paid": 1216.2, "wo": 0.0, "st": "paid", "qid": "749", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1190 (id 749), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1113-EM", "d": "Board & Care Services - MasterCare Recuperative, 04/06/2025-04/15/2025 (10 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 2020.7, "a": 2020.7, "ps": "2025-04-06", "pe": "2025-04-15"}, {"num": "1114-EM", "d": "Board & Care Services - MasterCare Recuperative, 04/16/2025-04/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-04-16", "pe": "2025-04-30"}, {"num": "1116-EM", "d": "Board & Care Services - MasterCare Recuperative, 05/01/2025-05/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-05-01", "pe": "2025-05-15"}, {"num": "1140-EM", "d": "Board & Care Services - MasterCare Recuperative, 05/16/2025-05/31/2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "1152-EM", "d": "Board & Care Services - MasterCare Recuperative, 06/01/2025-06/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "1152-EM", "d": "Board & Care Services - MasterCare Recuperative, 06/16/2025-06/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "1190-EM", "d": "Board & Care Services - MasterCare Recuperative, 07/01/2025-07/06/2025 (6 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 1216.2, "a": 1216.2, "ps": "2025-07-01", "pe": "2025-07-06"}]'::jsonb;
  j_pay jsonb := '[{"qb": "376", "num": "1113-EM", "a": 2020.7, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "382", "num": "1114-EM", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "381", "num": "1116-EM", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "393", "num": "1140-EM", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "878", "num": "1152-EM", "a": 6062.1, "d": "2025-08-18", "m": "ach", "ref": "", "n": ""}, {"qb": "1884", "num": "1190-EM", "a": 1216.2, "d": "2026-01-07", "m": "ach", "ref": "", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('2126c6f3c2f613b32cf63c7213701b64')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QuickBooks MasterCare Recuperative; private pay is already in the CRM). Added: MasterCare Recuperative 04/06/2025-07/06/2025 (1113, 1114, 1116, 1140, 1152, 1190). Not added: 1150 ($0.00) and credit memo 310 ($3,729.46 on private pay; question).',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 18594.22 or (v_out->>'pay_total')::numeric <> 18594.22
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18594.22 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18594.22 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person EM committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person EM skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := '33adb4fb-e4ef-465a-8483-41d81a08410a';
  v_res uuid := '7272f65f-4cf7-4a75-b0e6-c8603cd286f6';
  v_note uuid := '26f50823-b127-5ef6-bd46-32dfc2060173';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer MasterCare Recuperative';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-04-29", "e": "2025-07-31", "rt": "daily", "id": "a8dae89e-c9d4-53f7-ba72-3d390edc9212", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare Recuperative). MasterCare Recuperative; daily rate 202.07, 2025-04-29 to 2025-07-31. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1121", "num": "1121-HJ", "dt": "2025-05-14", "due": "2025-06-13", "ps": "2025-04-29", "pe": "2025-05-15", "tot": 3435.19, "paid": 3435.19, "wo": 0.0, "st": "paid", "qid": "287", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1121 (id 287), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1147", "num": "1147-HJ", "dt": "2025-05-28", "due": "2025-06-27", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "320", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1147 (id 320), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1155", "num": "1155-HJ", "dt": "2025-06-16", "due": "2025-07-16", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6062.1, "paid": 6062.1, "wo": 0.0, "st": "paid", "qid": "353", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1155 (id 353), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1186", "num": "1186-HJ", "dt": "2025-07-15", "due": "2025-08-14", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 6264.17, "paid": 6264.17, "wo": 0.0, "st": "paid", "qid": "745", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1186 (id 745), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1121-HJ", "d": "Board & Care Services - MasterCare Recuperative, 04/29/2025-05/15/2025 (17 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3435.19, "a": 3435.19, "ps": "2025-04-29", "pe": "2025-05-15"}, {"num": "1147-HJ", "d": "Board & Care Services - MasterCare Recuperative, 05/16/2025-05/31/2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "1155-HJ", "d": "Board & Care Services - MasterCare Recuperative, 06/01/2025-06/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "1155-HJ", "d": "Board & Care Services - MasterCare Recuperative, 06/16/2025-06/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "1186-HJ", "d": "Board & Care Services - MasterCare Recuperative, 07/01/2025-07/31/2025 (31 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 6264.17, "a": 6264.17, "ps": "2025-07-01", "pe": "2025-07-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "377", "num": "1121-HJ", "a": 3435.19, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "394", "num": "1147-HJ", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "875", "num": "1155-HJ", "a": 6062.1, "d": "2025-08-18", "m": "ach", "ref": "", "n": ""}, {"qb": "1728", "num": "1186-HJ", "a": 6264.17, "d": "2025-11-13", "m": "ach", "ref": "", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('cfffa352d29328556927e7718b8287d0')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QuickBooks MasterCare Recuperative). Added: MasterCare Recuperative 04/29/2025-07/31/2025 (1121, 1147, 1155, 1186).',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 18994.58 or (v_out->>'pay_total')::numeric <> 18994.58
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18994.58 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18994.58 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person HJ committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person HJ skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := '5f516ec3-d562-4c8f-8a35-c98fa92302da';
  v_note uuid := 'e1562390-5133-5868-a1cd-bfd97a8d24a1';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer 104 ("Salinas Valley")';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000.0, "s": "2025-07-29", "e": "2025-09-28", "rt": "monthly", "id": "998cb36f-2dc1-51a0-904e-67dc308aaaac", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 104 (\"Salinas Valley\")). Private Pay (Full); monthly rate 5,000.00, 2025-07-29 to 2025-09-28. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1270", "num": "1270-JL", "dt": "2025-08-29", "due": "2025-09-28", "ps": "2025-07-29", "pe": "2025-08-29", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1069", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1270 (id 1069), billed to Private Pay (Full), Legacy Lane Senior Living QuickBooks (fill-in B05). Billed to QB customer 104 \"Salinas Valley\" (no such payer in the CRM); recorded as Private Pay (Full), question. Paid in full in QuickBooks."}, {"lf": false, "leg": "1271", "num": "1271-JL", "dt": "2025-09-29", "due": "2025-10-29", "ps": "2025-08-30", "pe": "2025-09-28", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1070", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1271 (id 1070), billed to Private Pay (Full), Legacy Lane Senior Living QuickBooks (fill-in B05). Billed to QB customer 104 \"Salinas Valley\" (no such payer in the CRM); recorded as Private Pay (Full), question. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1270-JL", "d": "Board & Care Services - Salinas Valley, 07/29/2025-08/29/2025", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-07-29", "pe": "2025-08-29"}, {"num": "1271-JL", "d": "Board & Care Services - Salinas Valley, 08/30/2025-09/28/2025", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-08-30", "pe": "2025-09-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1192", "num": "1270-JL", "a": 5000.0, "d": "2025-10-24", "m": "check", "ref": "447538", "n": "check $10,000.00 for 1270 and 1271 (QB memo \"447838\")"}, {"qb": "1192", "num": "1271-JL", "a": 5000.0, "d": "2025-10-24", "m": "check", "ref": "447538", "n": "check $10,000.00 for 1270 and 1271 (QB memo \"447838\")"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('1eb16d99785f949c92a6afb7866aec0d')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QB customer 104 "Salinas Valley"). Added: 1270 (07/29-08/29/2025) and 1271 (08/30-09/28/2025), $5,000.00 each, recorded as Private Pay (Full), both paid by one $10,000.00 check. These periods are before the first CRM stay (10/08/2025); question.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 10000.0 or (v_out->>'pay_total')::numeric <> 10000.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 10000.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 10000.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JL committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JL skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := '95304dda-c77b-4dc9-a188-fd963e8a19f1';
  v_note uuid := '04b879b2-b3cc-5858-9128-aaa9e46c685a';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer MasterCare Recuperative and MasterCare Long-Term';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-07-02", "e": "2025-08-31", "rt": "daily", "id": "cf37bc33-7df7-527e-a7fc-6ed060c5e743", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare Recuperative and MasterCare Long-Term). MasterCare Recuperative; daily rate 202.07, 2025-07-02 to 2025-08-31. Ended; never billed by the CRM (fill-in B05)."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 6000.0, "s": "2025-09-01", "e": "2025-10-31", "rt": "monthly", "id": "9f7761a4-8248-5f9f-b4c0-21eff7b6a674", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare Recuperative and MasterCare Long-Term). MasterCare Long-Term; monthly rate 6,000.00, 2025-09-01 to 2025-10-31. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1191", "num": "1191-PR", "dt": "2025-07-18", "due": "2025-08-17", "ps": "2025-07-02", "pe": "2025-07-31", "tot": 6062.1, "paid": 6062.1, "wo": 0.0, "st": "paid", "qid": "750", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1191 (id 750), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1242", "num": "1242-PR", "dt": "2025-08-22", "due": "2025-09-21", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6264.17, "paid": 6264.17, "wo": 0.0, "st": "paid", "qid": "897", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1242 (id 897), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1250", "num": "1250-PR", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6000.0, "paid": 6000.0, "wo": 0.0, "st": "paid", "qid": "909", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1250 (id 909), billed to MasterCare Long-Term, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1262", "num": "1262-PR", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 6000.0, "paid": 6000.0, "wo": 0.0, "st": "paid", "qid": "928", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1262 (id 928), billed to MasterCare Long-Term, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1191-PR", "d": "Board & Care Services - MasterCare Recuperative, 07/02/2025-07/31/2025 (30 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 6062.1, "a": 6062.1, "ps": "2025-07-02", "pe": "2025-07-31"}, {"num": "1242-PR", "d": "Board & Care Services - MasterCare Recuperative, 08/01/2025-08/31/2025 (31 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 6264.17, "a": 6264.17, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "1250-PR", "d": "Board & Care Services - MasterCare Long-Term, Sep 2025", "ct": "room_and_board", "q": 1, "u": 6000.0, "a": 6000.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "1262-PR", "d": "Board & Care Services - MasterCare Long-Term, Oct 2025", "ct": "room_and_board", "q": 1, "u": 6000.0, "a": 6000.0, "ps": "2025-10-01", "pe": "2025-10-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1722", "num": "1191-PR", "a": 6062.1, "d": "2025-11-13", "m": "ach", "ref": "", "n": ""}, {"qb": "1891", "num": "1242-PR", "a": 6264.17, "d": "2026-01-07", "m": "ach", "ref": "", "n": ""}, {"qb": "1922", "num": "1250-PR", "a": 6000.0, "d": "2026-01-09", "m": "ach", "ref": "", "n": "ACH paid into acct 9090"}, {"qb": "1921", "num": "1262-PR", "a": 6000.0, "d": "2026-01-09", "m": "ach", "ref": "", "n": "ACH paid into acct 9090"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('81d400a4497ee025c1bb942553175fd5')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QuickBooks MasterCare). Added: MasterCare Recuperative 07/02/2025-08/31/2025 (1191, 1242) and MasterCare Long-Term Sep-Oct 2025 (1250, 1262, $6,000.00 each).',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 24326.27 or (v_out->>'pay_total')::numeric <> 24326.27
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 24326.27 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 24326.27 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 2, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 2}'::jsonb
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
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := '33adb4fb-e4ef-465a-8483-41d81a08410a';
  v_res uuid := 'eaf23407-edba-490f-bb01-83b317959251';
  v_note uuid := 'a8dee9a3-a562-569b-bc35-ff03ecb21399';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer MasterCare Recuperative';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2026-01-01", "e": "2026-03-30", "rt": "daily", "id": "aab0e26a-e2fb-5f62-9a72-ca286091fb9d", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare Recuperative). MasterCare Recuperative; daily rate 202.70, 2026-01-01 to 2026-03-30. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "117430", "num": "117430-SL", "dt": "2026-01-15", "due": "2026-03-01", "ps": "2026-01-01", "pe": "2026-01-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "1982", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117430 (id 1982), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,430)."}, {"lf": false, "leg": "117446", "num": "117446-SL", "dt": "2026-01-31", "due": "2026-03-17", "ps": "2026-01-16", "pe": "2026-01-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "2020", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117446 (id 2020), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,446)."}, {"lf": false, "leg": "117452", "num": "117452-SL", "dt": "2026-02-16", "due": "2026-04-02", "ps": "2026-02-01", "pe": "2026-02-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2203", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117452 (id 2203), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,452)."}, {"lf": false, "leg": "200", "num": "200-SL", "dt": "2026-02-28", "due": "2026-04-14", "ps": "2026-02-16", "pe": "2026-02-28", "tot": 2635.1, "paid": 2635.1, "wo": 0.0, "st": "paid", "qid": "2269", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 200 (id 2269), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "205", "num": "205-SL", "dt": "2026-03-15", "due": "2026-04-29", "ps": "2026-03-01", "pe": "2026-03-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2313", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 205 (id 2313), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "242", "num": "242-SL", "dt": "2026-03-31", "due": "2026-04-30", "ps": "2026-03-16", "pe": "2026-03-30", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2368", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 242 (id 2368), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "117430-SL", "d": "Board & Care Services - MasterCare Recuperative, 01/01/2026-01/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-01-01", "pe": "2026-01-15"}, {"num": "117446-SL", "d": "Board & Care Services - MasterCare Recuperative, 01/16/2026-01/31/2026 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2026-01-16", "pe": "2026-01-31"}, {"num": "117452-SL", "d": "Board & Care Services - MasterCare Recuperative, 02/01/2026-02/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-02-01", "pe": "2026-02-15"}, {"num": "200-SL", "d": "Board & Care Services - MasterCare Recuperative, 02/16/2026-02/28/2026 (13 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 2635.1, "a": 2635.1, "ps": "2026-02-16", "pe": "2026-02-28"}, {"num": "205-SL", "d": "Board & Care Services - MasterCare Recuperative, 03/01/2026-03/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-03-01", "pe": "2026-03-15"}, {"num": "242-SL", "d": "Board & Care Services - MasterCare Recuperative, 03/16/2026-03/30/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-03-16", "pe": "2026-03-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2282", "num": "117430-SL", "a": 3040.5, "d": "2026-03-06", "m": "ach", "ref": "", "n": "MasterCare payment $7,496.12 for 117407 (held), 117430 and 117446, received in the Vita Bella bank 03/04/2026 (QB \"Due From - Other LLC''s\"); not recorded in Vita Bella''s CRM"}, {"qb": "2282", "num": "117446-SL", "a": 3243.2, "d": "2026-03-06", "m": "ach", "ref": "", "n": "MasterCare payment $7,496.12 for 117407 (held), 117430 and 117446, received in the Vita Bella bank 03/04/2026 (QB \"Due From - Other LLC''s\"); not recorded in Vita Bella''s CRM"}, {"qb": "2532", "num": "117452-SL", "a": 3040.5, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}, {"qb": "2531", "num": "200-SL", "a": 2635.1, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}, {"qb": "2534", "num": "205-SL", "a": 3040.5, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}, {"qb": "2537", "num": "242-SL", "a": 3040.5, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('a54b9a22e584f2f99ec60942db72b4ad')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QuickBooks MasterCare Recuperative). Added: MasterCare Recuperative 01/01/2026-03/30/2026 (117430, 117446, 117452, 200, 205, 242). HELD, not imported (question): 117407 (12/26-12/31/2025, $1,212.42) and its $1,212.42 share of QB payment 2282, because the Vita Bella (LLC-0010) record bills and records paid the same days.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 18040.3 or (v_out->>'pay_total')::numeric <> 18040.3
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18040.3 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18040.3 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SL committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SL skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := '5207f242-2690-4861-ad14-7e901f79f191';
  v_note uuid := '63e0100f-9103-561a-b370-36d5c22eba8e';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer MasterCare Recuperative and private pay';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-09-01", "e": "2025-11-15", "rt": "daily", "id": "6c67eee6-7761-5d40-b78e-de60c49c54c2", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare Recuperative and private pay). MasterCare Recuperative; daily rate 202.70, 2025-09-01 to 2025-11-15. Ended; never billed by the CRM (fill-in B05)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1221.3, "s": "2025-11-01", "e": "2025-12-31", "rt": "monthly", "id": "b73c51d1-b92d-56c8-ac1b-58b4a67ba24e", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare Recuperative and private pay). Private Pay (Resident''s Portion); monthly rate 1,221.30, 2025-11-01 to 2025-12-31. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1292", "num": "1292-SS", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6081.0, "paid": 6081.0, "wo": 0.0, "st": "paid", "qid": "1157", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1292 (id 1157), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Billed from 09/01/2025; the CRM move-in is 09/17/2025. Paid in full in QuickBooks."}, {"lf": false, "leg": "1302", "num": "1302-SS", "dt": "2025-10-15", "due": "2025-12-14", "ps": "2025-10-01", "pe": "2025-10-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "1172", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1302 (id 1172), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1321", "num": "1321-SS", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-16", "pe": "2025-10-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "1656", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1321 (id 1656), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1334", "num": "1334-SS", "dt": "2025-11-15", "due": "2026-01-14", "ps": "2025-11-01", "pe": "2025-11-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "1737", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1334 (id 1737), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1323", "num": "1323-SS", "dt": "2025-11-04", "due": "2025-11-19", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1221.3, "paid": 1221.3, "wo": 0.0, "st": "paid", "qid": "1700", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1323 (id 1700), billed to Private Pay (Resident''s Portion), Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1368", "num": "1368-SS", "dt": "2025-12-01", "due": "2025-12-16", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1221.3, "paid": 1221.3, "wo": 0.0, "st": "paid", "qid": "1778", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1368 (id 1778), billed to Private Pay (Resident''s Portion), Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1292-SS", "d": "Board & Care Services - MasterCare Recuperative, 09/01/2025-09/30/2025 (30 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6081.0, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "1302-SS", "d": "Board & Care Services - MasterCare Recuperative, 10/01/2025-10/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-10-01", "pe": "2025-10-15"}, {"num": "1321-SS", "d": "Board & Care Services - MasterCare Recuperative, 10/16/2025-10/31/2025 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-10-16", "pe": "2025-10-31"}, {"num": "1334-SS", "d": "Board & Care Services - MasterCare Recuperative, 11/01/2025-11/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-11-01", "pe": "2025-11-15"}, {"num": "1323-SS", "d": "Board & Care Services - Resident portion, Nov 2025", "ct": "room_and_board", "q": 1, "u": 1221.3, "a": 1221.3, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "1368-SS", "d": "Board & Care Services - Resident portion, Dec 2025", "ct": "room_and_board", "q": 1, "u": 1221.3, "a": 1221.3, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1893", "num": "1292-SS", "a": 6081.0, "d": "2026-01-07", "m": "ach", "ref": "", "n": ""}, {"qb": "1894", "num": "1302-SS", "a": 3040.5, "d": "2026-01-07", "m": "ach", "ref": "", "n": ""}, {"qb": "1892", "num": "1321-SS", "a": 3243.2, "d": "2026-01-07", "m": "ach", "ref": "", "n": ""}, {"qb": "1895", "num": "1334-SS", "a": 3040.5, "d": "2026-01-07", "m": "ach", "ref": "", "n": ""}, {"qb": "1704", "num": "1323-SS", "a": 1221.3, "d": "2025-11-04", "m": "credit_card", "ref": "", "n": "QuickBooks Payments, payment ID 791728"}, {"qb": "1781", "num": "1368-SS", "a": 1221.3, "d": "2025-12-02", "m": "cash", "ref": "", "n": "cash $1,222.00 handed to staff; $0.70 applied in QuickBooks to 117389 (already in the CRM)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('1b5b6c7352770d66c1198443bbb314c0')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QuickBooks MasterCare Recuperative and private pay). Added: MasterCare Recuperative 09/01/2025-11/15/2025 (1292, 1302, 1321, 1334; 1292 bills from 09/01 while the CRM move-in is 09/17, question) and resident portion Nov-Dec 2025 (1323, 1368, $1,221.30 each). HELD, not imported (question): 1369 (MasterCare Recuperative 11/16-11/30/2025, $3,040.50) and QB payment 1896, because 289-SSOL (MasterCare Long-Term from 11/26/2025) overlaps 11/26-11/30.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 17847.8 or (v_out->>'pay_total')::numeric <> 17847.8
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 17847.8 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 17847.8 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SS committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SS skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B05';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'ebf47aef-5504-4508-885a-2b23a82b0018';
  v_res uuid := '665071c1-50e9-47dc-ab8a-8e8ac7fd8683';
  v_note uuid := '753f8faf-14c2-5926-8ce5-600705fb4a9a';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Legacy Lane Senior Living QB customer MasterCare and private pay';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2026-01-12", "e": "2026-03-31", "rt": "daily", "id": "e354bc2e-2a93-5842-b14e-c7a0d39646fd", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare and private pay). MasterCare Recuperative; daily rate 202.70, 2026-01-12 to 2026-03-31. Ended; never billed by the CRM (fill-in B05)."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 216.66, "s": "2026-04-13", "e": "2026-04-30", "rt": "daily", "id": "71437c35-3076-5e42-9494-126d7d9f59c9", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare and private pay). MasterCare Long-Term; daily rate 216.66, 2026-04-13 to 2026-04-30. Ended; never billed by the CRM (fill-in B05)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1494.0, "s": "2026-05-01", "e": "2026-05-31", "rt": "monthly", "id": "e01a375d-ce64-596c-9699-71d34da6e2a9", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer MasterCare and private pay). Private Pay (Resident''s Portion); monthly rate 1,494.00, 2026-05-01 to 2026-05-31. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "117413", "num": "117413-FM", "dt": "2026-01-31", "due": "2026-03-17", "ps": "2026-01-12", "pe": "2026-01-31", "tot": 4054.0, "paid": 4054.0, "wo": 0.0, "st": "paid", "qid": "1965", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117413 (id 1965), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,413)."}, {"lf": false, "leg": "117450", "num": "117450-FM", "dt": "2026-02-16", "due": "2026-04-02", "ps": "2026-02-01", "pe": "2026-02-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2201", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 117450 (id 2201), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks. QuickBooks shows the number with commas (117,450)."}, {"lf": false, "leg": "198", "num": "198-FM", "dt": "2026-03-02", "due": "2026-04-16", "ps": "2026-02-16", "pe": "2026-02-28", "tot": 2635.1, "paid": 2635.1, "wo": 0.0, "st": "paid", "qid": "2267", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 198 (id 2267), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "204", "num": "204-FM", "dt": "2026-03-15", "due": "2026-04-29", "ps": "2026-03-01", "pe": "2026-03-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2312", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 204 (id 2312), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "241", "num": "241-FM", "dt": "2026-03-31", "due": "2026-04-30", "ps": "2026-03-16", "pe": "2026-03-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "2367", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 241 (id 2367), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "286", "num": "286-FM", "dt": "2026-04-30", "due": "2026-06-14", "ps": "2026-04-13", "pe": "2026-04-30", "tot": 3899.88, "paid": 3899.88, "wo": 0.0, "st": "paid", "qid": "2460", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 286 (id 2460), billed to MasterCare Long-Term, Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "290", "num": "290-FM", "dt": "2026-05-11", "due": "2026-05-11", "ps": "2026-05-01", "pe": "2026-05-31", "tot": 1494.0, "paid": 1494.0, "wo": 0.0, "st": "paid", "qid": "2469", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 290 (id 2469), billed to Private Pay (Resident''s Portion), Legacy Lane Senior Living QuickBooks (fill-in B05). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "117413-FM", "d": "Board & Care Services - MasterCare Recuperative, 01/12/2026-01/31/2026 (20 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 4054.0, "a": 4054.0, "ps": "2026-01-12", "pe": "2026-01-31"}, {"num": "117450-FM", "d": "Board & Care Services - MasterCare Recuperative, 02/01/2026-02/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-02-01", "pe": "2026-02-15"}, {"num": "198-FM", "d": "Board & Care Services - MasterCare Recuperative, 02/16/2026-02/28/2026 (13 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 2635.1, "a": 2635.1, "ps": "2026-02-16", "pe": "2026-02-28"}, {"num": "204-FM", "d": "Board & Care Services - MasterCare Recuperative, 03/01/2026-03/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-03-01", "pe": "2026-03-15"}, {"num": "241-FM", "d": "Board & Care Services - MasterCare Recuperative, 03/16/2026-03/31/2026 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2026-03-16", "pe": "2026-03-31"}, {"num": "286-FM", "d": "Board & Care Services - MasterCare Long-Term, 04/13/2026-04/30/2026 (18 days x $216.66)", "ct": "room_and_board", "q": 1, "u": 3899.88, "a": 3899.88, "ps": "2026-04-13", "pe": "2026-04-30"}, {"num": "290-FM", "d": "Board & Care Services - Resident portion, May 2026", "ct": "room_and_board", "q": 1, "u": 1494.0, "a": 1494.0, "ps": "2026-05-01", "pe": "2026-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2294", "num": "117413-FM", "a": 4054.0, "d": "2026-03-06", "m": "ach", "ref": "", "n": "MasterCare payment $4,054.00 for 117413, received in the Vita Bella bank 03/04/2026 (QB \"Due From - Other LLC''s\"); not recorded in Vita Bella''s CRM"}, {"qb": "2533", "num": "117450-FM", "a": 3040.5, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}, {"qb": "2530", "num": "198-FM", "a": 2635.1, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}, {"qb": "2536", "num": "204-FM", "a": 3040.5, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}, {"qb": "2539", "num": "241-FM", "a": 3243.2, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}, {"qb": "2540", "num": "286-FM", "a": 3899.88, "d": "2026-05-28", "m": "ach", "ref": "", "n": "Bill.com"}, {"qb": "2472", "num": "290-FM", "a": 1494.0, "d": "2026-05-13", "m": "check", "ref": "1418277", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('5ee78008e830c4b98c8a1d9b170073d0')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 3 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 3 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1077-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1091-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1099-MB' and a.resident_id='e8bd5ce6-85e9-4093-93b7-0ff0beb65c16') and not (a.number='1113-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1114-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1114-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1116-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1116-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1118-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1121-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1121-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1140-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='1140-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1142-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1142-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1147-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1152-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1152-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1153-RN' and a.resident_id='e54bb516-6b1f-478b-83bd-c0bfb7b22288') and not (a.number='1153-MV' and a.resident_id='1beffff7-6c1f-4f5e-97c3-ca5ab8061232') and not (a.number='1153-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1155-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='198-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='198-CAM' and a.resident_id='bb9c2829-8587-4a70-8915-52fc86bc5a75') and not (a.number='198-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='200-DC' and a.resident_id='66f57004-45f4-4029-a64e-ac781e739490') and not (a.number='200-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='200-EM' and a.resident_id='ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8') and not (a.number='200-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='204-DO' and a.resident_id='1db26b1b-fe3a-4df6-9e6a-57bbb0c6134d') and not (a.number='204-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='204-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='204-SS' and a.resident_id='ac5bb056-e704-4d0b-b246-44c7194f4795') and not (a.number='205-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='205-JJ' and a.resident_id='232954fc-d26e-40de-b57c-6e6c67ddbcbb') and not (a.number='0241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='241-JS' and a.resident_id='c07d06d1-07ef-4873-850f-5e1a456c95a6') and not (a.number='241-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='242-HV' and a.resident_id='9e01f3f4-1b14-480b-9b48-e446f0ff7020') and not (a.number='0242-DF' and a.resident_id='c5d35b1f-241c-4192-b55f-98b0c749c8de') and not (a.number='242-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='242-JZ' and a.resident_id='b4462067-72cc-45a5-8a32-a41c4d72797d') and not (a.number='286-JW' and a.resident_id='4e959a76-de9b-42ea-819f-0dd4fabc81a8') and not (a.number='286-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='290-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0006; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QuickBooks MasterCare and private pay). Added: MasterCare Recuperative 01/12/2026-03/31/2026 (117413, 117450, 198, 204, 241), MasterCare Long-Term 04/13-04/30/2026 (286) and resident portion May 2026 (290, $1,494.00). Not added (question): QB payment 2590 (06/05/2026, $1,494.00, check 1419411, "split check", unapplied in QuickBooks), a second payment for the same portion.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 21407.18 or (v_out->>'pay_total')::numeric <> 21407.18
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 21407.18 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 21407.18 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 3
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 5, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 1, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person FM committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person FM skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
