-- QuickBooks legacy import, Golden Legacy Elderly Care (CRM LLC-0004). Batch QB-LEGACY-2026-12-LLC0004-P3-B04: FILL-IN.
-- Migration version stamp: placeholder, the committer picks it (later than the live ledger max).
-- People who ALREADY are CRM residents. Only QuickBooks invoices / payments the CRM does not have are added; no existing row is
-- changed or deleted, and no resident, assignment, bed, current stay or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0004):
--   person DC: 13 invoices $33,700.00 (13 lines), 13 payment rows $33,700.00, 0 write-offs $0.00, 2 ended profiles, 6 PNI rows, open balance $0.00.
--   person BC: 7 invoices $35,652.80 (7 lines), 7 payment rows $35,652.80, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person JL: 9 invoices $55,445.70 (9 lines), 9 payment rows $55,445.70, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person DDK: 10 invoices $19,812.44 (10 lines), 7 payment rows $18,445.70, 3 write-offs $1,366.74, 2 ended profiles, 0 PNI rows, open balance $0.00.
-- Held / not imported (REPORT.md): person DC: QB invoice 434618 (Oct 2024, $4,356.46 incl. a $100.00 late fee) with QB payment
-- 2977 and QB invoice 434659 (Dec 2024, $4,356.46 incl. a $100.00 late fee) with QB payment 3471: QuickBooks shows no $4,356.46
-- deposit, only $4,256.46 ones (GL-Q4b2). Person KK is not in this file: the CRM already holds QB 434980, 434985,
-- 435050 and 435053 as one lump invoice. Person FR is deferred (REMAINING.txt).
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY company and ANY status (commas,
-- spaces, leading zeros ignored; only the listed rows of other people in other companies that share a QB number are exempt);
-- a CRM invoice of the same person, same payer TYPE (MasterCare / private pay) and an overlapping period (any company, not void; a missing, backwards or typo
-- period end counts as the period-start month); a payment of the person (any company) with the same amount and date as a QuickBooks payment; an
-- existing QuickBooks payment id (as qb_payment_id, or as a same-amount reference number) in LLC-0004, or a payment with the same
-- check / Bill.com reference and date; any post-check mismatch; and a checksum of every row the person already has (resident,
-- stays, profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations)
-- taken before and after the block, which must match. The payment trigger payment_clears_collections_queue refreshes an open
-- collection case of the same person and payer; the block puts back last_activity_at, and balance_due only when the trigger's
-- recomputation equals an unchanged open balance (fixed restore from legacylane fix7). A failed block rolls back with a WARNING
-- (never fails the deploy; re-running writes nothing). Attribution: System. Nothing here bills, schedules or emails.
-- Proof: b04b/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B04';
  v_llc text := 'LLC-0004';
  v_fac uuid := '8c749002-251a-4a7c-8bf5-0f501f62dea8';
  v_res uuid := 'a172bfa0-dabc-4318-b7f2-aa395a41d4fb';
  v_note uuid := 'c051fd66-ddd4-576a-b70c-aa3e00011311';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B04b) | Golden Legacy Elderly Care QB customer 174 (private pay) / 175 (MasterCare)';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1343.54, "s": "2024-07-01", "e": "2024-12-31", "rt": "monthly", "id": "d7f09d9f-ff84-5b16-92f8-cf233d27c9a0", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 174 (private pay) / 175 (MasterCare)). Private Pay (Resident''s Portion); monthly rate 1,343.54, 2024-07-01 to 2024-12-31. Ended; never billed by the CRM (fill-in B04b)."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 4256.46, "s": "2024-07-01", "e": "2025-02-28", "rt": "monthly", "id": "6e094a6b-0b85-5a9c-b661-ff1ee96fc097", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 174 (private pay) / 175 (MasterCare)). MasterCare Long-Term; monthly rate 4,256.46, 2024-07-01 to 2025-02-28. Ended; never billed by the CRM (fill-in B04b)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "460126", "num": "460126-DC", "dt": "2024-06-20", "due": "2024-07-10", "ps": "2024-07-01", "pe": "2024-07-31", "tot": 1343.54, "paid": 1343.54, "wo": 0.0, "st": "paid", "qid": "2231", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 460126 (id 2231), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks shows the number as 460,126. Paid in full in QuickBooks."}, {"lf": false, "leg": "460149", "num": "460149-DC", "dt": "2024-07-20", "due": "2024-08-10", "ps": "2024-08-01", "pe": "2024-08-31", "tot": 1343.54, "paid": 1343.54, "wo": 0.0, "st": "paid", "qid": "2313", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 460149 (id 2313), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks shows the number as 460,149. Paid in full in QuickBooks."}, {"lf": false, "leg": "460167", "num": "460167-DC", "dt": "2024-08-19", "due": "2024-09-10", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 1343.54, "paid": 1343.54, "wo": 0.0, "st": "paid", "qid": "2455", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 460167 (id 2455), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks invoice total $1,396.87: the cigarette lines (July $29.88, August $23.45) are a PNI purchase. QuickBooks shows the number as 460,167. Paid in full in QuickBooks."}, {"lf": false, "leg": "434620", "num": "434620-DC", "dt": "2024-09-20", "due": "2024-10-10", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 1343.54, "paid": 1343.54, "wo": 0.0, "st": "paid", "qid": "2578", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 434620 (id 2578), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "434648", "num": "434648-DC", "dt": "2024-10-20", "due": "2024-11-10", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 1343.54, "paid": 1343.54, "wo": 0.0, "st": "paid", "qid": "2836", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 434648 (id 2836), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks invoice total $1,396.87: the cigarette lines ($53.33) are a PNI purchase. Paid in full in QuickBooks."}, {"lf": false, "leg": "434658", "num": "434658-DC", "dt": "2024-11-18", "due": "2024-12-10", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 1343.54, "paid": 1343.54, "wo": 0.0, "st": "paid", "qid": "2940", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 434658 (id 2940), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks item \"Private Room\". Paid in full in QuickBooks."}, {"lf": true, "leg": "434679", "num": "434679-DC", "dt": "2024-11-26", "due": "2024-11-26", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 100.0, "paid": 100.0, "wo": 0.0, "st": "paid", "qid": "2979", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 434679 (id 2979), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks invoice total $165.00: the cigarette carton ($65.00) is a PNI purchase; the $100.00 late fee is the invoice. Paid in full in QuickBooks."}, {"lf": false, "leg": "460127", "num": "460127-DC", "dt": "2024-06-30", "due": "2024-08-29", "ps": "2024-07-01", "pe": "2024-07-31", "tot": 4256.46, "paid": 4256.46, "wo": 0.0, "st": "paid", "qid": "2232", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 460127 (id 2232), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks memo says \"Billing for 06/01/25-06/30/25\" on an invoice dated 06/30/2024; imported as July 2024 (GL-Q4b1). QuickBooks shows the number as 460,127. Paid in full in QuickBooks."}, {"lf": false, "leg": "460150", "num": "460150-DC", "dt": "2024-07-20", "due": "2024-09-03", "ps": "2024-08-01", "pe": "2024-08-31", "tot": 4256.46, "paid": 4256.46, "wo": 0.0, "st": "paid", "qid": "2314", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 460150 (id 2314), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks shows the number as 460,150. Paid in full in QuickBooks."}, {"lf": false, "leg": "460171", "num": "460171-DC", "dt": "2024-08-20", "due": "2024-10-04", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 4256.46, "paid": 4256.46, "wo": 0.0, "st": "paid", "qid": "2459", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 460171 (id 2459), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). The Oct 2024 invoice (434618) is held (GL-Q4b2). QuickBooks shows the number as 460,171. Paid in full in QuickBooks."}, {"lf": false, "leg": "434646", "num": "434646-DC", "dt": "2024-10-20", "due": "2024-12-04", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 4256.46, "paid": 4256.46, "wo": 0.0, "st": "paid", "qid": "2834", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 434646 (id 2834), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). The Dec 2024 invoice (434659) is held (GL-Q4b2). Paid in full in QuickBooks."}, {"lf": false, "leg": "434708", "num": "434708-DC", "dt": "2024-12-31", "due": "2025-03-01", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 4256.46, "paid": 4256.46, "wo": 0.0, "st": "paid", "qid": "3196", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 434708 (id 3196), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "434735", "num": "434735-DC", "dt": "2025-02-11", "due": "2025-03-10", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 4256.46, "paid": 4256.46, "wo": 0.0, "st": "paid", "qid": "3406", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 434735 (id 3406), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). March 2025 onward is already in the CRM (LLC-0010). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "460126-DC", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jul 2024", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "460149-DC", "d": "Board & Care Services - Private Pay (Resident''s Portion), Aug 2024", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "460167-DC", "d": "Board & Care Services - Private Pay (Resident''s Portion), Sep 2024", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "434620-DC", "d": "Board & Care Services - Private Pay (Resident''s Portion), Oct 2024", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "434648-DC", "d": "Board & Care Services - Private Pay (Resident''s Portion), Nov 2024", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "434658-DC", "d": "Board & Care Services - Private Pay (Resident''s Portion), Dec 2024", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "434679-DC", "d": "Late fee - applied 11/27/2024 (QuickBooks invoice 434679, memo \"PNI\")", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "460127-DC", "d": "Board & Care Services - MasterCare Long-Term, Jul 2024", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "460150-DC", "d": "Board & Care Services - MasterCare Long-Term, Aug 2024", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "460171-DC", "d": "Board & Care Services - MasterCare Long-Term, Sep 2024", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "434646-DC", "d": "Board & Care Services - MasterCare Long-Term, Nov 2024", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "434708-DC", "d": "Board & Care Services - MasterCare Long-Term, Jan 2025", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "434735-DC", "d": "Board & Care Services - MasterCare Long-Term, Feb 2025", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2025-02-01", "pe": "2025-02-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2251", "num": "460126-DC", "a": 1343.54, "d": "2024-07-03", "m": "check", "ref": "1071", "n": "QuickBooks method check 1071 (Wells Fargo 4521)."}, {"qb": "2420", "num": "460149-DC", "a": 1343.54, "d": "2024-08-05", "m": "check", "ref": "1073", "n": "QuickBooks method check 1073 (Wells Fargo 4521)."}, {"qb": "2515", "num": "460167-DC", "a": 1343.54, "d": "2024-09-03", "m": "check", "ref": "1074", "n": "QuickBooks method check 1074 (Wells Fargo 4521). One QuickBooks payment of $1,396.87: $1,343.54 here, $53.33 on the cigarettes (PNI)."}, {"qb": "2771", "num": "434620-DC", "a": 1343.54, "d": "2024-10-01", "m": "check", "ref": "1075", "n": "QuickBooks method check 1075 (Wells Fargo 4521)."}, {"qb": "2869", "num": "434648-DC", "a": 1343.54, "d": "2024-11-04", "m": "check", "ref": "1078", "n": "QuickBooks method check 1078 (Wells Fargo 4521). One QuickBooks payment of $1,396.87: $1,343.54 here, $53.33 on the cigarettes (PNI)."}, {"qb": "2998", "num": "434658-DC", "a": 1343.54, "d": "2024-12-04", "m": "check", "ref": "1079", "n": "QuickBooks method check 1079 (Wells Fargo 4521)."}, {"qb": "3003", "num": "434679-DC", "a": 100.0, "d": "2024-12-06", "m": "check", "ref": "1080", "n": "QuickBooks method check 1080 (Wells Fargo 4521). One QuickBooks payment of $165.00: $100.00 here, $65.00 on the cigarette carton (PNI)."}, {"qb": "2791", "num": "460127-DC", "a": 4256.46, "d": "2024-11-19", "m": "ach", "ref": "", "n": "QuickBooks method ACH, reference \"payment released10/16\", deposited to Cash & Cash Equivalents and entered 10/11/2024; matches the $4,256.46 MasterCare Bill Pay bank deposit of 11/19/2024 (QB deposit 3137)."}, {"qb": "3659", "num": "460150-DC", "a": 4256.46, "d": "2025-01-09", "m": "other", "ref": "", "n": "QuickBooks payment has no method recorded; entered in QuickBooks on 04/29/2025; matches the $4,256.46 bank deposit of 01/10/2025 (QB deposit 3307). Imported as method other."}, {"qb": "2612", "num": "460171-DC", "a": 4256.46, "d": "2024-09-09", "m": "other", "ref": "", "n": "QuickBooks payment has no method recorded (deposited to Wells Fargo 4521); imported as method other."}, {"qb": "2903", "num": "434646-DC", "a": 4256.46, "d": "2024-10-16", "m": "other", "ref": "", "n": "QuickBooks payment has no method recorded (deposited to Wells Fargo 4521); imported as method other. Dated before the invoice (10/20/2024)."}, {"qb": "3566", "num": "434708-DC", "a": 4256.46, "d": "2025-04-04", "m": "ach", "ref": "", "n": "QuickBooks method ACH, reference \"4.4.25\" (Wells Fargo 4521)."}, {"qb": "3469", "num": "434735-DC", "a": 4256.46, "d": "2025-02-28", "m": "ach", "ref": "", "n": "QuickBooks method ACH, reference \"ach 2.28.25\" (Wells Fargo 4521)."}]'::jsonb;
  j_pni jsonb := '[{"k": "DC QB invoice 460167 lines", "t": "purchase", "a": 53.33, "d": "2024-08-19", "ds": "Cigarettes July and August (QuickBooks invoice 460167 lines)", "src": "QuickBooks legacy", "ref": "460167", "m": "other", "n": "Lines on QuickBooks invoice 460167: July $29.88 + August $23.45 (rent imported separately)."}, {"k": "DC QB payment 2515 part", "t": "deposit", "a": 53.33, "d": "2024-09-03", "ds": "Check paying the cigarettes", "src": "QuickBooks legacy", "ref": "1074", "m": "check", "n": "$53.33 of QuickBooks payment 2515 (check 1074, $1,396.87), applied to invoice 460167."}, {"k": "DC QB invoice 434648 lines", "t": "purchase", "a": 53.33, "d": "2024-10-20", "ds": "Cigarettes (QuickBooks invoice 434648 lines)", "src": "QuickBooks legacy", "ref": "434648", "m": "other", "n": "Lines on QuickBooks invoice 434648 (rent imported separately)."}, {"k": "DC QB payment 2869 part", "t": "deposit", "a": 53.33, "d": "2024-11-04", "ds": "Check paying the cigarettes", "src": "QuickBooks legacy", "ref": "1078", "m": "check", "n": "$53.33 of QuickBooks payment 2869 (check 1078, $1,396.87), applied to invoice 434648."}, {"k": "DC QB invoice 434679 line", "t": "purchase", "a": 65.0, "d": "2024-11-26", "ds": "Cigarette carton (QuickBooks invoice 434679 line)", "src": "QuickBooks legacy", "ref": "434679", "m": "other", "n": "Line on QuickBooks invoice 434679 (late fee imported separately)."}, {"k": "DC QB payment 3003 part", "t": "deposit", "a": 65.0, "d": "2024-12-06", "ds": "Check paying the cigarette carton", "src": "QuickBooks legacy", "ref": "1080", "m": "check", "n": "$65.00 of QuickBooks payment 3003 (check 1080, $165.00), applied to invoice 434679."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('d70a851f4de9df19d2d376207c131d62')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (sibling piece B04a; QB numbers are unique within one QuickBooks file).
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
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0004; a payment of this
  -- person or of LLC-0004 with the same check / Bill.com reference and date
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric) where a.llc_id=v_llc
               and (a.qb_payment_id=x.qb or (ltrim(coalesce(a.reference_number,''),'0')=x.qb and a.amount=x.a) or a.reference_number='QB Payment ID '||x.qb)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  -- B04a: a payment of this person (any company, not soft-deleted) with the same amount and date as a QuickBooks payment
  -- (catches one keyed by hand with no QuickBooks id or reference)
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date) where a.resident_id=v_res and a.amount=x.a and a.payment_date=x.d
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment of this person with the same amount and date exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b (imported 12/22/2026)

