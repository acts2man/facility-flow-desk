-- Migration version: 20261218073000 (set at merge time: a current UTC stamp later than the live ledger max).
-- QuickBooks legacy import, Loving Legacy (CRM LLC-0009). Batch QB-LEGACY-2026-12-LLC0009-P3-B03: FILL-IN (IN_CRM_PARTIAL people).
-- People who ALREADY have billing in the CRM. Only QuickBooks invoices / payments the CRM does not have are added; no existing
-- row is changed or deleted, and no resident, stay, assignment, bed, occupancy, next_invoice_date or active profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices,
-- payments and PNI rows (llc_id LLC-0009):
--   person LY: 18 invoices $51,771.76 (18 lines), 24 payment rows $51,771.76, 0 write-offs $0.00, 2 ended profiles, 9 PNI rows, open balance $0.00.
--   person JZ: 11 invoices $53,000.00 (11 lines), 12 payment rows $53,000.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person LS: 6 invoices $16,216.00 (6 lines), 6 payment rows $16,216.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person ZL: 4 invoices $11,234.40 (4 lines), 4 payment rows $11,234.40, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
-- Not imported (see REPORT.md): unapplied QuickBooks credits, the $0 void invoice, transport charges cancelled by a credit memo
-- (net $0), and the one invoice of a fifth person that the CRM already has (no block for that person).
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY LLC and ANY status, spaces and
-- commas ignored (bare-number matches tolerated only for listed invoice ids of OTHER residents); a CRM invoice of the same person,
-- same payer type (canonical; private pay counted as one) and an overlapping period (any company, not void); an existing
-- QuickBooks payment id (LLC-0009) or a payment of this person with the same check number and date; an existing PNI row; any
-- post-check mismatch; and a checksum of every row the person already has (resident, stays, profiles, invoices, lines, payments,
-- PNI, notes, collection cases and efforts, assignments, bed-lease obligations) taken before and after the block.
-- The payment trigger refreshes last_activity_at on an open collection case of the same person and payer; the block puts the
-- old value back. A failed block rolls back with a WARNING (never fails the deploy; re-running writes nothing).
-- Attribution: System. Nothing here bills, schedules or emails. Proof: local Postgres 16 (b03/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B03';
  v_llc text := 'LLC-0009';
  v_fac uuid := '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61';
  v_res uuid := '391cbe33-5a47-444c-b97f-2a245978eb10';
  v_note uuid := '6aeda42b-00b6-5cdb-90fa-1cb1882ee2eb';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 (fill-in B03) | Loving Legacy QB customer 22 and 23';
  j_prof jsonb := '[{"pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 5956.0, "s": "2025-08-01", "e": "2026-04-30", "rt": "monthly", "id": "309a3ad2-423b-54cc-9174-8b9861500098", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customer 22 and 23). MasterCare Long-Term; monthly rate 5,956.00, 2025-08-01 to 2026-04-30. Ended; never billed by the CRM (fill-in B03)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1390.56, "s": "2025-09-01", "e": "2026-06-30", "rt": "monthly", "id": "b462b8fc-3f2d-55c8-8a86-24707bf53144", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customer 22 and 23). Private Pay (Resident''s Portion); monthly rate 1,390.56, 2025-09-01 to 2026-06-30. Ended; never billed by the CRM (fill-in B03)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221025", "al": [], "num": "9221025-LY", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 3909.44, "paid": 3909.44, "wo": 0.0, "st": "paid", "qid": "262", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 9221025 (id 262), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,025)."}, {"lf": false, "leg": "9221047", "al": [], "num": "9221047-LY", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 3909.44, "paid": 3909.44, "wo": 0.0, "st": "paid", "qid": "312", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 9221047 (id 312), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,047)."}, {"lf": false, "leg": "9221067", "al": [], "num": "9221067-LY", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 3909.44, "paid": 3909.44, "wo": 0.0, "st": "paid", "qid": "388", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 9221067 (id 388), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,067)."}, {"lf": false, "leg": "11200325", "al": ["76e7e7a9-251e-4592-9350-e6e14e47fbe6"], "num": "11200325-LY", "dt": "2025-11-30", "due": "2026-01-29", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 4308.2, "paid": 4308.2, "wo": 0.0, "st": "paid", "qid": "818", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200325 (id 818), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,325)."}, {"lf": false, "leg": "11200341", "al": [], "num": "11200341-LY", "dt": "2025-12-31", "due": "2026-03-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 4308.2, "paid": 4308.2, "wo": 0.0, "st": "paid", "qid": "851", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200341 (id 851), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,341)."}, {"lf": false, "leg": "11200378", "al": ["042d7f53-1281-42c7-88d1-251a0ae91e4f"], "num": "11200378-LY", "dt": "2026-02-28", "due": "2026-04-14", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 5956.0, "paid": 5956.0, "wo": 0.0, "st": "paid", "qid": "977", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200378 (id 977), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,378)."}, {"lf": false, "leg": "11200393", "al": ["30d8abc7-fb3d-4ca7-88c7-56197433b65e"], "num": "11200393-LY", "dt": "2026-03-31", "due": "2026-05-30", "ps": "2026-03-01", "pe": "2026-03-31", "tot": 5956.0, "paid": 5956.0, "wo": 0.0, "st": "paid", "qid": "1030", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200393 (id 1030), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,393)."}, {"lf": false, "leg": "221", "al": ["44f45a9c-e76c-489f-b2c9-6630cc5778fd", "d17e023b-e626-46e8-97b5-e3b739b13c21", "68dfb5b5-2b61-40c5-ac0a-0da2bc57d069", "c2ba8801-2cfb-48fa-8812-d01fe32ce283", "7371de06-7610-472a-8bfa-9d8834f9cb4f"], "num": "221-LY", "dt": "2026-04-30", "due": "2026-06-14", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 5956.0, "paid": 5956.0, "wo": 0.0, "st": "paid", "qid": "1070", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 221 (id 1070), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks."}, {"lf": false, "leg": "9221044", "al": [], "num": "9221044-LY", "dt": "2025-08-20", "due": "2025-09-19", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "309", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 9221044 (id 309), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,044)."}, {"lf": false, "leg": "9221062", "al": [], "num": "9221062-LY", "dt": "2025-09-20", "due": "2025-10-05", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "383", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 9221062 (id 383), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,062)."}, {"lf": false, "leg": "9221092", "al": [], "num": "9221092-LY", "dt": "2025-10-20", "due": "2025-11-04", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "457", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 9221092 (id 457), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,092)."}, {"lf": false, "leg": "11200320", "al": [], "num": "11200320-LY", "dt": "2025-11-20", "due": "2025-12-05", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "805", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200320 (id 805), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,320)."}, {"lf": false, "leg": "11200336", "al": [], "num": "11200336-LY", "dt": "2025-12-20", "due": "2026-01-04", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "841", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200336 (id 841), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,336)."}, {"lf": false, "leg": "11200352", "al": [], "num": "11200352-LY", "dt": "2026-01-20", "due": "2026-02-04", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "873", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200352 (id 873), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,352)."}, {"lf": false, "leg": "11200372", "al": ["3634f5f8-f3c3-4aef-910b-606397f68323"], "num": "11200372-LY", "dt": "2026-02-20", "due": "2026-03-07", "ps": "2026-03-01", "pe": "2026-03-31", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "945", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200372 (id 945), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,372)."}, {"lf": false, "leg": "11200389", "al": [], "num": "11200389-LY", "dt": "2026-03-20", "due": "2026-04-04", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "1017", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200389 (id 1017), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,389)."}, {"lf": false, "leg": "216", "al": ["0fdefa9d-f32f-44b2-9c32-b5fb31ca5be2", "dd87794a-45c5-4fbc-b4c5-ae7b99526f84", "e7218b72-667e-4263-931e-04e9f58d78d7", "ba995af4-8399-4483-8e10-d82e8fab67ea"], "num": "216-LY", "dt": "2026-04-20", "due": "2026-05-05", "ps": "2026-05-01", "pe": "2026-05-31", "tot": 1044.0, "paid": 1044.0, "wo": 0.0, "st": "paid", "qid": "1060", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 216 (id 1060), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "243", "al": ["77339273-811e-4368-b1f5-944fb4458d12", "dbb85f2f-daae-497e-97a2-15167784daaa", "e215423c-e213-43b6-b29a-908173ea41b9", "ccb2b91c-97ae-4e48-8c0c-e02baf241cd5"], "num": "243-LY", "dt": "2026-05-20", "due": "2026-06-04", "ps": "2026-06-01", "pe": "2026-06-30", "tot": 1390.56, "paid": 1390.56, "wo": 0.0, "st": "paid", "qid": "1106", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 243 (id 1106), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "9221025-LY", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 3909.44, "a": 3909.44, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "9221047-LY", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 3909.44, "a": 3909.44, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "9221067-LY", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 3909.44, "a": 3909.44, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "11200325-LY", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 4308.2, "a": 4308.2, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "11200341-LY", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 4308.2, "a": 4308.2, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "11200378-LY", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 5956.0, "a": 5956.0, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "11200393-LY", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 5956.0, "a": 5956.0, "ps": "2026-03-01", "pe": "2026-03-31"}, {"num": "221-LY", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 5956.0, "a": 5956.0, "ps": "2026-04-01", "pe": "2026-04-30"}, {"num": "9221044-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "9221062-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "9221092-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "11200320-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "11200336-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2026-01-01", "pe": "2026-01-31"}, {"num": "11200352-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "11200372-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2026-03-01", "pe": "2026-03-31"}, {"num": "11200389-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2026-04-01", "pe": "2026-04-30"}, {"num": "216-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1044.0, "a": 1044.0, "ps": "2026-05-01", "pe": "2026-05-31"}, {"num": "243-LY", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1390.56, "a": 1390.56, "ps": "2026-06-01", "pe": "2026-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "905", "num": "9221025-LY", "a": 3909.44, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QuickBooks memo \"Paid into acct 4996\"; deposited in QuickBooks to \"Cash & Cash Equivalents\"; it is the only payment QuickBooks applies to this invoice"}, {"qb": "906", "num": "9221047-LY", "a": 3909.44, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QuickBooks memo \"Paid into acct 4996\"; deposited in QuickBooks to \"Cash & Cash Equivalents\"; it is the only payment QuickBooks applies to this invoice"}, {"qb": "907", "num": "9221067-LY", "a": 3909.44, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QuickBooks memo \"Paid into acct 4996\"; deposited in QuickBooks to \"Cash & Cash Equivalents\"; it is the only payment QuickBooks applies to this invoice"}, {"qb": "908", "num": "11200325-LY", "a": 4308.2, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QuickBooks memo \"Paid into acct 4996\"; deposited in QuickBooks to \"Cash & Cash Equivalents\"; it is the only payment QuickBooks applies to this invoice"}, {"qb": "991", "num": "11200341-LY", "a": 4308.2, "d": "2026-02-26", "m": "ach", "ref": "026GESXKN1TV5L7", "n": "deposited in QuickBooks to \"Cash & Cash Equivalents\"; it is the only payment QuickBooks applies to this invoice"}, {"qb": "1129", "num": "11200378-LY", "a": 5956.0, "d": "2026-06-01", "m": "ach", "ref": "016THDFVK10T798", "n": "deposited to WF Checking 4996"}, {"qb": "1130", "num": "11200393-LY", "a": 5956.0, "d": "2026-06-01", "m": "ach", "ref": "016EMQPWI10T799", "n": "deposited to WF Checking 4996"}, {"qb": "1131", "num": "221-LY", "a": 5956.0, "d": "2026-06-01", "m": "ach", "ref": "016EHGKYN10T79A", "n": "deposited to WF Checking 4996"}, {"qb": "322", "num": "9221044-LY", "a": 991.8, "d": "2025-08-26", "m": "check", "ref": "4827586", "n": "deposited in QuickBooks to \"Cash (deleted)\""}, {"qb": "950", "num": "9221044-LY", "a": 398.76, "d": "2026-02-23", "m": "check", "ref": "4831433", "n": "one check of $3,384.36 split over five invoices; $670.00 of it stays unapplied in QuickBooks (not imported)"}, {"qb": "410", "num": "9221062-LY", "a": 991.8, "d": "2025-09-26", "m": "check", "ref": "4828221", "n": ""}, {"qb": "411", "num": "9221062-LY", "a": 35.0, "d": "2025-09-26", "m": "check", "ref": "4828222", "n": ""}, {"qb": "436", "num": "9221062-LY", "a": 300.0, "d": "2025-10-02", "m": "check", "ref": "4828347", "n": ""}, {"qb": "950", "num": "9221062-LY", "a": 63.76, "d": "2026-02-23", "m": "check", "ref": "4831433", "n": "part of check 4831433"}, {"qb": "517", "num": "9221092-LY", "a": 928.04, "d": "2025-10-27", "m": "check", "ref": "4828917", "n": "check of $991.80; $63.76 stays unapplied in QuickBooks (not imported)"}, {"qb": "950", "num": "9221092-LY", "a": 462.52, "d": "2026-02-23", "m": "check", "ref": "4831433", "n": "part of check 4831433"}, {"qb": "814", "num": "11200320-LY", "a": 991.8, "d": "2025-11-26", "m": "check", "ref": "4829624", "n": "QuickBooks memo says the check was written to Love & Comfort (question LL-Q31)"}, {"qb": "950", "num": "11200320-LY", "a": 398.76, "d": "2026-02-23", "m": "check", "ref": "4831433", "n": "part of check 4831433"}, {"qb": "950", "num": "11200336-LY", "a": 1390.56, "d": "2026-02-23", "m": "check", "ref": "4831433", "n": "part of check 4831433"}, {"qb": "916", "num": "11200352-LY", "a": 1390.56, "d": "2026-01-27", "m": "check", "ref": "4830940", "n": ""}, {"qb": "948", "num": "11200372-LY", "a": 1390.56, "d": "2026-02-23", "m": "check", "ref": "4831588", "n": ""}, {"qb": "1024", "num": "11200389-LY", "a": 1390.56, "d": "2026-03-26", "m": "check", "ref": "4832219", "n": ""}, {"qb": "1079", "num": "216-LY", "a": 1044.0, "d": "2026-05-07", "m": "check", "ref": "4832990", "n": "check of $1,390.56; $346.56 stays unapplied in QuickBooks (not imported)"}, {"qb": "1150", "num": "243-LY", "a": 1390.56, "d": "2026-06-08", "m": "check", "ref": "4833602", "n": "deposited to WF Checking 4996"}]'::jsonb;
  j_pni jsonb := '[{"k": "QB payment 323", "t": "deposit", "a": 35.0, "d": "2025-08-26", "ds": "PNI deposit", "src": "Resident check", "ref": "", "m": "check", "n": "QuickBooks payment 323 (PNI)"}, {"k": "QB payment 518", "t": "deposit", "a": 35.0, "d": "2025-10-27", "ds": "PNI deposit", "src": "Resident check", "ref": "4828918", "m": "check", "n": "QuickBooks payment 518"}, {"k": "QB payment 815", "t": "deposit", "a": 25.0, "d": "2025-11-26", "ds": "PNI deposit", "src": "Resident check", "ref": "4829354", "m": "check", "n": "QuickBooks payment 815"}, {"k": "QB payment 816", "t": "deposit", "a": 35.0, "d": "2025-11-26", "ds": "PNI deposit", "src": "Resident check", "ref": "4829625", "m": "check", "n": "QuickBooks payment 816"}, {"k": "QB payment 917", "t": "deposit", "a": 35.0, "d": "2026-01-27", "ds": "PNI deposit", "src": "Resident check", "ref": "4830941", "m": "check", "n": "QuickBooks payment 917"}, {"k": "QB payment 949", "t": "deposit", "a": 35.0, "d": "2026-02-23", "ds": "PNI deposit", "src": "Resident check", "ref": "4831589", "m": "check", "n": "QuickBooks payment 949"}, {"k": "QB payment 1025", "t": "deposit", "a": 35.0, "d": "2026-03-26", "ds": "PNI deposit", "src": "Resident check", "ref": "4832220", "m": "check", "n": "QuickBooks payment 1025"}, {"k": "QB payment 1067", "t": "deposit", "a": 35.0, "d": "2026-04-27", "ds": "PNI deposit", "src": "Resident check", "ref": "4832860", "m": "check", "n": "QuickBooks payment 1067"}, {"k": "QB payment 1107", "t": "deposit", "a": 35.0, "d": "2026-05-20", "ds": "PNI deposit", "src": "Resident check", "ref": "4833427", "m": "check", "n": "QuickBooks payment 1107"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('0cf18a226b0075c29cd03f548bef2d84')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void; spaces and commas ignored, case ignored): the suffixed CRM number, the
  -- bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number. QuickBooks company files reuse
  -- numbers, so a bare-number match is tolerated ONLY for the exact invoice ids listed per number (read on live 2026-12-17, each
  -- belongs to another resident) and never when that row is this person's. The suffixed CRM number itself is never tolerated.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num, x.al from jsonb_to_recordset(j_inv) x(leg text, num text, al jsonb)) x
             where (regexp_replace(lower(a.number),'[[:space:],]','','g') = lower(x.num)
                    or regexp_replace(lower(coalesce(a.legacy_qb_invoice_number,'')),'[[:space:],]','','g') = lower(x.num)
                    or ((regexp_replace(lower(a.number),'[[:space:],]','','g') = x.leg
                         or split_part(regexp_replace(lower(a.number),'[[:space:],]','','g'),'-',1) = x.leg
                         or split_part(regexp_replace(lower(coalesce(a.legacy_qb_invoice_number,'')),'[[:space:],]','','g'),'-',1) = x.leg)
                        and (a.resident_id is not distinct from v_res or not (x.al ? a.id::text))))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases count as
  -- one), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(a.status,'')<>'void' and a.voided_at is null
               and (case when lower(pa.canonical) like 'private_pay%' or lower(pa.canonical)='privatepay' then 'private_pay' else lower(pa.canonical) end)
                 = (select case when lower(p2.canonical) like 'private_pay%' or lower(p2.canonical)='privatepay' then 'private_pay' else lower(p2.canonical) end from payer_alias p2 where p2.id=x.pa)
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same check / reference number and date is already recorded for this person'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03 (imported 12/17/2026)

