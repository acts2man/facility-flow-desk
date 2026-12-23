-- QuickBooks legacy import, Legacy Lane Senior Living (CRM LLC-0006). Batch QB-LEGACY-2026-12-LLC0006-P3-B06: BILLING-ONLY.
-- Migration version stamp: 20261222114100.
-- Four people who ALREADY exist in the CRM under another company (their current stay there is not touched). The existing
-- resident is reused (fixed id AND name fingerprint, md5 of the lower-case name; no name is written here); no resident row is
-- created or changed. Each block adds ONE ended stay (history only, is_current false, LLC-0006, home #28, discharge reason
-- other), ended historical billing profiles (never billed, recurring off), one internal note, and the QuickBooks invoices and
-- payments (llc_id LLC-0006). No assignment, bed, occupancy, next_invoice_date or recurring setting is written.
--   person JK: 9 invoices $23,238.05 (9 lines), 12 payment rows $23,238.05, 0 write-offs $0.00, 1 ended profiles, 1 ended stay, open balance $0.00.
--   person JWR: 3 invoices $6,127.13 (3 lines), 3 payment rows $6,127.13, 0 write-offs $0.00, 2 ended profiles, 1 ended stay, open balance $0.00.
--   person MG: 4 invoices $12,326.27 (4 lines), 4 payment rows $12,326.27, 0 write-offs $0.00, 1 ended profiles, 1 ended stay, open balance $0.00.
--   person SP: 3 invoices $3,652.54 (3 lines), 3 payment rows $3,652.54, 0 write-offs $0.00, 2 ended profiles, 1 ended stay, open balance $0.00.
-- Held (not imported, see REPORT.md, LN-Q61): QB 1049 and 1068 and their payments 1724 and 1725 (person JM; the same days are
-- already billed and paid in another company). Skipped: QB 1022 (cancelled by credit memo 143) and voided / $0 QuickBooks rows.
-- Guards (each block is all-or-nothing): the stay id already existing (makes a re-run a no-op); invoice number / bare QB number /
-- legacy number in ANY company and ANY status (commas, spaces, leading zeros ignored; only the listed rows of other people in
-- other companies that share a QB number are exempt); a CRM invoice of the same person, same payer TYPE (MasterCare / private)
-- and an overlapping period (any company, not void); an existing QuickBooks payment id (as qb_payment_id, or as a same-amount
-- reference number) in LLC-0006, or a payment with the same reference and date; any post-check mismatch (incl. the new stay
-- not current, current stays and assignments unchanged); and a checksum of every row the person already has (resident, stays,
-- profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations) taken
-- before and after the block, which must match. The payment trigger refreshes last_activity_at on an open collection case of
-- the same person; the block puts the old value back. A failed block rolls back with a WARNING (never fails the deploy).
-- Attribution: System. Nothing here bills, schedules or emails. Proof: b06/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B06';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := '172af75c-1aac-4b58-84b0-531403a477c7';
  v_note uuid := '1c85fe09-aac3-5a76-b235-976857b3c892';
  v_stay uuid := '0b9f5a8b-4d84-510f-b609-a8c165c6efb1';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; g0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (billing-only B06) | Legacy Lane Senior Living QB customer 23';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-02-08", "e": "2025-06-03", "rt": "daily", "id": "50aa443c-19fd-554c-949f-0c1691355065", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 23). MasterCare Recuperative; daily rate 202.07, 2025-02-08 to 2025-06-03. Ended; never billed by the CRM (billing-only B06)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1026", "num": "1026-JK", "dt": "2025-02-12", "due": "2025-02-27", "ps": "2025-02-08", "pe": "2025-02-15", "tot": 1616.56, "paid": 1616.56, "wo": 0.0, "st": "paid", "qid": "138", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1026 (id 138), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1033", "num": "1033-JK", "dt": "2025-02-28", "due": "2025-03-15", "ps": "2025-02-16", "pe": "2025-02-28", "tot": 2626.91, "paid": 2626.91, "wo": 0.0, "st": "paid", "qid": "149", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1033 (id 149), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1051", "num": "1051-JK", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-01", "pe": "2025-03-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "171", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1051 (id 171), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1067", "num": "1067-JK", "dt": "2025-03-30", "due": "2025-04-14", "ps": "2025-03-16", "pe": "2025-03-30", "tot": 2828.98, "paid": 2828.98, "wo": 0.0, "st": "paid", "qid": "189", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1067 (id 189), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1092", "num": "1092-JK", "dt": "2025-04-15", "due": "2025-05-15", "ps": "2025-03-31", "pe": "2025-04-15", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "217", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1092 (id 217), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1100", "num": "1100-JK", "dt": "2025-04-30", "due": "2025-05-30", "ps": "2025-04-16", "pe": "2025-04-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "229", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1100 (id 229), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1119", "num": "1119-JK", "dt": "2025-05-14", "due": "2025-05-29", "ps": "2025-05-01", "pe": "2025-05-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "285", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1119 (id 285), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1145", "num": "1145-JK", "dt": "2025-05-28", "due": "2025-06-27", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "318", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1145 (id 318), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1174", "num": "1174-JK", "dt": "2025-06-24", "due": "2025-08-23", "ps": "2025-06-01", "pe": "2025-06-03", "tot": 606.21, "paid": 606.21, "wo": 0.0, "st": "paid", "qid": "408", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1174 (id 408), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). QB memo \"Final Billing\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1026-JK", "d": "Board & Care Services - MasterCare Recuperative, 8 days at $202.07, 2025-02-08 to 2025-02-15", "ct": "room_and_board", "q": 1, "u": 1616.56, "a": 1616.56, "ps": "2025-02-08", "pe": "2025-02-15"}, {"num": "1033-JK", "d": "Board & Care Services - MasterCare Recuperative, 13 days at $202.07, 2025-02-16 to 2025-02-28", "ct": "room_and_board", "q": 1, "u": 2626.91, "a": 2626.91, "ps": "2025-02-16", "pe": "2025-02-28"}, {"num": "1051-JK", "d": "Board & Care Services - MasterCare Recuperative, 15 days at $202.07, 2025-03-01 to 2025-03-15", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-01", "pe": "2025-03-15"}, {"num": "1067-JK", "d": "Board & Care Services - MasterCare Recuperative, 14 days at $202.07, 2025-03-16 to 2025-03-30", "ct": "room_and_board", "q": 1, "u": 2828.98, "a": 2828.98, "ps": "2025-03-16", "pe": "2025-03-30"}, {"num": "1092-JK", "d": "Board & Care Services - MasterCare Recuperative, 16 days at $202.07, 2025-03-31 to 2025-04-15", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-03-31", "pe": "2025-04-15"}, {"num": "1100-JK", "d": "Board & Care Services - MasterCare Recuperative, 15 days at $202.07, 2025-04-16 to 2025-04-30", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-04-16", "pe": "2025-04-30"}, {"num": "1119-JK", "d": "Board & Care Services - MasterCare Recuperative, 15 days at $202.07, 2025-05-01 to 2025-05-15", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-05-01", "pe": "2025-05-15"}, {"num": "1145-JK", "d": "Board & Care Services - MasterCare Recuperative, 16 days at $202.07, 2025-05-16 to 2025-05-31", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "1174-JK", "d": "Board & Care Services - MasterCare Recuperative, 3 days at $202.07, 2025-06-01 to 2025-06-03", "ct": "room_and_board", "q": 1, "u": 606.21, "a": 606.21, "ps": "2025-06-01", "pe": "2025-06-03"}]'::jsonb;
  j_pay jsonb := '[{"qb": "276", "num": "1033-JK", "a": 2424.84, "d": "2025-05-06", "m": "ach", "ref": "", "n": "QB payment 276 ($12,922.48 ACH) split over 1033, 1092, 1026, 1051, 1067"}, {"qb": "276", "num": "1092-JK", "a": 3223.12, "d": "2025-05-06", "m": "ach", "ref": "", "n": "QB payment 276 ($12,922.48 ACH), part"}, {"qb": "276", "num": "1026-JK", "a": 1414.49, "d": "2025-05-06", "m": "ach", "ref": "", "n": "QB payment 276 ($12,922.48 ACH), part"}, {"qb": "276", "num": "1051-JK", "a": 3031.05, "d": "2025-05-06", "m": "ach", "ref": "", "n": "QB payment 276 ($12,922.48 ACH), part"}, {"qb": "276", "num": "1067-JK", "a": 2828.98, "d": "2025-05-06", "m": "ach", "ref": "", "n": "QB payment 276 ($12,922.48 ACH), part"}, {"qb": "335", "num": "1026-JK", "a": 202.07, "d": "2025-06-09", "m": "ach", "ref": "", "n": ""}, {"qb": "336", "num": "1033-JK", "a": 202.07, "d": "2025-06-09", "m": "ach", "ref": "", "n": ""}, {"qb": "337", "num": "1092-JK", "a": 10.0, "d": "2025-06-09", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "405", "num": "1119-JK", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "406", "num": "1145-JK", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "407", "num": "1100-JK", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "1716", "num": "1174-JK", "a": 606.21, "d": "2025-11-13", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('aa3cd8aaaf46565357afdd4c7858bd7f')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1011-VH' and a.resident_id='5db23fd0-00c5-5fab-9451-4e83bd4c45e2') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-PH' and a.resident_id='db0eaf34-d7d1-58d4-89ea-261c703f6684') and not (a.number='1015-EY' and a.resident_id='d663498e-ba3d-512e-adca-7583ea689126') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1016-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1016-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1016-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1025-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1025-EM' and a.resident_id='aaef7819-fdd4-5993-bc57-495f031c22f3') and not (a.number='1025-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1026-MC' and a.resident_id='81fed4f9-34db-4ed9-ac3c-5287f960d537') and not (a.number='1026-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1026-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1026-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1027-EBS' and a.resident_id='4b3961a2-9f1c-4b10-8215-a0374cb2d291') and not (a.number='1027-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1035-DE' and a.resident_id='5c2ed18f-53d5-47b0-8273-f1af54fb5311') and not (a.number='1035-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1035-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1051-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1051-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1063-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1064-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1067-JL' and a.resident_id='e39c64ef-ba7f-492e-b296-20ebed86141b') and not (a.number='1067-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1092-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1092-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1100-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1100-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1119-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1119-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1145-ET' and a.resident_id='e0f325f4-cfbe-492d-bef0-8e9bd7e47b2a') and not (a.number='1145-DW' and a.resident_id='37c138b6-9f3e-4be1-8259-a2543801a0a2') and not (a.number='1174-0RS' and a.resident_id='ed450ad8-5319-4bee-a13d-0c2faa018fe0'))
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
  select count(*) into g0 from assignment where resident_id=v_res;
  select count(*) into v_sn from resident_stay where resident_id=v_res and id<>v_stay;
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, (select coalesce(max(stay_number),0)+1 from resident_stay where resident_id=v_res), '2025-02-08', '2025-06-03', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, home #28 - QuickBooks does not name the home). Billing-only stay, history only (not current). QuickBooks customer note: date of admission 02/08/2025, moved out 6/3. Legacy Lane QuickBooks billed 2025-02-08 to 2025-06-03. Batch QB-LEGACY-2026-12-LLC0006-P3-B06.');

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06 (imported 12/22/2026)