Fill-in B04b (Golden Legacy QuickBooks, Golden Legacy III address, before the CRM history in LLC-0012 / LLC-0010). Added: private pay (resident''s portion) July-Dec 2024 (6 invoices, $1,343.54) plus a $100.00 late fee invoice (Nov 2024), and MasterCare Long-Term July-Sep 2024, Nov 2024, Jan and Feb 2025 (6 invoices, $4,256.46), all paid in QuickBooks. Cigarette charges ($171.66) and the check parts that paid them are PNI rows. NOT imported (question): MasterCare Oct 2024 (QB 434618) and Dec 2024 (QB 434659), each $4,356.46 with a $100.00 late fee, and their payments 2977 / 3471: no $4,356.46 bank deposit is in QuickBooks. No stay was added: the CRM stay says LLC-0010 from 05/11/2024 (question).',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 13 or (v_out->>'inv_total')::numeric <> 33700.0 or (v_out->>'pay_total')::numeric <> 33700.0
     or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 33700.0 or (v_out->>'line_count')::int <> 13 or (v_out->>'pay_count')::int <> 13
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 33700.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 6 or (v_out->>'pni_deposits')::numeric <> 171.66 or (v_out->>'pni_purchases')::numeric <> 171.66
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 6, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DC committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DC skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B04';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'e0c26237-b796-4fd8-8a3f-782647bca9ed';
  v_res uuid := '8f1ee553-a3b0-4878-bf7c-b04a1df75fdd';
  v_note uuid := '37213a08-c81b-5cf7-b3ca-fd6ee1b4ed7c';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B04b) | Golden Legacy Elderly Care QB customer 230 (MasterCare Recuperative) / 298 (MasterCare)';
  j_prof jsonb := '[{"pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-07-22", "e": "2025-10-20", "rt": "daily", "id": "3c90c4b5-0a85-508d-bf58-173dabc4d2f0", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 230 (MasterCare Recuperative) / 298 (MasterCare)). MasterCare Recuperative; daily rate 202.70, 2025-07-22 to 2025-10-20. Ended; never billed by the CRM (fill-in B04b)."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 7300.0, "s": "2026-02-19", "e": "2026-04-30", "rt": "monthly", "id": "e8d24cbc-bdcd-5347-8815-6ff6dc161597", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 230 (MasterCare Recuperative) / 298 (MasterCare)). MasterCare Long-Term; monthly rate 7,300.00, 2026-02-19 to 2026-04-30. Ended; never billed by the CRM (fill-in B04b)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "434908", "num": "434908-BC", "dt": "2025-07-31", "due": "2025-09-29", "ps": "2025-07-22", "pe": "2025-07-31", "tot": 2027.0, "paid": 2027.0, "wo": 0.0, "st": "paid", "qid": "4226", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434908 (id 4226), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "434928", "num": "434928-BC", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6283.7, "paid": 6283.7, "wo": 0.0, "st": "paid", "qid": "4344", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434928 (id 4344), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "434956", "num": "434956-BC", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6081.0, "paid": 6081.0, "wo": 0.0, "st": "paid", "qid": "4397", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434956 (id 4397), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "434987", "num": "434987-BC", "dt": "2025-10-16", "due": "2025-12-15", "ps": "2025-10-01", "pe": "2025-10-20", "tot": 4054.0, "paid": 4054.0, "wo": 0.0, "st": "paid", "qid": "4731", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434987 (id 4731), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks memo \"Final Billing 10/01/25-10/20/25 (recup expires)\". Paid in full in QuickBooks."}, {"lf": false, "leg": "209", "num": "209-BC", "dt": "2026-02-28", "due": "2026-04-14", "ps": "2026-02-19", "pe": "2026-02-28", "tot": 2607.1, "paid": 2607.1, "wo": 0.0, "st": "paid", "qid": "5842", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 209 (id 5842), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Prorated from $7,300.00 a month. Paid in full in QuickBooks."}, {"lf": false, "leg": "228", "num": "228-BC", "dt": "2026-03-31", "due": "2026-05-15", "ps": "2026-03-01", "pe": "2026-03-31", "tot": 7300.0, "paid": 7300.0, "wo": 0.0, "st": "paid", "qid": "5873", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 228 (id 5873), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "256", "num": "256-BC", "dt": "2026-04-30", "due": "2026-06-14", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 7300.0, "paid": 7300.0, "wo": 0.0, "st": "paid", "qid": "5924", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 256 (id 5924), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). May 2026 (QB 280) is already in the CRM as 280-BC. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "434908-BC", "d": "Board & Care Services - MasterCare Recuperative, 07/22/2025-07/31/2025 (10 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 2027.0, "a": 2027.0, "ps": "2025-07-22", "pe": "2025-07-31"}, {"num": "434928-BC", "d": "Board & Care Services - MasterCare Recuperative, 08/01/2025-08/31/2025 (31 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "434956-BC", "d": "Board & Care Services - MasterCare Recuperative, 09/01/2025-09/30/2025 (30 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6081.0, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "434987-BC", "d": "Board & Care Services - MasterCare Recuperative, 10/01/2025-10/20/2025 (20 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 4054.0, "a": 4054.0, "ps": "2025-10-01", "pe": "2025-10-20"}, {"num": "209-BC", "d": "Board & Care Services - MasterCare Long-Term, 02/19/2026-02/28/2026 (10 days x $260.71)", "ct": "room_and_board", "q": 1, "u": 2607.1, "a": 2607.1, "ps": "2026-02-19", "pe": "2026-02-28"}, {"num": "228-BC", "d": "Board & Care Services - MasterCare Long-Term, Mar 2026", "ct": "room_and_board", "q": 1, "u": 7300.0, "a": 7300.0, "ps": "2026-03-01", "pe": "2026-03-31"}, {"num": "256-BC", "d": "Board & Care Services - MasterCare Long-Term, Apr 2026", "ct": "room_and_board", "q": 1, "u": 7300.0, "a": 7300.0, "ps": "2026-04-01", "pe": "2026-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "5443", "num": "434908-BC", "a": 2027.0, "d": "2025-12-31", "m": "ach", "ref": "", "n": "QuickBooks method ACH, deposited to Cash & Cash Equivalents; one of the catch-up payments dated 12/31/2025 and entered in QuickBooks on 01/06/2026 (GL-Q4b5)."}, {"qb": "5442", "num": "434928-BC", "a": 6283.7, "d": "2025-12-31", "m": "ach", "ref": "", "n": "QuickBooks method ACH, deposited to Cash & Cash Equivalents; one of the catch-up payments dated 12/31/2025 and entered in QuickBooks on 01/06/2026 (GL-Q4b5)."}, {"qb": "5441", "num": "434956-BC", "a": 6081.0, "d": "2025-12-31", "m": "ach", "ref": "", "n": "QuickBooks method ACH, deposited to Cash & Cash Equivalents; one of the catch-up payments dated 12/31/2025 and entered in QuickBooks on 01/06/2026 (GL-Q4b5)."}, {"qb": "5444", "num": "434987-BC", "a": 4054.0, "d": "2025-12-31", "m": "ach", "ref": "", "n": "QuickBooks method ACH, deposited to Cash & Cash Equivalents; one of the catch-up payments dated 12/31/2025 and entered in QuickBooks on 01/06/2026 (GL-Q4b5)."}, {"qb": "5914", "num": "209-BC", "a": 2607.1, "d": "2026-04-24", "m": "ach", "ref": "", "n": "QuickBooks method ACH, reference \"paid into 1053\", memo \"Pending\". REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account. The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "6004", "num": "228-BC", "a": 7300.0, "d": "2026-06-05", "m": "ach", "ref": "021000023018695", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018695, \"BC - March\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "6003", "num": "256-BC", "a": 7300.0, "d": "2026-06-05", "m": "ach", "ref": "021000023018697", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018697, \"BC Apr\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('61d6b0ba4e5698f0fae0f444daff8e54')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (sibling piece B04a; QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='209-AW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='209-HC' and a.resident_id='4510880f-bef5-44f7-a3e2-bfb22ab78aa3') and not (a.number='209-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='209-LS' and a.resident_id='5d548a09-c4c9-4f91-bc48-fcdf29c2a875') and not (a.number='209-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac') and not (a.number='228-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='228-EM' and a.resident_id='bfe96330-eaaa-4669-af3f-c25375ac7733') and not (a.number='228-SF' and a.resident_id='86548f8f-12a7-41d4-8b00-af7aac30fc3f') and not (a.number='256-DL' and a.resident_id='ea1243e0-8325-421f-a5a3-1d70f5c93dfb') and not (a.number='256-KP' and a.resident_id='c4241e4c-5ccf-4969-8f62-4c77b52f6dc7') and not (a.number='256-PS' and a.resident_id='eb92bd85-c5e3-46eb-8b2c-26536268d9f8') and not (a.number='256-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b')
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0004; a payment of this
  -- person or of LLC-0004 with the same check / Bill.com reference and date
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric) where a.llc_id=v_llc
               and (a.qb_payment_id=x.qb or (ltrim(coalesce(a.reference_number,''),'0')=x.qb and a.amount=x.a) or a.reference_number='QB Payment ID '||x.qb)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  -- B04a: a payment of this person (any company, not soft-deleted) with the same amount and date as a QuickBooks payment
  -- (catches one keyed by hand with no QuickBooks id or reference)
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date) where a.resident_id=v_res and a.amount=x.a and a.payment_date=x.d
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment of this person with the same amount and date exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b (imported 12/22/2026)

