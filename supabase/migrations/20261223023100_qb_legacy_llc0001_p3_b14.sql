-- QuickBooks legacy import, Abounding Peace Elderly Care (CRM LLC-0001). Batch QB-LEGACY-2026-12-LLC0001-P3-B14: NEW residents and FILL-IN.
-- Migration version stamp: placeholder, the committer picks it (later than the live ledger max).
-- NEW residents (no CRM record found under any spelling in any company): created INACTIVE (discharged / deceased) with placeholder
-- initials, date of birth 01/01/1901, a unique placeholder match key, one ended stay (not current) and nothing else; real names
-- are filled afterwards by one exact-id update (names_fill.PRIVATE.sql, not committed). Guards: id, placeholder key and the md5 of
-- the real name variants must all be free.
-- FILL-IN people ALREADY are CRM residents. Only QuickBooks invoices / payments the CRM does not have are added; no existing row is
-- changed or deleted, and no resident, assignment, bed, current stay or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0001), and one closed LLC-0001 stay (is_current false; for the fill-in people a billing-only stay, not a placement):
--   person DV (fill-in): 12 invoices $23,233.33 (15 lines), 20 payment rows $23,233.33, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person LY (fill-in): 24 invoices $41,050.73 (27 lines), 29 payment rows $41,050.73, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person BP (NEW resident): 1 invoices $7,000.00 (1 lines), 1 payment rows $7,000.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person DB (NEW resident): 1 invoices $4,000.00 (1 lines), 1 payment rows $4,000.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person DJ (NEW resident): 1 invoices $5,450.00 (1 lines), 1 payment rows $5,450.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person FP (NEW resident): 1 invoices $6,000.00 (1 lines), 1 payment rows $6,000.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JM (NEW resident): 1 invoices $3,909.00 (2 lines), 1 payment rows $135.78, 0 write-offs $3,773.22, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JWI (NEW resident): 1 invoices $1,060.00 (2 lines), 0 payment rows $0.00, 1 write-offs $1,060.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JPA (NEW resident): 1 invoices $1,300.00 (1 lines), 0 payment rows $0.00, 1 write-offs $1,300.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
-- HELD (not imported, DV): QB invoice 12107 (Kaiser 04/11-05/10/2024, $4,200.00) and its payment 1777 (account "B2B Equity Transfers", memo "From Villa Natomas April to May").
-- NOT IMPORTED (LY): QB invoice 221214 (Dignity 09/2023) and 154928 (MasterCare 03/2025, $4,408.20, paid in QB by payment 4812): LLC-0010 already bills those months.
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
-- Proof: b14/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := '3b8f0c11-b100-4f10-9a10-000000b10001';
  v_note uuid := '5794a106-e0f6-5ff7-b0b1-25cf39ab2fa9';
  v_stay uuid := '3af2bb9c-d784-530e-b43c-b429fc139aa3';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 231 (Kaiser) and 232 (CEPS resident portion), deleted in QuickBooks';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 4200.0, "s": "2024-05-11", "e": "2024-09-10", "rt": "monthly", "id": "cea9f731-6c99-59f3-9ea5-9fbbec3723af", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 231 (Kaiser) and 232 (CEPS resident portion), deleted in QuickBooks). Kaiser; monthly rate 4,200.00, 2024-05-11 to 2024-09-10. Ended; never billed by the CRM (piece B14)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 800.0, "s": "2024-04-11", "e": "2024-11-10", "rt": "monthly", "id": "b3746722-da0a-5f6e-88c8-7ee0a8f24ddb", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 231 (Kaiser) and 232 (CEPS resident portion), deleted in QuickBooks). Private Pay (Resident''s Portion); monthly rate 800.00, 2024-04-11 to 2024-11-10. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "498061", "num": "498061-DV", "dt": "2024-06-12", "due": "2024-07-12", "ps": "2024-05-11", "pe": "2024-06-10", "tot": 4200.0, "paid": 4200.0, "wo": 0.0, "st": "paid", "qid": "1594", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 498061 (id 1594), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "498062", "num": "498062-DV", "dt": "2024-07-31", "due": "2024-08-30", "ps": "2024-06-11", "pe": "2024-07-10", "tot": 4200.0, "paid": 4200.0, "wo": 0.0, "st": "paid", "qid": "2331", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 498062 (id 2331), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "12316", "num": "12316-DV", "dt": "2023-09-28", "due": "2024-08-01", "ps": "2024-07-11", "pe": "2024-08-10", "tot": 4200.0, "paid": 4200.0, "wo": 0.0, "st": "paid", "qid": "2543", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 12316 (id 2543), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B14). QuickBooks invoice date reads 09/28/2023 (a typo: memo \"August 2024\", due 08/01/2024); kept as in QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "12317", "num": "12317-DV", "dt": "2024-09-01", "due": "2024-09-01", "ps": "2024-08-11", "pe": "2024-09-10", "tot": 4200.0, "paid": 4200.0, "wo": 0.0, "st": "paid", "qid": "2544", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 12317 (id 2544), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "12109", "num": "12109-DV", "dt": "2024-04-12", "due": "2024-04-30", "ps": "2024-04-11", "pe": "2024-04-30", "tot": 533.33, "paid": 533.33, "wo": 0.0, "st": "paid", "qid": "1595", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12109 (id 1595), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "12116", "num": "12116-DV", "dt": "2024-04-20", "due": "2024-05-01", "ps": "2024-05-01", "pe": "2024-05-31", "tot": 800.0, "paid": 800.0, "wo": 0.0, "st": "paid", "qid": "1633", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12116 (id 1633), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "12156", "num": "12156-DV", "dt": "2024-05-20", "due": "2024-06-01", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 800.0, "paid": 800.0, "wo": 0.0, "st": "paid", "qid": "1849", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12156 (id 1849), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "12220", "num": "12220-DV", "dt": "2024-06-20", "due": "2024-07-01", "ps": "2024-07-01", "pe": "2024-07-31", "tot": 800.0, "paid": 800.0, "wo": 0.0, "st": "paid", "qid": "2064", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12220 (id 2064), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "12254", "num": "12254-DV", "dt": "2024-07-20", "due": "2024-08-10", "ps": "2024-08-01", "pe": "2024-08-31", "tot": 800.0, "paid": 800.0, "wo": 0.0, "st": "paid", "qid": "2250", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12254 (id 2250), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": true, "leg": "12292", "num": "12292-DV", "dt": "2024-08-20", "due": "2024-09-01", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 900.0, "paid": 900.0, "wo": 0.0, "st": "paid", "qid": "2426", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12292 (id 2426), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in seven parts as QuickBooks applied them (incl. a $0.07 bank deposit and a $100.00 bank deposit applied in QuickBooks). Paid in full in QuickBooks."}, {"lf": true, "leg": "12332", "num": "12332-DV", "dt": "2024-09-20", "due": "2024-10-01", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 900.0, "paid": 900.0, "wo": 0.0, "st": "paid", "qid": "2573", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12332 (id 2573), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": true, "leg": "154701", "num": "154701-DV", "dt": "2024-10-20", "due": "2024-11-01", "ps": "2024-11-01", "pe": "2024-11-10", "tot": 900.0, "paid": 900.0, "wo": 0.0, "st": "paid", "qid": "2892", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 154701 (id 2892), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). QuickBooks number \"154,701\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "498061-DV", "d": "Board & Care Services - Kaiser, 05/11/2024 to 06/10/2024", "ct": "room_and_board", "q": 1, "u": 4200.0, "a": 4200.0, "ps": "2024-05-11", "pe": "2024-06-10"}, {"num": "498062-DV", "d": "Board & Care Services - Kaiser, 06/11/2024 to 07/10/2024", "ct": "room_and_board", "q": 1, "u": 4200.0, "a": 4200.0, "ps": "2024-06-11", "pe": "2024-07-10"}, {"num": "12316-DV", "d": "Board & Care Services - Kaiser, 07/11/2024 to 08/10/2024", "ct": "room_and_board", "q": 1, "u": 4200.0, "a": 4200.0, "ps": "2024-07-11", "pe": "2024-08-10"}, {"num": "12317-DV", "d": "Board & Care Services - Kaiser, 08/11/2024 to 09/10/2024", "ct": "room_and_board", "q": 1, "u": 4200.0, "a": 4200.0, "ps": "2024-08-11", "pe": "2024-09-10"}, {"num": "12109-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion), 04/11/2024 to 04/30/2024", "ct": "room_and_board", "q": 1, "u": 533.33, "a": 533.33, "ps": "2024-04-11", "pe": "2024-04-30"}, {"num": "12116-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion), May 2024", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2024-05-01", "pe": "2024-05-31"}, {"num": "12156-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jun 2024", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "12220-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jul 2024", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "12254-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion), Aug 2024", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "12292-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion), Sep 2024", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "12292-DV", "d": "Late fee - Sep 2024", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "12332-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion), Oct 2024", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "12332-DV", "d": "Late fee - Oct 2024", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "154701-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion), Nov 2024 (full month in QuickBooks; placed 11/01-11/10 because Golden Heritage bills from 11/11/2024)", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2024-11-01", "pe": "2024-11-10"}, {"num": "154701-DV", "d": "Late fee - Nov 2024", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2024-11-01", "pe": "2024-11-10"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2011", "num": "498061-DV", "a": 4200.0, "d": "2024-06-13", "m": "ach", "ref": "", "n": "QuickBooks payment 2011, method none named in QuickBooks (recorded as ach), deposited to WF Checking (x2233). QuickBooks memo: \"In Villa Natomas\".", "qt": 4200.0}, {"qb": "2332", "num": "498062-DV", "a": 4200.0, "d": "2024-07-31", "m": "ach", "ref": "", "n": "QuickBooks payment 2332, method EFT, deposited to WF Checking (x2233).", "qt": 4200.0}, {"qb": "3337", "num": "12316-DV", "a": 4200.0, "d": "2024-12-27", "m": "ach", "ref": "", "n": "QuickBooks payment 3337, method ACH, deposited to WF Checking (x2233). QuickBooks memo: \"Paid Via ACH\".", "qt": 4200.0}, {"qb": "3227", "num": "12317-DV", "a": 4200.0, "d": "2024-11-12", "m": "ach", "ref": "", "n": "QuickBooks payment 3227, method ACH, deposited to WF Checking (x2233).", "qt": 4200.0}, {"qb": "1756", "num": "12109-DV", "a": 533.33, "d": "2024-05-02", "m": "check", "ref": "1336816", "n": "QuickBooks payment 1756, method check, check 1336816, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.00; $533.33 applied to this invoice).", "qt": 1398.0}, {"qb": "1756", "num": "12116-DV", "a": 800.0, "d": "2024-05-02", "m": "check", "ref": "1336816", "n": "QuickBooks payment 1756, method check, check 1336816, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.00; $800.00 applied to this invoice).", "qt": 1398.0}, {"qb": "1756", "num": "12156-DV", "a": 64.67, "d": "2024-05-02", "m": "check", "ref": "1336816", "n": "QuickBooks payment 1756, method check, check 1336816, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.00; $64.67 applied to this invoice).", "qt": 1398.0}, {"qb": "1943", "num": "12156-DV", "a": 735.33, "d": "2024-06-03", "m": "check", "ref": "1339232", "n": "QuickBooks payment 1943, method check, check 1339232, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.07; $735.33 applied to this invoice).", "qt": 1398.07}, {"qb": "1943", "num": "12220-DV", "a": 562.81, "d": "2024-06-03", "m": "check", "ref": "1339232", "n": "QuickBooks payment 1943, method check, check 1339232, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.07; $562.81 applied to this invoice).", "qt": 1398.07}, {"qb": "2079", "num": "12220-DV", "a": 237.19, "d": "2024-07-02", "m": "check", "ref": "1342509", "n": "QuickBooks payment 2079, method check, check 1342509, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.07; $237.19 applied to this invoice).", "qt": 1398.07}, {"qb": "2079", "num": "12254-DV", "a": 800.0, "d": "2024-07-02", "m": "check", "ref": "1342509", "n": "QuickBooks payment 2079, method check, check 1342509, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.07; $800.00 applied to this invoice).", "qt": 1398.07}, {"qb": "1943", "num": "12292-DV", "a": 99.93, "d": "2024-06-03", "m": "check", "ref": "1339232", "n": "QuickBooks payment 1943, method check, check 1339232, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.07; $99.93 applied to this invoice).", "qt": 1398.07}, {"qb": "1776", "num": "12292-DV", "a": 0.07, "d": "2024-05-06", "m": "check", "ref": "1336816", "n": "QuickBooks payment 1776, method none named in QuickBooks (recorded as check), check 1336816, deposited to WF Checking (x2233). QuickBooks memo: \"Unrecorded amount 1336816\".", "qt": 0.07}, {"qb": "2079", "num": "12292-DV", "a": 360.88, "d": "2024-07-02", "m": "check", "ref": "1342509", "n": "QuickBooks payment 2079, method check, check 1342509, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.07; $360.88 applied to this invoice).", "qt": 1398.07}, {"qb": "2223", "num": "12292-DV", "a": 100.0, "d": "2024-07-02", "m": "ach", "ref": "", "n": "QuickBooks payment 2223, method none named in QuickBooks (recorded as ach), deposited to WF Checking (x2233). QuickBooks memo: \"(resident name) P&I\".", "qt": 100.0}, {"qb": "2548", "num": "12292-DV", "a": 100.0, "d": "2024-09-01", "m": "check", "ref": "1342511", "n": "QuickBooks payment 2548, method check, check 1342511, deposited to WF Checking (x2233).", "qt": 100.0}, {"qb": "2805", "num": "12292-DV", "a": 200.09, "d": "2024-10-02", "m": "check", "ref": "135769", "n": "QuickBooks payment 2805, method check, check 135769, deposited to WF Checking (x2233) (QuickBooks payment total $1,100.09; $200.09 applied to this invoice). QuickBooks memo: \"PIF with Check # 1353769\".", "qt": 1100.09}, {"qb": "2953", "num": "12292-DV", "a": 39.03, "d": "2024-11-04", "m": "check", "ref": "1356216", "n": "QuickBooks payment 2953, method none named in QuickBooks (recorded as check), check 1356216, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.07; $39.03 applied to this invoice). QuickBooks memo: \"paid with Check #1356216 / Credit back $459.04\".", "qt": 1398.07}, {"qb": "2805", "num": "12332-DV", "a": 900.0, "d": "2024-10-02", "m": "check", "ref": "135769", "n": "QuickBooks payment 2805, method check, check 135769, deposited to WF Checking (x2233) (QuickBooks payment total $1,100.09; $900.00 applied to this invoice). QuickBooks memo: \"PIF with Check # 1353769\".", "qt": 1100.09}, {"qb": "2953", "num": "154701-DV", "a": 900.0, "d": "2024-11-04", "m": "check", "ref": "1356216", "n": "QuickBooks payment 2953, method none named in QuickBooks (recorded as check), check 1356216, deposited to WF Checking (x2233) (QuickBooks payment total $1,398.07; $900.00 applied to this invoice). QuickBooks memo: \"paid with Check #1356216 / Credit back $459.04\".", "qt": 1398.07}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('fe66857391f93e2170a60a08b7d96588','82e807a3b023921053a98f8f42196ffa')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and llc_id='LLC-0001' and move_in_date<='2024-11-10' and coalesce(discharge_date,'9999-12-31')>='2024-04-11') then raise exception 'ABORT a LLC-0001 stay of this person already covers these dates'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    values (v_stay, v_res, v_sno, '2024-04-11', '2024-11-10', 'other', v_fac, v_llc, 'in_house', false, 'Billing-only stay from the Abounding Peace QuickBooks (fill-in B14): billed by LLC-0001 at home #20 from 04/11/2024 to 11/10/2024 (Golden Heritage LLC-0003 from 11/11/2024). Not a placement: no assignment, no bed, no occupancy; the existing stay is unchanged.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