Fill-in B03 (QB customers 22 MasterCare Long-Term and 23 private pay). Added: MasterCare Long-Term Aug 2025 - Apr 2026 except Jan 2026 (8 invoices, $3,909.44 Aug-Oct, $4,308.20 Nov-Dec, $5,956.00 Feb-Apr; Jan 2026 11200362-LY and May 2026 249-LY were already in the CRM); resident''s portion Sep 2025 - Jun 2026 (10 invoices dated the 20th of the month before, $1,390.56, May 2026 $1,044.00) with their checks; and 9 PNI deposits ($305.00). NOT imported: $1,080.32 of resident checks QuickBooks keeps unapplied (QB payments 517 $63.76, 950 $670.00, 1079 $346.56; question LL-Q32) and the $0 voided invoice 9221026. The Sacramento Senior Living history (LLC-0010) is unchanged.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 18 or (v_out->>'inv_total')::numeric <> 51771.76 or (v_out->>'pay_total')::numeric <> 51771.76
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 51771.76 or (v_out->>'line_count')::int <> 18 or (v_out->>'pay_count')::int <> 24
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 51771.76 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 9 or (v_out->>'pni_deposits')::numeric <> 305.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 8, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 10}'::jsonb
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
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B03';
  v_llc text := 'LLC-0009';
  v_fac uuid := '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61';
  v_res uuid := 'b4462067-72cc-45a5-8a32-a41c4d72797d';
  v_note uuid := '19edb9d9-1a96-504d-b756-553b245c70de';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 (fill-in B03) | Loving Legacy QB customer 24';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000.0, "s": "2025-08-01", "e": "2026-06-30", "rt": "monthly", "id": "779eb452-31af-5af6-99db-e203dc50237e", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customer 24). Private Pay (Full); monthly rate 5,000.00, 2025-08-01 to 2026-06-30. Ended; never billed by the CRM (fill-in B03)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221027", "al": [], "num": "9221027-JZ", "dt": "2025-07-20", "due": "2025-08-19", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "264", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 9221027 (id 264), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,027)."}, {"lf": false, "leg": "9221045", "al": [], "num": "9221045-JZ", "dt": "2025-08-20", "due": "2025-09-19", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "310", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 9221045 (id 310), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,045)."}, {"lf": false, "leg": "9221063", "al": [], "num": "9221063-JZ", "dt": "2025-09-20", "due": "2025-10-05", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "384", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 9221063 (id 384), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,063)."}, {"lf": false, "leg": "9221088", "al": [], "num": "9221088-JZ", "dt": "2025-10-20", "due": "2025-11-19", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "453", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 9221088 (id 453), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,088)."}, {"lf": false, "leg": "11200323", "al": ["7608faa7-2ae3-4ec5-9ab5-38759a480af0"], "num": "11200323-JZ", "dt": "2025-11-20", "due": "2025-12-05", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "808", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 11200323 (id 808), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,323)."}, {"lf": false, "leg": "11200339", "al": [], "num": "11200339-JZ", "dt": "2025-12-20", "due": "2026-01-04", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "844", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 11200339 (id 844), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,339)."}, {"lf": false, "leg": "11200354", "al": [], "num": "11200354-JZ", "dt": "2026-01-20", "due": "2026-02-04", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "875", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 11200354 (id 875), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,354)."}, {"lf": false, "leg": "11200374", "al": ["cf07c24a-20b1-4396-9052-f2164cc9f6d8"], "num": "11200374-JZ", "dt": "2026-02-20", "due": "2026-03-07", "ps": "2026-03-01", "pe": "2026-03-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "947", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 11200374 (id 947), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,374)."}, {"lf": false, "leg": "11200391", "al": [], "num": "11200391-JZ", "dt": "2026-03-20", "due": "2026-04-04", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1019", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 11200391 (id 1019), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,391)."}, {"lf": false, "leg": "215", "al": ["8d2c7796-75af-4905-888a-86611232d23c", "75e4a354-6cde-4466-b9fd-11ea5da6434d", "b85d6bfe-4098-4e29-bc0e-9ce285bc40dc"], "num": "215-JZ", "dt": "2026-04-20", "due": "2026-05-05", "ps": "2026-05-01", "pe": "2026-05-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1059", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 215 (id 1059), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "242", "al": ["8309b8d2-de0d-43eb-811a-14b88def2c46", "6a4b77dc-88e3-4ada-83f2-1d5c67314815", "2fe3abf0-06e2-40d4-9e0f-047f4681d4a6"], "num": "242-JZ", "dt": "2026-05-20", "due": "2026-06-04", "ps": "2026-06-01", "pe": "2026-06-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1105", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 242 (id 1105), billed to Private Pay (Full), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th for the next month. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "9221027-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "9221045-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "9221063-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "9221088-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "11200323-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "11200339-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2026-01-01", "pe": "2026-01-31"}, {"num": "11200354-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "11200374-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2026-03-01", "pe": "2026-03-31"}, {"num": "11200391-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2026-04-01", "pe": "2026-04-30"}, {"num": "215-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2026-05-01", "pe": "2026-05-31"}, {"num": "242-JZ", "d": "Board & Care Services - Private Pay", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2026-06-01", "pe": "2026-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "293", "num": "9221027-JZ", "a": 4000.0, "d": "2025-08-07", "m": "check", "ref": "0000005008", "n": "deposited to WF Checking 4996"}, {"qb": "438", "num": "9221045-JZ", "a": 4000.0, "d": "2025-10-06", "m": "check", "ref": "0000005009", "n": ""}, {"qb": "442", "num": "9221063-JZ", "a": 4000.0, "d": "2025-10-09", "m": "check", "ref": "0000005010", "n": ""}, {"qb": "444", "num": "9221063-JZ", "a": 1000.0, "d": "2025-10-10", "m": "check", "ref": "0000005011", "n": ""}, {"qb": "789", "num": "9221088-JZ", "a": 5000.0, "d": "2025-11-10", "m": "check", "ref": "0000005012", "n": ""}, {"qb": "827", "num": "11200323-JZ", "a": 5000.0, "d": "2025-12-11", "m": "check", "ref": "0000005013", "n": ""}, {"qb": "862", "num": "11200339-JZ", "a": 5000.0, "d": "2026-01-08", "m": "check", "ref": "0000005014", "n": ""}, {"qb": "933", "num": "11200354-JZ", "a": 5000.0, "d": "2026-02-06", "m": "check", "ref": "0000005015", "n": ""}, {"qb": "1013", "num": "11200374-JZ", "a": 5000.0, "d": "2026-03-11", "m": "check", "ref": "0000005016", "n": ""}, {"qb": "1050", "num": "11200391-JZ", "a": 5000.0, "d": "2026-04-13", "m": "check", "ref": "0000005017", "n": ""}, {"qb": "1090", "num": "215-JZ", "a": 5000.0, "d": "2026-05-13", "m": "check", "ref": "5018", "n": "deposited in QuickBooks to Transfer Clearing"}, {"qb": "1151", "num": "242-JZ", "a": 5000.0, "d": "2026-06-11", "m": "check", "ref": "5019", "n": "deposited to WF Checking 4996"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('87eff15c87ecd9ee182cea3b29b9bcf8')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void; spaces and commas ignored, case ignored): the suffixed CRM number, the
  -- bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number. QuickBooks company files reuse
  -- numbers, so a bare-number match is tolerated ONLY for the exact invoice ids listed per number (read on live 2026-12-17, each
  -- belongs to another resident) and never when that row is this person's. The suffixed CRM number itself is never tolerated.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num, x.al from jsonb_to_recordset(j_inv) x(leg text, num text, al jsonb)) x
             where (regexp_replace(lower(a.number),'[[:space:],]','','g') = lower(x.num)
                    or regexp_replace(lower(coalesce(a.legacy_qb_invoice_number,'')),'[[:space:],]','','g') = lower(x.num)
                    or ((regexp_replace(lower(a.number),'[[:space:],]','','g') = x.leg
                         or split_part(regexp_replace(lower(a.number),'[[:space:],]','','g'),'-',1) = x.leg
                         or split_part(regexp_replace(lower(coalesce(a.legacy_qb_invoice_number,'')),'[[:space:],]','','g'),'-',1) = x.leg)
                        and (a.resident_id is not distinct from v_res or not (x.al ? a.id::text))))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases count as
  -- one), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(a.status,'')<>'void' and a.voided_at is null
               and (case when lower(pa.canonical) like 'private_pay%' or lower(pa.canonical)='privatepay' then 'private_pay' else lower(pa.canonical) end)
                 = (select case when lower(p2.canonical) like 'private_pay%' or lower(p2.canonical)='privatepay' then 'private_pay' else lower(p2.canonical) end from payer_alias p2 where p2.id=x.pa)
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same check / reference number and date is already recorded for this person'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03 (imported 12/17/2026)