Billing-only fill-in B06 (QB customer 23). MasterCare Recuperative at $202.07 a day, 02/08/2025 to 06/03/2025 (9 invoices, all paid in QuickBooks). QuickBooks does not name the home; recorded at home #28. The current stay in another company is unchanged.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id<>v_stay) = v_sn,
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current,'fac',facility_id) from resident_stay where id=v_stay),
    'new_assignments', (select count(*) from assignment where resident_id=v_res)-g0,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 9 or (v_out->>'inv_total')::numeric <> 23238.05 or (v_out->>'pay_total')::numeric <> 23238.05
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 23238.05 or (v_out->>'line_count')::int <> 9 or (v_out->>'pay_count')::int <> 12
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'stay'->>'current')::boolean or (v_out->'stay'->>'llc') is distinct from v_llc or (v_out->>'new_assignments')::int <> 0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 23238.05 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 9}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JK committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JK skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B06';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := 'f221261a-faed-41bc-a2f2-5ab201937b4d';
  v_note uuid := '99fdec69-ad75-5011-b079-f006dd39d746';
  v_stay uuid := 'c18b8d37-e700-59df-83c9-03e07eec48f6';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; g0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (billing-only B06) | Legacy Lane Senior Living QB customer 18 and 63';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-02-05", "e": "2025-02-23", "rt": "daily", "id": "cdb51d3f-4886-5b45-bc3e-76f5e45f3831", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 18 and 63). MasterCare Recuperative; daily rate 202.07, 2025-02-05 to 2025-02-23. Ended; never billed by the CRM (billing-only B06)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1143.9, "s": "2025-07-01", "e": "2025-08-31", "rt": "monthly", "id": "e090533d-ef21-5080-bafd-4b006864ea4a", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 18 and 63). Private Pay (Resident''s Portion); monthly rate 1,143.90, 2025-07-01 to 2025-08-31. Ended; never billed by the CRM (billing-only B06)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1027", "num": "1027-JWR", "dt": "2025-02-15", "due": "2025-03-02", "ps": "2025-02-05", "pe": "2025-02-23", "tot": 3839.33, "paid": 3839.33, "wo": 0.0, "st": "paid", "qid": "140", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1027 (id 140), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1205", "num": "1205-JWR", "dt": "2025-06-23", "due": "2025-07-01", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 1143.9, "paid": 1143.9, "wo": 0.0, "st": "paid", "qid": "765", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1205 (id 765), billed to Private Pay (Resident''s Portion), Legacy Lane Senior Living QuickBooks (billing-only B06). QB customer note: transitioned 06/23/25, private pay $1,143.90. See LN-Q63. Paid in full in QuickBooks."}, {"lf": false, "leg": "1206", "num": "1206-JWR", "dt": "2025-07-20", "due": "2025-08-04", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 1143.9, "paid": 1143.9, "wo": 0.0, "st": "paid", "qid": "766", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1206 (id 766), billed to Private Pay (Resident''s Portion), Legacy Lane Senior Living QuickBooks (billing-only B06). See LN-Q63. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1027-JWR", "d": "Board & Care Services - MasterCare Recuperative, 19 days at $202.07, 2025-02-05 to 2025-02-23", "ct": "room_and_board", "q": 1, "u": 3839.33, "a": 3839.33, "ps": "2025-02-05", "pe": "2025-02-23"}, {"num": "1205-JWR", "d": "Board & Care Services - Resident portion, Jul 2025", "ct": "room_and_board", "q": 1, "u": 1143.9, "a": 1143.9, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "1206-JWR", "d": "Board & Care Services - Resident portion, Aug 2025", "ct": "room_and_board", "q": 1, "u": 1143.9, "a": 1143.9, "ps": "2025-08-01", "pe": "2025-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1705", "num": "1027-JWR", "a": 3839.33, "d": "2025-08-18", "m": "ach", "ref": "", "n": ""}, {"qb": "2332", "num": "1205-JWR", "a": 1143.9, "d": "2025-07-07", "m": "check", "ref": "", "n": "check number not recorded in QuickBooks; entered in QuickBooks 2026-03-24"}, {"qb": "1246", "num": "1206-JWR", "a": 1143.9, "d": "2025-10-17", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('7cf63ec3f264c83722a95c3cd5654535')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1011-VH' and a.resident_id='5db23fd0-00c5-5fab-9451-4e83bd4c45e2') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-PH' and a.resident_id='db0eaf34-d7d1-58d4-89ea-261c703f6684') and not (a.number='1015-EY' and a.resident_id='d663498e-ba3d-512e-adca-7583ea689126') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1016-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1016-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1016-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1025-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1025-EM' and a.resident_id='aaef7819-fdd4-5993-bc57-495f031c22f3') and not (a.number='1025-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1026-MC' and a.resident_id='81fed4f9-34db-4ed9-ac3c-5287f960d537') and not (a.number='1026-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1026-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1026-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1027-EBS' and a.resident_id='4b3961a2-9f1c-4b10-8215-a0374cb2d291') and not (a.number='1027-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1035-DE' and a.resident_id='5c2ed18f-53d5-47b0-8273-f1af54fb5311') and not (a.number='1035-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1035-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1051-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1051-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1063-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1064-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1067-JL' and a.resident_id='e39c64ef-ba7f-492e-b296-20ebed86141b') and not (a.number='1067-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1092-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1092-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1100-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1100-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1119-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1119-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1145-ET' and a.resident_id='e0f325f4-cfbe-492d-bef0-8e9bd7e47b2a') and not (a.number='1145-DW' and a.resident_id='37c138b6-9f3e-4be1-8259-a2543801a0a2') and not (a.number='1174-0RS' and a.resident_id='ed450ad8-5319-4bee-a13d-0c2faa018fe0'))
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
  select count(*) into g0 from assignment where resident_id=v_res;
  select count(*) into v_sn from resident_stay where resident_id=v_res and id<>v_stay;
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, (select coalesce(max(stay_number),0)+1 from resident_stay where resident_id=v_res), '2025-02-05', '2025-02-23', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, home #28 - QuickBooks does not name the home). Billing-only stay, history only (not current). QuickBooks customer note: date of admission 02/05/2025, moved to Legacy Senior 02/23/2025. Legacy Lane also billed his resident portion for Jul and Aug 2025 (question LN-Q63). Legacy Lane QuickBooks billed 2025-02-05 to 2025-08-31. Batch QB-LEGACY-2026-12-LLC0006-P3-B06.');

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06 (imported 12/22/2026)