Fill-in B14 (Abounding Peace QuickBooks customers 231 Kaiser and 232 CEPS, home #20, before Golden Heritage). Added: a billing-only LLC-0001 stay 04/11/2024 to 11/10/2024, Kaiser 05/11/2024 to 09/10/2024 (4 invoices, $16,800.00) and the resident''s portion 04/11/2024 to 11/10/2024 (8 invoices, $6,233.33 incl. three $100.00 late fees); all paid. Held, not imported: Kaiser 04/11-05/10/2024 (invoice 12107, paid by a transfer from Villa Natomas). Not imported: a December credit invoice 154766 ($459.04), a $100.00 P&I deposit and a $100.00 sales receipt (see the import report). Golden Heritage rows unchanged.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 12 or (v_out->>'inv_total')::numeric <> 23233.33 or (v_out->>'pay_total')::numeric <> 23233.33
     or (v_out->>'inv_late_fee_count')::int <> 3 or (v_out->>'line_total')::numeric <> 23233.33 or (v_out->>'line_count')::int <> 15 or (v_out->>'pay_count')::int <> 20
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-04-11'::date,'2024-11-10'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 23233.33 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 4, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 8}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DV committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DV skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := '391cbe33-5a47-444c-b97f-2a245978eb10';
  v_note uuid := 'd82304af-eb51-52e9-84fc-0cca5460c4c3';
  v_stay uuid := '739c2d5e-2ee3-5d6e-a234-985844b8f568';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 17 (private pay) and 30 (Dignity), deleted in QuickBooks';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1324.82, "s": "2023-01-01", "e": "2024-06-30", "rt": "monthly", "id": "894e9615-e807-550b-94a1-b36df6251379", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 17 (private pay) and 30 (Dignity), deleted in QuickBooks). Private Pay (Resident''s Portion); monthly rate 1,324.82, 2023-01-01 to 2024-06-30. Ended; never billed by the CRM (piece B14)."}, {"pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "pn": "Dignity Health", "pt": "other", "bt": "other", "rate": 2861.3, "s": "2023-01-01", "e": "2023-08-31", "rt": "monthly", "id": "022d916d-6a19-5a0f-90e7-b21a1dd66c9b", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 17 (private pay) and 30 (Dignity), deleted in QuickBooks). Dignity Health; monthly rate 2,861.30, 2023-01-01 to 2023-08-31. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "400008", "num": "400008-LY", "dt": "2022-12-20", "due": "2023-01-10", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "192", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 400008 (id 192), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "400009", "num": "400009-LY", "dt": "2023-01-20", "due": "2023-02-10", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 1424.82, "paid": 1424.82, "wo": 0.0, "st": "paid", "qid": "190", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 400009 (id 190), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). One line of $1,424.82 in QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "1171008", "num": "1171008-LY", "dt": "2023-01-31", "due": "2023-03-02", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 2861.3, "paid": 2861.3, "wo": 0.0, "st": "paid", "qid": "219", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1171008 (id 219), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "400010", "num": "400010-LY", "dt": "2023-02-20", "due": "2023-03-10", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "188", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 400010 (id 188), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "1171009", "num": "1171009-LY", "dt": "2023-02-28", "due": "2023-03-30", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 2584.0, "paid": 2584.0, "wo": 0.0, "st": "paid", "qid": "221", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1171009 (id 221), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "400011", "num": "400011-LY", "dt": "2023-03-20", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "186", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 400011 (id 186), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "1171010", "num": "1171010-LY", "dt": "2023-03-31", "due": "2023-04-30", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 2861.3, "paid": 2861.3, "wo": 0.0, "st": "paid", "qid": "223", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1171010 (id 223), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": true, "leg": "400012", "num": "400012-LY", "dt": "2023-04-21", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 1424.82, "paid": 1424.82, "wo": 0.0, "st": "paid", "qid": "17", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 400012 (id 17), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in four parts from 01/2024 to 04/2024. Paid in full in QuickBooks."}, {"lf": false, "leg": "1171011", "num": "1171011-LY", "dt": "2023-04-30", "due": "2023-05-30", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 2769.0, "paid": 2769.0, "wo": 0.0, "st": "paid", "qid": "224", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1171011 (id 224), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "1171012", "num": "1171012-LY", "dt": "2023-05-31", "due": "2023-06-30", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 2861.3, "paid": 2861.3, "wo": 0.0, "st": "paid", "qid": "225", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1171012 (id 225), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "221072", "num": "221072-LY", "dt": "2023-07-01", "due": "2023-07-01", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "307", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 221072 (id 307), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "221101", "num": "221101-LY", "dt": "2023-07-20", "due": "2023-08-01", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "364", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 221101 (id 364), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "1171014", "num": "1171014-LY", "dt": "2023-07-31", "due": "2023-08-15", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 2861.3, "paid": 2861.3, "wo": 0.0, "st": "paid", "qid": "382", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1171014 (id 382), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "508020", "num": "508020-LY", "dt": "2023-08-24", "due": "2023-09-10", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "425", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 508020 (id 425), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "1171015R1", "num": "1171015R1-LY", "dt": "2023-08-31", "due": "2023-09-15", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 2861.3, "paid": 2861.3, "wo": 0.0, "st": "paid", "qid": "446", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1171015R1 (id 446), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "221199", "num": "221199-LY", "dt": "2023-09-25", "due": "2023-10-10", "ps": "2023-10-01", "pe": "2023-10-31", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "481", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 221199 (id 481), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "100035", "num": "100035-LY", "dt": "2023-10-20", "due": "2023-11-12", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "550", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100035 (id 550), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "1171041", "num": "1171041-LY", "dt": "2023-11-20", "due": "2023-12-01", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 1324.82, "paid": 1324.82, "wo": 0.0, "st": "paid", "qid": "627", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1171041 (id 627), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": true, "leg": "418016", "num": "418016-LY", "dt": "2023-12-20", "due": "2024-01-01", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 1424.82, "paid": 1424.82, "wo": 0.0, "st": "paid", "qid": "749", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 418016 (id 749), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": true, "leg": "418054", "num": "418054-LY", "dt": "2024-01-20", "due": "2024-02-01", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 1226.19, "paid": 1226.19, "wo": 0.0, "st": "paid", "qid": "991", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 418054 (id 991), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "418108", "num": "418108-LY", "dt": "2024-02-20", "due": "2024-03-01", "ps": "2024-03-01", "pe": "2024-03-31", "tot": 991.8, "paid": 991.8, "wo": 0.0, "st": "paid", "qid": "1242", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 418108 (id 1242), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "418155", "num": "418155-LY", "dt": "2024-03-20", "due": "2024-04-01", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 991.8, "paid": 991.8, "wo": 0.0, "st": "paid", "qid": "1451", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 418155 (id 1451), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "12126", "num": "12126-LY", "dt": "2024-04-20", "due": "2024-05-01", "ps": "2024-05-01", "pe": "2024-05-31", "tot": 991.8, "paid": 991.8, "wo": 0.0, "st": "paid", "qid": "1643", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12126 (id 1643), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). Paid in full in QuickBooks."}, {"lf": false, "leg": "12170", "num": "12170-LY", "dt": "2024-05-20", "due": "2024-06-01", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 991.8, "paid": 991.8, "wo": 0.0, "st": "paid", "qid": "1863", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 12170 (id 1863), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). QuickBooks memo: \"In sacramento Senior living\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "400008-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jan 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "400009-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Feb 2023", "ct": "room_and_board", "q": 1, "u": 1424.82, "a": 1424.82, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "1171008-LY", "d": "Board & Care Services - Dignity Health, Jan 2023", "ct": "room_and_board", "q": 1, "u": 2861.3, "a": 2861.3, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "400010-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Mar 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "1171009-LY", "d": "Board & Care Services - Dignity Health, Feb 2023", "ct": "room_and_board", "q": 1, "u": 2584.0, "a": 2584.0, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "400011-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Apr 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "1171010-LY", "d": "Board & Care Services - Dignity Health, Mar 2023", "ct": "room_and_board", "q": 1, "u": 2861.3, "a": 2861.3, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "400012-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), May 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "400012-LY", "d": "Late fee - April rent (invoice 400,011)", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "1171011-LY", "d": "Board & Care Services - Dignity Health, Apr 2023", "ct": "room_and_board", "q": 1, "u": 2769.0, "a": 2769.0, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "1171012-LY", "d": "Board & Care Services - Dignity Health, May 2023", "ct": "room_and_board", "q": 1, "u": 2861.3, "a": 2861.3, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "221072-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jul 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "221101-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Aug 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1171014-LY", "d": "Board & Care Services - Dignity Health, Jul 2023", "ct": "room_and_board", "q": 1, "u": 2861.3, "a": 2861.3, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "508020-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Sep 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-09-01", "pe": "2023-09-30"}, {"num": "1171015R1-LY", "d": "Board & Care Services - Dignity Health, Aug 2023", "ct": "room_and_board", "q": 1, "u": 2861.3, "a": 2861.3, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "221199-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Oct 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-10-01", "pe": "2023-10-31"}, {"num": "100035-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Nov 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "1171041-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Dec 2023", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "418016-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jan 2024", "ct": "room_and_board", "q": 1, "u": 1324.82, "a": 1324.82, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "418016-LY", "d": "Late fee - Jan 2024", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "418054-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Feb 2024 (transition to MasterCare: 20/29 x $991.80 + 9/29 x $1,424.82)", "ct": "room_and_board", "q": 1, "u": 1126.19, "a": 1126.19, "ps": "2024-02-01", "pe": "2024-02-29"}, {"num": "418054-LY", "d": "Late fee - Feb 2024", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2024-02-01", "pe": "2024-02-29"}, {"num": "418108-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Mar 2024", "ct": "room_and_board", "q": 1, "u": 991.8, "a": 991.8, "ps": "2024-03-01", "pe": "2024-03-31"}, {"num": "418155-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Apr 2024", "ct": "room_and_board", "q": 1, "u": 991.8, "a": 991.8, "ps": "2024-04-01", "pe": "2024-04-30"}, {"num": "12126-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), May 2024", "ct": "room_and_board", "q": 1, "u": 991.8, "a": 991.8, "ps": "2024-05-01", "pe": "2024-05-31"}, {"num": "12170-LY", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jun 2024", "ct": "room_and_board", "q": 1, "u": 991.8, "a": 991.8, "ps": "2024-06-01", "pe": "2024-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "193", "num": "400008-LY", "a": 1324.82, "d": "2023-01-23", "m": "ach", "ref": "", "n": "QuickBooks payment 193, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 1324.82}, {"qb": "191", "num": "400009-LY", "a": 1424.82, "d": "2023-01-30", "m": "ach", "ref": "", "n": "QuickBooks payment 191, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 1424.82}, {"qb": "220", "num": "1171008-LY", "a": 2861.3, "d": "2023-02-28", "m": "ach", "ref": "", "n": "QuickBooks payment 220, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 2861.3}, {"qb": "189", "num": "400010-LY", "a": 1324.82, "d": "2023-03-03", "m": "ach", "ref": "", "n": "QuickBooks payment 189, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 1324.82}, {"qb": "222", "num": "1171009-LY", "a": 2584.0, "d": "2023-02-28", "m": "ach", "ref": "", "n": "QuickBooks payment 222, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 2584.0}, {"qb": "187", "num": "400011-LY", "a": 1324.82, "d": "2023-05-04", "m": "ach", "ref": "", "n": "QuickBooks payment 187, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 1324.82}, {"qb": "338", "num": "1171010-LY", "a": 2861.3, "d": "2023-07-12", "m": "ach", "ref": "", "n": "QuickBooks payment 338, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks) (QuickBooks payment total $8,491.60; $2,861.30 applied to this invoice).", "qt": 8491.6}, {"qb": "1076", "num": "400012-LY", "a": 734.07, "d": "2024-01-29", "m": "check", "ref": "4814032", "n": "QuickBooks payment 1076, method check, check 4814032, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $734.07 applied to this invoice).", "qt": 1418.07}, {"qb": "1295", "num": "400012-LY", "a": 426.27, "d": "2024-02-29", "m": "check", "ref": "4814799", "n": "QuickBooks payment 1295, method check, check 4814799, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $426.27 applied to this invoice). QuickBooks memo: \"Mar\".", "qt": 1418.07}, {"qb": "1473", "num": "400012-LY", "a": 171.23, "d": "2024-03-25", "m": "check", "ref": "4815535", "n": "QuickBooks payment 1473, method none named in QuickBooks (recorded as check), check 4815535, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $171.23 applied to this invoice).", "qt": 1418.07}, {"qb": "1698", "num": "400012-LY", "a": 93.25, "d": "2024-04-29", "m": "check", "ref": "4816362", "n": "QuickBooks payment 1698, method check, check 4816362, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $93.25 applied to this invoice).", "qt": 1418.07}, {"qb": "338", "num": "1171011-LY", "a": 2769.0, "d": "2023-07-12", "m": "ach", "ref": "", "n": "QuickBooks payment 338, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks) (QuickBooks payment total $8,491.60; $2,769.00 applied to this invoice).", "qt": 8491.6}, {"qb": "338", "num": "1171012-LY", "a": 2861.3, "d": "2023-07-12", "m": "ach", "ref": "", "n": "QuickBooks payment 338, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks) (QuickBooks payment total $8,491.60; $2,861.30 applied to this invoice).", "qt": 8491.6}, {"qb": "309", "num": "221072-LY", "a": 1324.82, "d": "2023-06-26", "m": "ach", "ref": "", "n": "QuickBooks payment 309, method none named in QuickBooks (recorded as ach), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 1324.82}, {"qb": "387", "num": "221101-LY", "a": 1324.82, "d": "2023-07-31", "m": "check", "ref": "4809760", "n": "QuickBooks payment 387, method check, check 4809760, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 1324.82}, {"qb": "673", "num": "1171014-LY", "a": 2861.3, "d": "2023-11-30", "m": "ach", "ref": "", "n": "QuickBooks payment 673, method EFT, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 2861.3}, {"qb": "513", "num": "508020-LY", "a": 1324.82, "d": "2023-09-28", "m": "check", "ref": "4811114", "n": "QuickBooks payment 513, method check, check 4811114, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 1324.82}, {"qb": "587", "num": "1171015R1-LY", "a": 2861.3, "d": "2023-10-27", "m": "ach", "ref": "", "n": "QuickBooks payment 587, method EFT, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 2861.3}, {"qb": "580", "num": "221199-LY", "a": 1324.82, "d": "2023-09-28", "m": "check", "ref": "4810403", "n": "QuickBooks payment 580, method check, check 4810403, deposited to WF Checking (x2233).", "qt": 1324.82}, {"qb": "581", "num": "100035-LY", "a": 1324.82, "d": "2023-09-28", "m": "check", "ref": "4811833", "n": "QuickBooks payment 581, method check, check 4811833, deposited to WF Checking (x2233).", "qt": 1324.82}, {"qb": "642", "num": "1171041-LY", "a": 1324.82, "d": "2023-11-24", "m": "check", "ref": "4812478", "n": "QuickBooks payment 642, method check, check 4812478, deposited to WF Checking (x2233).", "qt": 1324.82}, {"qb": "1077", "num": "418016-LY", "a": 1424.82, "d": "2024-01-29", "m": "check", "ref": "4813243", "n": "QuickBooks payment 1077, method check, check 4813243, deposited to WF Checking (x2233).", "qt": 1424.82}, {"qb": "1076", "num": "418054-LY", "a": 684.0, "d": "2024-01-29", "m": "check", "ref": "4814032", "n": "QuickBooks payment 1076, method check, check 4814032, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $684.00 applied to this invoice).", "qt": 1418.07}, {"qb": "1473", "num": "418054-LY", "a": 115.92, "d": "2024-03-25", "m": "check", "ref": "4815535", "n": "QuickBooks payment 1473, method none named in QuickBooks (recorded as check), check 4815535, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $115.92 applied to this invoice).", "qt": 1418.07}, {"qb": "1902", "num": "418054-LY", "a": 426.27, "d": "2024-05-27", "m": "check", "ref": "4817119", "n": "QuickBooks payment 1902, method none named in QuickBooks (recorded as check), check 4817119, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $426.27 applied to this invoice).", "qt": 1418.07}, {"qb": "1295", "num": "418108-LY", "a": 991.8, "d": "2024-02-29", "m": "check", "ref": "4814799", "n": "QuickBooks payment 1295, method check, check 4814799, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $991.80 applied to this invoice). QuickBooks memo: \"Mar\".", "qt": 1418.07}, {"qb": "1473", "num": "418155-LY", "a": 991.8, "d": "2024-03-25", "m": "check", "ref": "4815535", "n": "QuickBooks payment 1473, method none named in QuickBooks (recorded as check), check 4815535, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $991.80 applied to this invoice).", "qt": 1418.07}, {"qb": "1698", "num": "12126-LY", "a": 991.8, "d": "2024-04-29", "m": "check", "ref": "4816362", "n": "QuickBooks payment 1698, method check, check 4816362, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $991.80 applied to this invoice).", "qt": 1418.07}, {"qb": "1902", "num": "12170-LY", "a": 991.8, "d": "2024-05-27", "m": "check", "ref": "4817119", "n": "QuickBooks payment 1902, method none named in QuickBooks (recorded as check), check 4817119, deposited to WF Checking (x2233) (QuickBooks payment total $1,418.07; $991.80 applied to this invoice).", "qt": 1418.07}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('8f9762843686110a18183f3ba1ae7b56','0cf18a226b0075c29cd03f548bef2d84')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and llc_id='LLC-0001' and move_in_date<='2024-06-30' and coalesce(discharge_date,'9999-12-31')>='2023-01-01') then raise exception 'ABORT a LLC-0001 stay of this person already covers these dates'; end if;
  if (select count(*) from payer_alias where id in ('66666666-7777-4888-8999-aaaaaaaaaaaa','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('11111111-2222-4333-8444-555555555555','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='100035-MC' and a.resident_id='f002b600-fd99-40ed-863b-71390b719f30')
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
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0') and a.id not in ('dd78bde7-b591-44b1-94ee-59367f23d4cd','3136c7ea-2a16-4133-8604-9561c7f319e0','69c5a263-7480-4feb-aa15-1d241d772d47') and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B11' and a.resident_id='b5af2325-8514-562e-8c60-81615ffe6344' and a.reference_number='187' and a.payment_date='2023-08-01' and a.amount=4800.00) and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B11' and a.resident_id='b5af2325-8514-562e-8c60-81615ffe6344' and a.reference_number='189' and a.payment_date='2023-10-03' and a.amount=4800.00) and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B11' and a.resident_id='b5af2325-8514-562e-8c60-81615ffe6344' and a.reference_number='191' and a.payment_date='2024-01-04' and a.amount=4800.00) and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B12' and a.resident_id='d94732d6-19fd-5e30-94b9-749a0d5b7f3a' and a.reference_number='1077' and a.payment_date='2023-11-08' and a.amount=1020.00)) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch and a.id not in ('dd78bde7-b591-44b1-94ee-59367f23d4cd','3136c7ea-2a16-4133-8604-9561c7f319e0','69c5a263-7480-4feb-aa15-1d241d772d47') and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B11' and a.resident_id='b5af2325-8514-562e-8c60-81615ffe6344' and a.reference_number='187' and a.payment_date='2023-08-01' and a.amount=4800.00) and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B11' and a.resident_id='b5af2325-8514-562e-8c60-81615ffe6344' and a.reference_number='189' and a.payment_date='2023-10-03' and a.amount=4800.00) and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B11' and a.resident_id='b5af2325-8514-562e-8c60-81615ffe6344' and a.reference_number='191' and a.payment_date='2024-01-04' and a.amount=4800.00) and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B12' and a.resident_id='d94732d6-19fd-5e30-94b9-749a0d5b7f3a' and a.reference_number='1077' and a.payment_date='2023-11-08' and a.amount=1020.00)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    values (v_stay, v_res, v_sno, '2023-01-01', '2024-06-30', 'other', v_fac, v_llc, 'in_house', false, 'Billing-only stay from the Abounding Peace QuickBooks (fill-in B14): resident''s portion billed by LLC-0001 (home #20) 01/2023 to 06/2024 and Dignity 01/2023 to 08/2023 (QuickBooks notes: admitted 05/28/2022; 2022 billing is not in this QuickBooks file). Not a placement: no assignment, no bed, no occupancy; the existing stays are unchanged.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

Fill-in B14 (Abounding Peace QuickBooks customers 17 private pay and 30 Dignity, home #20). Added: a billing-only LLC-0001 stay 01/01/2023 to 06/30/2024, the resident''s portion 01/2023 to 06/2024 (17 invoices, $1,324.82 a month, $991.80 from 03/2024, 3 late fees) and Dignity 01/2023 to 08/2023 (7 invoices); all paid. June 2023 has no private-pay invoice in QuickBooks. Not imported: Dignity 09/2023 and MasterCare 03/2025 (already billed by LLC-0010), the 2025 clearing invoice 154824 and its payments, $0.00 invoices, and the P&I (PNI) entries (see the import report). LLC-0009 / LLC-0010 rows unchanged.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 24 or (v_out->>'inv_total')::numeric <> 41050.73 or (v_out->>'pay_total')::numeric <> 41050.73
     or (v_out->>'inv_late_fee_count')::int <> 3 or (v_out->>'line_total')::numeric <> 41050.73 or (v_out->>'line_count')::int <> 27 or (v_out->>'pay_count')::int <> 29
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2023-01-01'::date,'2024-06-30'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 41050.73 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"66666666-7777-4888-8999-aaaaaaaaaaaa": 7, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 17}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person LY committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person LY skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'df1ccc79-5604-445d-b804-bdac3b56adc7';
  v_res uuid := 'e383a52b-bdb4-596c-bec5-309bf67d0471';
  v_note uuid := 'b0fe7339-e115-5754-8ed9-a2a2bfe05190';
  v_stay uuid := '713638d0-e390-505c-8daa-2ee62eb5174a';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 317 (Kaiser, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 7000.0, "s": "2024-12-12", "e": "2025-01-11", "rt": "monthly", "id": "03a5a20e-60a3-539e-86fe-d4f1a464f2f9", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 317 (Kaiser, deleted in QuickBooks)). Kaiser; monthly rate 7,000.00, 2024-12-12 to 2025-01-11. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "154878", "num": "154878-BP", "dt": "2024-12-20", "due": "2025-01-19", "ps": "2024-12-12", "pe": "2025-01-11", "tot": 7000.0, "paid": 7000.0, "wo": 0.0, "st": "paid", "qid": "3542", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 154878 (id 3542), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B14). Only invoice in QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "154878-BP", "d": "Board & Care Services - Kaiser, 12/12/2024 to 01/11/2025", "ct": "room_and_board", "q": 1, "u": 7000.0, "a": 7000.0, "ps": "2024-12-12", "pe": "2025-01-11"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3659", "num": "154878-BP", "a": 7000.0, "d": "2025-02-10", "m": "check", "ref": "0025240153", "n": "QuickBooks payment 3659, method check, check 0025240153, deposited to WF Checking (x2233). QuickBooks memo: \"PIF with Check # 002540153\".", "qt": 7000.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='bq.|pk.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('21df8bd112c5fdfff7989f3334814f9b','37049921c285bf914a8b959680b5fc82')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Bq.', 'Pk.', '1901-01-01', 'bq.|pk.|1901-01-01', 'discharged', v_llc, '2024-12-12', '2025-01-11', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: Kaiser, admitted 12/12/2024, out 01/11/2025. QuickBooks names no Abounding Peace home, so home #5 (the LLC''s primary home) is used. Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2024-12-12', '2025-01-11', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: Kaiser, admitted 12/12/2024, out 01/11/2025. QuickBooks names no Abounding Peace home, so home #5 (the LLC''s primary home) is used. Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

NEW resident B14 (Abounding Peace QuickBooks customer 317, Kaiser). Added: Kaiser 12/12/2024 to 01/11/2025 (1 invoice, $7,000.00, paid by Kaiser check). Home not named in QuickBooks (home #5 used). Date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 7000.0 or (v_out->>'pay_total')::numeric <> 7000.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 7000.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-12-12'::date,'2025-01-11'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 7000.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person BP committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person BP skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'df1ccc79-5604-445d-b804-bdac3b56adc7';
  v_res uuid := 'a1bb5543-e34e-59dc-ae29-7d93c6ec6e9b';
  v_note uuid := '7b10a7a8-d870-5d0c-9d68-4ba95373f3d1';
  v_stay uuid := '3bf0e9e7-3cd2-5c93-b36e-687aacba97d1';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 2 (private pay, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4000.0, "s": "2023-04-07", "e": "2023-05-06", "rt": "monthly", "id": "0cada29e-42bc-5cf9-8c1f-0c0a560b551c", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 2 (private pay, deleted in QuickBooks)). Private Pay (Full Private Pay); monthly rate 4,000.00, 2023-04-07 to 2023-05-06. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "538000", "num": "538000-DB", "dt": "2023-04-07", "due": "2023-04-07", "ps": "2023-04-07", "pe": "2023-05-06", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "28", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 538000 (id 28), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B14). QuickBooks number \"538,000\", service date 04/07/2023. Voided invoice 538,001 ($0.00) skipped. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "538000-DB", "d": "Board & Care Services - Private Pay (Full Private Pay), 04/07/2023 to 05/06/2023 (one month from the move-in)", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2023-04-07", "pe": "2023-05-06"}]'::jsonb;
  j_pay jsonb := '[{"qb": "29", "num": "538000-DB", "a": 4000.0, "d": "2023-04-12", "m": "ach", "ref": "", "n": "QuickBooks payment 29, method none named in QuickBooks (recorded as ach), recorded to \"DO NOT USE - Payments to deposit\".", "qt": 4000.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dk.|bx.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('4b1c0dd4c45ffc5db368b040052f1608','bda9c845e6969fdac9b952a779710dde')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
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
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Dk.', 'Bx.', '1901-01-01', 'dk.|bx.|1901-01-01', 'discharged', v_llc, '2023-04-07', '2023-05-06', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: home #5, admitted 04/07/2023, shared room $4,000 a month. No move-out date in QuickBooks: the stay ends with the one month billed (04/07/2023 to 05/06/2023). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2023-04-07', '2023-05-06', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: home #5, admitted 04/07/2023, shared room $4,000 a month. No move-out date in QuickBooks: the stay ends with the one month billed (04/07/2023 to 05/06/2023). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