Fill-in B04b (Golden Legacy QuickBooks). Added: MasterCare Recuperative 07/22-10/20/2025 (4 invoices, $202.70/day, $18,445.70; recuperative period expired 10/20/2025) and MasterCare Long-Term 02/19-04/30/2026 (3 invoices, $17,207.10), all paid in QuickBooks. The recuperative payments are dated 12/31/2025 (entered 01/06/2026); three MasterCare payments went into the Sacramento Senior Care bed-lease account (Chase 1053). May 2026 (QB 280) is already in the CRM. No stay was added for 2025 (question).',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 35652.8 or (v_out->>'pay_total')::numeric <> 35652.8
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 35652.8 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 35652.8 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person BC committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person BC skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B04';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c';
  v_res uuid := 'dc756f53-53ba-4bc8-ba16-eb259a394d7b';
  v_note uuid := '1cf93f38-1e96-52f6-b9f7-234bec3d89e3';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B04b) | Golden Legacy Elderly Care QB customer 229 (MasterCare Recuperative) / 275 (MasterCare)';
  j_prof jsonb := '[{"pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-07-24", "e": "2025-10-22", "rt": "daily", "id": "7ed914b8-da38-5ffe-980d-a767598718ae", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 229 (MasterCare Recuperative) / 275 (MasterCare)). MasterCare Recuperative; daily rate 202.70, 2025-07-24 to 2025-10-22. Ended; never billed by the CRM (fill-in B04b)."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 7400.0, "s": "2025-12-01", "e": "2026-04-30", "rt": "monthly", "id": "91b5fadb-020e-5723-aa96-3e98eb9ba639", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 229 (MasterCare Recuperative) / 275 (MasterCare)). MasterCare Long-Term; monthly rate 7,400.00, 2025-12-01 to 2026-04-30. Ended; never billed by the CRM (fill-in B04b)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "434907", "num": "434907-JL", "dt": "2025-07-31", "due": "2025-09-29", "ps": "2025-07-24", "pe": "2025-07-31", "tot": 1621.6, "paid": 1621.6, "wo": 0.0, "st": "paid", "qid": "4225", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434907 (id 4225), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "434927", "num": "434927-JL", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6283.7, "paid": 6283.7, "wo": 0.0, "st": "paid", "qid": "4343", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434927 (id 4343), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "434955", "num": "434955-JL", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6081.0, "paid": 6081.0, "wo": 0.0, "st": "paid", "qid": "4396", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434955 (id 4396), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "434986", "num": "434986-JL", "dt": "2025-10-16", "due": "2025-12-15", "ps": "2025-10-01", "pe": "2025-10-22", "tot": 4459.4, "paid": 4459.4, "wo": 0.0, "st": "paid", "qid": "4730", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 434986 (id 4730), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks memo \"Final billing 10/01/25-10/22/25 (recup expires)\". QuickBooks has no invoice for 10/23-11/30/2025. Paid in full in QuickBooks."}, {"lf": false, "leg": "435098", "num": "435098-JL", "dt": "2025-12-31", "due": "2026-02-14", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 7400.0, "paid": 7400.0, "wo": 0.0, "st": "paid", "qid": "5418", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 435098 (id 5418), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "435124", "num": "435124-JL", "dt": "2026-01-31", "due": "2026-03-17", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 7400.0, "paid": 7400.0, "wo": 0.0, "st": "paid", "qid": "5501", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 435124 (id 5501), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "196", "num": "196-JL", "dt": "2026-02-28", "due": "2026-04-14", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 7400.0, "paid": 7400.0, "wo": 0.0, "st": "paid", "qid": "5810", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 196 (id 5810), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "225", "num": "225-JL", "dt": "2026-03-31", "due": "2026-05-15", "ps": "2026-03-01", "pe": "2026-03-31", "tot": 7400.0, "paid": 7400.0, "wo": 0.0, "st": "paid", "qid": "5870", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 225 (id 5870), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "252", "num": "252-JL", "dt": "2026-04-30", "due": "2026-06-14", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 7400.0, "paid": 7400.0, "wo": 0.0, "st": "paid", "qid": "5920", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 252 (id 5920), billed to MasterCare Long-Term, Golden Legacy Elderly Care QuickBooks (fill-in B04b). May 2026 (QB 277) is already in the CRM as 277-JL. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "434907-JL", "d": "Board & Care Services - MasterCare Recuperative, 07/24/2025-07/31/2025 (8 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 1621.6, "a": 1621.6, "ps": "2025-07-24", "pe": "2025-07-31"}, {"num": "434927-JL", "d": "Board & Care Services - MasterCare Recuperative, 08/01/2025-08/31/2025 (31 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "434955-JL", "d": "Board & Care Services - MasterCare Recuperative, 09/01/2025-09/30/2025 (30 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6081.0, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "434986-JL", "d": "Board & Care Services - MasterCare Recuperative, 10/01/2025-10/22/2025 (22 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 4459.4, "a": 4459.4, "ps": "2025-10-01", "pe": "2025-10-22"}, {"num": "435098-JL", "d": "Board & Care Services - MasterCare Long-Term, Dec 2025", "ct": "room_and_board", "q": 1, "u": 7400.0, "a": 7400.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "435124-JL", "d": "Board & Care Services - MasterCare Long-Term, Jan 2026", "ct": "room_and_board", "q": 1, "u": 7400.0, "a": 7400.0, "ps": "2026-01-01", "pe": "2026-01-31"}, {"num": "196-JL", "d": "Board & Care Services - MasterCare Long-Term, Feb 2026", "ct": "room_and_board", "q": 1, "u": 7400.0, "a": 7400.0, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "225-JL", "d": "Board & Care Services - MasterCare Long-Term, Mar 2026", "ct": "room_and_board", "q": 1, "u": 7400.0, "a": 7400.0, "ps": "2026-03-01", "pe": "2026-03-31"}, {"num": "252-JL", "d": "Board & Care Services - MasterCare Long-Term, Apr 2026", "ct": "room_and_board", "q": 1, "u": 7400.0, "a": 7400.0, "ps": "2026-04-01", "pe": "2026-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "5452", "num": "434907-JL", "a": 1621.6, "d": "2025-12-31", "m": "ach", "ref": "", "n": "QuickBooks method ACH, deposited to Cash & Cash Equivalents; one of the catch-up payments dated 12/31/2025 and entered in QuickBooks on 01/06/2026 (GL-Q4b5)."}, {"qb": "5451", "num": "434927-JL", "a": 6283.7, "d": "2025-12-31", "m": "ach", "ref": "", "n": "QuickBooks method ACH, deposited to Cash & Cash Equivalents; one of the catch-up payments dated 12/31/2025 and entered in QuickBooks on 01/06/2026 (GL-Q4b5)."}, {"qb": "5450", "num": "434955-JL", "a": 6081.0, "d": "2025-12-31", "m": "ach", "ref": "", "n": "QuickBooks method ACH, deposited to Cash & Cash Equivalents; one of the catch-up payments dated 12/31/2025 and entered in QuickBooks on 01/06/2026 (GL-Q4b5)."}, {"qb": "5453", "num": "434986-JL", "a": 4459.4, "d": "2025-12-31", "m": "ach", "ref": "", "n": "QuickBooks method ACH, deposited to Cash & Cash Equivalents; one of the catch-up payments dated 12/31/2025 and entered in QuickBooks on 01/06/2026 (GL-Q4b5)."}, {"qb": "5791", "num": "435098-JL", "a": 7400.0, "d": "2026-02-27", "m": "ach", "ref": "021000023297011", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023297011, \"Inv JL Dec\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "5792", "num": "435124-JL", "a": 7400.0, "d": "2026-02-27", "m": "ach", "ref": "021000023297013", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023297013, \"Inv JL Jan\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "5910", "num": "196-JL", "a": 7400.0, "d": "2026-04-24", "m": "ach", "ref": "", "n": "QuickBooks method ACH, reference \"Paid into 1053(BL)\", memo \"Pending\". REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account. The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "6006", "num": "225-JL", "a": 7400.0, "d": "2026-06-05", "m": "ach", "ref": "021000023018690", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018690, \"JL Mar\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "6005", "num": "252-JL", "a": 7400.0, "d": "2026-06-05", "m": "ach", "ref": "021000023018693", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018693, \"JL Apr\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('c86bbffb9b6c617bca6a2fbf0491cf60')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (sibling piece B04a; QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='196-DH' and a.resident_id='fce8f76f-86d1-4a1b-b542-6b5c0f15df1b') and not (a.number='196-HJ' and a.resident_id='7272f65f-4cf7-4a75-b0e6-c8603cd286f6') and not (a.number='196-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='196-TC' and a.resident_id='c14b619d-2ba8-4bc4-8ddf-e98263e3ee95') and not (a.number='225-AW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='225-AWW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='225-JA' and a.resident_id='88d3e0f7-047f-4722-9e55-7b65c08401a0') and not (a.number='225-JN' and a.resident_id='59005f24-3204-4d11-b4a2-ef0004fe27f2') and not (a.number='225-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='252-AM' and a.resident_id='aa72dfda-f89b-4914-bf8f-13c18842c5b5') and not (a.number='252-PS' and a.resident_id='eb92bd85-c5e3-46eb-8b2c-26536268d9f8') and not (a.number='252-WD' and a.resident_id='546d3f62-f82a-4dfe-9619-76289dcc6a5d')
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0004; a payment of this
  -- person or of LLC-0004 with the same check / Bill.com reference and date
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric) where a.llc_id=v_llc
               and (a.qb_payment_id=x.qb or (ltrim(coalesce(a.reference_number,''),'0')=x.qb and a.amount=x.a) or a.reference_number='QB Payment ID '||x.qb)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  -- B04a: a payment of this person (any company, not soft-deleted) with the same amount and date as a QuickBooks payment
  -- (catches one keyed by hand with no QuickBooks id or reference)
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date) where a.resident_id=v_res and a.amount=x.a and a.payment_date=x.d
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment of this person with the same amount and date exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b (imported 12/22/2026)