Billing-only fill-in B06 (QB customers 18 and 63). MasterCare Recuperative 02/05/2025 to 02/23/2025 (1027, 19 days, $3,839.33) and resident portion Jul and Aug 2025 ($1,143.90 each, 1205 and 1206), all paid in QuickBooks. The Jul/Aug resident portion was billed and paid in Legacy Lane while he lived at the Legacy Senior home (LN-Q63). QuickBooks does not name the home; recorded at home #28. The current stay in another company is unchanged.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id<>v_stay) = v_sn,
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current,'fac',facility_id) from resident_stay where id=v_stay),
    'new_assignments', (select count(*) from assignment where resident_id=v_res)-g0,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 6127.13 or (v_out->>'pay_total')::numeric <> 6127.13
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 6127.13 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'stay'->>'current')::boolean or (v_out->'stay'->>'llc') is distinct from v_llc or (v_out->>'new_assignments')::int <> 0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 6127.13 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 1, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JWR committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JWR skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B06';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := '43756b59-d42a-4d06-8839-e7cfac2a9c48';
  v_note uuid := '68c134e7-5a25-5410-9af2-5c1b685ffa10';
  v_stay uuid := 'e89d3fdd-0ece-5566-b301-37cfc282b73a';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; g0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (billing-only B06) | Legacy Lane Senior Living QB customer 22';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-01-28", "e": "2025-03-30", "rt": "daily", "id": "15239fe4-ffef-5afe-b4d1-5d1c5730c392", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 22). MasterCare Recuperative; daily rate 202.07, 2025-01-28 to 2025-03-30. Ended; never billed by the CRM (billing-only B06)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1025", "num": "1025-MG", "dt": "2025-01-28", "due": "2025-02-15", "ps": "2025-01-28", "pe": "2025-02-15", "tot": 3839.33, "paid": 3839.33, "wo": 0.0, "st": "paid", "qid": "137", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1025 (id 137), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Paid in full in QuickBooks."}, {"lf": false, "leg": "1035", "num": "1035-MG", "dt": "2025-02-28", "due": "2025-03-15", "ps": "2025-02-16", "pe": "2025-02-28", "tot": 2424.84, "paid": 2424.84, "wo": 0.0, "st": "paid", "qid": "151", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1035 (id 151), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). QB bills 12 days for 02/16-02/28. Paid in full in QuickBooks."}, {"lf": false, "leg": "1063", "num": "1063-MG", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-01", "pe": "2025-03-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "183", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1063 (id 183), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Covers days after the 3/11/2025 move (LN-Q62). Paid in full in QuickBooks."}, {"lf": false, "leg": "1064", "num": "1064-MG", "dt": "2025-03-30", "due": "2025-04-14", "ps": "2025-03-16", "pe": "2025-03-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "184", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1064 (id 184), billed to MasterCare Recuperative, Legacy Lane Senior Living QuickBooks (billing-only B06). Covers days after the 3/11/2025 move (LN-Q62). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1025-MG", "d": "Board & Care Services - MasterCare Recuperative, 19 days at $202.07, 2025-01-28 to 2025-02-15", "ct": "room_and_board", "q": 1, "u": 3839.33, "a": 3839.33, "ps": "2025-01-28", "pe": "2025-02-15"}, {"num": "1035-MG", "d": "Board & Care Services - MasterCare Recuperative, 12 days at $202.07, 2025-02-16 to 2025-02-28", "ct": "room_and_board", "q": 1, "u": 2424.84, "a": 2424.84, "ps": "2025-02-16", "pe": "2025-02-28"}, {"num": "1063-MG", "d": "Board & Care Services - MasterCare Recuperative, 15 days at $202.07, 2025-03-01 to 2025-03-15", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-01", "pe": "2025-03-15"}, {"num": "1064-MG", "d": "Board & Care Services - MasterCare Recuperative, 15 days at $202.07, 2025-03-16 to 2025-03-30", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-16", "pe": "2025-03-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "383", "num": "1025-MG", "a": 3839.33, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "384", "num": "1035-MG", "a": 2424.84, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "379", "num": "1063-MG", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "380", "num": "1064-MG", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('6c5745950d201e3872198762ae490d04')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1011-VH' and a.resident_id='5db23fd0-00c5-5fab-9451-4e83bd4c45e2') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-PH' and a.resident_id='db0eaf34-d7d1-58d4-89ea-261c703f6684') and not (a.number='1015-EY' and a.resident_id='d663498e-ba3d-512e-adca-7583ea689126') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1016-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1016-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1016-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1025-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1025-EM' and a.resident_id='aaef7819-fdd4-5993-bc57-495f031c22f3') and not (a.number='1025-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1026-MC' and a.resident_id='81fed4f9-34db-4ed9-ac3c-5287f960d537') and not (a.number='1026-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1026-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1026-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1027-EBS' and a.resident_id='4b3961a2-9f1c-4b10-8215-a0374cb2d291') and not (a.number='1027-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1035-DE' and a.resident_id='5c2ed18f-53d5-47b0-8273-f1af54fb5311') and not (a.number='1035-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1035-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1051-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1051-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1063-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1064-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1067-JL' and a.resident_id='e39c64ef-ba7f-492e-b296-20ebed86141b') and not (a.number='1067-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1092-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1092-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1100-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1100-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1119-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1119-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1145-ET' and a.resident_id='e0f325f4-cfbe-492d-bef0-8e9bd7e47b2a') and not (a.number='1145-DW' and a.resident_id='37c138b6-9f3e-4be1-8259-a2543801a0a2') and not (a.number='1174-0RS' and a.resident_id='ed450ad8-5319-4bee-a13d-0c2faa018fe0'))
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
  select count(*) into g0 from assignment where resident_id=v_res;
  select count(*) into v_sn from resident_stay where resident_id=v_res and id<>v_stay;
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, (select coalesce(max(stay_number),0)+1 from resident_stay where resident_id=v_res), '2025-01-28', '2025-03-11', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, home #28 - QuickBooks does not name the home). Billing-only stay, history only (not current). QuickBooks customer note: date of admission 01/28/2025, moved 3/11/2025. Legacy Lane billed MasterCare through 03/30/2025 (question LN-Q62). Legacy Lane QuickBooks billed 2025-01-28 to 2025-03-30. Batch QB-LEGACY-2026-12-LLC0006-P3-B06.');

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06 (imported 12/22/2026)