NEW resident B14 (Abounding Peace QuickBooks customer 2, private pay). Added: 04/07/2023 to 05/06/2023 (1 invoice, $4,000.00, paid; the QuickBooks payment was recorded to "DO NOT USE - Payments to deposit"). Move-out date and date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 4000.0 or (v_out->>'pay_total')::numeric <> 4000.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 4000.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2023-04-07'::date,'2023-05-06'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 4000.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DB committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DB skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'edb9aad7-684d-4a6a-bbda-0fe854d9a463';
  v_res uuid := '3e54e9de-72df-5099-bf14-04e8380b9bad';
  v_note uuid := '30da9e9e-5794-5ae0-98ce-958144fa6872';
  v_stay uuid := '8b790f7b-ef64-5774-b041-b138622b3b52';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 325 (ILS, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "pn": "ILS", "pt": "ils", "bt": "long_term", "rate": 5450.0, "s": "2025-02-03", "e": "2025-02-18", "rt": "monthly", "id": "ec07cd5a-226f-5e8a-888a-1025e1c5d2e7", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 325 (ILS, deleted in QuickBooks)). ILS; monthly rate 5,450.00, 2025-02-03 to 2025-02-18. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "154890", "num": "154890-DJ", "dt": "2025-02-19", "due": "2025-02-19", "ps": "2025-02-03", "pe": "2025-02-18", "tot": 5450.0, "paid": 5450.0, "wo": 0.0, "st": "paid", "qid": "3710", "pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "cu": "ab9598d6-3cfd-4da2-9712-103115f28b2b", "ln": "QB invoice 154890 (id 3710), billed to ILS, Abounding Peace Elderly Care QuickBooks (piece B14). QuickBooks memo: \"Final Billing\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "154890-DJ", "d": "Board & Care Services - ILS, 02/03/2025 to 02/18/2025 (final billing)", "ct": "room_and_board", "q": 1, "u": 5450.0, "a": 5450.0, "ps": "2025-02-03", "pe": "2025-02-18"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3974", "num": "154890-DJ", "a": 5450.0, "d": "2025-03-12", "m": "ach", "ref": "", "n": "QuickBooks payment 3974, method ACH, deposited to WF Checking (x2233).", "qt": 5450.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dj.|jt.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('13d4edeb5077d6d6a132398ef7c816a1','a9b24b298e59887dda0615861c059a19')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('69270837-a325-4272-851c-8fe5938599d1')) <> 1 or (select count(*) from accounting_customer where id in ('ab9598d6-3cfd-4da2-9712-103115f28b2b')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Dj.', 'Jt.', '1901-01-01', 'dj.|jt.|1901-01-01', 'discharged', v_llc, '2025-02-03', '2025-02-18', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: ILS, admitted 02/03/2025, out 02/18/2025; address 7124 Hayward Drive (home #15). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2025-02-03', '2025-02-18', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: ILS, admitted 02/03/2025, out 02/18/2025; address 7124 Hayward Drive (home #15). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

NEW resident B14 (Abounding Peace QuickBooks customer 325, ILS). Added: ILS 02/03/2025 to 02/18/2025 (1 invoice, $5,450.00, paid by ACH). The private-pay customer 326 has no invoices. Date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 5450.0 or (v_out->>'pay_total')::numeric <> 5450.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 5450.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2025-02-03'::date,'2025-02-18'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 5450.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"69270837-a325-4272-851c-8fe5938599d1": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DJ committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DJ skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'df1ccc79-5604-445d-b804-bdac3b56adc7';
  v_res uuid := '92c267bc-ea1d-578c-8c8c-0d22adf88054';
  v_note uuid := 'f9a8c3c8-1aee-5d6b-b89b-247faec7496b';
  v_stay uuid := '94b3f2fa-636e-5025-bc1f-9fa995ed858f';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 218 (Kaiser, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 6000.0, "s": "2024-04-04", "e": "2024-04-25", "rt": "monthly", "id": "5883a42f-53ec-5596-a052-5f080ea53c54", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 218 (Kaiser, deleted in QuickBooks)). Kaiser; monthly rate 6,000.00, 2024-04-04 to 2024-04-25. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "012206", "num": "012206-FP", "dt": "2024-05-05", "due": "2024-06-04", "ps": "2024-04-04", "pe": "2024-04-25", "tot": 6000.0, "paid": 6000.0, "wo": 0.0, "st": "paid", "qid": "1528", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 012206 (id 1528), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B14). Voided invoice 12132 ($0.00) skipped. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "012206-FP", "d": "Board & Care Services - Kaiser, 04/04/2024 to 04/25/2024", "ct": "room_and_board", "q": 1, "u": 6000.0, "a": 6000.0, "ps": "2024-04-04", "pe": "2024-04-25"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1802", "num": "012206-FP", "a": 6000.0, "d": "2024-04-20", "m": "check", "ref": "24015326", "n": "QuickBooks payment 1802, method check, check 24015326, deposited to WF Checking (x2233).", "qt": 6000.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='fk.|pf.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('7c6aa8086dcffc7cf49d5d9c33fda98a','70110f06c0f320b20cf3b0ed276d3f82','75933ffc70cf0b00951242245ac339c7','1fe22551c058652b05c5da846612c418','64cb71541afa9beaa6ede672f88f8248','58e999cc235f543b8a7f56171fb17984')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='12206-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d')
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
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Fk.', 'Pf.', '1901-01-01', 'fk.|pf.|1901-01-01', 'deceased', v_llc, '2024-04-04', '2024-04-25', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: Kaiser, home #5, admitted 04/04/2024, $6,000 a month; died 04/25/2024. Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2024-04-04', '2024-04-25', 'deceased', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: Kaiser, home #5, admitted 04/04/2024, $6,000 a month; died 04/25/2024. Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

NEW resident B14 (Abounding Peace QuickBooks customer 218, Kaiser). Added: Kaiser 04/04/2024 to 04/25/2024 (1 invoice, $6,000.00, paid by Kaiser check 24015326). Died 04/25/2024. Date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 6000.0 or (v_out->>'pay_total')::numeric <> 6000.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 6000.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-04-04'::date,'2024-04-25'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 6000.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person FP committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person FP skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'df1ccc79-5604-445d-b804-bdac3b56adc7';
  v_res uuid := 'a5c2eb34-0000-55e0-ba1b-1b51c750bb62';
  v_note uuid := '10148234-ce21-5951-9cb5-0b7d21836478';
  v_stay uuid := '1cfce8c9-000c-57c0-8a3c-10c5a2060566';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 43 (private pay, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4800.0, "s": "2023-02-01", "e": "2023-02-28", "rt": "monthly", "id": "09da868e-0b43-5e7a-a176-613cf9f36437", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 43 (private pay, deleted in QuickBooks)). Private Pay (Full Private Pay); monthly rate 4,800.00, 2023-02-01 to 2023-02-28. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "556000", "num": "556000-JM", "dt": "2023-08-24", "due": "2023-09-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 3909.0, "paid": 135.78, "wo": 3773.22, "st": "paid", "qid": "442", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 556000 (id 442), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B14). QuickBooks number \"556.000\": $4,800.00 for February 2023 less a -$891.00 \"Paid amount\" line, as in QuickBooks. $3,773.22 written off in QuickBooks; $135.78 paid. QuickBooks payment 965 of 01/10/2024 to \"Allowance for bad debts\"."}]'::jsonb;
  j_line jsonb := '[{"num": "556000-JM", "d": "Board & Care Services - Private Pay (Full Private Pay), Feb 2023", "ct": "room_and_board", "q": 1, "u": 4800.0, "a": 4800.0, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "556000-JM", "d": "Paid amount (QuickBooks invoice line)", "ct": "credit", "q": 1, "u": -891.0, "a": -891.0, "ps": "2023-02-01", "pe": "2023-02-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "594", "num": "556000-JM", "a": 135.78, "d": "2023-11-02", "m": "check", "ref": "537846", "n": "QuickBooks payment 594, method check, check 537846, deposited to WF Checking (x2233).", "qt": 135.78}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jh.|mh.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('c53b2133767109ac6bd86c2dae17552c','b29f8a9f37df9d8dc1d8e62905110cc6','352c421b476bb7655ebacf8c3d62a96e','e67e7efef8ba221d34200949329f3efe')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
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
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Jh.', 'Mh.', '1901-01-01', 'jh.|mh.|1901-01-01', 'discharged', v_llc, '2023-02-01', '2023-02-28', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks has one invoice, for February 2023, and no address or notes naming a home, so home #5 (the LLC''s primary home) is used. Move-in and move-out dates are not in QuickBooks: the stay is the month billed. Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2023-02-01', '2023-02-28', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks has one invoice, for February 2023, and no address or notes naming a home, so home #5 (the LLC''s primary home) is used. Move-in and move-out dates are not in QuickBooks: the stay is the month billed. Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

