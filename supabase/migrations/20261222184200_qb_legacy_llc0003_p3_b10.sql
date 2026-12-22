-- QuickBooks legacy import, Golden Heritage Senior Care (CRM LLC-0003). Batch QB-LEGACY-2026-12-LLC0003-P3-B10: NEW residents and FILL-IN.
-- Migration version stamp: placeholder, the committer picks it (later than the live ledger max).
-- NEW residents (no CRM record found under any spelling in any company): created INACTIVE (discharged / deceased) with placeholder
-- initials, date of birth 01/01/1901, a unique placeholder match key, one ended stay (not current) and nothing else; real names
-- are filled afterwards by one exact-id update (names_fill.PRIVATE.sql, not committed). Guards: id, placeholder key and the md5 of
-- the real name variants must all be free.
-- FILL-IN people ALREADY are CRM residents. Only QuickBooks invoices / payments the CRM does not have are added; no existing row is
-- changed or deleted, and no resident, assignment, bed, current stay or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0003), and for GR a billing-only LLC-0003 stay (is_current false):
--   person GR (fill-in): 13 invoices $33,952.41 (14 lines), 13 payment rows $33,952.41, 0 write-offs $0.00, 2 ended profiles, 6 PNI rows, open balance $0.00.
--   person DV (NEW resident): 7 invoices $14,366.75 (7 lines), 7 payment rows $14,366.75, 0 write-offs $0.00, 3 ended profiles, 2 PNI rows, open balance $0.00.
--   person WB (NEW resident): 6 invoices $13,604.60 (6 lines), 5 payment rows $12,489.60, 1 write-offs $1,115.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person JT (NEW resident): 6 invoices $18,064.50 (6 lines), 6 payment rows $18,064.50, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person SY (NEW resident): 2 invoices $7,258.06 (2 lines), 2 payment rows $7,258.06, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person KM (NEW resident): 1 invoices $3,600.00 (2 lines), 1 payment rows $3,600.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
-- HELD, not imported (see REPORT.md): person GR's second Feb 2026 private-pay QuickBooks invoice 11200440 ($972.00, memo "February")
-- and its payment 3990 (01/22/2026). Not imported (no money owed): overpayments parked by QuickBooks on "clearing overpayment"
-- invoices 115152 and 115153, $328.45 of unapplied checks (person DV), $0 voided invoices, and bank-feed deposits that repeat payments.
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY company and ANY status (commas,
-- spaces, leading zeros ignored; only the listed rows of other people in other companies that share a QB number are exempt);
-- a CRM invoice of the same person, same payer TYPE (MasterCare / private pay) and an overlapping period (any company, not void; a missing, backwards or typo
-- period end counts as the period-start month); a payment of the person (any company, soft-deleted too) with the same check
-- number, or the same amount within 3 days; an existing QuickBooks payment id in LLC-0003 (as qb_payment_id, or as a reference
-- number; exact rows of other people exempt), or a payment with the same check reference and date; any post-check mismatch; and a checksum of every row the person already has (resident,
-- stays, profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations)
-- taken before and after the block, which must match. The payment trigger payment_clears_collections_queue refreshes an open
-- collection case of the same person and payer; the block puts back last_activity_at, and balance_due only when the trigger's
-- recomputation equals an unchanged open balance (fixed restore from legacylane fix7). A failed block rolls back with a WARNING
-- (never fails the deploy; re-running writes nothing). Attribution: System. Nothing here bills, schedules or emails.
-- Proof: b10/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B10';
  v_llc text := 'LLC-0003';
  v_fac uuid := '19cab6ac-b9bc-4880-9b58-ece28b0a1fe5';
  v_res uuid := '6ef088e9-ecb0-4c97-980e-fc1a02785d71';
  v_note uuid := 'c41ee59a-4540-5849-9432-ce80818a6c01';
  v_stay uuid := '5f3009e4-7545-512f-8e0b-574cc89e5bf1';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B10) | Golden Heritage Senior Care QB customer 130 (private pay, "Private Pay Master Care Clients") and 131 (MasterCare)';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 972.0, "s": "2025-07-17", "e": "2026-02-28", "rt": "monthly", "id": "7f9afc91-f331-58e0-9aa6-de408acc83d4", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 130 (private pay, \"Private Pay Master Care Clients\") and 131 (MasterCare)). Private Pay (Resident''s Portion); monthly rate 972.00, 2025-07-17 to 2026-02-28. Ended; never billed by the CRM (piece B10)."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 5328.0, "s": "2025-09-01", "e": "2026-01-31", "rt": "monthly", "id": "cad2c3c9-3452-54fc-99fe-7b29e9b4ee9a", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 130 (private pay, \"Private Pay Master Care Clients\") and 131 (MasterCare)). MasterCare Long-Term; monthly rate 5,328.00, 2025-09-01 to 2026-01-31. Ended; never billed by the CRM (piece B10)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "391383", "num": "391383-GR", "dt": "2025-08-01", "due": "2025-08-10", "ps": "2025-07-17", "pe": "2025-07-31", "tot": 470.25, "paid": 470.25, "wo": 0.0, "st": "paid", "qid": "2345", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 391383 (id 2345), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Start date 07/17/2025 derived from the amount (15 x $31.35); QuickBooks gives only \"July Prorated\". Paid in full in QuickBooks."}, {"lf": false, "leg": "391382", "num": "391382-GR", "dt": "2025-08-01", "due": "2025-08-31", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 1010.16, "paid": 1010.16, "wo": 0.0, "st": "paid", "qid": "2344", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 391382 (id 2344), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks total $1,310.16 also carried a $300.00 \"Transporation\" line; that line is a PNI purchase (with the matching part of payment 2346), not on this invoice. Paid in full in QuickBooks."}, {"lf": false, "leg": "391398", "num": "391398-GR", "dt": "2025-08-20", "due": "2025-09-10", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 972.0, "paid": 972.0, "wo": 0.0, "st": "paid", "qid": "2416", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 391398 (id 2416), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. No month on the QuickBooks line: dated 08/20/2025, billed for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "391427", "num": "391427-GR", "dt": "2025-09-20", "due": "2025-10-10", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 972.0, "paid": 972.0, "wo": 0.0, "st": "paid", "qid": "2599", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 391427 (id 2599), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Billed for the next month (dated 09/20/2025). Paid in full in QuickBooks."}, {"lf": false, "leg": "391476", "num": "391476-GR", "dt": "2025-10-20", "due": "2025-11-10", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 972.0, "paid": 972.0, "wo": 0.0, "st": "paid", "qid": "3540", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 391476 (id 3540), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Billed for the next month (dated 10/20/2025). Paid in full in QuickBooks."}, {"lf": false, "leg": "11200334", "num": "11200334-GR", "dt": "2025-11-20", "due": "2025-12-10", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 972.0, "paid": 972.0, "wo": 0.0, "st": "paid", "qid": "3772", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200334 (id 3772), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Billed for the next month (dated 11/20/2025). Paid in full in QuickBooks."}, {"lf": false, "leg": "11200383", "num": "11200383-GR", "dt": "2025-12-20", "due": "2026-01-10", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 972.0, "paid": 972.0, "wo": 0.0, "st": "paid", "qid": "3856", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200383 (id 3856), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Billed for the next month (dated 12/20/2025). Paid in full in QuickBooks."}, {"lf": false, "leg": "11200426", "num": "11200426-GR", "dt": "2026-01-20", "due": "2026-02-10", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 972.0, "paid": 972.0, "wo": 0.0, "st": "paid", "qid": "3968", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200426 (id 3968), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Billed for the next month (dated 01/20/2026). The resident moved to the LLC-0012 home on 01/29/2026; the CRM bills private pay there from Mar 2026. Paid in full in QuickBooks."}, {"lf": false, "leg": "391401", "num": "391401-GR", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 5328.0, "paid": 5328.0, "wo": 0.0, "st": "paid", "qid": "2419", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 391401 (id 2419), billed to MasterCare Long-Term, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks memo \"September\". Paid with 391430 and 11200352 by one $15,984.00 MasterCare ACH. Paid in full in QuickBooks."}, {"lf": false, "leg": "391430", "num": "391430-GR", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 5328.0, "paid": 5328.0, "wo": 0.0, "st": "paid", "qid": "2602", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 391430 (id 2602), billed to MasterCare Long-Term, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks memo \"October\". Paid in full in QuickBooks."}, {"lf": false, "leg": "11200352", "num": "11200352-GR", "dt": "2025-11-30", "due": "2026-01-29", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 5328.0, "paid": 5328.0, "wo": 0.0, "st": "paid", "qid": "3795", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200352 (id 3795), billed to MasterCare Long-Term, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks memo \"November\". Paid in full in QuickBooks."}, {"lf": false, "leg": "11200400", "num": "11200400-GR", "dt": "2025-12-31", "due": "2026-03-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 5328.0, "paid": 5328.0, "wo": 0.0, "st": "paid", "qid": "3894", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200400 (id 3894), billed to MasterCare Long-Term, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Paid with 11200445 by one $10,656.00 MasterCare ACH. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200445", "num": "11200445-GR", "dt": "2026-01-31", "due": "2026-04-01", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 5328.0, "paid": 5328.0, "wo": 0.0, "st": "paid", "qid": "3998", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200445 (id 3998), billed to MasterCare Long-Term, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. The CRM bills MasterCare Long-Term at LLC-0012 from Feb 2026. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "391383-GR", "d": "Board & Care Services - Private Pay (Resident''s Portion), 07/17/2025-07/31/2025 (QuickBooks \"July Prorated\", 15 days)", "ct": "room_and_board", "q": 1, "u": 470.25, "a": 470.25, "ps": "2025-07-17", "pe": "2025-07-31"}, {"num": "391382-GR", "d": "Board & Care Services - Private Pay (Resident''s Portion), Aug 2025", "ct": "room_and_board", "q": 1, "u": 972.0, "a": 972.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "391382-GR", "d": "3% card processing charge (QuickBooks line \"3% charge\")", "ct": "other", "q": 1, "u": 38.16, "a": 38.16, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "391398-GR", "d": "Board & Care Services - Private Pay (Resident''s Portion), Sep 2025", "ct": "room_and_board", "q": 1, "u": 972.0, "a": 972.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "391427-GR", "d": "Board & Care Services - Private Pay (Resident''s Portion), Oct 2025", "ct": "room_and_board", "q": 1, "u": 972.0, "a": 972.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "391476-GR", "d": "Board & Care Services - Private Pay (Resident''s Portion), Nov 2025", "ct": "room_and_board", "q": 1, "u": 972.0, "a": 972.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "11200334-GR", "d": "Board & Care Services - Private Pay (Resident''s Portion), Dec 2025", "ct": "room_and_board", "q": 1, "u": 972.0, "a": 972.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "11200383-GR", "d": "Board & Care Services - Private Pay (Resident''s Portion), Jan 2026", "ct": "room_and_board", "q": 1, "u": 972.0, "a": 972.0, "ps": "2026-01-01", "pe": "2026-01-31"}, {"num": "11200426-GR", "d": "Board & Care Services - Private Pay (Resident''s Portion), Feb 2026", "ct": "room_and_board", "q": 1, "u": 972.0, "a": 972.0, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "391401-GR", "d": "Board & Care Services - MasterCare Long-Term, Sep 2025", "ct": "room_and_board", "q": 1, "u": 5328.0, "a": 5328.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "391430-GR", "d": "Board & Care Services - MasterCare Long-Term, Oct 2025", "ct": "room_and_board", "q": 1, "u": 5328.0, "a": 5328.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "11200352-GR", "d": "Board & Care Services - MasterCare Long-Term, Nov 2025", "ct": "room_and_board", "q": 1, "u": 5328.0, "a": 5328.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "11200400-GR", "d": "Board & Care Services - MasterCare Long-Term, Dec 2025", "ct": "room_and_board", "q": 1, "u": 5328.0, "a": 5328.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "11200445-GR", "d": "Board & Care Services - MasterCare Long-Term, Jan 2026", "ct": "room_and_board", "q": 1, "u": 5328.0, "a": 5328.0, "ps": "2026-01-01", "pe": "2026-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2347", "num": "391383-GR", "a": 470.25, "d": "2025-08-01", "m": "credit_card", "ref": "", "n": "QuickBooks payment 2347, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit)."}, {"qb": "2346", "num": "391382-GR", "a": 1010.16, "d": "2025-08-01", "m": "credit_card", "ref": "", "n": "QuickBooks payment 2346, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit) (QuickBooks payment total $1,310.16; $1,010.16 applied to this invoice)."}, {"qb": "3371", "num": "391398-GR", "a": 972.0, "d": "2025-10-06", "m": "credit_card", "ref": "", "n": "QuickBooks payment 3371, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit)."}, {"qb": "2876", "num": "391427-GR", "a": 972.0, "d": "2025-09-23", "m": "credit_card", "ref": "", "n": "QuickBooks payment 2876, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit)."}, {"qb": "3749", "num": "391476-GR", "a": 972.0, "d": "2025-11-11", "m": "credit_card", "ref": "", "n": "QuickBooks payment 3749, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit)."}, {"qb": "3838", "num": "11200334-GR", "a": 972.0, "d": "2025-12-15", "m": "credit_card", "ref": "", "n": "QuickBooks payment 3838, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit)."}, {"qb": "3985", "num": "11200383-GR", "a": 972.0, "d": "2026-01-21", "m": "credit_card", "ref": "", "n": "QuickBooks payment 3985, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit)."}, {"qb": "3984", "num": "11200426-GR", "a": 972.0, "d": "2026-01-21", "m": "credit_card", "ref": "", "n": "QuickBooks payment 3984, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit)."}, {"qb": "3877", "num": "391401-GR", "a": 5328.0, "d": "2025-12-23", "m": "ach", "ref": "", "n": "QuickBooks payment 3877, method ACH (no method in QuickBooks; MasterCare deposit), deposited to Cash & Cash Equivalents (QuickBooks payment total $15,984.00; $5,328.00 applied to this invoice)."}, {"qb": "3877", "num": "391430-GR", "a": 5328.0, "d": "2025-12-23", "m": "ach", "ref": "", "n": "QuickBooks payment 3877, method ACH (no method in QuickBooks; MasterCare deposit), deposited to Cash & Cash Equivalents (QuickBooks payment total $15,984.00; $5,328.00 applied to this invoice)."}, {"qb": "3877", "num": "11200352-GR", "a": 5328.0, "d": "2025-12-23", "m": "ach", "ref": "", "n": "QuickBooks payment 3877, method ACH (no method in QuickBooks; MasterCare deposit), deposited to Cash & Cash Equivalents (QuickBooks payment total $15,984.00; $5,328.00 applied to this invoice)."}, {"qb": "4444", "num": "11200400-GR", "a": 5328.0, "d": "2026-03-26", "m": "ach", "ref": "", "n": "QuickBooks payment 4444, method ACH (no method in QuickBooks; MasterCare deposit), deposited to Operating Checking (QuickBooks payment total $10,656.00; $5,328.00 applied to this invoice)."}, {"qb": "4444", "num": "11200445-GR", "a": 5328.0, "d": "2026-03-26", "m": "ach", "ref": "", "n": "QuickBooks payment 4444, method ACH (no method in QuickBooks; MasterCare deposit), deposited to Operating Checking (QuickBooks payment total $10,656.00; $5,328.00 applied to this invoice)."}]'::jsonb;
  j_pni jsonb := '[{"k": "GR QB invoice 391382 transportation line", "t": "purchase", "a": 300.0, "d": "2025-08-01", "ds": "transportation (QuickBooks line \"Transporation\") (QuickBooks invoice 391382)", "src": "QuickBooks legacy", "ref": "391382", "m": "other", "n": "QuickBooks invoice 391382 (id 2344), transportation (QuickBooks line \"Transporation\")."}, {"k": "GR QB payment 2346 PNI part", "t": "deposit", "a": 300.0, "d": "2025-08-01", "ds": "Payment of QuickBooks invoice 391382 (transportation line)", "src": "QuickBooks legacy", "ref": "2346", "m": "credit_card", "n": "QuickBooks payment 2346 (total $1,310.16), $300.00 applied to invoice 391382 (transportation line)."}, {"k": "GR QB invoice 391389", "t": "purchase", "a": 86.76, "d": "2025-08-15", "ds": "PNI purchase: pants (QuickBooks invoice 391389)", "src": "QuickBooks legacy", "ref": "391389", "m": "other", "n": "QuickBooks invoice 391389 (id 2403), PNI purchase: pants."}, {"k": "GR QB payment 3986", "t": "deposit", "a": 86.76, "d": "2026-01-21", "ds": "Payment of QuickBooks invoice 391389 (PNI purchase)", "src": "QuickBooks legacy", "ref": "3986", "m": "credit_card", "n": "QuickBooks payment 3986, $86.76 applied to invoice 391389 (PNI purchase)."}, {"k": "GR QB invoice 11200305", "t": "purchase", "a": 495.0, "d": "2025-10-31", "ds": "transportation 3 x $165 (09/30, 10/07, 10/13/2025) (QuickBooks invoice 11200305)", "src": "QuickBooks legacy", "ref": "11200305", "m": "other", "n": "QuickBooks invoice 11200305 (id 3674), transportation 3 x $165 (09/30, 10/07, 10/13/2025)."}, {"k": "GR QB payment 3750", "t": "deposit", "a": 495.0, "d": "2025-11-11", "ds": "Payment of QuickBooks invoice 11200305 (transportation)", "src": "QuickBooks legacy", "ref": "3750", "m": "credit_card", "n": "QuickBooks payment 3750, $495.00 applied to invoice 11200305 (transportation)."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('9afe277fd8fc799c287565375791e3eb')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and llc_id='LLC-0003' and move_in_date<='2026-01-28' and coalesce(discharge_date,'9999-12-31')>='2025-07-17') then raise exception 'ABORT a LLC-0003 stay of this person already covers these dates'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='11200352-LY' and a.resident_id='391cbe33-5a47-444c-b97f-2a245978eb10') and not (a.number='11200383-DB' and a.resident_id='db276fec-d803-4264-8f3e-d331629cf6f5') and not (a.number='11200400-ZL' and a.resident_id='33ef5033-8ca0-4a08-bf11-72d7f22c44ac')
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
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
    values (v_stay, v_res, v_sno, '2025-07-17', '2026-01-28', 'other', v_fac, v_llc, 'in_house', false, 'Billing-only stay added 2026-12-22 from the QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003): first billed day 07/17/2025 (July prorated), last day 01/28/2026 (the LLC-0012 stay starts 01/29/2026). Home #12 from the QuickBooks address (320 Bowman Ave).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10 (imported 12/22/2026)

Fill-in B10 (Golden Heritage QuickBooks customers 130 private pay and 131 MasterCare, home #12 from the QuickBooks address). QuickBooks note: transition 08/01/2025, private pay $972, MasterCare $5,328, MasterCare billing starts 08/01/2025. Added: private pay (resident''s portion) 07/17/2025 to Feb 2026 (8 invoices, $7,327.41 incl. a $38.16 card charge) and MasterCare Long-Term Sep 2025 to Jan 2026 (5 invoices, $26,640.00), all paid in QuickBooks; 3 transportation / purchase charges ($881.76) are PNI rows with the payments that covered them. HELD, not imported: a second Feb 2026 private-pay invoice (QuickBooks 11200440, $972.00, memo "February") and its payment 3990 (see REPORT.md). No MasterCare invoice for Aug 2025 in QuickBooks. A billing-only LLC-0003 stay 07/17/2025 to 01/28/2026 was added; the LLC-0012 stay and billing are unchanged.',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 13 or (v_out->>'inv_total')::numeric <> 33952.41 or (v_out->>'pay_total')::numeric <> 33952.41
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 33952.41 or (v_out->>'line_count')::int <> 14 or (v_out->>'pay_count')::int <> 13
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2025-07-17'::date,'2026-01-28'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 33952.41 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 6 or (v_out->>'pni_deposits')::numeric <> 881.76 or (v_out->>'pni_purchases')::numeric <> 881.76
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 5, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 8}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person GR committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person GR skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B10';
  v_llc text := 'LLC-0003';
  v_fac uuid := '166ea0df-3c5f-4b19-888f-31013c77e12c';
  v_res uuid := '3b8f0c11-b100-4f10-9a10-000000b10001';
  v_note uuid := 'cf9660e0-2266-5fb1-8df2-48d070f06f84';
  v_stay uuid := 'eb76dd8c-5e79-5790-b7c9-236c38017c10';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B10) | Golden Heritage Senior Care QB customer 100 (Kaiser), 101 (CEPS) and 103 (ILS)';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 5200.0, "s": "2024-11-11", "e": "2024-12-31", "rt": "monthly", "id": "dcc73031-4dcd-5359-8623-0082b4262b24", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 100 (Kaiser), 101 (CEPS) and 103 (ILS)). Kaiser; monthly rate 5,200.00, 2024-11-11 to 2024-12-31. Ended; never billed by the CRM (piece B10)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 800.0, "s": "2024-11-11", "e": "2025-01-31", "rt": "monthly", "id": "6d2ce63b-8199-5faa-a47a-b0b0cde70976", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 100 (Kaiser), 101 (CEPS) and 103 (ILS)). Private Pay (Resident''s Portion); monthly rate 800.00, 2024-11-11 to 2025-01-31. Ended; never billed by the CRM (piece B10)."}, {"pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "pn": "ILS", "pt": "ils", "bt": "long_term", "rate": 5200.0, "s": "2024-12-16", "e": "2025-01-08", "rt": "monthly", "id": "5adc12e0-ed26-5f67-9a87-8013c7e5df12", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 100 (Kaiser), 101 (CEPS) and 103 (ILS)). ILS; monthly rate 5,200.00, 2024-12-16 to 2025-01-08. Ended; never billed by the CRM (piece B10)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "115112", "num": "115112-DV", "dt": "2024-11-14", "due": "2024-12-14", "ps": "2024-11-11", "pe": "2024-11-30", "tot": 3466.66, "paid": 3466.66, "wo": 0.0, "st": "paid", "qid": "938", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 115112 (id 938), billed to Kaiser, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date.  Paid in full in QuickBooks."}, {"lf": false, "leg": "115121", "num": "115121-DV", "dt": "2024-11-19", "due": "2024-12-19", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 5200.0, "paid": 5200.0, "wo": 0.0, "st": "paid", "qid": "953", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 115121 (id 953), billed to Kaiser, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks line \"With Level of Care for December\". Paid in full in QuickBooks."}, {"lf": false, "leg": "115113", "num": "115113-DV", "dt": "2024-11-14", "due": "2024-11-27", "ps": "2024-11-11", "pe": "2024-11-30", "tot": 74.29, "paid": 74.29, "wo": 0.0, "st": "paid", "qid": "939", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 115113 (id 939), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Paid with 115120 by one check of $1,136.93; $262.64 of it was left unapplied in QuickBooks (not imported). Paid in full in QuickBooks."}, {"lf": false, "leg": "115120", "num": "115120-DV", "dt": "2024-11-19", "due": "2024-12-19", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 800.0, "paid": 800.0, "wo": 0.0, "st": "paid", "qid": "952", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 115120 (id 952), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date.  Paid in full in QuickBooks."}, {"lf": false, "leg": "115151", "num": "115151-DV", "dt": "2024-12-20", "due": "2025-01-10", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 800.0, "paid": 800.0, "wo": 0.0, "st": "paid", "qid": "1083", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 115151 (id 1083), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks line \"With Level of Care for January\" (full month; the stay ended 01/08/2025). Check of $914.00 also paid PNI invoice 115137 ($48.19); $65.81 left unapplied in QuickBooks (not imported). Paid in full in QuickBooks."}, {"lf": false, "leg": "115155", "num": "115155-DV", "dt": "2025-01-15", "due": "2025-01-15", "ps": "2024-12-16", "pe": "2024-12-31", "tot": 2683.87, "paid": 2683.87, "wo": 0.0, "st": "paid", "qid": "1097", "pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "cu": "ab9598d6-3cfd-4da2-9712-103115f28b2b", "ln": "QB invoice 115155 (id 1097), billed to ILS, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Paid with 115193 by one $4,025.80 ILS ACH. Paid in full in QuickBooks."}, {"lf": false, "leg": "115193", "num": "115193-DV", "dt": "2025-02-25", "due": "2025-02-25", "ps": "2025-01-01", "pe": "2025-01-08", "tot": 1341.93, "paid": 1341.93, "wo": 0.0, "st": "paid", "qid": "1288", "pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "cu": "ab9598d6-3cfd-4da2-9712-103115f28b2b", "ln": "QB invoice 115193 (id 1288), billed to ILS, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date.  Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "115112-DV", "d": "Board & Care Services - Kaiser, 11/11/2024-11/30/2024 (QuickBooks \"Nov Prorated\")", "ct": "room_and_board", "q": 1, "u": 3466.66, "a": 3466.66, "ps": "2024-11-11", "pe": "2024-11-30"}, {"num": "115121-DV", "d": "Board & Care Services - Kaiser, Dec 2024", "ct": "room_and_board", "q": 1, "u": 5200.0, "a": 5200.0, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "115113-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion) (CEPS in QuickBooks), 11/11/2024-11/30/2024: $533.33 prorated less a $459.04 QuickBooks line \"Credit from AP applied to inv.\"", "ct": "room_and_board", "q": 1, "u": 74.29, "a": 74.29, "ps": "2024-11-11", "pe": "2024-11-30"}, {"num": "115120-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion) (CEPS in QuickBooks), Dec 2024", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "115151-DV", "d": "Board & Care Services - Private Pay (Resident''s Portion) (CEPS in QuickBooks), Jan 2025", "ct": "room_and_board", "q": 1, "u": 800.0, "a": 800.0, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "115155-DV", "d": "Board & Care Services - ILS, 12/16/2024-12/31/2024 (QuickBooks \"Prorated for December\", 16/31 x $5,200)", "ct": "room_and_board", "q": 1, "u": 2683.87, "a": 2683.87, "ps": "2024-12-16", "pe": "2024-12-31"}, {"num": "115193-DV", "d": "Board & Care Services - ILS, 01/01/2025-01/08/2025 (QuickBooks \"Prorated for January\", 8/31 x $5,200)", "ct": "room_and_board", "q": 1, "u": 1341.93, "a": 1341.93, "ps": "2025-01-01", "pe": "2025-01-08"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1305", "num": "115112-DV", "a": 3466.66, "d": "2025-03-07", "m": "ach", "ref": "ACH", "n": "QuickBooks payment 1305, method ACH ACH, deposited to checking."}, {"qb": "1294", "num": "115121-DV", "a": 5200.0, "d": "2025-02-28", "m": "ach", "ref": "2.28.25", "n": "QuickBooks payment 1294, method ACH 2.28.25, deposited to checking."}, {"qb": "1020", "num": "115113-DV", "a": 74.29, "d": "2024-12-06", "m": "check", "ref": "1361371", "n": "QuickBooks payment 1020, method check 1361371, deposited to checking (QuickBooks payment total $1,136.93; $74.29 applied to this invoice)."}, {"qb": "1020", "num": "115120-DV", "a": 800.0, "d": "2024-12-06", "m": "check", "ref": "1361371", "n": "QuickBooks payment 1020, method check 1361371, deposited to checking (QuickBooks payment total $1,136.93; $800.00 applied to this invoice)."}, {"qb": "1084", "num": "115151-DV", "a": 800.0, "d": "2024-12-20", "m": "check", "ref": "1364168", "n": "QuickBooks payment 1084, method check 1364168, deposited to checking (QuickBooks payment total $914.00; $800.00 applied to this invoice)."}, {"qb": "1374", "num": "115155-DV", "a": 2683.87, "d": "2025-02-27", "m": "ach", "ref": "2.27.25", "n": "QuickBooks payment 1374, method ACH 2.27.25, deposited to checking (QuickBooks payment total $4,025.80; $2,683.87 applied to this invoice)."}, {"qb": "1374", "num": "115193-DV", "a": 1341.93, "d": "2025-02-27", "m": "ach", "ref": "2.27.25", "n": "QuickBooks payment 1374, method ACH 2.27.25, deposited to checking (QuickBooks payment total $4,025.80; $1,341.93 applied to this invoice)."}]'::jsonb;
  j_pni jsonb := '[{"k": "DV QB invoice 115137", "t": "purchase", "a": 48.19, "d": "2024-12-16", "ds": "incontinence supplies $40.00 and melatonin $8.19 (QuickBooks invoice 115137)", "src": "QuickBooks legacy", "ref": "115137", "m": "other", "n": "QuickBooks invoice 115137 (id 1033), incontinence supplies $40.00 and melatonin $8.19."}, {"k": "DV QB payment 1084 PNI part", "t": "deposit", "a": 48.19, "d": "2024-12-20", "ds": "Payment of QuickBooks invoice 115137 (incontinence supplies and melatonin)", "src": "QuickBooks legacy", "ref": "1364168", "m": "check", "n": "QuickBooks payment 1084 (total $914.00), $48.19 applied to invoice 115137 (incontinence supplies and melatonin)."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dz.|vx.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('82e807a3b023921053a98f8f42196ffa','ee972e90dac916a5fdb042cc1441699a','415ea6e51265ea99023c27059599dedd','e09769f4bee7abb07d0951a43b4bc32c')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a','69270837-a325-4272-851c-8fe5938599d1','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 3 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','71c5d3b9-dbe0-4558-933e-50aaeca8dcb0','ab9598d6-3cfd-4da2-9712-103115f28b2b')) <> 3 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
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
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Dz.', 'Vx.', '1901-01-01', 'dz.|vx.|1901-01-01', 'discharged', v_llc, '2024-11-11', '2025-01-08', 'Former resident, created from the QuickBooks legacy import (Golden Heritage Senior Care). QuickBooks: date of admission 11/11/2024; Kaiser authorization to 01/08/2025, last ILS day billed 01/08/2025 (taken as move-out). Home #17 from the QuickBooks ILS address (3612 Eastern Ave).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2024-11-11', '2025-01-08', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003). QuickBooks: date of admission 11/11/2024; Kaiser authorization to 01/08/2025, last ILS day billed 01/08/2025 (taken as move-out). Home #17 from the QuickBooks ILS address (3612 Eastern Ave).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10 (imported 12/22/2026)