Fill-in B03 (QB customer 24, private pay). Added: private pay Aug 2025 - Jun 2026 (11 invoices dated the 20th of the month before; $4,000.00 Aug-Sep 2025, $5,000.00 from Oct 2025) with checks 5008-5019. NOT imported (net $0, no money moved): two $150.00 transport charges (QB 11200375 lab work 02/12/26 and 217 bloodwork 04/07/26) fully cancelled by credit memo 233 ($300.00, transport once a month agreed to be provided); QB 217 also shares its number with another company''s invoice.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 11 or (v_out->>'inv_total')::numeric <> 53000.0 or (v_out->>'pay_total')::numeric <> 53000.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 53000.0 or (v_out->>'line_count')::int <> 11 or (v_out->>'pay_count')::int <> 12
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 53000.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 11}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JZ committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JZ skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B03';
  v_llc text := 'LLC-0009';
  v_fac uuid := '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61';
  v_res uuid := '5d548a09-c4c9-4f91-bc48-fcdf29c2a875';
  v_note uuid := '8b391083-a631-546a-a17b-30c6f8b4fe18';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 (fill-in B03) | Loving Legacy QB customer 87';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2026-01-26", "e": "2026-04-30", "rt": "daily", "id": "9414bf39-b6fc-574c-a0f9-873546fad440", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customer 87). MasterCare Recuperative; daily rate 202.70, 2026-01-26 to 2026-04-30. Ended; never billed by the CRM (fill-in B03)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "11200367", "al": [], "num": "11200367-LS", "dt": "2026-02-02", "due": "2026-03-19", "ps": "2026-01-26", "pe": "2026-01-31", "tot": 1418.9, "paid": 1418.9, "wo": 0.0, "st": "paid", "qid": "927", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200367 (id 927), billed to MasterCare Recuperative, Loving Legacy QuickBooks (fill-in B03). QuickBooks bills 7 days at $202.70 for a 6-day period written 01/26-01/31 (question LL-Q33). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,367)."}, {"lf": false, "leg": "11200370", "al": [], "num": "11200370-LS", "dt": "2026-02-16", "due": "2026-04-02", "ps": "2026-02-01", "pe": "2026-02-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "943", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200370 (id 943), billed to MasterCare Recuperative, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,370)."}, {"lf": false, "leg": "11200384", "al": [], "num": "11200384-LS", "dt": "2026-03-02", "due": "2026-04-16", "ps": "2026-02-16", "pe": "2026-02-28", "tot": 2635.1, "paid": 2635.1, "wo": 0.0, "st": "paid", "qid": "983", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200384 (id 983), billed to MasterCare Recuperative, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,384)."}, {"lf": false, "leg": "11200387", "al": [], "num": "11200387-LS", "dt": "2026-03-17", "due": "2026-05-01", "ps": "2026-03-01", "pe": "2026-03-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "1015", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200387 (id 1015), billed to MasterCare Recuperative, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,387)."}, {"lf": false, "leg": "209", "al": ["b0bde8be-0117-4b0b-9e17-6ee0d175a5b1", "961c4335-2bfb-4352-bcdd-a0addfb4af51", "c0bdcd10-f745-4511-a98c-fc18869aebc0", "bf2ed2e3-edc8-4186-bb8e-673344ab1efd"], "num": "209-LS", "dt": "2026-04-15", "due": "2026-05-30", "ps": "2026-04-01", "pe": "2026-04-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "1053", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 209 (id 1053), billed to MasterCare Recuperative, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks."}, {"lf": false, "leg": "229", "al": ["d258d71c-3332-466f-bf16-8fdfd7f3bd14", "fa86b278-a306-464c-bba4-2c6bd62477a6", "b4a8f87d-6939-40bc-a8ec-cdca6b19225b", "54279f43-6014-452b-a1c7-0eedd9341702"], "num": "229-LS", "dt": "2026-05-08", "due": "2026-06-22", "ps": "2026-04-16", "pe": "2026-04-30", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "1081", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 229 (id 1081), billed to MasterCare Recuperative, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "11200367-LS", "d": "Board & Care Services - Recuperative care 01/26/2026-01/31/2026", "ct": "room_and_board", "q": 7, "u": 202.7, "a": 1418.9, "ps": "2026-01-26", "pe": "2026-01-31"}, {"num": "11200370-LS", "d": "Board & Care Services - Recuperative care 02/01/2026-02/15/2026", "ct": "room_and_board", "q": 15, "u": 202.7, "a": 3040.5, "ps": "2026-02-01", "pe": "2026-02-15"}, {"num": "11200384-LS", "d": "Board & Care Services - Recuperative care 02/16/2026-02/28/2026", "ct": "room_and_board", "q": 13, "u": 202.7, "a": 2635.1, "ps": "2026-02-16", "pe": "2026-02-28"}, {"num": "11200387-LS", "d": "Board & Care Services - Recuperative care 03/01/2026-03/15/2026", "ct": "room_and_board", "q": 15, "u": 202.7, "a": 3040.5, "ps": "2026-03-01", "pe": "2026-03-15"}, {"num": "209-LS", "d": "Board & Care Services - Recuperative care 04/01/2026-04/15/2026", "ct": "room_and_board", "q": 15, "u": 202.7, "a": 3040.5, "ps": "2026-04-01", "pe": "2026-04-15"}, {"num": "229-LS", "d": "Board & Care Services - Recuperative care 04/16/2026-04/30/2026", "ct": "room_and_board", "q": 15, "u": 202.7, "a": 3040.5, "ps": "2026-04-16", "pe": "2026-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "984", "num": "11200367-LS", "a": 1418.9, "d": "2026-02-26", "m": "ach", "ref": "026PNWVES1TV5KZ", "n": "deposited in QuickBooks to \"Cash & Cash Equivalents\"; it is the only payment QuickBooks applies to this invoice"}, {"qb": "1117", "num": "11200370-LS", "a": 3040.5, "d": "2026-06-01", "m": "ach", "ref": "016XRNDRV10T78M", "n": "deposited to WF Checking 4996"}, {"qb": "1116", "num": "11200384-LS", "a": 2635.1, "d": "2026-06-01", "m": "ach", "ref": "016JDGCXB10T78L", "n": "deposited to WF Checking 4996"}, {"qb": "1118", "num": "11200387-LS", "a": 3040.5, "d": "2026-06-01", "m": "ach", "ref": "016TKGWIW10T78N", "n": "deposited to WF Checking 4996"}, {"qb": "1119", "num": "209-LS", "a": 3040.5, "d": "2026-06-01", "m": "ach", "ref": "016BLABJV10T78O", "n": "deposited to WF Checking 4996"}, {"qb": "1120", "num": "229-LS", "a": 3040.5, "d": "2026-06-01", "m": "ach", "ref": "016BCBNJJ10T78P", "n": "deposited to WF Checking 4996"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('e64ac897e443573c907c2714998406e1')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void; spaces and commas ignored, case ignored): the suffixed CRM number, the
  -- bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number. QuickBooks company files reuse
  -- numbers, so a bare-number match is tolerated ONLY for the exact invoice ids listed per number (read on live 2026-12-17, each
  -- belongs to another resident) and never when that row is this person's. The suffixed CRM number itself is never tolerated.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num, x.al from jsonb_to_recordset(j_inv) x(leg text, num text, al jsonb)) x
             where (regexp_replace(lower(a.number),'[[:space:],]','','g') = lower(x.num)
                    or regexp_replace(lower(coalesce(a.legacy_qb_invoice_number,'')),'[[:space:],]','','g') = lower(x.num)
                    or ((regexp_replace(lower(a.number),'[[:space:],]','','g') = x.leg
                         or split_part(regexp_replace(lower(a.number),'[[:space:],]','','g'),'-',1) = x.leg
                         or split_part(regexp_replace(lower(coalesce(a.legacy_qb_invoice_number,'')),'[[:space:],]','','g'),'-',1) = x.leg)
                        and (a.resident_id is not distinct from v_res or not (x.al ? a.id::text))))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases count as
  -- one), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(a.status,'')<>'void' and a.voided_at is null
               and (case when lower(pa.canonical) like 'private_pay%' or lower(pa.canonical)='privatepay' then 'private_pay' else lower(pa.canonical) end)
                 = (select case when lower(p2.canonical) like 'private_pay%' or lower(p2.canonical)='privatepay' then 'private_pay' else lower(p2.canonical) end from payer_alias p2 where p2.id=x.pa)
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same check / reference number and date is already recorded for this person'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03 (imported 12/17/2026)