NEW resident B14 (Abounding Peace QuickBooks customer 43). Added: February 2023 (1 invoice, $3,909.00 after a -$891.00 "Paid amount" line; $135.78 paid by check, $3,773.22 written off in QuickBooks to bad debt on 01/10/2024). Home, move dates and date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3909.0 or (v_out->>'pay_total')::numeric <> 135.78
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3909.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2023-02-01'::date,'2023-02-28'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 3773.22 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 135.78 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JM committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JM skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := 'dd9dc1d3-75be-53f0-9f01-120e167471b9';
  v_note uuid := '60f081ff-bb77-5b72-b48b-017af74995cf';
  v_stay uuid := '1787284b-4dee-58c9-badc-539743b74304';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 58 (private pay "old debt", deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 960.0, "s": "2023-01-01", "e": "2023-01-31", "rt": "monthly", "id": "36338245-67ae-501e-9a77-c1f5599c6d63", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 58 (private pay \"old debt\", deleted in QuickBooks)). Private Pay (Resident''s Portion); monthly rate 960.00, 2023-01-01 to 2023-01-31. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": true, "leg": "494001", "num": "494001-JWI", "dt": "2023-12-08", "due": "2024-01-07", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 1060.0, "paid": 0.0, "wo": 1060.0, "st": "write_off", "qid": "719", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 494001 (id 719), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). QuickBooks number \"494,001\" (old debt billed 12/08/2023). $1,060.00 written off in QuickBooks (whole invoice). QuickBooks payment 1820 of 05/09/2024 to \"Allowance for bad debts\", memo \"Forgiven\"."}]'::jsonb;
  j_line jsonb := '[{"num": "494001-JWI", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jan 2023", "ct": "room_and_board", "q": 1, "u": 960.0, "a": 960.0, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "494001-JWI", "d": "Late fee - Jan 2023", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2023-01-01", "pe": "2023-01-31"}]'::jsonb;
  j_pay jsonb := '[]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jw.|wk.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('87c481519d00449e52899ad98e3c3047','63a919c25597291ea7b8f6ced4a29ea6')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 1 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Jw.', 'Wk.', '1901-01-01', 'jw.|wk.|1901-01-01', 'discharged', v_llc, '2022-12-13', '2023-01-10', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: home #20, admitted 12/13/2022, to hospital 01/10/2023 (did not return in this QuickBooks file). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2022-12-13', '2023-01-10', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: home #20, admitted 12/13/2022, to hospital 01/10/2023 (did not return in this QuickBooks file). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