New resident B10 (Golden Heritage QuickBooks customers 100 Kaiser, 101 CEPS and 103 ILS, home #17). Admitted 11/11/2024, monthly $6,000 = Kaiser $5,200 + CEPS $800 (recorded as Private Pay (Resident''s Portion); the CRM has no CEPS payer). Added: Kaiser Nov-Dec 2024 ($8,666.66), CEPS Nov 2024-Jan 2025 ($1,674.29) and ILS 12/16/2024-01/08/2025 ($4,025.80), all paid; one PNI charge ($48.19) as PNI rows. Not imported: $328.45 of CEPS checks left unapplied in QuickBooks, and two bank-feed deposits that repeat the Kaiser and ILS payments. Kaiser (full Dec) and ILS (from 12/16) both paid for 12/16-12/31/2024.',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 14366.75 or (v_out->>'pay_total')::numeric <> 14366.75
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 14366.75 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-11-11'::date,'2025-01-08'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 14366.75 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 2 or (v_out->>'pni_deposits')::numeric <> 48.19 or (v_out->>'pni_purchases')::numeric <> 48.19
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 3
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 2, "69270837-a325-4272-851c-8fe5938599d1": 2, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 3}'::jsonb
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
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B10';
  v_llc text := 'LLC-0003';
  v_fac uuid := '7feffb08-9314-4cff-9ba5-c15422b500b2';
  v_res uuid := '3b8f0c11-b100-4f10-9a10-000000b10002';
  v_note uuid := '112d9002-66c5-5bf5-bb16-62302150090c';
  v_stay uuid := 'ce1737ab-0a49-58b7-a66e-7d020493f310';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B10) | Golden Heritage Senior Care QB customer 108 (Kaiser) and 109 (private pay)';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 3919.8, "s": "2025-02-10", "e": "2025-04-30", "rt": "monthly", "id": "7538437a-7e5e-5b24-bfd2-1c7941d0e1e7", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 108 (Kaiser) and 109 (private pay)). Kaiser; monthly rate 3,919.80, 2025-02-10 to 2025-04-30. Ended; never billed by the CRM (piece B10)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1035.0, "s": "2025-03-01", "e": "2025-05-31", "rt": "monthly", "id": "5ebeae21-620b-52ce-8b71-7d74d0454f81", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 108 (Kaiser) and 109 (private pay)). Private Pay (Resident''s Portion); monthly rate 1,035.00, 2025-03-01 to 2025-05-31. Ended; never billed by the CRM (piece B10)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "115194", "num": "115194-WB", "dt": "2025-03-04", "due": "2025-04-03", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 1035.0, "paid": 960.0, "wo": 75.0, "st": "paid", "qid": "1296", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 115194 (id 1296), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks memo \"Feb prorated & March\"; the only line is \"March\".  $75.00 written off in QuickBooks; $960.00 paid. Written off in QuickBooks on 08/07/2025 by credit memo 11200523 ($1,115.00, Bad Debt, to Allowance for Bad Debts): $75.00 on 115194, $1,035.00 on 115211, $5.00 on 115243."}, {"lf": false, "leg": "115211", "num": "115211-WB", "dt": "2025-03-20", "due": "2025-04-04", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 1035.0, "paid": 0.0, "wo": 1035.0, "st": "write_off", "qid": "1334", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 115211 (id 1334), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks line \"April\". $1,035.00 written off in QuickBooks (whole invoice). Written off in QuickBooks on 08/07/2025 by credit memo 11200523 ($1,115.00, Bad Debt, to Allowance for Bad Debts): $75.00 on 115194, $1,035.00 on 115211, $5.00 on 115243."}, {"lf": false, "leg": "115243", "num": "115243-WB", "dt": "2025-04-30", "due": "2025-05-15", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 1035.0, "paid": 1030.0, "wo": 5.0, "st": "paid", "qid": "1438", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 115243 (id 1438), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks line \"May\". $5.00 written off in QuickBooks; $1,030.00 paid. Written off in QuickBooks on 08/07/2025 by credit memo 11200523 ($1,115.00, Bad Debt, to Allowance for Bad Debts): $75.00 on 115194, $1,035.00 on 115211, $5.00 on 115243."}, {"lf": false, "leg": "115245", "num": "115245-WB", "dt": "2025-05-13", "due": "2025-06-12", "ps": "2025-02-10", "pe": "2025-02-28", "tot": 2660.0, "paid": 2660.0, "wo": 0.0, "st": "paid", "qid": "1463", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 115245 (id 1463), billed to Kaiser, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date.  Paid in full in QuickBooks."}, {"lf": false, "leg": "115246", "num": "115246-WB", "dt": "2025-05-13", "due": "2025-06-12", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 3919.8, "paid": 3919.8, "wo": 0.0, "st": "paid", "qid": "1464", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 115246 (id 1464), billed to Kaiser, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date.  Paid in full in QuickBooks."}, {"lf": false, "leg": "391354", "num": "391354-WB", "dt": "2025-05-29", "due": "2025-06-28", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 3919.8, "paid": 3919.8, "wo": 0.0, "st": "paid", "qid": "2272", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 391354 (id 2272), billed to Kaiser, Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. No month in QuickBooks: taken as April (Feb and Mar billed 05/13/2025). QuickBooks note: Kaiser authorization 02/10-04/10/2025. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "115194-WB", "d": "Board & Care Services - Private Pay (Resident''s Portion), Mar 2025", "ct": "room_and_board", "q": 1, "u": 1035.0, "a": 1035.0, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "115211-WB", "d": "Board & Care Services - Private Pay (Resident''s Portion), Apr 2025", "ct": "room_and_board", "q": 1, "u": 1035.0, "a": 1035.0, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "115243-WB", "d": "Board & Care Services - Private Pay (Resident''s Portion), May 2025", "ct": "room_and_board", "q": 1, "u": 1035.0, "a": 1035.0, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "115245-WB", "d": "Board & Care Services - Kaiser, 02/10/2025-02/28/2025 (19/28 x $3,919.80)", "ct": "room_and_board", "q": 1, "u": 2660.0, "a": 2660.0, "ps": "2025-02-10", "pe": "2025-02-28"}, {"num": "115246-WB", "d": "Board & Care Services - Kaiser, Mar 2025", "ct": "room_and_board", "q": 1, "u": 3919.8, "a": 3919.8, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "391354-WB", "d": "Board & Care Services - Kaiser, Apr 2025", "ct": "room_and_board", "q": 1, "u": 3919.8, "a": 3919.8, "ps": "2025-04-01", "pe": "2025-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1418", "num": "115194-WB", "a": 960.0, "d": "2025-04-17", "m": "cash", "ref": "CASH", "n": "QuickBooks payment 1418, method cash CASH, deposited to checking."}, {"qb": "1444", "num": "115243-WB", "a": 1030.0, "d": "2025-05-05", "m": "cash", "ref": "", "n": "QuickBooks payment 1444, method cash, deposited to checking."}, {"qb": "1465", "num": "115245-WB", "a": 2660.0, "d": "2025-05-02", "m": "ach", "ref": "", "n": "QuickBooks payment 1465, method ACH, deposited to checking."}, {"qb": "1466", "num": "115246-WB", "a": 3919.8, "d": "2025-05-02", "m": "ach", "ref": "", "n": "QuickBooks payment 1466, method ACH, deposited to checking."}, {"qb": "2273", "num": "391354-WB", "a": 3919.8, "d": "2025-07-11", "m": "ach", "ref": "", "n": "QuickBooks payment 2273, method ACH, deposited to checking."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='wq.|bz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('9bda26f1edc7cae3fbc4102dedebc9eb','9a0aef2ae6e9ec33c9359d00faeb5369','aee62ec04ba119fd7011028692761695','00c9f15177bc269768c05dca510f7ac0','cdf8f990f4866dbe249142fb3336fc5a')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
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
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Wq.', 'Bz.', '1901-01-01', 'wq.|bz.|1901-01-01', 'discharged', v_llc, '2025-02-10', '2025-05-31', 'Former resident, created from the QuickBooks legacy import (Golden Heritage Senior Care). QuickBooks: date of admission 02/10/2025; last billed month May 2025 (June invoice voided), move-out taken as 05/31/2025 (not recorded). Home not recorded in QuickBooks: home #13 (Golden Heritage Senior Care, 37 Mossglen) used as the LLC home; please confirm.', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2025-02-10', '2025-05-31', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003). QuickBooks: date of admission 02/10/2025; last billed month May 2025 (June invoice voided), move-out taken as 05/31/2025 (not recorded). Home not recorded in QuickBooks: home #13 (Golden Heritage Senior Care, 37 Mossglen) used as the LLC home; please confirm.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10 (imported 12/22/2026)

