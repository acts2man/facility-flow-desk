-- QuickBooks legacy import, Golden Residence Senior Care (CRM LLC-0005). FOLLOW-UP fix3 to PR 1792.
-- Migration version stamp: placeholder, the committer picks it (later than the live ledger max).
-- PR 1792 applied B01-B05 (20261222124200..124600). Three person blocks aborted on live with "ABORT invoice exists" and wrote
-- nothing: person ZL (B01), person RN (B04), person DW (B05). The invoice guard's exemption list lacked invoices imported
-- earlier the same day for OTHER people in LLC-0006 that share a bare QuickBooks number (ZL: 1136; RN: 1084, 1109, 1132;
-- DW: 1016, 1072). This file re-runs exactly those three blocks under their ORIGINAL batch ids. Each block is byte-identical
-- to the block on main except the exemption terms of the invoice guard, which are regenerated from live (plain SELECT,
-- 2026-12-22): every live invoice that matches one of that person's numbers (number, bare QB number, legacy number, commas /
-- spaces / leading zeros ignored, every company and status) as an exact (invoice number, resident id) pair. Every pair is a
-- different person in a company other than LLC-0005; no live invoice of these three people matches.
--   person ZL: 13 invoices $39,384.00, 13 payment rows $39,384.00 (batch QB-LEGACY-2026-12-LLC0005-P3-B01), 33 exemptions
--   person RN:  6 invoices $17,432.20,  6 payment rows $17,432.20 (batch QB-LEGACY-2026-12-LLC0005-P3-B04), 10 exemptions
--   person DW:  6 invoices $32,367.74,  6 payment rows $32,367.74 (batch QB-LEGACY-2026-12-LLC0005-P3-B05), 16 exemptions
-- All other guards, the checksum of the person's existing rows, the collection-case restore and the post-checks are unchanged.
-- A failed block rolls back with a WARNING (never fails the deploy); re-running writes nothing. Nothing here bills or emails.
-- Before merge run the pre-commit check in qb-import/tools/refresh_exemptions.md. Proof: fix3/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0005-P3-B01';
  v_llc text := 'LLC-0005';
  v_fac uuid := '007b37f7-b48d-4602-b690-d558a4fffca4';
  v_res uuid := '33ef5033-8ca0-4a08-bf11-72d7f22c44ac';
  v_note uuid := '2d05ee44-9a47-5188-9f68-41af30ff5d75';
  v_stay uuid := '77b1091d-4be9-588b-b420-63961f1c36e2';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B01) | Golden Residence Senior Care QB customer 48 (MasterCare) and 53 (Private Pay)';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 4716.0, "s": "2025-08-01", "e": "2026-01-31", "rt": "monthly", "id": "305df30f-cb8a-5d34-ac6c-4b536e08e8f0", "n": "Historical profile from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005, QB customer 48 (MasterCare) and 53 (Private Pay)). MasterCare Long-Term; monthly rate 4,716.00, 2025-08-01 to 2026-01-31. Ended; never billed by the CRM (fill-in B01)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1584.0, "s": "2025-08-01", "e": "2026-02-28", "rt": "monthly", "id": "4159c4cd-7a0b-5527-b1fd-e8de14ac958f", "n": "Historical profile from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005, QB customer 48 (MasterCare) and 53 (Private Pay)). Private Pay (Resident''s Portion); monthly rate 1,584.00, 2025-08-01 to 2026-02-28. Ended; never billed by the CRM (fill-in B01)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1006", "num": "1006-ZL", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 4716.0, "paid": 4716.0, "wo": 0.0, "st": "paid", "qid": "24", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1006 (id 24), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B01). Paid in full in QuickBooks."}, {"lf": false, "leg": "1018", "num": "1018-ZL", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 4716.0, "paid": 4716.0, "wo": 0.0, "st": "paid", "qid": "38", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1018 (id 38), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B01). Paid in full in QuickBooks."}, {"lf": false, "leg": "1044", "num": "1044-ZL", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 4716.0, "paid": 4716.0, "wo": 0.0, "st": "paid", "qid": "93", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1044 (id 93), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B01). Paid in full in QuickBooks."}, {"lf": false, "leg": "1095", "num": "1095-ZL", "dt": "2025-11-30", "due": "2026-01-29", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 4716.0, "paid": 4716.0, "wo": 0.0, "st": "paid", "qid": "264", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1095 (id 264), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B01). Paid in full in QuickBooks."}, {"lf": false, "leg": "1122", "num": "1122-ZL", "dt": "2025-12-31", "due": "2026-03-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 4716.0, "paid": 4716.0, "wo": 0.0, "st": "paid", "qid": "307", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1122 (id 307), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B01). Paid in full in QuickBooks."}, {"lf": false, "leg": "1141", "num": "1141-ZL", "dt": "2026-01-31", "due": "2026-04-01", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 4716.0, "paid": 4716.0, "wo": 0.0, "st": "paid", "qid": "375", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1141 (id 375), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B01). Paid in full in QuickBooks."}, {"lf": false, "leg": "1007", "num": "1007-ZL", "dt": "2025-07-20", "due": "2025-08-04", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 1584.0, "paid": 1584.0, "wo": 0.0, "st": "paid", "qid": "25", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1007 (id 25), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B01). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1019", "num": "1019-ZL", "dt": "2025-08-20", "due": "2025-09-04", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 1584.0, "paid": 1584.0, "wo": 0.0, "st": "paid", "qid": "39", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1019 (id 39), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B01). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1052", "num": "1052-ZL", "dt": "2025-09-20", "due": "2025-10-05", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 1584.0, "paid": 1584.0, "wo": 0.0, "st": "paid", "qid": "101", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1052 (id 101), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B01). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1070", "num": "1070-ZL", "dt": "2025-10-20", "due": "2025-11-04", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1584.0, "paid": 1584.0, "wo": 0.0, "st": "paid", "qid": "143", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1070 (id 143), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B01). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1087", "num": "1087-ZL", "dt": "2025-11-20", "due": "2025-12-05", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1584.0, "paid": 1584.0, "wo": 0.0, "st": "paid", "qid": "254", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1087 (id 254), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B01). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1112", "num": "1112-ZL", "dt": "2025-12-20", "due": "2026-01-04", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 1584.0, "paid": 1584.0, "wo": 0.0, "st": "paid", "qid": "295", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1112 (id 295), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B01). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1136", "num": "1136-ZL", "dt": "2026-01-20", "due": "2026-02-04", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 1584.0, "paid": 1584.0, "wo": 0.0, "st": "paid", "qid": "360", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1136 (id 360), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B01). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1006-ZL", "d": "Board & Care Services - MasterCare Long-Term, Aug 2025", "ct": "room_and_board", "q": 1, "u": 4716.0, "a": 4716.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "1018-ZL", "d": "Board & Care Services - MasterCare Long-Term, Sep 2025", "ct": "room_and_board", "q": 1, "u": 4716.0, "a": 4716.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "1044-ZL", "d": "Board & Care Services - MasterCare Long-Term, Oct 2025", "ct": "room_and_board", "q": 1, "u": 4716.0, "a": 4716.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "1095-ZL", "d": "Board & Care Services - MasterCare Long-Term, Nov 2025", "ct": "room_and_board", "q": 1, "u": 4716.0, "a": 4716.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "1122-ZL", "d": "Board & Care Services - MasterCare Long-Term, Dec 2025", "ct": "room_and_board", "q": 1, "u": 4716.0, "a": 4716.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "1141-ZL", "d": "Board & Care Services - MasterCare Long-Term, Jan 2026", "ct": "room_and_board", "q": 1, "u": 4716.0, "a": 4716.0, "ps": "2026-01-01", "pe": "2026-01-31"}, {"num": "1007-ZL", "d": "Board & Care Services - Resident''s portion, Aug 2025, with level of care", "ct": "room_and_board", "q": 1, "u": 1584.0, "a": 1584.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "1019-ZL", "d": "Board & Care Services - Resident''s portion, Sep 2025, with level of care", "ct": "room_and_board", "q": 1, "u": 1584.0, "a": 1584.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "1052-ZL", "d": "Board & Care Services - Resident''s portion, Oct 2025, with level of care", "ct": "room_and_board", "q": 1, "u": 1584.0, "a": 1584.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "1070-ZL", "d": "Board & Care Services - Resident''s portion, Nov 2025, with level of care", "ct": "room_and_board", "q": 1, "u": 1584.0, "a": 1584.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "1087-ZL", "d": "Board & Care Services - Resident''s portion, Dec 2025, with level of care", "ct": "room_and_board", "q": 1, "u": 1584.0, "a": 1584.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "1112-ZL", "d": "Board & Care Services - Resident''s portion, Jan 2026, with level of care", "ct": "room_and_board", "q": 1, "u": 1584.0, "a": 1584.0, "ps": "2026-01-01", "pe": "2026-01-31"}, {"num": "1136-ZL", "d": "Board & Care Services - Resident''s portion, Feb 2026, with level of care", "ct": "room_and_board", "q": 1, "u": 1584.0, "a": 1584.0, "ps": "2026-02-01", "pe": "2026-02-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "215", "num": "1007-ZL", "a": 1584.0, "d": "2025-10-30", "m": "check", "ref": "3636", "n": "QB payment 215 = check 3636 for $3,168.00, memo \"REPLACEMENT CHECK - Invoices 1007 & 1009\"; QuickBooks applies it to 1007 and 1019, $1,584.00 each"}, {"qb": "215", "num": "1019-ZL", "a": 1584.0, "d": "2025-10-30", "m": "check", "ref": "3636", "n": "QB payment 215 = check 3636 for $3,168.00, memo \"REPLACEMENT CHECK - Invoices 1007 & 1009\"; QuickBooks applies it to 1007 and 1019, $1,584.00 each"}, {"qb": "115", "num": "1052-ZL", "a": 1584.0, "d": "2025-09-25", "m": "check", "ref": "3634", "n": ""}, {"qb": "158", "num": "1070-ZL", "a": 1584.0, "d": "2025-10-23", "m": "check", "ref": "3635", "n": ""}, {"qb": "261", "num": "1087-ZL", "a": 1584.0, "d": "2025-11-24", "m": "check", "ref": "3639", "n": ""}, {"qb": "300", "num": "1112-ZL", "a": 1584.0, "d": "2025-12-26", "m": "check", "ref": "3641", "n": ""}, {"qb": "370", "num": "1136-ZL", "a": 1584.0, "d": "2026-01-26", "m": "check", "ref": "3642", "n": ""}, {"qb": "136", "num": "1006-ZL", "a": 4716.0, "d": "2025-10-03", "m": "ach", "ref": "", "n": ""}, {"qb": "242", "num": "1018-ZL", "a": 4716.0, "d": "2025-11-17", "m": "ach", "ref": "", "n": ""}, {"qb": "274", "num": "1044-ZL", "a": 4716.0, "d": "2025-12-03", "m": "ach", "ref": "", "n": ""}, {"qb": "351", "num": "1095-ZL", "a": 4716.0, "d": "2026-01-14", "m": "ach", "ref": "", "n": "QuickBooks names no payment method; memo \"Payment made into Bank acct#1686\" (bank deposit, recorded as ACH)"}, {"qb": "524", "num": "1122-ZL", "a": 4716.0, "d": "2026-02-27", "m": "ach", "ref": "026THCBAM1TVP0T", "n": "MasterCare ACH trace 026THCBAM1TVP0T"}, {"qb": "523", "num": "1141-ZL", "a": 4716.0, "d": "2026-02-27", "m": "ach", "ref": "026TAXDCP1TVP0U", "n": "MasterCare ACH trace 026TAXDCP1TVP0U"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('2161d17d97043b0a59095b74db14533b')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if v_stay is not null and exists (select 1 from resident_stay where id=v_stay or (resident_id=v_res and llc_id=v_llc)) then raise exception 'ABORT stay id or an LLC-0005 stay of this person already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1006-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1006-IL' and a.resident_id='c08bf071-561a-51b7-aa2e-f8ea29ed0014') and not (a.number='1006-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1007-AW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='1007-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1007-DM' and a.resident_id='cc3dfe37-a71e-59ae-8295-1a830fd93099') and not (a.number='1007-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1007-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1018-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1018-HM' and a.resident_id='d6c1b098-d35a-5980-9650-67f62719a90f') and not (a.number='1018-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1018-RD' and a.resident_id='a664f470-6041-5573-8280-1d4943f3f1e1') and not (a.number='1019-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1019-JC' and a.resident_id='c3081db4-87f5-5613-b9f4-6544b114834d') and not (a.number='1019-PA' and a.resident_id='cfb0b969-e717-5aac-b861-4da532956834') and not (a.number='1019-RD' and a.resident_id='a664f470-6041-5573-8280-1d4943f3f1e1') and not (a.number='1019-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1044-BD' and a.resident_id='22b23ef3-2306-4e0e-82b7-04d08744ad4b') and not (a.number='1044-ER' and a.resident_id='f004acf6-5f0b-51d1-8149-c0e57974797d') and not (a.number='1044-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1052-DC' and a.resident_id='b99a2b8c-d7e1-4955-b398-8066eba1803a') and not (a.number='1052-ER' and a.resident_id='f004acf6-5f0b-51d1-8149-c0e57974797d') and not (a.number='1052-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1070-DM' and a.resident_id='cc3dfe37-a71e-59ae-8295-1a830fd93099') and not (a.number='1070-ES' and a.resident_id='6921f106-87ae-4df8-8e65-e2e9b6da88b3') and not (a.number='1087-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1087-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1095-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1112-SD' and a.resident_id='21b2851a-c4b2-4554-a9ab-a342bb8961bc') and not (a.number='1122-GL' and a.resident_id='4fa5e68b-5b34-4183-819e-826ffc65a5d5') and not (a.number='1136-MH' and a.resident_id='34275713-9342-4254-9723-29e4eec0caa6') and not (a.number='1141-AM' and a.resident_id='13cef911-cd28-4af3-a13e-040269461ff4') and not (a.number='1141-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0005; a payment of this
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
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, (select coalesce(max(stay_number),0)+1 from resident_stay where resident_id=v_res), '2025-08-01', '2026-03-24', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005). History stay: Golden Residence billed this person from 08/01/2025 (first QuickBooks month) and the CRM already holds LLC-0005 invoices 188 and 209 (Feb and 03/01-03/24/2026); the LLC-0009 stay starts 03/24/2026. Move-in date is the first billed day, not a known move-in (question GR-Q12).');
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B01%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B01 (imported 12/22/2026)