Fill-in B03 (QB customer 87, MasterCare Recuperative $202.70 a day). Added: 6 invoices 01/26/2026-04/30/2026 except 03/16-03/31 (already in the CRM as 208-LS), all paid. Why the CRM total is higher than QuickBooks: the CRM also has MasterCare Long-Term Jun-Aug 2026, billed by the CRM after QuickBooks stopped (QuickBooks ends 04/30/2026). May 2026 is billed in neither (question LL-Q34). Nothing was removed.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 16216.0 or (v_out->>'pay_total')::numeric <> 16216.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 16216.0 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 16216.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person LS committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person LS skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B03';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_res uuid := '33ef5033-8ca0-4a08-bf11-72d7f22c44ac';
  v_note uuid := '1b6f1db1-1d5a-5424-b3b9-f3ba1461e7a4';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 (fill-in B03) | Loving Legacy QB customer 112 and 113';
  j_prof jsonb := '[{"pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 6830.5, "s": "2026-03-25", "e": "2026-04-30", "rt": "monthly", "id": "91b57150-8542-5aad-b70a-715b253aca70", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customer 112 and 113). MasterCare Long-Term; monthly rate 6,830.50, 2026-03-25 to 2026-04-30. Ended; never billed by the CRM (fill-in B03)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1669.5, "s": "2026-05-01", "e": "2026-06-30", "rt": "monthly", "id": "b68f404a-08aa-5e47-a7bd-60cc1d0cfd46", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customer 112 and 113). Private Pay (Resident''s Portion); monthly rate 1,669.50, 2026-05-01 to 2026-06-30. Ended; never billed by the CRM (fill-in B03)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "11200400", "al": [], "num": "11200400-ZL", "dt": "2026-03-31", "due": "2026-05-15", "ps": "2026-03-25", "pe": "2026-03-31", "tot": 1064.9, "paid": 1064.9, "wo": 0.0, "st": "paid", "qid": "1038", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200400 (id 1038), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Moved in 03/24/2026 (the earlier home billed 03/01-03/24 as 209-ZL, LLC-0005; question LL-Q35). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,400)."}, {"lf": false, "leg": "220", "al": ["21ca6984-1677-41c6-8bf5-ffbbd9816fbb", "2d5f184a-0c30-4605-88c7-ca37fee69f7a", "1e2d97b3-1426-431d-9cf0-92652666cd40"], "num": "220-ZL", "dt": "2026-04-30", "due": "2026-06-14", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 6830.5, "paid": 6830.5, "wo": 0.0, "st": "paid", "qid": "1069", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 220 (id 1069), billed to MasterCare Long-Term, Loving Legacy QuickBooks (fill-in B03). Paid in full in QuickBooks."}, {"lf": false, "leg": "214", "al": ["88bf94d8-85b8-4c01-a09d-9ccb3e8fafba", "5b23b779-7101-4d36-bd3e-128bf68259ca", "75ab167c-0720-490b-af8a-1301164c9adc", "e2c390af-a404-464e-9723-ccde84c803ca"], "num": "214-ZL", "dt": "2026-04-20", "due": "2026-05-20", "ps": "2026-05-01", "pe": "2026-05-31", "tot": 1669.5, "paid": 1669.5, "wo": 0.0, "st": "paid", "qid": "1058", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 214 (id 1058), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th; period taken as the next month (question LL-Q36). Paid in full in QuickBooks."}, {"lf": false, "leg": "241", "al": ["0c7c04cc-b363-4008-98d5-06df7065a97c", "b4a3c595-4ef5-430d-8848-e4fed7c8244c"], "num": "241-ZL", "dt": "2026-05-20", "due": "2026-06-19", "ps": "2026-06-01", "pe": "2026-06-30", "tot": 1669.5, "paid": 1669.5, "wo": 0.0, "st": "paid", "qid": "1104", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 241 (id 1104), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks (fill-in B03). Billed on the 20th; period taken as the next month (question LL-Q36). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "11200400-ZL", "d": "Board & Care Services - with Level of Care 03/25/2026-03/31/2026", "ct": "room_and_board", "q": 1, "u": 1064.9, "a": 1064.9, "ps": "2026-03-25", "pe": "2026-03-31"}, {"num": "220-ZL", "d": "Board & Care Services - with Level of Care", "ct": "room_and_board", "q": 1, "u": 6830.5, "a": 6830.5, "ps": "2026-04-01", "pe": "2026-04-30"}, {"num": "214-ZL", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1669.5, "a": 1669.5, "ps": "2026-05-01", "pe": "2026-05-31"}, {"num": "241-ZL", "d": "Board & Care Services - Resident''s Portion", "ct": "room_and_board", "q": 1, "u": 1669.5, "a": 1669.5, "ps": "2026-06-01", "pe": "2026-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1114", "num": "11200400-ZL", "a": 1064.9, "d": "2026-06-01", "m": "ach", "ref": "016QHPBPP10T78G", "n": "deposited to WF Checking 4996"}, {"qb": "1133", "num": "220-ZL", "a": 6830.5, "d": "2026-06-01", "m": "ach", "ref": "016CGOVOD10T79E", "n": "deposited to WF Checking 4996"}, {"qb": "1061", "num": "214-ZL", "a": 1669.5, "d": "2026-04-22", "m": "check", "ref": "3651", "n": "deposited in QuickBooks to \"Cash & Cash Equivalents\"; it is the only payment QuickBooks applies to this invoice"}, {"qb": "1113", "num": "241-ZL", "a": 1669.5, "d": "2026-05-27", "m": "check", "ref": "3653", "n": "deposited in QuickBooks to Transfer Clearing"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('2161d17d97043b0a59095b74db14533b')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void; spaces and commas ignored, case ignored): the suffixed CRM number, the
  -- bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number. QuickBooks company files reuse
  -- numbers, so a bare-number match is tolerated ONLY for the exact invoice ids listed per number (read on live 2026-12-17, each
  -- belongs to another resident) and never when that row is this person's. The suffixed CRM number itself is never tolerated.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num, x.al from jsonb_to_recordset(j_inv) x(leg text, num text, al jsonb)) x
             where (regexp_replace(lower(a.number),'[[:space:],]','','g') = lower(x.num)
                    or regexp_replace(lower(coalesce(a.legacy_qb_invoice_number,'')),'[[:space:],]','','g') = lower(x.num)
                    or ((regexp_replace(lower(a.number),'[[:space:],]','','g') = x.leg
                         or split_part(regexp_replace(lower(a.number),'[[:space:],]','','g'),'-',1) = x.leg
                         or split_part(regexp_replace(lower(coalesce(a.legacy_qb_invoice_number,'')),'[[:space:],]','','g'),'-',1) = x.leg)
                        and (a.resident_id is not distinct from v_res or not (x.al ? a.id::text))))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases count as
  -- one), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(a.status,'')<>'void' and a.voided_at is null
               and (case when lower(pa.canonical) like 'private_pay%' or lower(pa.canonical)='privatepay' then 'private_pay' else lower(pa.canonical) end)
                 = (select case when lower(p2.canonical) like 'private_pay%' or lower(p2.canonical)='privatepay' then 'private_pay' else lower(p2.canonical) end from payer_alias p2 where p2.id=x.pa)
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same check / reference number and date is already recorded for this person'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03 (imported 12/17/2026)

Fill-in B03 (QB customers 112 MasterCare Long-Term and 113 private pay). Added: MasterCare Long-Term 03/25-03/31/2026 and Apr 2026, resident''s portion May and Jun 2026, all paid. Why the CRM total is higher than QuickBooks: the CRM also has the earlier home''s invoices (LLC-0005: Feb and 03/01-03/24/2026), 245-ZL (May 2026, from a July export) and its own invoices from Jun 2026. Nothing was removed.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) - fill-in B03%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 11234.4 or (v_out->>'pay_total')::numeric <> 11234.4
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 11234.4 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 11234.4 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 2, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person ZL committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person ZL skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