Fill-in B04b (Golden Legacy QuickBooks). Added: MasterCare Recuperative 07/24-10/22/2025 (4 invoices, $202.70/day, $18,445.70; recuperative period expired 10/22/2025) and MasterCare Long-Term Dec 2025 to Apr 2026 (5 invoices, $37,000.00), all paid in QuickBooks. The recuperative payments are dated 12/31/2025 (entered 01/06/2026); five MasterCare payments went into the Sacramento Senior Care bed-lease account (Chase 1053). QuickBooks has no invoice for 10/23-11/30/2025 (question). May 2026 (QB 277) is already in the CRM.',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 9 or (v_out->>'inv_total')::numeric <> 55445.7 or (v_out->>'pay_total')::numeric <> 55445.7
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 55445.7 or (v_out->>'line_count')::int <> 9 or (v_out->>'pay_count')::int <> 9
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 55445.7 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 5}'::jsonb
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
  v_batch text := 'QB-LEGACY-2026-12-LLC0004-P3-B04';
  v_llc text := 'LLC-0004';
  v_fac uuid := 'e0c26237-b796-4fd8-8a3f-782647bca9ed';
  v_res uuid := '69a96071-627e-4a21-8304-f2f1c5c99b58';
  v_note uuid := 'bd67bd31-2fb8-510a-b9e6-76f2e01b057a';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B04b) | Golden Legacy Elderly Care QB customer 281 (MasterCare Recuperative) / 307 (private pay)';
  j_prof jsonb := '[{"pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2026-01-09", "e": "2026-04-09", "rt": "daily", "id": "eb6659ce-8aa9-5802-a621-55a9a66376fe", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 281 (MasterCare Recuperative) / 307 (private pay)). MasterCare Recuperative; daily rate 202.70, 2026-01-09 to 2026-04-09. Ended; never billed by the CRM (fill-in B04b)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 500.0, "s": "2026-04-09", "e": "2026-06-30", "rt": "monthly", "id": "27bb5a07-622f-5851-8389-1fa454bb58bf", "n": "Historical profile from QuickBooks legacy import (Golden Legacy Elderly Care, CRM LLC-0004, QB customer 281 (MasterCare Recuperative) / 307 (private pay)). Private Pay (Resident''s Portion); monthly rate 500.00, 2026-04-09 to 2026-06-30. Ended; never billed by the CRM (fill-in B04b)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "435107", "num": "435107-DDK", "dt": "2026-01-15", "due": "2026-03-01", "ps": "2026-01-09", "pe": "2026-01-15", "tot": 1418.9, "paid": 1418.9, "wo": 0.0, "st": "paid", "qid": "5471", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 435107 (id 5471), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "435128", "num": "435128-DDK", "dt": "2026-01-31", "due": "2026-03-17", "ps": "2026-01-16", "pe": "2026-01-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "5508", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 435128 (id 5508), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "435135", "num": "435135-DDK", "dt": "2026-02-16", "due": "2026-04-02", "ps": "2026-02-01", "pe": "2026-02-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "5546", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 435135 (id 5546), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "201", "num": "201-DDK", "dt": "2026-02-28", "due": "2026-04-14", "ps": "2026-02-16", "pe": "2026-02-28", "tot": 2635.1, "paid": 2635.1, "wo": 0.0, "st": "paid", "qid": "5816", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 201 (id 5816), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "208", "num": "208-DDK", "dt": "2026-03-15", "due": "2026-04-29", "ps": "2026-03-01", "pe": "2026-03-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "5841", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 208 (id 5841), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "231", "num": "231-DDK", "dt": "2026-03-31", "due": "2026-05-15", "ps": "2026-03-16", "pe": "2026-03-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "5878", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 231 (id 5878), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "239", "num": "239-DDK", "dt": "2026-04-15", "due": "2026-05-30", "ps": "2026-04-01", "pe": "2026-04-09", "tot": 1824.3, "paid": 1824.3, "wo": 0.0, "st": "paid", "qid": "5896", "pk": "REC", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 239 (id 5896), billed to MasterCare Recuperative, Golden Legacy Elderly Care QuickBooks (fill-in B04b). Paid in full in QuickBooks."}, {"lf": false, "leg": "270", "num": "270-DDK", "dt": "2026-04-09", "due": "2026-06-06", "ps": "2026-04-09", "pe": "2026-04-30", "tot": 366.74, "paid": 0.0, "wo": 366.74, "st": "write_off", "qid": "5951", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 270 (id 5951), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). QuickBooks memo \"Prorated Billing for 04/09/2026-04/30/2026\". Not paid: written off in QuickBooks by credit memo 287 (bad debt, 06/05/2026, $1,366.74 over QB invoices 270, 271 and 272); imported as a write-off."}, {"lf": false, "leg": "271", "num": "271-DDK", "dt": "2026-04-20", "due": "2026-06-06", "ps": "2026-05-01", "pe": "2026-05-31", "tot": 500.0, "paid": 0.0, "wo": 500.0, "st": "write_off", "qid": "5952", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 271 (id 5952), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). Not paid: written off in QuickBooks by credit memo 287 (bad debt, 06/05/2026, $1,366.74 over QB invoices 270, 271 and 272); imported as a write-off."}, {"lf": false, "leg": "272", "num": "272-DDK", "dt": "2026-05-20", "due": "2026-06-06", "ps": "2026-06-01", "pe": "2026-06-30", "tot": 500.0, "paid": 0.0, "wo": 500.0, "st": "write_off", "qid": "5953", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 272 (id 5953), billed to Private Pay (Resident''s Portion), Golden Legacy Elderly Care QuickBooks (fill-in B04b). Not paid: written off in QuickBooks by credit memo 287 (bad debt, 06/05/2026, $1,366.74 over QB invoices 270, 271 and 272); imported as a write-off."}]'::jsonb;
  j_line jsonb := '[{"num": "435107-DDK", "d": "Board & Care Services - MasterCare Recuperative, 01/09/2026-01/15/2026 (7 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 1418.9, "a": 1418.9, "ps": "2026-01-09", "pe": "2026-01-15"}, {"num": "435128-DDK", "d": "Board & Care Services - MasterCare Recuperative, 01/16/2026-01/31/2026 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2026-01-16", "pe": "2026-01-31"}, {"num": "435135-DDK", "d": "Board & Care Services - MasterCare Recuperative, 02/01/2026-02/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-02-01", "pe": "2026-02-15"}, {"num": "201-DDK", "d": "Board & Care Services - MasterCare Recuperative, 02/16/2026-02/28/2026 (13 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 2635.1, "a": 2635.1, "ps": "2026-02-16", "pe": "2026-02-28"}, {"num": "208-DDK", "d": "Board & Care Services - MasterCare Recuperative, 03/01/2026-03/15/2026 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2026-03-01", "pe": "2026-03-15"}, {"num": "231-DDK", "d": "Board & Care Services - MasterCare Recuperative, 03/16/2026-03/31/2026 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2026-03-16", "pe": "2026-03-31"}, {"num": "239-DDK", "d": "Board & Care Services - MasterCare Recuperative, 04/01/2026-04/09/2026 (9 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 1824.3, "a": 1824.3, "ps": "2026-04-01", "pe": "2026-04-09"}, {"num": "270-DDK", "d": "Board & Care Services - Private Pay (Resident''s Portion), 04/09/2026-04/30/2026 (22 days x $16.67)", "ct": "room_and_board", "q": 1, "u": 366.74, "a": 366.74, "ps": "2026-04-09", "pe": "2026-04-30"}, {"num": "271-DDK", "d": "Board & Care Services - Private Pay (Resident''s Portion), May 2026", "ct": "room_and_board", "q": 1, "u": 500.0, "a": 500.0, "ps": "2026-05-01", "pe": "2026-05-31"}, {"num": "272-DDK", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jun 2026", "ct": "room_and_board", "q": 1, "u": 500.0, "a": 500.0, "ps": "2026-06-01", "pe": "2026-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "5803", "num": "435107-DDK", "a": 1418.9, "d": "2026-02-27", "m": "ach", "ref": "021000023297091", "n": "One QuickBooks payment of $4,662.10: $1,418.90 here, $3,243.20 on QB 435128 (same reference). REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023297091, \"Inv DDK Jan\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "5803", "num": "435128-DDK", "a": 3243.2, "d": "2026-02-27", "m": "ach", "ref": "021000023297091", "n": "One QuickBooks payment of $4,662.10: $3,243.20 here, $1,418.90 on QB 435107 (same reference). REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023297091, \"Inv DDK Jan\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "5989", "num": "435135-DDK", "a": 3040.5, "d": "2026-06-05", "m": "ach", "ref": "021000023018725", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018725, \"Inv DDK Feb\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "5985", "num": "201-DDK", "a": 2635.1, "d": "2026-06-05", "m": "ach", "ref": "021000023018733", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018733, \"Inv DDK Feb2\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "5988", "num": "208-DDK", "a": 3040.5, "d": "2026-06-05", "m": "ach", "ref": "021000023018727", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018727, \"Inv DDK Mar\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "5990", "num": "231-DDK", "a": 3243.2, "d": "2026-06-05", "m": "ach", "ref": "021000023018723", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018723, \"Inv DDK Mar2\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}, {"qb": "5982", "num": "239-DDK", "a": 1824.3, "d": "2026-06-05", "m": "ach", "ref": "021000023018739", "n": "REPORT: MasterCare paid this into the Sacramento Senior Care bed-lease account (Chase 1053), not a Golden Legacy account (QuickBooks memo: Bill.com ACH, trace 021000023018739, \"Inv DDK Apr\", name shortened to initials). The CRM has no intercompany transfer for it; imported as a normal payment."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('084f8692bd148d77bd9e377efd8fb239')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (sibling piece B04a; QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='201-DC' and a.resident_id='a172bfa0-dabc-4318-b7f2-aa395a41d4fb') and not (a.number='201-DK' and a.resident_id='bf8993e0-932d-5899-a960-873138445e4c') and not (a.number='201-FF' and a.resident_id='805ce282-1249-48e5-9904-82be7d1e294d') and not (a.number='201-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='0208-PR' and a.resident_id='28fdb0e9-07c1-42b2-a027-ee8032adeb99') and not (a.number='208-CU' and a.resident_id='222eb15a-fce2-47c0-addd-6a10ed8a3adf') and not (a.number='208-LS' and a.resident_id='5d548a09-c4c9-4f91-bc48-fcdf29c2a875') and not (a.number='208-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='208-SA' and a.resident_id='c7fdf289-7c6d-48c9-964b-a66ed59c390d') and not (a.number='208-WT' and a.resident_id='a122c536-34fb-42b9-b958-ac7d9ed698a9') and not (a.number='231-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='231-LO' and a.resident_id='a7852889-7f42-42a1-8679-a041ef191374') and not (a.number='231-PR' and a.resident_id='eb70ccf5-3aa2-44a4-bcd0-1e9c9ceec951') and not (a.number='231-SA' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='00239-HJ' and a.resident_id='7272f65f-4cf7-4a75-b0e6-c8603cd286f6') and not (a.number='239-CB2' and a.resident_id='d623c202-d8a5-4c62-b91c-fa55b1135e88') and not (a.number='239-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='239-JW' and a.resident_id='53ab443b-8238-4d21-9a99-ac9e1bcf1dd6') and not (a.number='239-LS' and a.resident_id='718a89a1-ec17-41b6-85bf-0724986fdb74') and not (a.number='270-JW' and a.resident_id='53ab443b-8238-4d21-9a99-ac9e1bcf1dd6') and not (a.number='272-DB' and a.resident_id='4fc5ccda-ca14-5dc2-990c-b170d5e1a89b')
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0004; a payment of this
  -- person or of LLC-0004 with the same check / Bill.com reference and date
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric) where a.llc_id=v_llc
               and (a.qb_payment_id=x.qb or (ltrim(coalesce(a.reference_number,''),'0')=x.qb and a.amount=x.a) or a.reference_number='QB Payment ID '||x.qb)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  -- B04a: a payment of this person (any company, not soft-deleted) with the same amount and date as a QuickBooks payment
  -- (catches one keyed by hand with no QuickBooks id or reference)
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date) where a.resident_id=v_res and a.amount=x.a and a.payment_date=x.d
               and not coalesce(a.is_soft_deleted,false) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment of this person with the same amount and date exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b (imported 12/22/2026)

Fill-in B04b (Golden Legacy QuickBooks). Added: MasterCare Recuperative 01/09-04/09/2026 (7 invoices, $202.70/day, $18,445.70), all paid in QuickBooks; every payment went into the Sacramento Senior Care bed-lease account (Chase 1053). Private pay 04/09-06/30/2026 (3 invoices, $1,366.74) was written off in QuickBooks as bad debt (credit memo 287) and is imported as write-offs. MasterCare Long-Term from 05/14/2026 (QB 284) is already in the CRM.',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Legacy Elderly Care (LLC-0004) - fill-in B04b%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 10 or (v_out->>'inv_total')::numeric <> 19812.44 or (v_out->>'pay_total')::numeric <> 18445.7
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 19812.44 or (v_out->>'line_count')::int <> 10 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 1366.74 or (v_out->>'inv_wo_count')::int <> 3 or (v_out->>'inv_paid')::numeric <> 18445.7 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 7, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DDK committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DDK skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