Fill-in B01 (QB customers 48 MasterCare, 53 Private Pay). Added: MasterCare Long-Term Aug 2025-Jan 2026 (1006, 1018, 1044, 1095, 1122, 1141; $4,716.00 each) and Private Pay resident''s portion Aug 2025-Feb 2026 (1007, 1019, 1052, 1070, 1087, 1112, 1136; $1,584.00 each), with the payments QuickBooks applied, and a history stay for LLC-0005 (08/01/2025-03/24/2026, not current). Held (per leadership decision, question GR-Q11): Private Pay 1156 (March 2026, $1,669.50) and 201 (April 2026, $1,669.50) with their payments (QB 492, 638, 563, 578). Not changed: 188 and 209 already in the CRM (see the batch report).',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn + (case when v_stay is null then 0 else 1 end),
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current) from resident_stay where id=v_stay),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B01%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 13 or (v_out->>'inv_total')::numeric <> 39384.0 or (v_out->>'pay_total')::numeric <> 39384.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 39384.0 or (v_out->>'line_count')::int <> 13 or (v_out->>'pay_count')::int <> 13
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or coalesce((v_out->'stay'->>'current')::boolean,false) or (v_stay is not null and (v_out->'stay'->>'llc') is distinct from v_llc) or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 39384.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 6, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person ZL committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person ZL skipped, nothing written: %', sqlerrm;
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
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1082-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1082-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1084-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1084-SW' and a.resident_id='72ca300c-6d26-47ca-bdca-cefab2390ffd') and not (a.number='1103-DA' and a.resident_id='9ed17829-c287-4ec0-9f58-4b3add70c02a') and not (a.number='1109-SW' and a.resident_id='72ca300c-6d26-47ca-bdca-cefab2390ffd') and not (a.number='1109-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1132-JD' and a.resident_id='c87f567e-0df9-46ed-8a9e-4a0310f0848f') and not (a.number='1132-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1133-EH' and a.resident_id='b300901a-585a-4fc1-b5d5-23a8ef9ff81d'))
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
  v_batch text := 'QB-LEGACY-2026-12-LLC0005-P3-B05';
  v_llc text := 'LLC-0005';
  v_fac uuid := 'f1d61413-85e3-4c62-affd-54f7503c799a';
  v_res uuid := '37c138b6-9f3e-4be1-8259-a2543801a0a2';
  v_note uuid := 'ad020d13-cfc2-51dc-aef5-f2674ba60b92';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B05) | Golden Residence Senior Care QB customer 59 (MasterCare)';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 5800.0, "s": "2025-07-14", "e": "2025-12-31", "rt": "monthly", "id": "180f028b-5b3e-51d6-86a4-e39bde2b8564", "n": "Historical profile from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005, QB customer 59 (MasterCare)). MasterCare Long-Term; monthly rate 5,800.00, 2025-07-14 to 2025-12-31. Ended; never billed by the CRM (fill-in B05)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1016", "num": "1016-DW", "dt": "2025-08-12", "due": "2025-10-11", "ps": "2025-07-14", "pe": "2025-07-31", "tot": 3367.74, "paid": 3367.74, "wo": 0.0, "st": "paid", "qid": "36", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1016 (id 36), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1017", "num": "1017-DW", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 5800.0, "paid": 5800.0, "wo": 0.0, "st": "paid", "qid": "37", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1017 (id 37), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1055", "num": "1055-DW", "dt": "2025-09-30", "due": "2025-11-14", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 5800.0, "paid": 5800.0, "wo": 0.0, "st": "paid", "qid": "104", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1055 (id 104), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1072", "num": "1072-DW", "dt": "2025-10-20", "due": "2025-12-04", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 5800.0, "paid": 5800.0, "wo": 0.0, "st": "paid", "qid": "145", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1072 (id 145), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1090", "num": "1090-DW", "dt": "2025-11-20", "due": "2026-01-04", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 5800.0, "paid": 5800.0, "wo": 0.0, "st": "paid", "qid": "257", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1090 (id 257), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}, {"lf": false, "leg": "1127", "num": "1127-DW", "dt": "2025-12-31", "due": "2026-02-14", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 5800.0, "paid": 5800.0, "wo": 0.0, "st": "paid", "qid": "312", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1127 (id 312), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B05). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1016-DW", "d": "Board & Care Services - MasterCare Long-Term, 07/14-07/31/2025 (prorated, 18 days)", "ct": "room_and_board", "q": 1, "u": 3367.74, "a": 3367.74, "ps": "2025-07-14", "pe": "2025-07-31"}, {"num": "1017-DW", "d": "Board & Care Services - MasterCare Long-Term, Aug 2025", "ct": "room_and_board", "q": 1, "u": 5800.0, "a": 5800.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "1055-DW", "d": "Board & Care Services - MasterCare Long-Term, Sep 2025", "ct": "room_and_board", "q": 1, "u": 5800.0, "a": 5800.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "1072-DW", "d": "Board & Care Services - MasterCare Long-Term, Oct 2025", "ct": "room_and_board", "q": 1, "u": 5800.0, "a": 5800.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "1090-DW", "d": "Board & Care Services - MasterCare Long-Term, Nov 2025", "ct": "room_and_board", "q": 1, "u": 5800.0, "a": 5800.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "1127-DW", "d": "Board & Care Services - MasterCare Long-Term, Dec 2025", "ct": "room_and_board", "q": 1, "u": 5800.0, "a": 5800.0, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "239", "num": "1016-DW", "a": 3367.74, "d": "2025-11-17", "m": "ach", "ref": "", "n": ""}, {"qb": "245", "num": "1017-DW", "a": 5800.0, "d": "2025-11-17", "m": "ach", "ref": "", "n": ""}, {"qb": "365", "num": "1055-DW", "a": 5800.0, "d": "2026-01-15", "m": "ach", "ref": "", "n": "Paid into Acct 1686"}, {"qb": "366", "num": "1072-DW", "a": 5800.0, "d": "2026-01-15", "m": "ach", "ref": "", "n": "Paid into Acct 1686"}, {"qb": "516", "num": "1090-DW", "a": 5800.0, "d": "2026-02-26", "m": "ach", "ref": "", "n": "MasterCare Bill.com TRN 0573297049TC, memo names the person and says \"Jan\"; QuickBooks applied it to 1090"}, {"qb": "515", "num": "1127-DW", "a": 5800.0, "d": "2026-02-26", "m": "ach", "ref": "", "n": "MasterCare Bill.com TRN 0573297047TC, memo names the person and says \"Dec\""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('a0d85e3166ef25550ffb00f88019ccc8')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 1 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1016-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1016-FM' and a.resident_id='c16e538d-88c1-4d81-8a29-5d0820f5ac1b') and not (a.number='1016-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1016-SP' and a.resident_id='027fb739-2ee6-45e5-80b9-c69c65991b16') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-DA' and a.resident_id='15f70fc5-56c6-55b9-9a86-303b41acb1cf') and not (a.number='1017-KC' and a.resident_id='ce7e8e5c-4015-4adf-a23e-f2bd5dddd417') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1055-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1055-JLZ' and a.resident_id='bc55d7f5-ba61-50ad-ae11-b22d2bd4731c') and not (a.number='1072-SW' and a.resident_id='72ca300c-6d26-47ca-bdca-cefab2390ffd') and not (a.number='1072-YP' and a.resident_id='4a27f67e-0fda-4446-8b31-21acdc45c702') and not (a.number='1090-AJ' and a.resident_id='e9f1e40e-5b94-5787-8fee-aceea5a752a5') and not (a.number='1090-SB' and a.resident_id='5a1f95e3-a386-4158-82a0-6e5b749a87c2') and not (a.number='1127-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711'))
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B05%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B05 (imported 12/22/2026)

Fill-in B05 (QuickBooks MasterCare Long-Term). Added: 1016 (07/14-07/31/2025, prorated), 1017, 1055, 1072, 1090, 1127 (Aug-Dec 2025). QuickBooks applied the 02/26/2026 Bill.com payment whose memo says "Jan" to the November invoice 1090.',v_llc,false,'app_manager');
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B05%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 32367.74 or (v_out->>'pay_total')::numeric <> 32367.74
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 32367.74 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 32367.74 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DW committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DW skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