Billing-only fill-in B06 (QB customer 22). MasterCare Recuperative at $202.07 a day, 01/28/2025 to 03/30/2025 (4 invoices, all paid in QuickBooks). QB 1063 and 1064 bill days after the 3/11/2025 move (LN-Q62); the CRM bills him from 06/2025 in another company, so they do not overlap. QuickBooks does not name the home; recorded at home #28. The current stay in another company is unchanged.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id<>v_stay) = v_sn,
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current,'fac',facility_id) from resident_stay where id=v_stay),
    'new_assignments', (select count(*) from assignment where resident_id=v_res)-g0,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 12326.27 or (v_out->>'pay_total')::numeric <> 12326.27
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 12326.27 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'stay'->>'current')::boolean or (v_out->'stay'->>'llc') is distinct from v_llc or (v_out->>'new_assignments')::int <> 0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 12326.27 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person MG committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person MG skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0006-P3-B06';
  v_llc text := 'LLC-0006';
  v_fac uuid := 'e4a9d097-b679-43d1-acb4-37be5e262d34';
  v_res uuid := '027fb739-2ee6-45e5-80b9-c69c65991b16';
  v_note uuid := 'd9da09f5-22a4-5452-adaf-7078bf63f35f';
  v_stay uuid := '826c1f89-cd5e-5d5c-917b-24ebae24fa08';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; g0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (billing-only B06) | Legacy Lane Senior Living QB customer 8, 9 and 19';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 3928.1, "s": "2025-01-15", "e": "2025-01-31", "rt": "monthly", "id": "d8fc0527-6b0d-58e6-bedb-933cafb90f39", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 8, 9 and 19). MasterCare Long-Term; monthly rate 3,928.10, 2025-01-15 to 2025-01-31. Ended; never billed by the CRM (billing-only B06)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1071.9, "s": "2025-01-15", "e": "2025-02-28", "rt": "monthly", "id": "ddd7e9dd-418b-5a90-948c-ea899cc270df", "n": "Historical profile from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, QB customer 8, 9 and 19). Private Pay (Resident''s Portion); monthly rate 1,071.90, 2025-01-15 to 2025-02-28. Ended; never billed by the CRM (billing-only B06)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1011", "num": "1011-SP", "dt": "2025-01-17", "due": "2025-01-17", "ps": "2025-01-15", "pe": "2025-01-31", "tot": 2027.4, "paid": 2027.4, "wo": 0.0, "st": "paid", "qid": "16", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1011 (id 16), billed to MasterCare Long-Term, Legacy Lane Senior Living QuickBooks (billing-only B06). Prorated in QuickBooks (rate $3,928.10 a month). Paid in full in QuickBooks."}, {"lf": false, "leg": "1015", "num": "1015-SP", "dt": "2025-01-21", "due": "2025-01-21", "ps": "2025-01-15", "pe": "2025-01-31", "tot": 553.24, "paid": 553.24, "wo": 0.0, "st": "paid", "qid": "24", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1015 (id 24), billed to Private Pay (Resident''s Portion), Legacy Lane Senior Living QuickBooks (billing-only B06). Prorated in QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "1016", "num": "1016-SP", "dt": "2025-01-21", "due": "2025-02-01", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 1071.9, "paid": 1071.9, "wo": 0.0, "st": "paid", "qid": "25", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1016 (id 25), billed to Private Pay (Resident''s Portion), Legacy Lane Senior Living QuickBooks (billing-only B06). Billed for February after the Jan 31 move (LN-Q64). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1011-SP", "d": "Board & Care Services - MasterCare Long-Term, Jan 15-31 2025", "ct": "room_and_board", "q": 1, "u": 2027.4, "a": 2027.4, "ps": "2025-01-15", "pe": "2025-01-31"}, {"num": "1015-SP", "d": "Board & Care Services - Resident portion, Jan 15-31 2025", "ct": "room_and_board", "q": 1, "u": 553.24, "a": 553.24, "ps": "2025-01-15", "pe": "2025-01-31"}, {"num": "1016-SP", "d": "Board & Care Services - Resident portion, Feb 2025", "ct": "room_and_board", "q": 1, "u": 1071.9, "a": 1071.9, "ps": "2025-02-01", "pe": "2025-02-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1726", "num": "1011-SP", "a": 2027.4, "d": "2025-11-13", "m": "ach", "ref": "", "n": ""}, {"qb": "26", "num": "1015-SP", "a": 553.24, "d": "2025-01-22", "m": "credit_card", "ref": "", "n": "Paid via QuickBooks Payments: Payment ID 124194"}, {"qb": "119", "num": "1016-SP", "a": 1071.9, "d": "2025-02-04", "m": "credit_card", "ref": "", "n": "QuickBooks Payments ID FIDEIU"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('38e530ae70aeba1097e9cf1f2b905c9b')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1011-VH' and a.resident_id='5db23fd0-00c5-5fab-9451-4e83bd4c45e2') and not (a.number='1011-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1011-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1011-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1011-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-PH' and a.resident_id='db0eaf34-d7d1-58d4-89ea-261c703f6684') and not (a.number='1015-EY' and a.resident_id='d663498e-ba3d-512e-adca-7583ea689126') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1016-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1016-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1016-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1025-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1025-EM' and a.resident_id='aaef7819-fdd4-5993-bc57-495f031c22f3') and not (a.number='1025-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1026-MC' and a.resident_id='81fed4f9-34db-4ed9-ac3c-5287f960d537') and not (a.number='1026-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1026-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1026-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1027-EBS' and a.resident_id='4b3961a2-9f1c-4b10-8215-a0374cb2d291') and not (a.number='1027-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-MD' and a.resident_id='ac69591d-27a8-5150-b80a-65457c5ddceb') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1035-DE' and a.resident_id='5c2ed18f-53d5-47b0-8273-f1af54fb5311') and not (a.number='1035-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1035-VN' and a.resident_id='0eae31a0-cdee-441e-9fda-a53241b6b9ab') and not (a.number='1051-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1051-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1063-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1064-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1067-JL' and a.resident_id='e39c64ef-ba7f-492e-b296-20ebed86141b') and not (a.number='1067-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1092-RS' and a.resident_id='0443cb07-fb93-46d9-af28-71d83ab9f9d0') and not (a.number='1092-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1100-AF' and a.resident_id='f92a9b0a-7680-4b03-9924-2a31c11dd5f2') and not (a.number='1100-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d') and not (a.number='1119-TD' and a.resident_id='2ce29bb3-b65b-4e2c-a4b8-756181b9e21a') and not (a.number='1119-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1145-ET' and a.resident_id='e0f325f4-cfbe-492d-bef0-8e9bd7e47b2a') and not (a.number='1145-DW' and a.resident_id='37c138b6-9f3e-4be1-8259-a2543801a0a2') and not (a.number='1174-0RS' and a.resident_id='ed450ad8-5319-4bee-a13d-0c2faa018fe0'))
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
  select count(*) into g0 from assignment where resident_id=v_res;
  select count(*) into v_sn from resident_stay where resident_id=v_res and id<>v_stay;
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, (select coalesce(max(stay_number),0)+1 from resident_stay where resident_id=v_res), '2025-01-15', '2025-01-31', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from QuickBooks legacy import (Legacy Lane Senior Living, CRM LLC-0006, home #28 - QuickBooks does not name the home). Billing-only stay, history only (not current). QuickBooks customer notes: date of admission 1/15/2025; moved to Love and Comfort Jan 31. Legacy Lane also billed his resident portion for Feb 2025 (question LN-Q64). Legacy Lane QuickBooks billed 2025-01-15 to 2025-02-28. Batch QB-LEGACY-2026-12-LLC0006-P3-B06.');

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06 (imported 12/22/2026)

Billing-only fill-in B06 (QB customers 8, 9 and 19). MasterCare Long-Term Jan 15-31 2025 (1011, $2,027.40) and resident portion Jan 15-31 2025 (1015, $553.24) and Feb 2025 (1016, $1,071.90), all paid in QuickBooks. QB 1022 ($3,928.10) was cancelled by a credit memo and is not imported. The other company records his move-in as 01/17/2025 and QuickBooks as 01/15/2025 (LN-Q64). QuickBooks does not name the home; recorded at home #28. The current stay in another company is unchanged.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id<>v_stay) = v_sn,
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current,'fac',facility_id) from resident_stay where id=v_stay),
    'new_assignments', (select count(*) from assignment where resident_id=v_res)-g0,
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Lane Senior Living (LLC-0006) - billing-only B06%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 3652.54 or (v_out->>'pay_total')::numeric <> 3652.54
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3652.54 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'stay'->>'current')::boolean or (v_out->'stay'->>'llc') is distinct from v_llc or (v_out->>'new_assignments')::int <> 0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 3652.54 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 1, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SP committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SP skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