New resident B10 (Golden Heritage QuickBooks customers 108 Kaiser and 109 private pay). Admitted 02/10/2025; total $5,000 a month (Kaiser $3,919.80, resident $1,035). Added: Kaiser 02/10-04/30/2025 (3 invoices, $10,499.60, paid) and private pay Mar-May 2025 (3 invoices, $3,105.00: $1,990.00 paid in cash, $1,115.00 written off in QuickBooks as bad debt on 08/07/2025). Home not recorded in QuickBooks (home #13 used; please confirm).',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 13604.6 or (v_out->>'pay_total')::numeric <> 12489.6
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 13604.6 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2025-02-10'::date,'2025-05-31'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 1115.0 or (v_out->>'inv_wo_count')::int <> 1 or (v_out->>'inv_paid')::numeric <> 12489.6 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 3, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person WB committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person WB skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B10';
  v_llc text := 'LLC-0003';
  v_fac uuid := '166ea0df-3c5f-4b19-888f-31013c77e12c';
  v_res uuid := '3b8f0c11-b100-4f10-9a10-000000b10003';
  v_note uuid := 'c47dc919-514e-5454-ba81-e4de682d68db';
  v_stay uuid := '98670775-77cc-52e1-a815-de78b9a1229d';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B10) | Golden Heritage Senior Care QB customer 63 (private pay)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500.0, "s": "2024-05-01", "e": "2024-10-05", "rt": "monthly", "id": "2ffb081d-3aa6-5001-b895-5f3c6b90753f", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 63 (private pay)). Private Pay (Full Private Pay); monthly rate 3,500.00, 2024-05-01 to 2024-10-05. Ended; never billed by the CRM (piece B10)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100046", "num": "100046-JT", "dt": "2024-04-20", "due": "2024-05-10", "ps": "2024-05-01", "pe": "2024-05-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "376", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100046 (id 376), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. No month on the QuickBooks line (\"With level of care\"): dated 04/20/2024, billed for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100059", "num": "100059-JT", "dt": "2024-05-20", "due": "2024-06-10", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "459", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100059 (id 459), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. No month on the QuickBooks line (\"With level of care\"): dated 05/20/2024, billed for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "115033", "num": "115033-JT", "dt": "2024-06-20", "due": "2024-07-10", "ps": "2024-07-01", "pe": "2024-07-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "554", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 115033 (id 554), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. No month on the QuickBooks line (\"With level of care\"): dated 06/20/2024, billed for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "115047", "num": "115047-JT", "dt": "2024-07-20", "due": "2024-08-10", "ps": "2024-08-01", "pe": "2024-08-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "588", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 115047 (id 588), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. No month on the QuickBooks line (\"With level of care\"): dated 07/20/2024, billed for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "115065", "num": "115065-JT", "dt": "2024-08-20", "due": "2024-09-10", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "698", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 115065 (id 698), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. No month on the QuickBooks line (\"With level of care\"): dated 08/20/2024, billed for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "115083", "num": "115083-JT", "dt": "2024-09-20", "due": "2024-10-10", "ps": "2024-10-01", "pe": "2024-10-05", "tot": 564.5, "paid": 564.5, "wo": 0.0, "st": "paid", "qid": "740", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 115083 (id 740), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Final invoice (moved out 10/05/2024). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100046-JT", "d": "Board & Care Services - Private Pay (Full Private Pay), May 2024", "ct": "room_and_board", "q": 1, "u": 3500.0, "a": 3500.0, "ps": "2024-05-01", "pe": "2024-05-31"}, {"num": "100059-JT", "d": "Board & Care Services - Private Pay (Full Private Pay), Jun 2024", "ct": "room_and_board", "q": 1, "u": 3500.0, "a": 3500.0, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "115033-JT", "d": "Board & Care Services - Private Pay (Full Private Pay), Jul 2024", "ct": "room_and_board", "q": 1, "u": 3500.0, "a": 3500.0, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "115047-JT", "d": "Board & Care Services - Private Pay (Full Private Pay), Aug 2024", "ct": "room_and_board", "q": 1, "u": 3500.0, "a": 3500.0, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "115065-JT", "d": "Board & Care Services - Private Pay (Full Private Pay), Sep 2024", "ct": "room_and_board", "q": 1, "u": 3500.0, "a": 3500.0, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "115083-JT", "d": "Board & Care Services - Private Pay (Full Private Pay), 10/01/2024-10/05/2024 (5 days x $112.90)", "ct": "room_and_board", "q": 1, "u": 564.5, "a": 564.5, "ps": "2024-10-01", "pe": "2024-10-05"}]'::jsonb;
  j_pay jsonb := '[{"qb": "440", "num": "100046-JT", "a": 3500.0, "d": "2024-05-08", "m": "check", "ref": "1276", "n": "QuickBooks payment 440, method check 1276, taken through QuickBooks Payments (clearing account, then the Intuit deposit)."}, {"qb": "510", "num": "100059-JT", "a": 3500.0, "d": "2024-06-06", "m": "check", "ref": "1277", "n": "QuickBooks payment 510, method check 1277, deposited to checking."}, {"qb": "568", "num": "115033-JT", "a": 3500.0, "d": "2024-07-08", "m": "check", "ref": "1279", "n": "QuickBooks payment 568, method check 1279, deposited to checking."}, {"qb": "692", "num": "115047-JT", "a": 3500.0, "d": "2024-08-19", "m": "check", "ref": "1280", "n": "QuickBooks payment 692, method check 1280, deposited to checking."}, {"qb": "722", "num": "115065-JT", "a": 3500.0, "d": "2024-09-09", "m": "check", "ref": "1281", "n": "QuickBooks payment 722, method check 1281, deposited to checking."}, {"qb": "763", "num": "115083-JT", "a": 564.5, "d": "2024-10-01", "m": "check", "ref": "1282", "n": "QuickBooks payment 763, method check 1282, deposited to checking."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jx.|tz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('223b8f7425a7fbf77ea62a7514501c87','50dd73634bf5d154f5ca5f768b7e23b8','91f09baea12316899c37fa354391a2be','9ce07a8aae5b3edab168ab2d2cdad283')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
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
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='100046-SC' and a.resident_id='6f9c0cd4-ef49-4fc7-b966-4bcf699ab8ee')
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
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
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Jx.', 'Tz.', '1901-01-01', 'jx.|tz.|1901-01-01', 'discharged', v_llc, '2021-11-03', '2024-10-05', 'Former resident, created from the QuickBooks legacy import (Golden Heritage Senior Care). QuickBooks: date of admission 11/03/2021, moved out 10/05/2024. Home #17 from the QuickBooks address (3612 Eastern Ave). QuickBooks holds invoices from May 2024 only.', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2021-11-03', '2024-10-05', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003). QuickBooks: date of admission 11/03/2021, moved out 10/05/2024. Home #17 from the QuickBooks address (3612 Eastern Ave). QuickBooks holds invoices from May 2024 only.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10 (imported 12/22/2026)

New resident B10 (Golden Heritage QuickBooks customer 63, private pay $3,500 a month, home #17). Admitted 11/03/2021, moved out 10/05/2024. 6 invoices May 2024 to 10/05/2024 ($18,064.50), all paid by check (1276-1282). QuickBooks has no invoices before May 2024. Not imported: three bank deposits tagged to this customer in Uncategorized Income (09/27, 09/30 and 10/07/2024) that are not payments (see REPORT.md).',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 18064.5 or (v_out->>'pay_total')::numeric <> 18064.5
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18064.5 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2021-11-03'::date,'2024-10-05'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18064.5 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JT committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JT skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B10';
  v_llc text := 'LLC-0003';
  v_fac uuid := '166ea0df-3c5f-4b19-888f-31013c77e12c';
  v_res uuid := '3b8f0c11-b100-4f10-9a10-000000b10004';
  v_note uuid := '78fa8a1b-54c1-5866-bc66-43ce5e78bde8';
  v_stay uuid := '31d8ef6d-b87b-5ac3-a027-24d385036ab9';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B10) | Golden Heritage Senior Care QB customer 43 (private pay)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4500.0, "s": "2024-04-01", "e": "2024-05-19", "rt": "monthly", "id": "6044fbe5-0cd1-5ba3-aaa7-f62810250706", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 43 (private pay)). Private Pay (Full Private Pay); monthly rate 4,500.00, 2024-04-01 to 2024-05-19. Ended; never billed by the CRM (piece B10)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1150030", "num": "1150030-SY", "dt": "2024-03-20", "due": "2024-04-10", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "246", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1150030 (id 246), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. No month on the QuickBooks line (\"With level of care\"): dated 03/20/2024, billed for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100045", "num": "100045-SY", "dt": "2024-04-20", "due": "2024-05-10", "ps": "2024-05-01", "pe": "2024-05-19", "tot": 2758.06, "paid": 2758.06, "wo": 0.0, "st": "paid", "qid": "375", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100045 (id 375), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. Final invoice (passed away 05/19/2024). Paid from a $4,500.00 check; the other $1,741.94 went to a QuickBooks \"clearing overpayment\" invoice (115153) that is not imported. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1150030-SY", "d": "Board & Care Services - Private Pay (Full Private Pay), Apr 2024", "ct": "room_and_board", "q": 1, "u": 4500.0, "a": 4500.0, "ps": "2024-04-01", "pe": "2024-04-30"}, {"num": "100045-SY", "d": "Board & Care Services - Private Pay (Full Private Pay), 05/01/2024-05/19/2024 (QuickBooks \"May Prorated\", 19/31 x $4,500)", "ct": "room_and_board", "q": 1, "u": 2758.06, "a": 2758.06, "ps": "2024-05-01", "pe": "2024-05-19"}]'::jsonb;
  j_pay jsonb := '[{"qb": "303", "num": "1150030-SY", "a": 4500.0, "d": "2024-03-29", "m": "check", "ref": "1387", "n": "QuickBooks payment 303, method check 1387, deposited to checking."}, {"qb": "393", "num": "100045-SY", "a": 2758.06, "d": "2024-04-24", "m": "check", "ref": "7968", "n": "QuickBooks payment 393, method check 7968, deposited to checking (QuickBooks payment total $4,500.00; $2,758.06 applied to this invoice)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='mz.|sx.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('e23a05381434561122998b43e3335be8','e661b9f5fdb8faaf3926f49592cdd204','8a0a502396c68f9f510ddcac09053813','c0854286f93abbcca0a74ea203f7570d','8e2507e92c65f9b80c0a7ec3754c4209')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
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
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='100045-JA' and a.resident_id='bacf9ccf-3d77-5b63-bae6-80d63211b93d')
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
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
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Mz.', 'Sx.', '1901-01-01', 'mz.|sx.|1901-01-01', 'deceased', v_llc, '2024-02-21', '2024-05-19', 'Former resident, created from the QuickBooks legacy import (Golden Heritage Senior Care). QuickBooks: date of admission 02/21/2024 (moved from Bella Villa), private room $4,500, hospice; passed away 05/19/2024. Home #17 from the QuickBooks address. Golden Heritage QuickBooks billed from April 2024 only.', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2024-02-21', '2024-05-19', 'deceased', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003). QuickBooks: date of admission 02/21/2024 (moved from Bella Villa), private room $4,500, hospice; passed away 05/19/2024. Home #17 from the QuickBooks address. Golden Heritage QuickBooks billed from April 2024 only.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10 (imported 12/22/2026)

