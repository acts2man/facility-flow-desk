-- QuickBooks legacy import (Vita Bella, LLC-0012), batch B16: residents already in the CRM; add only what QuickBooks
-- Vita Bella has and the CRM lacks. Initials only; identity is checked by md5 of the stored name plus the resident id.
--   P.L.: 41 historical invoices $123,000.00; 41 payment rows $123,000.00.
--   D.C.: 1 historical invoices $1,343.54; 1 payment rows $1,343.54.
--   J.E.: 1 historical invoices $6,916.28; 1 payment rows $6,916.28.
--   J.P.: 4 historical invoices $10,540.40; 4 payment rows $10,540.40.
--   F.R.: 9 historical invoices $29,772.37; 10 payment rows $29,772.37; 1 history stay row.
--   D.E.: 13 historical invoices $47,877.88; 13 payment rows $44,167.36; written off $3,710.52 (QB bad-debt credit memo); 1 history stay row.
-- Nothing here bills, schedules or emails: new legacy profiles are status 'ended', billing_active false, recurring false;
-- invoices are is_legacy_import, inserted with amount_paid / write_offs_applied / balance / status already final.
-- No assignment, bed or current stay is touched; F.R. and D.E. get one history-only stay row (is_current false).
-- Rows of other LLCs are not touched. Each resident block is GUARDED and all-or-nothing: identity, no clashing invoice
-- number or QB payment id, then every total after writing. Any mismatch rolls that block back and leaves a WARNING, so
-- this migration cannot fail the deploy and re-running it writes nothing.
-- Proof: rolled-back runs on a local Postgres 16 copy of the live rows (b16/*.dry.json), applied twice there.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B16';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := '98d20ed7-c737-4ccd-8e8c-941b53b6d8ed';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int; v_stay uuid;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customer 4 (Private Pay)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","pn":"Private Pay (Full)","pt":"PrivatePay","bt":"private_pay","rt":"monthly","rate":3000.0,"s":"2023-01-01","e":"2026-06-30"}]'::jsonb;
  j_inv jsonb := '[{"leg":"473002","num":"473002-PL","dt":"2022-12-21","ps":"2023-01-01","pe":"2023-01-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"42","ln":"QB invoice 473002 (id 42). Paid 3000.00."},{"leg":"473003","num":"473003-PL","dt":"2023-01-21","ps":"2023-02-01","pe":"2023-02-28","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"44","ln":"QB invoice 473003 (id 44). Paid 3000.00."},{"leg":"473004","num":"473004-PL","dt":"2023-02-21","ps":"2023-03-01","pe":"2023-03-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"46","ln":"QB invoice 473004 (id 46). Paid 3000.00."},{"leg":"473005","num":"473005-PL","dt":"2023-03-21","ps":"2023-04-01","pe":"2023-04-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"48","ln":"QB invoice 473005 (id 48). Paid 3000.00."},{"leg":"550,009","num":"550,009-PL","dt":"2023-05-20","ps":"2023-06-01","pe":"2023-06-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"121","ln":"QB invoice 550,009 (id 121). Paid 3000.00."},{"leg":"548.009","num":"548.009-PL","dt":"2023-06-20","ps":"2023-07-01","pe":"2023-07-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"198","ln":"QB invoice 548.009 (id 198). Paid 3000.00."},{"leg":"550035","num":"550035-PL","dt":"2023-07-20","ps":"2023-08-01","pe":"2023-08-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"249","ln":"QB invoice 550035 (id 249). Paid 3000.00."},{"leg":"1,138,035","num":"1,138,035-PL","dt":"2023-08-20","ps":"2023-09-01","pe":"2023-09-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"312","ln":"QB invoice 1,138,035 (id 312). Paid 3000.00."},{"leg":"1,138,069","num":"1,138,069-PL","dt":"2023-09-20","ps":"2023-10-01","pe":"2023-10-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"373","ln":"QB invoice 1,138,069 (id 373). Paid 3000.00."},{"leg":"1,138,098","num":"1,138,098-PL","dt":"2023-10-20","ps":"2023-11-01","pe":"2023-11-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"432","ln":"QB invoice 1,138,098 (id 432). Paid 3000.00."},{"leg":"559,006","num":"559,006-PL","dt":"2023-11-20","ps":"2023-12-01","pe":"2023-12-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"520","ln":"QB invoice 559,006 (id 520). Paid 3000.00."},{"leg":"1,140,046BD","num":"1,140,046BD-PL","dt":"2023-12-20","ps":"2024-01-01","pe":"2024-01-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"638","ln":"QB invoice 1,140,046BD (id 638). Paid 3000.00."},{"leg":"1,140,087","num":"1,140,087-PL","dt":"2024-01-20","ps":"2024-02-01","pe":"2024-02-29","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"1036","ln":"QB invoice 1,140,087 (id 1036). Paid 3000.00."},{"leg":"1,140,133","num":"1,140,133-PL","dt":"2024-02-20","ps":"2024-03-01","pe":"2024-03-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"1331","ln":"QB invoice 1,140,133 (id 1331). Paid 3000.00."},{"leg":"invoice067246","num":"invoice067246-PL","dt":"2024-03-20","ps":"2024-04-01","pe":"2024-04-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"1533","ln":"QB invoice invoice067246 (id 1533). Paid 3000.00."},{"leg":"11382031","num":"11382031-PL","dt":"2024-04-20","ps":"2024-05-01","pe":"2024-05-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"1725","ln":"QB invoice 11382031 (id 1725). Paid 3000.00."},{"leg":"11382017(13)","num":"11382017(13)-PL","dt":"2024-05-20","ps":"2024-06-01","pe":"2024-06-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"1925","ln":"QB invoice 11382017(13) (id 1925). Paid 3000.00."},{"leg":"1138232","num":"1138232-PL","dt":"2024-06-20","ps":"2024-07-01","pe":"2024-07-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"2130","ln":"QB invoice 1138232 (id 2130). Paid 3000.00."},{"leg":"1138285","num":"1138285-PL","dt":"2024-07-20","ps":"2024-08-01","pe":"2024-08-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"2248","ln":"QB invoice 1138285 (id 2248). Paid 3000.00."},{"leg":"1138342","num":"1138342-PL","dt":"2024-08-20","ps":"2024-09-01","pe":"2024-09-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"2469","ln":"QB invoice 1138342 (id 2469). Paid 3000.00."},{"leg":"1138395","num":"1138395-PL","dt":"2024-09-20","ps":"2024-10-01","pe":"2024-10-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"2595","ln":"QB invoice 1138395 (id 2595). Paid 3000.00."},{"leg":"1138428","num":"1138428-PL","dt":"2024-10-17","ps":"2024-11-01","pe":"2024-11-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"2908","ln":"QB invoice 1138428 (id 2908). Paid 3000.00."},{"leg":"1138511","num":"1138511-PL","dt":"2024-11-20","ps":"2024-12-01","pe":"2024-12-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"3150","ln":"QB invoice 1138511 (id 3150). Paid 3000.00."},{"leg":"1138553","num":"1138553-PL","dt":"2024-12-18","ps":"2025-01-01","pe":"2025-01-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"3344","ln":"QB invoice 1138553 (id 3344). Paid 3000.00."},{"leg":"1138590","num":"1138590-PL","dt":"2025-01-20","ps":"2025-02-01","pe":"2025-02-28","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"3583","ln":"QB invoice 1138590 (id 3583). Paid 3000.00."},{"leg":"1138634","num":"1138634-PL","dt":"2025-02-20","ps":"2025-03-01","pe":"2025-03-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"3799","ln":"QB invoice 1138634 (id 3799). Paid 3000.00."},{"leg":"1138686","num":"1138686-PL","dt":"2025-03-20","ps":"2025-04-01","pe":"2025-04-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"3972","ln":"QB invoice 1138686 (id 3972). Paid 3000.00."},{"leg":"1138748","num":"1138748-PL","dt":"2025-04-20","ps":"2025-05-01","pe":"2025-05-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"4357","ln":"QB invoice 1138748 (id 4357). Paid 3000.00."},{"leg":"1138799","num":"1138799-PL","dt":"2025-05-20","ps":"2025-06-01","pe":"2025-06-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"4557","ln":"QB invoice 1138799 (id 4557). Paid 3000.00."},{"leg":"1138851","num":"1138851-PL","dt":"2025-06-20","ps":"2025-07-01","pe":"2025-07-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"4677","ln":"QB invoice 1138851 (id 4677). Paid 3000.00."},{"leg":"1138886","num":"1138886-PL","dt":"2025-07-20","ps":"2025-08-01","pe":"2025-08-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"4946","ln":"QB invoice 1138886 (id 4946). Paid 3000.00."},{"leg":"1138941","num":"1138941-PL","dt":"2025-08-20","ps":"2025-09-01","pe":"2025-09-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"5123","ln":"QB invoice 1138941 (id 5123). Paid 3000.00."},{"leg":"1138981","num":"1138981-PL","dt":"2025-09-20","ps":"2025-10-01","pe":"2025-10-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"5862","ln":"QB invoice 1138981 (id 5862). Paid 3000.00."},{"leg":"220807918","num":"220807918-PL","dt":"2025-10-20","ps":"2025-11-01","pe":"2025-11-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"6543","ln":"QB invoice 220807918 (id 6543). Paid 3000.00."},{"leg":"220807964","num":"220807964-PL","dt":"2025-11-20","ps":"2025-12-01","pe":"2025-12-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"6809","ln":"QB invoice 220807964 (id 6809). Paid 3000.00."},{"leg":"220808020","num":"220808020-PL","dt":"2025-12-20","ps":"2026-01-01","pe":"2026-01-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"6977","ln":"QB invoice 220808020 (id 6977). Paid 3000.00."},{"leg":"220808071","num":"220808071-PL","dt":"2026-01-20","ps":"2026-02-01","pe":"2026-02-28","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"7111","ln":"QB invoice 220808071 (id 7111). Paid 3000.00."},{"leg":"220808129","num":"220808129-PL","dt":"2026-02-20","ps":"2026-03-01","pe":"2026-03-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"7331","ln":"QB invoice 220808129 (id 7331). Paid 3000.00."},{"leg":"220808187","num":"220808187-PL","dt":"2026-03-20","ps":"2026-04-01","pe":"2026-04-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"7601","ln":"QB invoice 220808187 (id 7601). Paid 3000.00."},{"leg":"220808240","num":"220808240-PL","dt":"2026-04-20","ps":"2026-05-01","pe":"2026-05-31","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"7777","ln":"QB invoice 220808240 (id 7777). Paid 3000.00."},{"leg":"220808298","num":"220808298-PL","dt":"2026-05-20","ps":"2026-06-01","pe":"2026-06-30","pk":"FULL","pa":"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629","cu":"7cab6557-29e6-4925-8565-04dc07ee9558","bpx":null,"tot":3000.0,"paid":3000.0,"wo":0,"bal":0.0,"st":"paid","qid":"7971","ln":"QB invoice 220808298 (id 7971). Paid 3000.00."}]'::jsonb;
  j_line jsonb := '[{"leg":"473002","d":"Room and board 2023-01 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-01-01","pe":"2023-01-31"},{"leg":"473003","d":"Room and board 2023-02 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-02-01","pe":"2023-02-28"},{"leg":"473004","d":"Room and board 2023-03 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-03-01","pe":"2023-03-31"},{"leg":"473005","d":"Room and board 2023-04 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-04-01","pe":"2023-04-30"},{"leg":"550,009","d":"Room and board 2023-06 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-06-01","pe":"2023-06-30"},{"leg":"548.009","d":"Room and board 2023-07 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-07-01","pe":"2023-07-31"},{"leg":"550035","d":"Room and board 2023-08 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-08-01","pe":"2023-08-31"},{"leg":"1,138,035","d":"Room and board 2023-09 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-09-01","pe":"2023-09-30"},{"leg":"1,138,069","d":"Room and board 2023-10 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-10-01","pe":"2023-10-31"},{"leg":"1,138,098","d":"Room and board 2023-11 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-11-01","pe":"2023-11-30"},{"leg":"559,006","d":"Room and board 2023-12 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2023-12-01","pe":"2023-12-31"},{"leg":"1,140,046BD","d":"Room and board 2024-01 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-01-01","pe":"2024-01-31"},{"leg":"1,140,087","d":"Room and board 2024-02 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-02-01","pe":"2024-02-29"},{"leg":"1,140,133","d":"Room and board 2024-03 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-03-01","pe":"2024-03-31"},{"leg":"invoice067246","d":"Room and board 2024-04 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-04-01","pe":"2024-04-30"},{"leg":"11382031","d":"Room and board 2024-05 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-05-01","pe":"2024-05-31"},{"leg":"11382017(13)","d":"Room and board 2024-06 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-06-01","pe":"2024-06-30"},{"leg":"1138232","d":"Room and board 2024-07 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-07-01","pe":"2024-07-31"},{"leg":"1138285","d":"Room and board 2024-08 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-08-01","pe":"2024-08-31"},{"leg":"1138342","d":"Room and board 2024-09 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-09-01","pe":"2024-09-30"},{"leg":"1138395","d":"Room and board 2024-10 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-10-01","pe":"2024-10-31"},{"leg":"1138428","d":"Room and board 2024-11 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-11-01","pe":"2024-11-30"},{"leg":"1138511","d":"Room and board 2024-12 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2024-12-01","pe":"2024-12-31"},{"leg":"1138553","d":"Room and board 2025-01 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-01-01","pe":"2025-01-31"},{"leg":"1138590","d":"Room and board 2025-02 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-02-01","pe":"2025-02-28"},{"leg":"1138634","d":"Room and board 2025-03 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-03-01","pe":"2025-03-31"},{"leg":"1138686","d":"Room and board 2025-04 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-04-01","pe":"2025-04-30"},{"leg":"1138748","d":"Room and board 2025-05 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-05-01","pe":"2025-05-31"},{"leg":"1138799","d":"Room and board 2025-06 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-06-01","pe":"2025-06-30"},{"leg":"1138851","d":"Room and board 2025-07 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-07-01","pe":"2025-07-31"},{"leg":"1138886","d":"Room and board 2025-08 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-08-01","pe":"2025-08-31"},{"leg":"1138941","d":"Room and board 2025-09 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-09-01","pe":"2025-09-30"},{"leg":"1138981","d":"Room and board 2025-10 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-10-01","pe":"2025-10-31"},{"leg":"220807918","d":"Room and board 2025-11 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-11-01","pe":"2025-11-30"},{"leg":"220807964","d":"Room and board 2025-12 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2025-12-01","pe":"2025-12-31"},{"leg":"220808020","d":"Room and board 2026-01 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2026-01-01","pe":"2026-01-31"},{"leg":"220808071","d":"Room and board 2026-02 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2026-02-01","pe":"2026-02-28"},{"leg":"220808129","d":"Room and board 2026-03 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2026-03-01","pe":"2026-03-31"},{"leg":"220808187","d":"Room and board 2026-04 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2026-04-01","pe":"2026-04-30"},{"leg":"220808240","d":"Room and board 2026-05 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2026-05-01","pe":"2026-05-31"},{"leg":"220808298","d":"Room and board 2026-06 (private pay)","ct":"room_and_board","a":3000.0,"ps":"2026-06-01","pe":"2026-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb":"43","leg":"473002","a":3000.0,"d":"2023-01-05","m":"ach","ref":"","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"45","leg":"473003","a":3000.0,"d":"2023-01-30","m":"ach","ref":"","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"47","leg":"473004","a":3000.0,"d":"2023-03-02","m":"ach","ref":"","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"49","leg":"473005","a":3000.0,"d":"2023-04-03","m":"ach","ref":"","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"162","leg":"550,009","a":3000.0,"d":"2023-06-01","m":"check","ref":"1533","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"221","leg":"548.009","a":3000.0,"d":"2023-06-28","m":"check","ref":"1531","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"284","leg":"550035","a":3000.0,"d":"2023-07-31","m":"check","ref":"1535","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"354","leg":"1,138,035","a":3000.0,"d":"2023-08-31","m":"check","ref":"1537","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"412","leg":"1,138,069","a":3000.0,"d":"2023-10-02","m":"check","ref":"1542","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"472","leg":"1,138,098","a":3000.0,"d":"2023-11-01","m":"check","ref":"1544","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"580","leg":"559,006","a":3000.0,"d":"2023-12-01","m":"check","ref":"1546","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"899","leg":"1,140,046BD","a":3000.0,"d":"2024-01-02","m":"check","ref":"1550","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"1181","leg":"1,140,087","a":3000.0,"d":"2024-01-30","m":"check","ref":"1551","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"1412","leg":"1,140,133","a":3000.0,"d":"2024-03-01","m":"check","ref":"1553","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"1629","leg":"invoice067246","a":3000.0,"d":"2024-04-01","m":"check","ref":"1555","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"1836","leg":"11382031","a":3000.0,"d":"2024-05-01","m":"check","ref":"1560","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"2009","leg":"11382017(13)","a":3000.0,"d":"2024-06-03","m":"check","ref":"1562","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"2164","leg":"1138232","a":3000.0,"d":"2024-07-02","m":"check","ref":"1513","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"2389","leg":"1138285","a":3000.0,"d":"2024-07-31","m":"check","ref":"1515","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"2512","leg":"1138342","a":3000.0,"d":"2024-08-30","m":"check","ref":"1517","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"2895","leg":"1138395","a":3000.0,"d":"2024-10-09","m":"check","ref":"1520","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"2969","leg":"1138428","a":3000.0,"d":"2024-10-28","m":"check","ref":"1523","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"3188","leg":"1138511","a":3000.0,"d":"2024-11-27","m":"check","ref":"1564","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"3373","leg":"1138553","a":3000.0,"d":"2024-12-26","m":"check","ref":"1565","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"3682","leg":"1138590","a":3000.0,"d":"2025-01-29","m":"check","ref":"1568","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"3866","leg":"1138634","a":3000.0,"d":"2025-02-27","m":"check","ref":"1570","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"4023","leg":"1138686","a":3000.0,"d":"2025-03-31","m":"check","ref":"1572","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"4422","leg":"1138748","a":3000.0,"d":"2025-04-03","m":"check","ref":"1574","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"4615","leg":"1138799","a":3000.0,"d":"2025-06-03","m":"check","ref":"1576","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"4915","leg":"1138851","a":3000.0,"d":"2025-07-14","m":"check","ref":"318","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"4947","leg":"1138886","a":3000.0,"d":"2025-07-20","m":"check","ref":"1578","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"5164","leg":"1138941","a":3000.0,"d":"2025-09-02","m":"check","ref":"1580","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"6366","leg":"1138981","a":3000.0,"d":"2025-10-01","m":"check","ref":"1584","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"6652","leg":"220807918","a":3000.0,"d":"2025-10-31","m":"check","ref":"1586","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"6884","leg":"220807964","a":3000.0,"d":"2025-12-01","m":"check","ref":"1588","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"7032","leg":"220808020","a":3000.0,"d":"2025-12-31","m":"check","ref":"1590","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"7245","leg":"220808071","a":3000.0,"d":"2026-02-02","m":"check","ref":"1592","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"7458","leg":"220808129","a":3000.0,"d":"2026-03-02","m":"check","ref":"1594","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"7705","leg":"220808187","a":3000.0,"d":"2026-04-01","m":"check","ref":"1596","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"7901","leg":"220808240","a":3000.0,"d":"2026-05-01","m":"check","ref":"1599","n":"Paired to invoice in date order (spot-checked against QB links)"},{"qb":"8042","leg":"220808298","a":3000.0,"d":"2026-05-28","m":"check","ref":"1601","n":"Paired to invoice in date order (spot-checked against QB links)"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name))='ad717038b783bc49a278be741c1f15f4') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into stay0 from resident_stay where resident_id=v_res; select count(*) into bpn0 from billing_profile where resident_id=v_res; select count(*) into pp0 from placement_payout where resident_id=v_res;
  select coalesce(sum(total*0+balance),0), coalesce(sum(amount_paid),0) into ex_inv0, ex_pay0 from accounting_invoice where resident_id=v_res;
  with ins as (insert into billing_profile (resident_id,payer_alias_id,payer_name,payer_type,billing_type,rate_type,rate_amount,start_date,end_date,status,billing_active,recurring_enabled,is_legacy_import,legacy_imported_at,notes)
    select v_res,x.pa,x.pn,x.pt,x.bt,x.rt,x.rate,x.s,x.e,'ended',false,false,true,now(),'Historical profile from QuickBooks legacy import (Vita Bella). Never billed by the CRM.'
    from jsonb_to_recordset(j_prof) x(pk text,pa uuid,pn text,pt text,bt text,rt text,rate numeric,s date,e date) returning id,payer_alias_id)
  select coalesce(jsonb_object_agg(x.pk,ins.id),'{}'::jsonb) into v_bp from ins join jsonb_to_recordset(j_prof) x(pk text,pa uuid) on x.pa=ins.payer_alias_id;
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,coalesce((v_bp->>x.pk)::uuid,x.bpx),x.pa,x.num,x.leg,x.dt,x.dt,x.ps,x.pe,x.tot,0,x.tot,x.bal,x.paid,0,x.wo,x.st,'standard','not_sent',null,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,ps date,pe date,pk text,pa uuid,cu uuid,bpx uuid,tot numeric,paid numeric,wo numeric,bal numeric,st text,qid text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,1,x.a,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,i.id,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.leg)::uuid;
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,null,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_unap) x(qb text,a numeric,d date,m text,ref text,pa uuid,cu uuid,n text);
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 4 (Private Pay): Home 14; date of admission 11/07/22; monthly rate $3,000.00; shared room; billing contact: sister. QB invoices Jan 2023 - Jun 2026 imported; later months are CRM invoices.',v_llc,false,'app_manager') returning id into v_note;
  end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select coalesce(sum(balance),0), coalesce(sum(amount_paid),0) into ex_inv1, ex_pay1 from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('id',id,'status',status,'llc',llc_id,'in',move_in_date,'fac',assigned_facility_id) from resident where id=v_res),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'new_profiles', (select count(*) from billing_profile where resident_id=v_res)-bpn0,
    'new_invoices[n,date,period,total,paid,bal,status,profile_payer]', (select jsonb_agg(jsonb_build_array(number,date,period_start||'..'||period_end,total,amount_paid,balance,status,(select payer_name from billing_profile b where b.id=billing_profile_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'new_line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_payments[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_unapplied', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'new_pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
    'existing_invoices_unchanged', (ex_inv0=ex_inv1 and ex_pay0=ex_pay1),
    'all_inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'all_inv_total', (select sum(total) from accounting_invoice where resident_id=v_res),
    'all_pay_total', (select sum(amount) from accounting_payment where resident_id=v_res),
    'note_added', v_note is not null,
    'assignments_unchanged', (select count(*) from assignment where resident_id=v_res)=asg0,
    'stays_ok', (select count(*) from resident_stay where resident_id=v_res)=stay0+(case when v_stay is null then 0 else 1 end), 'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current and id is distinct from v_stay)=(select count(*) from resident_stay where resident_id=v_res and is_current),
    'new_stay', (select jsonb_build_object('n',stay_number,'fac',facility_id,'llc',llc_id,'in',move_in_date,'out',discharge_date,'current',is_current) from resident_stay where id=v_stay),
    'next_invoice_dates', (select jsonb_agg(next_invoice_date) from billing_profile where resident_id=v_res and status='active'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout where resident_id=v_res)-pp0
  ) into v_out;
  if (v_out->>'new_inv_count')::int <> 41 or (v_out->>'new_inv_total')::numeric <> 123000.0 or (v_out->>'new_pay_total')::numeric <> 123000.0
     or (v_out->>'new_pay_count')::int <> 41 or (v_out->>'new_inv_wo')::numeric <> 0.0
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or (v_out->>'new_line_total')::numeric <> 123000.0 or (v_out->>'new_pay_unapplied')::numeric <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean
     or not (v_out->>'stays_ok')::boolean or not (v_out->>'current_stays_unchanged')::boolean or (case when v_stay is null then 0 else 1 end) <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import P.L. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import P.L. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;


do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B16';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := 'a172bfa0-dabc-4318-b7f2-aa395a41d4fb';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int; v_stay uuid;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customer 250 (conservator)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","pn":"Private Pay (Resident''s Portion)","pt":"PrivatePay","bt":"private_pay","rt":"monthly","rate":1343.54,"s":"2025-01-01","e":"2025-01-31"}]'::jsonb;
  j_inv jsonb := '[{"leg":"1138550","num":"1138550-DC","dt":"2024-12-18","ps":"2025-01-01","pe":"2025-01-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":1343.54,"paid":1343.54,"wo":0,"bal":0.0,"st":"paid","qid":"3341","ln":"QB invoice 1138550 (id 3341). Paid 1343.54."}]'::jsonb;
  j_line jsonb := '[{"leg":"1138550","d":"With Level of Care for January (shared room)","ct":"room_and_board","a":1343.54,"ps":"2025-01-01","pe":"2025-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb":"3412","leg":"1138550","a":1343.54,"d":"2025-01-06","m":"check","ref":"1081","n":""}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name))='d70a851f4de9df19d2d376207c131d62') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into stay0 from resident_stay where resident_id=v_res; select count(*) into bpn0 from billing_profile where resident_id=v_res; select count(*) into pp0 from placement_payout where resident_id=v_res;
  select coalesce(sum(total*0+balance),0), coalesce(sum(amount_paid),0) into ex_inv0, ex_pay0 from accounting_invoice where resident_id=v_res;
  with ins as (insert into billing_profile (resident_id,payer_alias_id,payer_name,payer_type,billing_type,rate_type,rate_amount,start_date,end_date,status,billing_active,recurring_enabled,is_legacy_import,legacy_imported_at,notes)
    select v_res,x.pa,x.pn,x.pt,x.bt,x.rt,x.rate,x.s,x.e,'ended',false,false,true,now(),'Historical profile from QuickBooks legacy import (Vita Bella). Never billed by the CRM.'
    from jsonb_to_recordset(j_prof) x(pk text,pa uuid,pn text,pt text,bt text,rt text,rate numeric,s date,e date) returning id,payer_alias_id)
  select coalesce(jsonb_object_agg(x.pk,ins.id),'{}'::jsonb) into v_bp from ins join jsonb_to_recordset(j_prof) x(pk text,pa uuid) on x.pa=ins.payer_alias_id;
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,coalesce((v_bp->>x.pk)::uuid,x.bpx),x.pa,x.num,x.leg,x.dt,x.dt,x.ps,x.pe,x.tot,0,x.tot,x.bal,x.paid,0,x.wo,x.st,'standard','not_sent',null,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,ps date,pe date,pk text,pa uuid,cu uuid,bpx uuid,tot numeric,paid numeric,wo numeric,bal numeric,st text,qid text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,1,x.a,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,i.id,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.leg)::uuid;
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,null,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_unap) x(qb text,a numeric,d date,m text,ref text,pa uuid,cu uuid,n text);
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 250 (conservator): rate $1,343.54 (patient contribution); moved from Home 9 to Home 4 to Home 14; January 2025 invoice from Vita Bella.',v_llc,false,'app_manager') returning id into v_note;
  end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select coalesce(sum(balance),0), coalesce(sum(amount_paid),0) into ex_inv1, ex_pay1 from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('id',id,'status',status,'llc',llc_id,'in',move_in_date,'fac',assigned_facility_id) from resident where id=v_res),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'new_profiles', (select count(*) from billing_profile where resident_id=v_res)-bpn0,
    'new_invoices[n,date,period,total,paid,bal,status,profile_payer]', (select jsonb_agg(jsonb_build_array(number,date,period_start||'..'||period_end,total,amount_paid,balance,status,(select payer_name from billing_profile b where b.id=billing_profile_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'new_line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_payments[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_unapplied', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'new_pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
    'existing_invoices_unchanged', (ex_inv0=ex_inv1 and ex_pay0=ex_pay1),
    'all_inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'all_inv_total', (select sum(total) from accounting_invoice where resident_id=v_res),
    'all_pay_total', (select sum(amount) from accounting_payment where resident_id=v_res),
    'note_added', v_note is not null,
    'assignments_unchanged', (select count(*) from assignment where resident_id=v_res)=asg0,
    'stays_ok', (select count(*) from resident_stay where resident_id=v_res)=stay0+(case when v_stay is null then 0 else 1 end), 'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current and id is distinct from v_stay)=(select count(*) from resident_stay where resident_id=v_res and is_current),
    'new_stay', (select jsonb_build_object('n',stay_number,'fac',facility_id,'llc',llc_id,'in',move_in_date,'out',discharge_date,'current',is_current) from resident_stay where id=v_stay),
    'next_invoice_dates', (select jsonb_agg(next_invoice_date) from billing_profile where resident_id=v_res and status='active'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout where resident_id=v_res)-pp0
  ) into v_out;
  if (v_out->>'new_inv_count')::int <> 1 or (v_out->>'new_inv_total')::numeric <> 1343.54 or (v_out->>'new_pay_total')::numeric <> 1343.54
     or (v_out->>'new_pay_count')::int <> 1 or (v_out->>'new_inv_wo')::numeric <> 0.0
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or (v_out->>'new_line_total')::numeric <> 1343.54 or (v_out->>'new_pay_unapplied')::numeric <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean
     or not (v_out->>'stays_ok')::boolean or not (v_out->>'current_stays_unchanged')::boolean or (case when v_stay is null then 0 else 1 end) <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import D.C. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import D.C. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;


do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B16';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := '94040cd9-22c0-4d3a-81a0-4bad4da88658';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int; v_stay uuid;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customer 415';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[]'::jsonb;
  j_inv jsonb := '[{"leg":"220808267","num":"220808267-JE","dt":"2026-04-22","ps":"2026-04-14","pe":"2026-05-13","pk":"KAI","pa":"2d94da69-57c0-42bd-a873-bae3f88a132a","cu":"71c5d3b9-dbe0-4558-933e-50aaeca8dcb0","bpx":"43a4093e-aefd-4c9f-96e0-91ef04f03f79","tot":6916.28,"paid":6916.28,"wo":0,"bal":0.0,"st":"paid","qid":"7848","ln":"QB invoice 220808267 (id 7848). Paid 6916.28."}]'::jsonb;
  j_line jsonb := '[{"leg":"220808267","d":"Kaiser 04/14/2026-05/13/2026: 7000.00 less 83.72 early release discount","ct":"room_and_board","a":6916.28,"ps":"2026-04-14","pe":"2026-05-13"}]'::jsonb;
  j_pay jsonb := '[{"qb":"8054","leg":"220808267","a":6916.28,"d":"2026-04-29","m":"ach","ref":"AP0001947673","n":"KP FINANCIAL ACH; matches CRM bank line 2026-04-29 6916.28"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name))='f48395397e96960f0ac269ecb077c215') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into stay0 from resident_stay where resident_id=v_res; select count(*) into bpn0 from billing_profile where resident_id=v_res; select count(*) into pp0 from placement_payout where resident_id=v_res;
  select coalesce(sum(total*0+balance),0), coalesce(sum(amount_paid),0) into ex_inv0, ex_pay0 from accounting_invoice where resident_id=v_res;
  with ins as (insert into billing_profile (resident_id,payer_alias_id,payer_name,payer_type,billing_type,rate_type,rate_amount,start_date,end_date,status,billing_active,recurring_enabled,is_legacy_import,legacy_imported_at,notes)
    select v_res,x.pa,x.pn,x.pt,x.bt,x.rt,x.rate,x.s,x.e,'ended',false,false,true,now(),'Historical profile from QuickBooks legacy import (Vita Bella). Never billed by the CRM.'
    from jsonb_to_recordset(j_prof) x(pk text,pa uuid,pn text,pt text,bt text,rt text,rate numeric,s date,e date) returning id,payer_alias_id)
  select coalesce(jsonb_object_agg(x.pk,ins.id),'{}'::jsonb) into v_bp from ins join jsonb_to_recordset(j_prof) x(pk text,pa uuid) on x.pa=ins.payer_alias_id;
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,coalesce((v_bp->>x.pk)::uuid,x.bpx),x.pa,x.num,x.leg,x.dt,x.dt,x.ps,x.pe,x.tot,0,x.tot,x.bal,x.paid,0,x.wo,x.st,'standard','not_sent',null,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,ps date,pe date,pk text,pa uuid,cu uuid,bpx uuid,tot numeric,paid numeric,wo numeric,bal numeric,st text,qid text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,1,x.a,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,i.id,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.leg)::uuid;
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,null,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_unap) x(qb text,a numeric,d date,m text,ref text,pa uuid,cu uuid,n text);
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 415 (Kaiser): first period 04/14/2026-05/13/2026 billed 7000.00 less 83.72 early release discount.',v_llc,false,'app_manager') returning id into v_note;
  end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select coalesce(sum(balance),0), coalesce(sum(amount_paid),0) into ex_inv1, ex_pay1 from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('id',id,'status',status,'llc',llc_id,'in',move_in_date,'fac',assigned_facility_id) from resident where id=v_res),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'new_profiles', (select count(*) from billing_profile where resident_id=v_res)-bpn0,
    'new_invoices[n,date,period,total,paid,bal,status,profile_payer]', (select jsonb_agg(jsonb_build_array(number,date,period_start||'..'||period_end,total,amount_paid,balance,status,(select payer_name from billing_profile b where b.id=billing_profile_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'new_line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_payments[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_unapplied', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'new_pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
    'existing_invoices_unchanged', (ex_inv0=ex_inv1 and ex_pay0=ex_pay1),
    'all_inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'all_inv_total', (select sum(total) from accounting_invoice where resident_id=v_res),
    'all_pay_total', (select sum(amount) from accounting_payment where resident_id=v_res),
    'note_added', v_note is not null,
    'assignments_unchanged', (select count(*) from assignment where resident_id=v_res)=asg0,
    'stays_ok', (select count(*) from resident_stay where resident_id=v_res)=stay0+(case when v_stay is null then 0 else 1 end), 'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current and id is distinct from v_stay)=(select count(*) from resident_stay where resident_id=v_res and is_current),
    'new_stay', (select jsonb_build_object('n',stay_number,'fac',facility_id,'llc',llc_id,'in',move_in_date,'out',discharge_date,'current',is_current) from resident_stay where id=v_stay),
    'next_invoice_dates', (select jsonb_agg(next_invoice_date) from billing_profile where resident_id=v_res and status='active'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout where resident_id=v_res)-pp0
  ) into v_out;
  if (v_out->>'new_inv_count')::int <> 1 or (v_out->>'new_inv_total')::numeric <> 6916.28 or (v_out->>'new_pay_total')::numeric <> 6916.28
     or (v_out->>'new_pay_count')::int <> 1 or (v_out->>'new_inv_wo')::numeric <> 0.0
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or (v_out->>'new_line_total')::numeric <> 6916.28 or (v_out->>'new_pay_unapplied')::numeric <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean
     or not (v_out->>'stays_ok')::boolean or not (v_out->>'current_stays_unchanged')::boolean or (case when v_stay is null then 0 else 1 end) <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import J.E. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import J.E. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;


do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B16';
  v_llc text := 'LLC-0012';
  v_fac uuid := '9dc95263-0e93-4909-ac53-c881b802c542';
  v_res uuid := '7319e9f6-17da-476c-8c1d-294871518fca';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int; v_stay uuid;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customer 359 (MC Recup)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","pn":"MasterCare Recuperative","pt":"mastercare_recuperative","bt":"recuperative","rt":"daily","rate":202.7,"s":"2025-11-21","e":"2026-01-11"}]'::jsonb;
  j_inv jsonb := '[{"leg":"220807981","num":"220807981-JP","dt":"2025-11-24","ps":"2025-11-21","pe":"2025-11-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":2027.0,"paid":2027.0,"wo":0,"bal":0.0,"st":"paid","qid":"6843","ln":"QB invoice 220807981 (id 6843). Paid 2027.00."},{"leg":"220808009","num":"220808009-JP","dt":"2025-12-16","ps":"2025-12-01","pe":"2025-12-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3040.5,"paid":3040.5,"wo":0,"bal":0.0,"st":"paid","qid":"6951","ln":"QB invoice 220808009 (id 6951). Paid 3040.50."},{"leg":"220808052","num":"220808052-JP","dt":"2025-12-31","ps":"2025-12-16","pe":"2025-12-31","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3243.2,"paid":3243.2,"wo":0,"bal":0.0,"st":"paid","qid":"7049","ln":"QB invoice 220808052 (id 7049). Paid 3243.20."},{"leg":"220808057","num":"220808057-JP","dt":"2026-01-13","ps":"2026-01-01","pe":"2026-01-11","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":2229.7,"paid":2229.7,"wo":0,"bal":0.0,"st":"paid","qid":"7071","ln":"QB invoice 220808057 (id 7071). Paid 2229.70."}]'::jsonb;
  j_line jsonb := '[{"leg":"220807981","d":"Billing for 11/21/25-11/30/25 (10 days x 202.70)","ct":"room_and_board","a":2027.0,"ps":"2025-11-21","pe":"2025-11-30"},{"leg":"220808009","d":"Billing for 12/01/2025-12/15/2025 (15 days x 202.70)","ct":"room_and_board","a":3040.5,"ps":"2025-12-01","pe":"2025-12-15"},{"leg":"220808052","d":"Billing for 12/16/2025-12/31/2025 (16 days x 202.70)","ct":"room_and_board","a":3243.2,"ps":"2025-12-16","pe":"2025-12-31"},{"leg":"220808057","d":"January prorated (11 days x 202.70)","ct":"room_and_board","a":2229.7,"ps":"2026-01-01","pe":"2026-01-11"}]'::jsonb;
  j_pay jsonb := '[{"qb":"7145","leg":"220807981","a":2027.0,"d":"2026-01-21","m":"ach","ref":"","n":"QB link inferred by amount"},{"qb":"7519","leg":"220808009","a":3040.5,"d":"2026-03-11","m":"ach","ref":"MasterCare paid into account 3856 3/11/26","n":"one payment of 6283.70 split over two invoices"},{"qb":"7519","leg":"220808052","a":3243.2,"d":"2026-03-11","m":"ach","ref":"MasterCare paid into account 3856 3/11/26","n":"one payment of 6283.70 split over two invoices"},{"qb":"7521","leg":"220808057","a":2229.7,"d":"2026-03-11","m":"ach","ref":"","n":"QB link inferred by amount"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name))='18fd73a5d93e2f78146891dfe5931e72') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into stay0 from resident_stay where resident_id=v_res; select count(*) into bpn0 from billing_profile where resident_id=v_res; select count(*) into pp0 from placement_payout where resident_id=v_res;
  select coalesce(sum(total*0+balance),0), coalesce(sum(amount_paid),0) into ex_inv0, ex_pay0 from accounting_invoice where resident_id=v_res;
  with ins as (insert into billing_profile (resident_id,payer_alias_id,payer_name,payer_type,billing_type,rate_type,rate_amount,start_date,end_date,status,billing_active,recurring_enabled,is_legacy_import,legacy_imported_at,notes)
    select v_res,x.pa,x.pn,x.pt,x.bt,x.rt,x.rate,x.s,x.e,'ended',false,false,true,now(),'Historical profile from QuickBooks legacy import (Vita Bella). Never billed by the CRM.'
    from jsonb_to_recordset(j_prof) x(pk text,pa uuid,pn text,pt text,bt text,rt text,rate numeric,s date,e date) returning id,payer_alias_id)
  select coalesce(jsonb_object_agg(x.pk,ins.id),'{}'::jsonb) into v_bp from ins join jsonb_to_recordset(j_prof) x(pk text,pa uuid) on x.pa=ins.payer_alias_id;
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,coalesce((v_bp->>x.pk)::uuid,x.bpx),x.pa,x.num,x.leg,x.dt,x.dt,x.ps,x.pe,x.tot,0,x.tot,x.bal,x.paid,0,x.wo,x.st,'standard','not_sent',null,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,ps date,pe date,pk text,pa uuid,cu uuid,bpx uuid,tot numeric,paid numeric,wo numeric,bal numeric,st text,qid text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,1,x.a,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,i.id,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.leg)::uuid;
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,null,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_unap) x(qb text,a numeric,d date,m text,ref text,pa uuid,cu uuid,n text);
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 359 (MC Recup): DOA 11/21/2025; address 6700 Sun River Drive (Home 23); daily rate 202.70.',v_llc,false,'app_manager') returning id into v_note;
  end if;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select coalesce(sum(balance),0), coalesce(sum(amount_paid),0) into ex_inv1, ex_pay1 from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('id',id,'status',status,'llc',llc_id,'in',move_in_date,'fac',assigned_facility_id) from resident where id=v_res),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'new_profiles', (select count(*) from billing_profile where resident_id=v_res)-bpn0,
    'new_invoices[n,date,period,total,paid,bal,status,profile_payer]', (select jsonb_agg(jsonb_build_array(number,date,period_start||'..'||period_end,total,amount_paid,balance,status,(select payer_name from billing_profile b where b.id=billing_profile_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'new_line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_payments[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_unapplied', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'new_pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
    'existing_invoices_unchanged', (ex_inv0=ex_inv1 and ex_pay0=ex_pay1),
    'all_inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'all_inv_total', (select sum(total) from accounting_invoice where resident_id=v_res),
    'all_pay_total', (select sum(amount) from accounting_payment where resident_id=v_res),
    'note_added', v_note is not null,
    'assignments_unchanged', (select count(*) from assignment where resident_id=v_res)=asg0,
    'stays_ok', (select count(*) from resident_stay where resident_id=v_res)=stay0+(case when v_stay is null then 0 else 1 end), 'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current and id is distinct from v_stay)=(select count(*) from resident_stay where resident_id=v_res and is_current),
    'new_stay', (select jsonb_build_object('n',stay_number,'fac',facility_id,'llc',llc_id,'in',move_in_date,'out',discharge_date,'current',is_current) from resident_stay where id=v_stay),
    'next_invoice_dates', (select jsonb_agg(next_invoice_date) from billing_profile where resident_id=v_res and status='active'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout where resident_id=v_res)-pp0
  ) into v_out;
  if (v_out->>'new_inv_count')::int <> 4 or (v_out->>'new_inv_total')::numeric <> 10540.4 or (v_out->>'new_pay_total')::numeric <> 10540.4
     or (v_out->>'new_pay_count')::int <> 4 or (v_out->>'new_inv_wo')::numeric <> 0.0
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or (v_out->>'new_line_total')::numeric <> 10540.4 or (v_out->>'new_pay_unapplied')::numeric <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean
     or not (v_out->>'stays_ok')::boolean or not (v_out->>'current_stays_unchanged')::boolean or (case when v_stay is null then 0 else 1 end) <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import J.P. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import J.P. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;


do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B16';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := '8fb4e9a1-8bac-4836-8a63-c110828cf1cb';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int; v_stay uuid;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customers 270 (MC Recup), 299 (MC)';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","pn":"MasterCare Recuperative","pt":"mastercare_recuperative","bt":"recuperative","rt":"daily","rate":202.07,"s":"2025-02-28","e":"2025-06-19"},{"pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","pn":"MasterCare Long-Term","pt":"mastercare_long_term","bt":"long_term","rt":"monthly","rate":5196.6,"s":"2025-06-20","e":"2025-07-31"}]'::jsonb;
  j_inv jsonb := '[{"leg":"1138663","num":"1138663-FR","dt":"2025-03-15","ps":"2025-02-28","pe":"2025-03-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3233.12,"paid":3233.12,"wo":0,"bal":0.0,"st":"paid","qid":"3911","ln":"QB invoice 1138663 (id 3911). Paid 3233.12."},{"leg":"1138668","num":"1138668-FR","dt":"2025-03-30","ps":"2025-03-16","pe":"2025-03-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3031.05,"paid":3031.05,"wo":0,"bal":0.0,"st":"paid","qid":"3926","ln":"QB invoice 1138668 (id 3926). Paid 3031.05."},{"leg":"1138720","num":"1138720-FR","dt":"2025-04-15","ps":"2025-03-31","pe":"2025-04-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3233.12,"paid":3233.12,"wo":0,"bal":0.0,"st":"paid","qid":"4088","ln":"QB invoice 1138720 (id 4088). Paid 3233.12."},{"leg":"1138730","num":"1138730-FR","dt":"2025-04-30","ps":"2025-04-16","pe":"2025-04-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3031.05,"paid":3031.05,"wo":0,"bal":0.0,"st":"paid","qid":"4337","ln":"QB invoice 1138730 (id 4337). Paid 3031.05."},{"leg":"1138779","num":"1138779-FR","dt":"2025-05-14","ps":"2025-05-01","pe":"2025-05-15","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3031.05,"paid":3031.05,"wo":0,"bal":0.0,"st":"paid","qid":"4521","ln":"QB invoice 1138779 (id 4521). Paid 3031.05."},{"leg":"1138867","num":"1138867-FR","dt":"2025-06-24","ps":"2025-05-16","pe":"2025-05-31","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3233.12,"paid":3233.12,"wo":0,"bal":0.0,"st":"paid","qid":"4729","ln":"QB invoice 1138867 (id 4729). Paid 3233.12."},{"leg":"1138868","num":"1138868-FR","dt":"2025-06-24","ps":"2025-06-01","pe":"2025-06-19","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3839.33,"paid":3839.33,"wo":0,"bal":0.0,"st":"paid","qid":"4730","ln":"QB invoice 1138868 (id 4730). Paid 3839.33."},{"leg":"1138883","num":"1138883-FR","dt":"2025-07-14","ps":"2025-06-20","pe":"2025-06-30","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":1943.93,"paid":1943.93,"wo":0,"bal":0.0,"st":"paid","qid":"4924","ln":"QB invoice 1138883 (id 4924). Paid 1943.93."},{"leg":"1138884","num":"1138884-FR","dt":"2025-07-31","ps":"2025-07-01","pe":"2025-07-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":null,"tot":5196.6,"paid":5196.6,"wo":0,"bal":0.0,"st":"paid","qid":"4925","ln":"QB invoice 1138884 (id 4925). Paid 5196.60."}]'::jsonb;
  j_line jsonb := '[{"leg":"1138663","d":"Billing for 02/28/2025-03/15/2025 (16 x 202.07)","ct":"room_and_board","a":3233.12,"ps":"2025-02-28","pe":"2025-03-15"},{"leg":"1138668","d":"Billing for 03/16/2025-03/30/2025 (15 x 202.07)","ct":"room_and_board","a":3031.05,"ps":"2025-03-16","pe":"2025-03-30"},{"leg":"1138720","d":"Billing for 03/31/25-04/15/2025 (16 x 202.07)","ct":"room_and_board","a":3233.12,"ps":"2025-03-31","pe":"2025-04-15"},{"leg":"1138730","d":"Billing for 04/16/25-04/30/25 (15 x 202.07)","ct":"room_and_board","a":3031.05,"ps":"2025-04-16","pe":"2025-04-30"},{"leg":"1138779","d":"Billing for 05/01/25-05/15/25 (15 x 202.07)","ct":"room_and_board","a":3031.05,"ps":"2025-05-01","pe":"2025-05-15"},{"leg":"1138867","d":"Billing for 05/16/25-05/31/25 (16 x 202.07)","ct":"room_and_board","a":3233.12,"ps":"2025-05-16","pe":"2025-05-31"},{"leg":"1138868","d":"Billing for 06/01/25-06/19/25 (19 x 202.07)","ct":"room_and_board","a":3839.33,"ps":"2025-06-01","pe":"2025-06-19"},{"leg":"1138883","d":"Prorated June 06/20/25-06/30/25 (11 x 167.63) + 100.00 late fee","ct":"room_and_board","a":1943.93,"ps":"2025-06-20","pe":"2025-06-30"},{"leg":"1138884","d":"July 2025","ct":"room_and_board","a":5196.6,"ps":"2025-07-01","pe":"2025-07-31"}]'::jsonb;
  j_pay jsonb := '[{"qb":"4455","leg":"1138663","a":3233.12,"d":"2025-05-02","m":"ach","ref":"","n":"one payment of 9295.22 over three invoices"},{"qb":"4455","leg":"1138720","a":3233.12,"d":"2025-05-02","m":"ach","ref":"","n":"one payment of 9295.22 over three invoices"},{"qb":"4455","leg":"1138668","a":2828.98,"d":"2025-05-02","m":"ach","ref":"","n":"one payment of 9295.22 over three invoices"},{"qb":"4622","leg":"1138668","a":202.07,"d":"2025-06-09","m":"ach","ref":"","n":""},{"qb":"4625","leg":"1138730","a":3031.05,"d":"2025-06-09","m":"ach","ref":"","n":""},{"qb":"4728","leg":"1138779","a":3031.05,"d":"2025-06-24","m":"ach","ref":"","n":""},{"qb":"5095","leg":"1138867","a":3233.12,"d":"2025-08-13","m":"ach","ref":"","n":""},{"qb":"5096","leg":"1138868","a":3839.33,"d":"2025-08-13","m":"ach","ref":"","n":""},{"qb":"6847","leg":"1138883","a":1943.93,"d":"2025-11-24","m":"ach","ref":"","n":"QB link inferred by amount"},{"qb":"7130","leg":"1138884","a":5196.6,"d":"2026-01-21","m":"ach","ref":"","n":"QB link inferred by amount"}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name))='12c0aab8119b6f95a05b794033fd53da') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into stay0 from resident_stay where resident_id=v_res; select count(*) into bpn0 from billing_profile where resident_id=v_res; select count(*) into pp0 from placement_payout where resident_id=v_res;
  select coalesce(sum(total*0+balance),0), coalesce(sum(amount_paid),0) into ex_inv0, ex_pay0 from accounting_invoice where resident_id=v_res;
  with ins as (insert into billing_profile (resident_id,payer_alias_id,payer_name,payer_type,billing_type,rate_type,rate_amount,start_date,end_date,status,billing_active,recurring_enabled,is_legacy_import,legacy_imported_at,notes)
    select v_res,x.pa,x.pn,x.pt,x.bt,x.rt,x.rate,x.s,x.e,'ended',false,false,true,now(),'Historical profile from QuickBooks legacy import (Vita Bella). Never billed by the CRM.'
    from jsonb_to_recordset(j_prof) x(pk text,pa uuid,pn text,pt text,bt text,rt text,rate numeric,s date,e date) returning id,payer_alias_id)
  select coalesce(jsonb_object_agg(x.pk,ins.id),'{}'::jsonb) into v_bp from ins join jsonb_to_recordset(j_prof) x(pk text,pa uuid) on x.pa=ins.payer_alias_id;
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,coalesce((v_bp->>x.pk)::uuid,x.bpx),x.pa,x.num,x.leg,x.dt,x.dt,x.ps,x.pe,x.tot,0,x.tot,x.bal,x.paid,0,x.wo,x.st,'standard','not_sent',null,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,ps date,pe date,pk text,pa uuid,cu uuid,bpx uuid,tot numeric,paid numeric,wo numeric,bal numeric,st text,qid text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,1,x.a,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,i.id,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.leg)::uuid;
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,null,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_unap) x(qb text,a numeric,d date,m text,ref text,pa uuid,cu uuid,n text);
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 270 (MC Recup): DOA 02/28/2025; shared room; daily rate 202.07. QB customer 299 (MC): SBA authorization 06/19/25; MC rate 5196.60; PP rate 1103.40; recup billed till 06/19/2025; QB says she moved to Golden Legacy, but June 20 - July 2025 was billed and collected in the Vita Bella books.',v_llc,false,'app_manager') returning id into v_note;
  end if;
  insert into resident_stay (resident_id,stay_number,move_in_date,discharge_date,discharge_reason,facility_id,llc_id,placement_type,is_current,notes)
    values (v_res,(select coalesce(max(stay_number),0)+1 from resident_stay where resident_id=v_res),'2025-02-28','2025-07-31',null,v_fac,v_llc,null,false,'Created 2026-12-17 from QuickBooks legacy import (Vita Bella), history only. Vita Bella MasterCare billing 02/28/2025-07/31/2025 (Recuperative to 06/19/2025, then Long-Term to 07/31/2025); QB names no home, so Home 14 is a placeholder.') returning id into v_stay;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select coalesce(sum(balance),0), coalesce(sum(amount_paid),0) into ex_inv1, ex_pay1 from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('id',id,'status',status,'llc',llc_id,'in',move_in_date,'fac',assigned_facility_id) from resident where id=v_res),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'new_profiles', (select count(*) from billing_profile where resident_id=v_res)-bpn0,
    'new_invoices[n,date,period,total,paid,bal,status,profile_payer]', (select jsonb_agg(jsonb_build_array(number,date,period_start||'..'||period_end,total,amount_paid,balance,status,(select payer_name from billing_profile b where b.id=billing_profile_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'new_line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_payments[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_unapplied', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'new_pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
    'existing_invoices_unchanged', (ex_inv0=ex_inv1 and ex_pay0=ex_pay1),
    'all_inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'all_inv_total', (select sum(total) from accounting_invoice where resident_id=v_res),
    'all_pay_total', (select sum(amount) from accounting_payment where resident_id=v_res),
    'note_added', v_note is not null,
    'assignments_unchanged', (select count(*) from assignment where resident_id=v_res)=asg0,
    'stays_ok', (select count(*) from resident_stay where resident_id=v_res)=stay0+(case when v_stay is null then 0 else 1 end), 'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current and id is distinct from v_stay)=(select count(*) from resident_stay where resident_id=v_res and is_current),
    'new_stay', (select jsonb_build_object('n',stay_number,'fac',facility_id,'llc',llc_id,'in',move_in_date,'out',discharge_date,'current',is_current) from resident_stay where id=v_stay),
    'next_invoice_dates', (select jsonb_agg(next_invoice_date) from billing_profile where resident_id=v_res and status='active'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout where resident_id=v_res)-pp0
  ) into v_out;
  if (v_out->>'new_inv_count')::int <> 9 or (v_out->>'new_inv_total')::numeric <> 29772.37 or (v_out->>'new_pay_total')::numeric <> 29772.37
     or (v_out->>'new_pay_count')::int <> 10 or (v_out->>'new_inv_wo')::numeric <> 0.0
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or (v_out->>'new_line_total')::numeric <> 29772.37 or (v_out->>'new_pay_unapplied')::numeric <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean
     or not (v_out->>'stays_ok')::boolean or not (v_out->>'current_stays_unchanged')::boolean or (case when v_stay is null then 0 else 1 end) <> 1
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import F.R. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import F.R. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;


do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B16';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := '5c2ed18f-53d5-47b0-8273-f1af54fb5311';
  v_bp jsonb := '{}'::jsonb; v_iv jsonb; v_note uuid; v_n int; v_stay uuid;
  v_tag text := 'QB legacy import 2026-12-17 | Vita Bella QB customers 290, 298, 347';
  v_out jsonb; a0 int; t0 int; a1 int; t1 int; asg0 int; stay0 int; bpn0 int; pp0 int; ex_inv0 numeric; ex_pay0 numeric; ex_inv1 numeric; ex_pay1 numeric;
  j_prof jsonb := '[{"pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","pn":"MasterCare Recuperative","pt":"mastercare_recuperative","bt":"recuperative","rt":"daily","rate":202.07,"s":"2025-05-16","e":"2025-07-08"},{"pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","pn":"Private Pay (Resident''s Portion)","pt":"PrivatePay","bt":"private_pay","rt":"monthly","rate":977.63,"s":"2025-08-01","e":"2025-12-31"}]'::jsonb;
  j_inv jsonb := '[{"leg":"1138822","num":"1138822-DE","dt":"2025-05-28","ps":"2025-05-16","pe":"2025-05-31","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":3233.12,"paid":3233.12,"wo":0,"bal":0.0,"st":"paid","qid":"4588","ln":"QB invoice 1138822 (id 4588). Paid 3233.12."},{"leg":"1138832","num":"1138832-DE","dt":"2025-06-16","ps":"2025-06-01","pe":"2025-06-30","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":6062.1,"paid":6062.1,"wo":0,"bal":0.0,"st":"paid","qid":"4655","ln":"QB invoice 1138832 (id 4655). Paid 6062.10."},{"leg":"1138878","num":"1138878-DE","dt":"2025-07-10","ps":"2025-07-01","pe":"2025-07-08","pk":"MCR","pa":"4ed10c09-bb96-4097-a3a7-c1602e15a875","cu":"e1714c99-35bc-4215-a5e0-0d79ea661e1a","bpx":null,"tot":1716.56,"paid":1716.56,"wo":0,"bal":0.0,"st":"paid","qid":"4907","ln":"QB invoice 1138878 (id 4907). Paid 1716.56."},{"leg":"1138882","num":"1138882-DE","dt":"2025-07-14","ps":"2025-07-09","pe":"2025-07-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":"b2db206f-3d53-4a5b-bcc6-b183b48c06fb","tot":5087.55,"paid":5087.55,"wo":0,"bal":0.0,"st":"paid","qid":"4923","ln":"QB invoice 1138882 (id 4923). Paid 5087.55."},{"leg":"1138927","num":"1138927-DE","dt":"2025-08-05","ps":"2025-08-01","pe":"2025-08-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":"b2db206f-3d53-4a5b-bcc6-b183b48c06fb","tot":6722.82,"paid":6722.82,"wo":0,"bal":0.0,"st":"paid","qid":"5074","ln":"QB invoice 1138927 (id 5074). Paid 6722.82."},{"leg":"1139118","num":"1139118-DE","dt":"2025-09-30","ps":"2025-09-01","pe":"2025-09-30","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":"b2db206f-3d53-4a5b-bcc6-b183b48c06fb","tot":6722.82,"paid":6722.82,"wo":0,"bal":0.0,"st":"paid","qid":"6391","ln":"QB invoice 1139118 (id 6391). Paid 6722.82."},{"leg":"220807939","num":"220807939-DE","dt":"2025-10-31","ps":"2025-10-01","pe":"2025-10-31","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":"b2db206f-3d53-4a5b-bcc6-b183b48c06fb","tot":6722.38,"paid":6722.38,"wo":0,"bal":0.0,"st":"paid","qid":"6649","ln":"QB invoice 220807939 (id 6649). Paid 6722.38."},{"leg":"220807989","num":"220807989-DE","dt":"2025-11-30","ps":"2025-11-01","pe":"2025-11-30","pk":"MCLT","pa":"70391de7-21d5-4c81-b4b4-7f87b6a7b02b","cu":"0b4438f5-5836-47b0-b36d-77da6baf5bc8","bpx":"b2db206f-3d53-4a5b-bcc6-b183b48c06fb","tot":6722.38,"paid":6722.38,"wo":0,"bal":0.0,"st":"paid","qid":"6877","ln":"QB invoice 220807989 (id 6877). Paid 6722.38."},{"leg":"220807903","num":"220807903-DE","dt":"2025-08-20","ps":"2025-08-01","pe":"2025-08-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":977.63,"paid":200.0,"wo":777.63,"bal":0.0,"st":"paid","qid":"6503","ln":"QB invoice 220807903 (id 6503). Paid 200.00, written off 777.63 (QB bad-debt credit memo 220808350, 06/09/2026)."},{"leg":"220807904","num":"220807904-DE","dt":"2025-09-20","ps":"2025-09-01","pe":"2025-09-30","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":977.63,"paid":0,"wo":977.63,"bal":0.0,"st":"write_off","qid":"6504","ln":"QB invoice 220807904 (id 6504). Paid 0.00, written off 977.63 (QB bad-debt credit memo 220808350, 06/09/2026)."},{"leg":"220807905","num":"220807905-DE","dt":"2025-10-20","ps":"2025-10-01","pe":"2025-10-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":977.63,"paid":0,"wo":977.63,"bal":0.0,"st":"write_off","qid":"6505","ln":"QB invoice 220807905 (id 6505). Paid 0.00, written off 977.63 (QB bad-debt credit memo 220808350, 06/09/2026)."},{"leg":"220807943","num":"220807943-DE","dt":"2025-11-01","ps":"2025-11-01","pe":"2025-11-30","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":977.63,"paid":0,"wo":977.63,"bal":0.0,"st":"write_off","qid":"6668","ln":"QB invoice 220807943 (id 6668). Paid 0.00, written off 977.63 (QB bad-debt credit memo 220808350, 06/09/2026)."},{"leg":"220807995","num":"220807995-DE","dt":"2025-12-01","ps":"2025-12-01","pe":"2025-12-31","pk":"RP","pa":"8b9b9573-03e5-488f-80c8-a750ce08d6f2","cu":"381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a","bpx":null,"tot":977.63,"paid":977.63,"wo":0,"bal":0.0,"st":"paid","qid":"6883","ln":"QB invoice 220807995 (id 6883). Paid 977.63."}]'::jsonb;
  j_line jsonb := '[{"leg":"1138822","d":"Billing for 05/16/25-05/31/25 (16 x 202.07)","ct":"room_and_board","a":3233.12,"ps":"2025-05-16","pe":"2025-05-31"},{"leg":"1138832","d":"Billing for 06/01/25-06/30/25 (30 x 202.07)","ct":"room_and_board","a":6062.1,"ps":"2025-06-01","pe":"2025-06-30"},{"leg":"1138878","d":"Final billing 07/01/25-07/08/25 (8 x 202.07) + 100.00 late fee","ct":"room_and_board","a":1716.56,"ps":"2025-07-01","pe":"2025-07-08"},{"leg":"1138882","d":"July prorated 07/09/25-07/31/25 (23 x 216.85) + 100.00 late fee","ct":"room_and_board","a":5087.55,"ps":"2025-07-09","pe":"2025-07-31"},{"leg":"1138927","d":"August 2025","ct":"room_and_board","a":6722.82,"ps":"2025-08-01","pe":"2025-08-31"},{"leg":"1139118","d":"September 2025","ct":"room_and_board","a":6722.82,"ps":"2025-09-01","pe":"2025-09-30"},{"leg":"220807939","d":"October 2025","ct":"room_and_board","a":6722.38,"ps":"2025-10-01","pe":"2025-10-31"},{"leg":"220807989","d":"November 2025","ct":"room_and_board","a":6722.38,"ps":"2025-11-01","pe":"2025-11-30"},{"leg":"220807903","d":"August 2025 resident portion","ct":"room_and_board","a":977.63,"ps":"2025-08-01","pe":"2025-08-31"},{"leg":"220807904","d":"September 2025 resident portion","ct":"room_and_board","a":977.63,"ps":"2025-09-01","pe":"2025-09-30"},{"leg":"220807905","d":"October 2025 resident portion","ct":"room_and_board","a":977.63,"ps":"2025-10-01","pe":"2025-10-31"},{"leg":"220807943","d":"November 2025 resident portion","ct":"room_and_board","a":977.63,"ps":"2025-11-01","pe":"2025-11-30"},{"leg":"220807995","d":"December 2025 resident portion","ct":"room_and_board","a":977.63,"ps":"2025-12-01","pe":"2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb":"4697","leg":"1138822","a":3233.12,"d":"2025-06-24","m":"ach","ref":"","n":"QB link inferred by amount"},{"qb":"5093","leg":"1138832","a":6062.1,"d":"2025-08-12","m":"ach","ref":"","n":"QB link inferred by amount"},{"qb":"6846","leg":"1138878","a":1716.56,"d":"2025-11-24","m":"ach","ref":"","n":"QB link inferred by amount"},{"qb":"6844","leg":"1138882","a":5087.55,"d":"2025-11-24","m":"ach","ref":"","n":""},{"qb":"6423","leg":"1138927","a":6722.82,"d":"2025-10-03","m":"ach","ref":"","n":""},{"qb":"6845","leg":"1139118","a":6722.82,"d":"2025-11-25","m":"ach","ref":"","n":""},{"qb":"6901","leg":"220807939","a":6722.38,"d":"2025-12-01","m":"ach","ref":"","n":""},{"qb":"7165","leg":"220807989","a":6722.38,"d":"2026-01-21","m":"ach","ref":"Paid into Acct 3856","n":""},{"qb":"7045","leg":"220807903","a":50.0,"d":"2026-01-02","m":"check","ref":"1403298","n":"$50 back-rent payment"},{"qb":"7247","leg":"220807903","a":50.0,"d":"2026-02-02","m":"check","ref":"1406651","n":"$50 back-rent payment"},{"qb":"7453","leg":"220807903","a":50.0,"d":"2026-03-02","m":"check","ref":"1409753","n":"$50 back-rent payment"},{"qb":"7711","leg":"220807903","a":50.0,"d":"2026-04-02","m":"check","ref":"1413376","n":"$50 back-rent payment"},{"qb":"6924","leg":"220807995","a":977.63,"d":"2025-12-08","m":"check","ref":"1401147","n":""}]'::jsonb;
  j_unap jsonb := '[]'::jsonb;
  j_fix jsonb := '[]'::jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name))='4e4e56e0fa45580189e6cce379389216') then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(num text, leg text) where a.number in (x.num,x.leg) or (a.llc_id=v_llc and a.legacy_qb_invoice_number in (x.leg,x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) or exists (select 1 from accounting_payment a, jsonb_to_recordset(j_unap) x(qb text) where a.resident_id=v_res and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into v_n from accounting_payment a, jsonb_to_recordset(j_fix) x(pid uuid, a numeric, qb text) where a.id=x.pid and a.resident_id=v_res and a.amount=x.a and a.qb_payment_id is null;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix rows not as expected (%)', v_n; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into stay0 from resident_stay where resident_id=v_res; select count(*) into bpn0 from billing_profile where resident_id=v_res; select count(*) into pp0 from placement_payout where resident_id=v_res;
  select coalesce(sum(total*0+balance),0), coalesce(sum(amount_paid),0) into ex_inv0, ex_pay0 from accounting_invoice where resident_id=v_res;
  with ins as (insert into billing_profile (resident_id,payer_alias_id,payer_name,payer_type,billing_type,rate_type,rate_amount,start_date,end_date,status,billing_active,recurring_enabled,is_legacy_import,legacy_imported_at,notes)
    select v_res,x.pa,x.pn,x.pt,x.bt,x.rt,x.rate,x.s,x.e,'ended',false,false,true,now(),'Historical profile from QuickBooks legacy import (Vita Bella). Never billed by the CRM.'
    from jsonb_to_recordset(j_prof) x(pk text,pa uuid,pn text,pt text,bt text,rt text,rate numeric,s date,e date) returning id,payer_alias_id)
  select coalesce(jsonb_object_agg(x.pk,ins.id),'{}'::jsonb) into v_bp from ins join jsonb_to_recordset(j_prof) x(pk text,pa uuid) on x.pa=ins.payer_alias_id;
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,coalesce((v_bp->>x.pk)::uuid,x.bpx),x.pa,x.num,x.leg,x.dt,x.dt,x.ps,x.pe,x.tot,0,x.tot,x.bal,x.paid,0,x.wo,x.st,'standard','not_sent',null,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,ps date,pe date,pk text,pa uuid,cu uuid,bpx uuid,tot numeric,paid numeric,wo numeric,bal numeric,st text,qid text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,1,x.a,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,i.id,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.leg)::uuid;
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,null,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_unap) x(qb text,a numeric,d date,m text,ref text,pa uuid,cu uuid,n text);
  update accounting_payment a set qb_payment_id=x.qb, notes=coalesce(a.notes||' | ','')||'QB payment id '||x.qb||' added from QuickBooks on 2026-12-17 (QB payment date '||x.qd||'; CRM date and amount unchanged)'
    from jsonb_to_recordset(j_fix) x(pid uuid,a numeric,qb text,qd text) where a.id=x.pid and a.resident_id=v_res and a.qb_payment_id is null;
  get diagnostics v_n = row_count;
  if v_n <> jsonb_array_length(j_fix) then raise exception 'ABORT fix updated % rows', v_n; end if;
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (resident_id,note_type,body,llc_id,pinned,author_role) values (v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 290 (MC Recup) 05/16/2025-07/08/2025, daily rate 202.07. QB customer 298 (MasterCare): authorization 07/09/25; MC rate 6722.82 then 6722.38. QB customer 347 (PP): PP rate 977.63; $50 payments for back rent; balance 3710.52 written off 06/09/2026 as bad debt (no contact info to collect). Dec 2025 - May 2026 MasterCare months were not imported here (already in the CRM under LLC-0013 or paid to another LLC); Jun 2026 (QB 8150, $6,722.38) is still open in QB and not imported.',v_llc,false,'app_manager') returning id into v_note;
  end if;
  insert into resident_stay (resident_id,stay_number,move_in_date,discharge_date,discharge_reason,facility_id,llc_id,placement_type,is_current,notes)
    values (v_res,(select coalesce(max(stay_number),0)+1 from resident_stay where resident_id=v_res),'2025-05-16','2025-12-12',null,v_fac,v_llc,null,false,'Created 2026-12-17 from QuickBooks legacy import (Vita Bella), history only. Vita Bella billing 05/16/2025 until the LLC-0013 stay began 12/13/2025; QB billing address 4082 73rd Street (Home 14).') returning id into v_stay;
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select coalesce(sum(balance),0), coalesce(sum(amount_paid),0) into ex_inv1, ex_pay1 from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('id',id,'status',status,'llc',llc_id,'in',move_in_date,'fac',assigned_facility_id) from resident where id=v_res),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'new_profiles', (select count(*) from billing_profile where resident_id=v_res)-bpn0,
    'new_invoices[n,date,period,total,paid,bal,status,profile_payer]', (select jsonb_agg(jsonb_build_array(number,date,period_start||'..'||period_end,total,amount_paid,balance,status,(select payer_name from billing_profile b where b.id=billing_profile_id)) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'new_inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'new_line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch and i.resident_id=v_res),
    'new_payments[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'new_pay_unapplied', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'new_pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'fixed_payment_rows[qb,inv,amt,date]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date) order by payment_date,qb_payment_id) from accounting_payment p where resident_id=v_res and import_batch_id is distinct from v_batch and notes like '%added from QuickBooks on 2026-12-17%'),
    'existing_invoices_unchanged', (ex_inv0=ex_inv1 and ex_pay0=ex_pay1),
    'all_inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'all_inv_total', (select sum(total) from accounting_invoice where resident_id=v_res),
    'all_pay_total', (select sum(amount) from accounting_payment where resident_id=v_res),
    'note_added', v_note is not null,
    'assignments_unchanged', (select count(*) from assignment where resident_id=v_res)=asg0,
    'stays_ok', (select count(*) from resident_stay where resident_id=v_res)=stay0+(case when v_stay is null then 0 else 1 end), 'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current and id is distinct from v_stay)=(select count(*) from resident_stay where resident_id=v_res and is_current),
    'new_stay', (select jsonb_build_object('n',stay_number,'fac',facility_id,'llc',llc_id,'in',move_in_date,'out',discharge_date,'current',is_current) from resident_stay where id=v_stay),
    'next_invoice_dates', (select jsonb_agg(next_invoice_date) from billing_profile where resident_id=v_res and status='active'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout where resident_id=v_res)-pp0
  ) into v_out;
  if (v_out->>'new_inv_count')::int <> 13 or (v_out->>'new_inv_total')::numeric <> 47877.88 or (v_out->>'new_pay_total')::numeric <> 44167.36
     or (v_out->>'new_pay_count')::int <> 13 or (v_out->>'new_inv_wo')::numeric <> 3710.52
     or (v_out->>'new_inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'new_pay_inv_mismatch')::int <> 0
     or (v_out->>'new_line_total')::numeric <> 47877.88 or (v_out->>'new_pay_unapplied')::numeric <> 0
     or not (v_out->>'existing_invoices_unchanged')::boolean or not (v_out->>'assignments_unchanged')::boolean
     or not (v_out->>'stays_ok')::boolean or not (v_out->>'current_stays_unchanged')::boolean or (case when v_stay is null then 0 else 1 end) <> 1
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import D.E. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import D.E. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