NEW resident B14 (Abounding Peace QuickBooks customer 58, old private-pay debt). Added: January 2023 resident''s portion (1 invoice, $1,060.00 incl. a $100.00 late fee), written off in full in QuickBooks ("Forgiven", 05/09/2024). Date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 1060.0 or (v_out->>'pay_total')::numeric <> 0.0
     or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 1060.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 0
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2022-12-13'::date,'2023-01-10'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 1060.0 or (v_out->>'inv_wo_count')::int <> 1 or (v_out->>'inv_paid')::numeric <> 0.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"8b9b9573-03e5-488f-80c8-a750ce08d6f2": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JWI committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JWI skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B14';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := '363075e8-cbe5-5978-bff7-8194ee617375';
  v_note uuid := 'ab85b983-ffd8-5c50-9871-9b2f71af8362';
  v_stay uuid := '95829738-25cb-591f-8e90-6fb8e762e759';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B14) | Abounding Peace Elderly Care QB customer 59 (private pay 2022, deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1300.0, "s": "2022-09-01", "e": "2022-09-30", "rt": "monthly", "id": "1b8ee7d3-8be0-531a-8208-deca0235749e", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 59 (private pay 2022, deleted in QuickBooks)). Private Pay (Resident''s Portion); monthly rate 1,300.00, 2022-09-01 to 2022-09-30. Ended; never billed by the CRM (piece B14)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "418003", "num": "418003-JPA", "dt": "2022-09-30", "due": "2022-10-30", "ps": "2022-09-01", "pe": "2022-09-30", "tot": 1300.0, "paid": 0.0, "wo": 1300.0, "st": "write_off", "qid": "721", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 418003 (id 721), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B14). QuickBooks number \"418,003\", line \"Unpaid debt 2022\". $1,300.00 written off in QuickBooks (whole invoice). QuickBooks payment 740 of 12/14/2023 to \"Allowance for bad debts\"."}]'::jsonb;
  j_line jsonb := '[{"num": "418003-JPA", "d": "Board & Care Services - Private Pay (Resident''s Portion), unpaid 2022 balance (placed in Sep 2022)", "ct": "room_and_board", "q": 1, "u": 1300.0, "a": 1300.0, "ps": "2022-09-01", "pe": "2022-09-30"}]'::jsonb;
  j_pay jsonb := '[]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jx.|pq.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('c3355fa13a4623d320b12403c30a1b27','4eca43bc4631bc87cb5c60e4f10280ae','b6b3e7368848e60af89dc02480cd4b0a','169605bc429ddba093bf484c1096f305')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 1 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Jx.', 'Pq.', '1901-01-01', 'jx.|pq.|1901-01-01', 'discharged', v_llc, '2022-07-13', '2022-10-01', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: home #20, 07/13/2022 to 10/01/2022. Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2022-07-13', '2022-10-01', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: home #20, 07/13/2022 to 10/01/2022. Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14 (imported 12/22/2026)

NEW resident B14 (Abounding Peace QuickBooks customer 59). Added: the unpaid 2022 balance (1 invoice, $1,300.00), written off in full in QuickBooks on 12/14/2023. Date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B14%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 1300.0 or (v_out->>'pay_total')::numeric <> 0.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 1300.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 0
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2022-07-13'::date,'2022-10-01'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 1300.0 or (v_out->>'inv_wo_count')::int <> 1 or (v_out->>'inv_paid')::numeric <> 0.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"8b9b9573-03e5-488f-80c8-a750ce08d6f2": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JPA committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JPA skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