New resident B10 (Golden Heritage QuickBooks customer 43, private pay $4,500 a month, home #17). Admitted 02/21/2024 (from Bella Villa), passed away 05/19/2024. 2 invoices Apr 2024 and 05/01-05/19/2024 ($7,258.06), paid by check. Not imported: the $1,741.94 overpayment on the May check, which QuickBooks parked on invoice 115153 "clearing up overpayment on retired account" (01/08/2025), and a $0 voided invoice 100058.',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 7258.06 or (v_out->>'pay_total')::numeric <> 7258.06
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 7258.06 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-02-21'::date,'2024-05-19'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 7258.06 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SY committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SY skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B10';
  v_llc text := 'LLC-0003';
  v_fac uuid := '166ea0df-3c5f-4b19-888f-31013c77e12c';
  v_res uuid := '3b8f0c11-b100-4f10-9a10-000000b10005';
  v_note uuid := '78fa1590-287a-54e5-b9bf-650c6946aa01';
  v_stay uuid := '16ea658f-fb0a-587e-b4cd-959ffd1b5dac';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B10) | Golden Heritage Senior Care QB customer 78 (private pay)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 6000.0, "s": "2024-05-31", "e": "2024-06-17", "rt": "monthly", "id": "547a5c04-3652-57bc-bd0e-bb27c6e95547", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 78 (private pay)). Private Pay (Full Private Pay); monthly rate 6,000.00, 2024-05-31 to 2024-06-17. Ended; never billed by the CRM (piece B10)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "115029", "num": "115029-KM", "dt": "2024-05-31", "due": "2024-05-31", "ps": "2024-05-31", "pe": "2024-06-17", "tot": 3600.0, "paid": 3600.0, "wo": 0.0, "st": "paid", "qid": "512", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 115029 (id 512), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (piece B10). Due date = QuickBooks due date. QuickBooks memo \"May & June\". Paid from a $6,000.00 check; the other $2,400.00 went to a QuickBooks \"clearing out overpayments\" invoice (115152) that is not imported. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "115029-KM", "d": "Board & Care Services - Private Pay (Full Private Pay), 05/31/2024 (1 day x $200.00)", "ct": "room_and_board", "q": 1, "u": 200.0, "a": 200.0, "ps": "2024-05-31", "pe": "2024-06-17"}, {"num": "115029-KM", "d": "Board & Care Services - Private Pay (Full Private Pay), 06/01/2024-06/17/2024 (17 days x $200.00)", "ct": "room_and_board", "q": 1, "u": 3400.0, "a": 3400.0, "ps": "2024-05-31", "pe": "2024-06-17"}]'::jsonb;
  j_pay jsonb := '[{"qb": "514", "num": "115029-KM", "a": 3600.0, "d": "2024-06-07", "m": "check", "ref": "145685", "n": "QuickBooks payment 514, method check 145685, deposited to checking (QuickBooks payment total $6,000.00; $3,600.00 applied to this invoice)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='kz.|mx.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('c5fcde1ae9500976e0f7e48f79b2a50b','62e7af469e366a271615709847223509','091f72d3dd65bbdeec351b15e443e587','6c08ae094c092323e46da87587dc4185','06ee92d1f2fef07ebdb0e35c6faa17e6')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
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
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Kz.', 'Mx.', '1901-01-01', 'kz.|mx.|1901-01-01', 'discharged', v_llc, '2024-05-31', '2024-06-17', 'Former resident, created from the QuickBooks legacy import (Golden Heritage Senior Care). QuickBooks: Golden Heritage II (home 17), private room, respite, date of admission 05/31/2024; billed through 06/17/2024 (taken as move-out).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2024-05-31', '2024-06-17', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003). QuickBooks: Golden Heritage II (home 17), private room, respite, date of admission 05/31/2024; billed through 06/17/2024 (taken as move-out).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10 (imported 12/22/2026)

New resident B10 (Golden Heritage QuickBooks customer 78, private room respite $6,000 a month, home #17). Admitted 05/31/2024, billed through 06/17/2024: 1 invoice $3,600.00, paid. Not imported: the $2,400.00 rest of the $6,000.00 check, parked in QuickBooks on invoice 115152 "clearing out overpayments" (01/08/2025), and two $0 voided invoices (115041, 115053).',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - piece B10%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3600.0 or (v_out->>'pay_total')::numeric <> 3600.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3600.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-05-31'::date,'2024-06-17'::date,v_llc,v_fac,false)
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 3600.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person KM committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person KM skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
