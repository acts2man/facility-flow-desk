-- 2026 pre-CRM bank payouts, batch 2: 172 contractor_payment rows, $349,860.45.
--
-- Data migration only. No DDL. Touches contractor_payment (insert) and, through the existing
-- trg_contractor_payment_stamp_timecards trigger, timecard.contractor_payment_id. payout_import_hold
-- is read only; run payout_import_hold_reconcile(false) after the deploy (docs/CRM_MAP.md).
--
-- Source: the reviewed dry run 3 (inserts.csv), 153 of the 159 online-payroll office and placement staff
-- lines that batch 1 held back (owner rule 2026-12-23: nobody is W-2, all are 1099-NEC), plus
-- 17 online-payroll payments to N.J. from LLC-0013 and 2 to L.B.T. (owner: 1099;
-- a different person from L.B.), all vendor-only payees already marked 1099.
-- Not in this batch: N.J. checks 214 (already a check register row) / 1294 / 1034; one V.T. line that an older
-- imported payment may already cover (question); partner-home payouts already recorded in the
-- CRM's bed lease payouts (account 2367 = a bed lease home, and the room-and-board home's 5 payments);
-- owner draws (coding only, no payment row) and the 4 review exclusions of batch 1.
-- 2 rows link time cards (14 cards, 2 payout_import_hold groups).
--
-- All or nothing, and quiet: if any target bank line is already imported (notes marker), a payee or
-- bank account is missing, a time card is missing or already linked, or a hold is no longer
-- awaiting_import, it raises a WARNING and changes nothing. Any error inside, including a failed
-- post-check (row count, total, stamped cards), rolls the block back and raises a WARNING, so the
-- deploy itself never fails. Running it a second time is a no-op (the marker guard).
-- Rows: source 'manual', status 'cleared', taxable_1099 true, notes '2026 bank payout import (bank_txn <id>), split k/n'.
-- Ids are md5('payout_import_2026:<bank_txn>:<split>')::uuid, so a row can always be traced back.

do $mig$
declare
  v_txns  text[] := array[
    '020b58bd-091b-4b09-9ad5-a196000cc995',
    '0307bcd3-5223-4e9e-8a1e-47e76ddc71d7',
    '0319f2de-4c89-4c33-88f4-9ec472947ac0',
    '03569331-ac1f-4652-9cfe-978bbd9b02e1',
    '0381a5df-f945-4046-a0a4-92015ef80629',
    '073909b3-2448-484b-8d1c-0a3d9226f0f2',
    '07894123-02e2-4f28-963a-8fa07ab243c8',
    '08f20a65-d967-459f-8b85-d1ec5e417aa5',
    '0a77670b-92ca-4527-9109-ab6bdc08b478',
    '0bf35bef-ae6f-4b9a-a82a-da26ad233bb2',
    '0c94c058-3371-42de-9351-8464b3ab1457',
    '121bb522-80f5-48ef-92d5-94a492108219',
    '122c8a1a-d250-4c04-b8e4-725bbbce6884',
    '164ccc1f-7da3-430c-bda3-bdba8de3beb8',
    '1bd3788e-2331-44ea-aa22-ce989b12ff00',
    '1cc5bda5-1c48-4f14-9df7-0ef422d0d580',
    '1db6f836-23a1-446b-b4fe-7ccfbc3fabbf',
    '1ecdf40b-9a0b-427a-9765-89088e62bc10',
    '1ffb0b22-293a-484a-9f16-5c7961b01c60',
    '23927551-e033-4040-9a96-38cf3aa25126',
    '256a7d14-0671-40cb-b632-685bce610ff4',
    '26c38e44-0774-4274-9f09-932f71fdcd06',
    '26fd7832-cd08-4e22-a341-924ca13f423d',
    '27d6bf74-e185-4d73-b886-4b857822ec8d',
    '27f683fb-0ac9-4a21-a378-cba434336dc0',
    '2a339894-fa32-4bb2-8f2f-37eb7c988b3a',
    '2be39600-b02a-4640-899f-d5b11c81e599',
    '2ced3d2f-5687-4b7a-a8ee-8d1c05e0753d',
    '2f0b4686-d4d3-4caf-acd1-840b29024fe7',
    '31ab79b3-bfe3-4552-b5e0-1d2fb51c8b19',
    '365b9f9f-c8fa-451b-a85a-ead5c44de254',
    '379ee965-fb8b-45e8-83fa-e1e917ca5fbf',
    '38001b44-9af7-4b4c-b0ec-4057d0776565',
    '3a4e3c43-ab97-4a89-abfa-2e3b7159810a',
    '42ee9185-6306-4805-a698-e184f240ec11',
    '443b76fa-8bfd-4cf4-a46b-1ddc48a6c987',
    '444660c5-1a63-481e-910b-508b3323bb3e',
    '4556249d-6023-49fe-bc85-4baae15ccf6c',
    '46f4298b-67e8-470e-827e-f22dc70c9dae',
    '47bb5bb4-3c7e-40cb-9cea-70ae05125790',
    '484aef49-d917-4e94-9946-a7fac6075a15',
    '49f4f360-2322-450f-88ca-e7d83edf906c',
    '49f809d7-f2bd-4fc4-820b-83875141821e',
    '4ae9a65c-2334-4382-850d-48b27916dc16',
    '4baec778-8a16-4fb5-ab4d-a20736e80972',
    '4c662ae2-8e8c-4d9c-a933-8538486327ca',
    '4cb86a65-59be-48d4-ac51-5d2e5011863c',
    '4cd74b2e-515e-4802-ba78-0be5b6134d82',
    '4dad1fcf-3428-4d58-a6af-dbe870ee2862',
    '4de7f695-a756-49bf-8260-04d78befb537',
    '4e3e45b2-ccba-4487-95c5-261d7404a470',
    '4f37a5fe-2c21-4f2e-b962-712e566cc245',
    '54126f09-ff82-42da-89f2-f01b874a20a7',
    '54166c0e-7839-492d-9f49-3f1a2d5b393b',
    '5443a54b-3d39-4b9a-8b49-089a1548d285',
    '5447082d-db95-4a45-808e-3c8cd632a141',
    '56352d23-1707-4817-8d28-2d8a4f0b7908',
    '58b4cff8-e3d7-4eae-a0da-2d9672b1335b',
    '58e63bf9-f7ed-4324-a66d-8becfb56e66b',
    '5905656f-6671-4cce-adef-f33b06da64c7',
    '5b3af64f-acd9-40e6-9fa8-8f48453652b8',
    '5c6f1246-af9d-4df9-8008-ce51732f893e',
    '5e631e00-2918-4761-a996-40131c0bfb1d',
    '6189cb6e-47bd-46a6-a516-fd736aa03b51',
    '63903fd9-9a1d-4c53-8778-bcbb21367417',
    '647eec95-e6e2-4062-b7c2-6c78c8b29fcc',
    '660a0640-a547-4fa5-9d92-dfc21abc4b42',
    '69dd39a3-48a3-405c-8430-0bf9d2c13098',
    '6d38d351-9e11-4550-a0f0-71b30a6aee13',
    '6e336ab6-c8c7-430e-b283-c80c0ede58bb',
    '6e8e0006-7d70-4c9b-8464-0ce0ecb524ec',
    '6e9d3d1a-1a06-4559-b3d5-5fe395b07723',
    '7034dad0-af44-42bb-b3bb-b32dc5633ce6',
    '70714573-6779-4b2d-a583-06c528903bc3',
    '71ddbe66-eac3-4a13-b39e-3122224e5616',
    '72397d44-69cd-4118-b5ef-603b4b7bd24d',
    '77480747-44bc-4361-a1b0-13ff85ae6a1d',
    '790158a1-8bed-4466-9230-6493431697e1',
    '7b37eea3-5b09-4454-b41f-02301be2c21a',
    '7c3a7202-6ef2-42b5-85a2-f7d9a1c5dfed',
    '7e2c684f-2b54-40db-b6ce-8a6516e55221',
    '7ec137b5-643b-4cca-a0a5-7848b02af415',
    '7eff6b63-c8e0-4301-8e03-606217a44e6a',
    '807f07c3-3558-4f6e-8162-16726d4f17c1',
    '81b40f8e-d8e5-4f41-96d5-a7574f03ab91',
    '837665e8-aabf-4e56-a336-aa8b36930e0d',
    '841bc7ec-a963-4df0-b7d1-1bf1cb640b44',
    '84acd75a-9b2d-4cd1-8012-99be7bb3e482',
    '8601b92d-de7b-45f7-b5bb-cb8cd0b34c88',
    '86e5abb0-542e-4d33-8099-e6dc8169bbda',
    '888a3171-db8d-4987-9fdb-d46cdb0d66a4',
    '88d89d5b-d079-44e5-8b21-ccda27f8adeb',
    '8ba29adf-b6d1-43eb-a9f6-aefefa7bb07a',
    '8bc2b468-de56-49e6-b15f-32199e963324',
    '8cadec54-90ee-41ca-84fb-7772fdb37d6d',
    '915d2445-1326-4497-99b3-0a6fa51f8e9a',
    '91ac9666-4c62-4a94-9ac9-ccc214204a7a',
    '93c233c9-f9bd-430d-97d1-ade7f0742849',
    '95aad705-ced7-4589-a887-889a59c9cb4f',
    '982353fb-a88a-4604-8d25-8fa6411e642c',
    '9837e10d-711d-417c-864b-4db4ddcb6379',
    '98b2f8ec-f844-4e3f-b32a-ca7ccf2115f2',
    '98cbbee2-913d-4f9b-a07d-1eec4c5c477c',
    '98f4956b-ed72-4d48-ba6e-cb2470828ed7',
    '9b7472b7-75b6-4635-a027-e08615503b13',
    '9e42650a-bbb0-4b44-bdf8-e2e46cd2032e',
    'a1bc3b23-c8a6-42ed-95b8-333e9efe2251',
    'a42fabe4-fadb-426d-a648-fc586da64ecd',
    'a738e140-a8a5-4838-8383-6b31db38b935',
    'a9e3c473-0501-464a-b256-a8d02037723e',
    'aad22994-e41f-4485-a5b9-a01c9b92af91',
    'ab0fb1d1-3306-496c-8d31-0046ab94199c',
    'ab39ec40-2f2d-401c-96db-8465d20ddfb6',
    'abe4fcd9-fad9-4660-963c-422c4d5570d8',
    'ad89cc67-2e44-4c43-a2e3-87f0f4c48d62',
    'af614ea0-42b6-4edd-a5f4-c2ce3ef50b0b',
    'af9d4d82-b7ce-4190-bc90-ad4126375de5',
    'afbac6b3-05d9-405e-920e-4a33bd4c843b',
    'b1c38ce4-e040-493c-bf3a-d1a1f93bda90',
    'b367f11d-bd56-46f0-b276-3892a7582f5b',
    'b440aa5b-9fb8-4a41-b1d8-3573c0808136',
    'b8ab21eb-d108-405f-8e19-3c133dccd20b',
    'ba5c22d8-aaba-4791-9e43-2a6dd6494a61',
    'bdfec357-735c-4f05-a48f-1f79f2f54386',
    'bffdc0ee-6bb1-4f04-a0db-a5db71a2b8e9',
    'c06cdbed-227d-4acd-99c6-51b29dbd0393',
    'c0a6b606-f726-48cd-8614-069508e13292',
    'c40d3a2d-fe0c-4270-9f32-e13447817541',
    'c4bab70f-5312-4e96-a47f-3b0485b72c55',
    'c680fc2e-4327-441d-853b-fe39d128f6e4',
    'c72e397e-2f07-4226-b78b-68f1afcba3b3',
    'c7f2b373-921b-4173-876d-9f2708ae974d',
    'c811f7b8-9c03-4602-aa4d-b67f7ed6d5de',
    'c826d58e-60ba-4ca5-b82c-a8abada01a53',
    'c93287bb-dcce-4d90-973a-94c714c4c157',
    'cb41c28c-91b9-4e2d-b9c3-9745ae1055a6',
    'd06f881c-8317-4bfe-971a-4c8c4389f4c8',
    'd1df5328-2cf8-4704-b4f4-956d098bcada',
    'd2c06330-811e-4769-b2e9-99f20d531beb',
    'd31b8227-be09-4eb0-8509-03570f46b141',
    'd8fbe461-f6da-45ed-8f7f-ac1f30c29669',
    'd9fecef9-4c45-4628-9816-e85485185343',
    'db7aba64-8f39-4f78-8a2b-b4db06505d9d',
    'dc4ce15a-a5c3-41fd-b78f-5edac600e3a0',
    'dc573bfc-5520-40cb-9718-0412df227636',
    'dd758f66-41f4-478b-b5dd-ded1a68cd376',
    'dea5fbb1-5dd3-4bf4-86f8-e9396297b8de',
    'df6694a9-7e95-4eb6-ba5e-79f397e8ef0d',
    'dfa20bda-411b-464c-8eaf-395652df4d86',
    'e2ac4785-5e52-4941-abd9-33cf1deef221',
    'e4ca61f6-71eb-4392-a808-ac9fc38da823',
    'e531e45b-416f-4fe8-a1d5-cbf68944554b',
    'e7e1b233-568a-460a-b891-ff5449961d55',
    'e9bf9c48-f7d5-4aaf-becd-23bc9e35f71c',
    'ea94cd19-bac8-4c1f-b056-99a784f01ffb',
    'eb60e6ad-a507-456d-9357-c0011ce469a0',
    'ee579733-dee5-4359-bb9c-cb5463af3cce',
    'f03dd019-72e3-4d07-82bd-6b5395bf4255',
    'f1d57077-180b-4ce9-816f-1b4a409b84c7',
    'f43255c4-59c7-4ebd-a214-3c002f68c26d',
    'f4fc3087-a0ef-49cd-9409-086a17e41e47',
    'f59a6d74-8ec4-4611-88a1-df7e37303408',
    'f6fd0b70-64d4-42d2-a8f4-7991d8c83d0c',
    'f7121cde-411c-4582-8d94-c364dae5088f',
    'f781f7e0-af67-45a8-920a-e12101352eb8',
    'f78f1c78-d346-45f6-855f-5bc6205075dc',
    'f7cfe313-b6c8-4905-9ca9-865e4a8470db',
    'f9997f9d-9da5-468c-a8a2-7eb0742202c6',
    'faab788f-ec58-4835-ac12-da0c44e28822',
    'fb3d58a3-2ef7-4eb4-a4ce-a9ff7f709cdf',
    'fce0368a-c853-47ca-be19-dba5c9b5e0f8',
    'ffc8530b-9038-4a05-bbf7-422e44c3e65c'
  ]::text[];
  v_staff uuid[] := array[
    '1a19e582-6834-450a-a33c-3a01a5581353',
    '482e8009-9d8e-4ccf-bf34-5e3103b2359d',
    '58893c82-90c8-43d0-95b0-1badcb6c02d9',
    '752c2f06-ec34-4185-9fe0-19beb3395254',
    'ba4a4250-2015-447b-b642-78a6d370e291',
    'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab',
    'e6c5e1d6-b2be-446c-9fdf-51b813804329',
    'f1fe972c-4a5f-4b68-979f-8a570bcdf864'
  ]::uuid[];
  v_vendor uuid[] := array[
    '065ec196-1487-450f-9366-82597d41ddde',
    '0f7ed063-1d01-43be-a2bc-c2db6efe9d95',
    '11a023ea-cc6b-428c-8ed7-7046507acafb',
    '4ce5769d-6ea4-4522-8ff5-63688d0f8e5b',
    '583909e8-968d-487e-8ab8-cb2643890163',
    '6c54ee62-3374-4513-9ce0-f22a3151c32b',
    '836c7361-f84e-4e87-b737-625c26746a02',
    '897d3a2b-7466-4a80-9ecf-e9fcc5162831',
    '8ff96109-64c3-4868-99aa-fe94fd21af2f',
    '91db9c90-eb80-4ed5-9b31-34c4b5528369',
    'af6301bb-478e-4a9f-880b-9eb37a71cbba',
    'b4623567-0d35-4c8e-82d9-e23dbec1f368',
    'd6c64769-bc3f-4611-9999-327d5da09959',
    'dc69dc3c-5703-436a-a083-90ffdabb3e99',
    'edb66e47-b21d-4210-8e58-546cb64f5d63',
    'f5b9a5f3-fcd7-4884-80b5-5ba7bb399f05'
  ]::uuid[];
  v_bank  uuid[] := array[
    '08873a30-90b2-40a2-965e-f6f2d0a41b36',
    '37c81930-fcc9-4630-862e-b00a29c62765',
    '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'
  ]::uuid[];
  v_tc    uuid[] := array[
    'bb65991c-bf6f-47fb-a0d6-da774e34a8fc',
    '90a62452-6eae-469b-802f-109212ca8603',
    '7152bff5-2742-42a6-ad8f-a06fe39439de',
    'a5c2ef1d-1ff2-48ac-8bcc-1dae54604e63',
    '59806393-f03f-4980-b894-3278c6dc390c',
    'abb18520-c9e1-4c9f-8169-6e457af17744',
    '1171f830-dcf2-459f-9915-d228c679f418',
    '34893b4e-9959-4a53-a8c0-84e928ac3f85',
    '591b2d9f-dad0-47a3-ad29-9cda1fbfbb99',
    '0828c832-f049-4f7b-8a9e-a16907847632',
    '8be0af73-e194-4671-8082-25d5101754d5',
    'f594e8aa-3a34-4767-881f-4e4408cdf354',
    '826bf9ce-09de-4c36-b750-c6a254009968',
    'f0b26607-52a9-4186-bb71-1bf5a54e8764'
  ]::uuid[];
  v_holds uuid[] := array[
    'd1ec3899-d2ef-4bbd-927f-dbf49c060d79',
    'dc4d22d9-08c5-469e-8690-d1b2d500c4b1'
  ]::uuid[];
  v_n int; v_sum numeric; v_k int;
begin
  begin
    -- 1. Already imported?
    select count(*) into v_k
      from public.contractor_payment cp, unnest(v_txns) t
     where position('(bank_txn ' || t || ')' in coalesce(cp.notes, '')) > 0;
    if v_k > 0 then
      raise warning 'payout_import_2026_batch2 skipped: % contractor_payment row(s) already reference these bank lines', v_k;
      return;
    end if;
    select count(*) into v_k from public.contractor_payment cp
     where cp.id in (select md5('payout_import_2026:' || t || ':1/1')::uuid from unnest(v_txns) t);
    if v_k > 0 then
      raise warning 'payout_import_2026_batch2 skipped: % row id(s) already exist', v_k;
      return;
    end if;
    -- 2. Payees, banks, time cards, holds.
    select count(*) into v_k from unnest(v_staff) s where not exists (select 1 from public.staff x where x.id = s);
    if v_k > 0 then raise warning 'payout_import_2026_batch2 skipped: % staff id(s) missing', v_k; return; end if;
    select count(*) into v_k from unnest(v_vendor) s where not exists (select 1 from public.vendor x where x.id = s);
    if v_k > 0 then raise warning 'payout_import_2026_batch2 skipped: % vendor id(s) missing', v_k; return; end if;
    select count(*) into v_k from unnest(v_bank) s where not exists (select 1 from public.bank_account x where x.id = s);
    if v_k > 0 then raise warning 'payout_import_2026_batch2 skipped: % bank account id(s) missing', v_k; return; end if;
    select count(*) into v_k from unnest(v_tc) s
     where not exists (select 1 from public.timecard x where x.id = s and x.contractor_payment_id is null);
    if v_k > 0 then raise warning 'payout_import_2026_batch2 skipped: % time card(s) missing or already linked to a payment', v_k; return; end if;
    select count(*) into v_k from unnest(v_holds) s
     where not exists (select 1 from public.payout_import_hold h where h.id = s and h.status = 'awaiting_import');
    if v_k > 0 then raise warning 'payout_import_2026_batch2 skipped: % hold(s) missing or no longer awaiting_import', v_k; return; end if;

    insert into public.contractor_payment
      (id, staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date, method, reference,
       bank_account_id, gross, net_amount, loan_deduction, adjustments_total, payment_type, taxable_1099,
       status, source, notes, entered_by, covered_timecard_ids)
    values
    (md5('payout_import_2026:26fd7832-cd08-4e22-a341-924ca13f423d:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2025-12-13'::date,'2025-12-26'::date,'2026-01-02'::date,'ach','11200043790','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 26fd7832-cd08-4e22-a341-924ca13f423d), split 1/1','System',null),
    (md5('payout_import_2026:58b4cff8-e3d7-4eae-a0da-2d9672b1335b:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2025-12-13'::date,'2025-12-26'::date,'2026-01-02'::date,'ach','11200039696','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 58b4cff8-e3d7-4eae-a0da-2d9672b1335b), split 1/1','System',null),
    (md5('payout_import_2026:e7e1b233-568a-460a-b891-ff5449961d55:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2025-12-13'::date,'2025-12-26'::date,'2026-01-02'::date,'ach','11198168113','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn e7e1b233-568a-460a-b891-ff5449961d55), split 1/1','System',null),
    (md5('payout_import_2026:a1bc3b23-c8a6-42ed-95b8-333e9efe2251:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2025-12-27'::date,'2026-01-09'::date,'2026-01-15'::date,'ach','ONLINEPAYROLL','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,500.00,500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn a1bc3b23-c8a6-42ed-95b8-333e9efe2251), split 1/1','System',null),
    (md5('payout_import_2026:27d6bf74-e185-4d73-b886-4b857822ec8d:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2025-12-27'::date,'2026-01-09'::date,'2026-01-16'::date,'ach','11201906217','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 27d6bf74-e185-4d73-b886-4b857822ec8d), split 1/1','System',null),
    (md5('payout_import_2026:4ae9a65c-2334-4382-850d-48b27916dc16:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2025-12-27'::date,'2026-01-09'::date,'2026-01-16'::date,'ach','11200047771','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1750.00,1750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4ae9a65c-2334-4382-850d-48b27916dc16), split 1/1','System',null),
    (md5('payout_import_2026:4de7f695-a756-49bf-8260-04d78befb537:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2025-12-27'::date,'2026-01-09'::date,'2026-01-16'::date,'ach','11200037099','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1500.00,1500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4de7f695-a756-49bf-8260-04d78befb537), split 1/1','System',null),
    (md5('payout_import_2026:69dd39a3-48a3-405c-8430-0bf9d2c13098:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2025-12-27'::date,'2026-01-09'::date,'2026-01-16'::date,'ach','11203143461','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 69dd39a3-48a3-405c-8430-0bf9d2c13098), split 1/1','System',null),
    (md5('payout_import_2026:f781f7e0-af67-45a8-920a-e12101352eb8:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2025-12-27'::date,'2026-01-09'::date,'2026-01-16'::date,'ach','11201910562','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f781f7e0-af67-45a8-920a-e12101352eb8), split 1/1','System',null),
    (md5('payout_import_2026:dd758f66-41f4-478b-b5dd-ded1a68cd376:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-01-23'::date,'ach','11204588298','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,2200.00,2200.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn dd758f66-41f4-478b-b5dd-ded1a68cd376), split 1/1','System',null),
    (md5('payout_import_2026:23927551-e033-4040-9a96-38cf3aa25126:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-01-29'::date,'ach','11201437967','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2500.00,2500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 23927551-e033-4040-9a96-38cf3aa25126), split 1/1','System',null),
    (md5('payout_import_2026:81b40f8e-d8e5-4f41-96d5-a7574f03ab91:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-01-29'::date,'ach','11197666103','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3250.00,3250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 81b40f8e-d8e5-4f41-96d5-a7574f03ab91), split 1/1','System',null),
    (md5('payout_import_2026:0307bcd3-5223-4e9e-8a1e-47e76ddc71d7:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-02-04'::date,'ach','11205959415','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 0307bcd3-5223-4e9e-8a1e-47e76ddc71d7), split 1/1','System',null),
    (md5('payout_import_2026:164ccc1f-7da3-430c-bda3-bdba8de3beb8:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-02-04'::date,'ach','11203665085','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 164ccc1f-7da3-430c-bda3-bdba8de3beb8), split 1/1','System',null),
    (md5('payout_import_2026:56352d23-1707-4817-8d28-2d8a4f0b7908:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-02-04'::date,'ach','11201902904','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 56352d23-1707-4817-8d28-2d8a4f0b7908), split 1/1','System',null),
    (md5('payout_import_2026:af9d4d82-b7ce-4190-bc90-ad4126375de5:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-02-04'::date,'ach','11205964577','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,200.00,200.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn af9d4d82-b7ce-4190-bc90-ad4126375de5), split 1/1','System',null),
    (md5('payout_import_2026:bdfec357-735c-4f05-a48f-1f79f2f54386:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-02-04'::date,'ach','11203666607','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn bdfec357-735c-4f05-a48f-1f79f2f54386), split 1/1','System',null),
    (md5('payout_import_2026:d2c06330-811e-4769-b2e9-99f20d531beb:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-02-04'::date,'ach','11203677449','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn d2c06330-811e-4769-b2e9-99f20d531beb), split 1/1','System',null),
    (md5('payout_import_2026:70714573-6779-4b2d-a583-06c528903bc3:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-13'::date,'ach','11207387971','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,150.00,150.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 70714573-6779-4b2d-a583-06c528903bc3), split 1/1','System',null),
    (md5('payout_import_2026:3a4e3c43-ab97-4a89-abfa-2e3b7159810a:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-18'::date,'ach','11207794710','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,250.00,250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 3a4e3c43-ab97-4a89-abfa-2e3b7159810a), split 1/1','System',null),
    (md5('payout_import_2026:6e336ab6-c8c7-430e-b283-c80c0ede58bb:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11203677727','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2000.00,2000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 6e336ab6-c8c7-430e-b283-c80c0ede58bb), split 1/1','System',null),
    (md5('payout_import_2026:7e2c684f-2b54-40db-b6ce-8a6516e55221:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11205896415','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 7e2c684f-2b54-40db-b6ce-8a6516e55221), split 1/1','System',null),
    (md5('payout_import_2026:86e5abb0-542e-4d33-8099-e6dc8169bbda:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11205896935','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 86e5abb0-542e-4d33-8099-e6dc8169bbda), split 1/1','System',null),
    (md5('payout_import_2026:af614ea0-42b6-4edd-a5f4-c2ce3ef50b0b:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11205893824','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1750.00,1750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn af614ea0-42b6-4edd-a5f4-c2ce3ef50b0b), split 1/1','System',null),
    (md5('payout_import_2026:c7f2b373-921b-4173-876d-9f2708ae974d:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11203664734','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2250.00,2250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c7f2b373-921b-4173-876d-9f2708ae974d), split 1/1','System',null),
    (md5('payout_import_2026:e531e45b-416f-4fe8-a1d5-cbf68944554b:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11206625823','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,9075.00,9075.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn e531e45b-416f-4fe8-a1d5-cbf68944554b), split 1/1','System',null),
    (md5('payout_import_2026:e9bf9c48-f7d5-4aaf-becd-23bc9e35f71c:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11205968995','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn e9bf9c48-f7d5-4aaf-becd-23bc9e35f71c), split 1/1','System',null),
    (md5('payout_import_2026:f7121cde-411c-4582-8d94-c364dae5088f:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11207391749','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f7121cde-411c-4582-8d94-c364dae5088f), split 1/1','System',null),
    (md5('payout_import_2026:2be39600-b02a-4640-899f-d5b11c81e599:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-02-26'::date,'ach','11207844568','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 2be39600-b02a-4640-899f-d5b11c81e599), split 1/1','System',null),
    (md5('payout_import_2026:bffdc0ee-6bb1-4f04-a0db-a5db71a2b8e9:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-02-26'::date,'ach','11205092024','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2750.00,2750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn bffdc0ee-6bb1-4f04-a0db-a5db71a2b8e9), split 1/1','System',null),
    (md5('payout_import_2026:ee579733-dee5-4359-bb9c-cb5463af3cce:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-02-26'::date,'ach','11205123107','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn ee579733-dee5-4359-bb9c-cb5463af3cce), split 1/1','System',null),
    (md5('payout_import_2026:0381a5df-f945-4046-a0a4-92015ef80629:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-03-04'::date,'ach','11207850570','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 0381a5df-f945-4046-a0a4-92015ef80629), split 1/1','System',null),
    (md5('payout_import_2026:1bd3788e-2331-44ea-aa22-ce989b12ff00:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-03-04'::date,'ach','11207852008','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 1bd3788e-2331-44ea-aa22-ce989b12ff00), split 1/1','System',null),
    (md5('payout_import_2026:b440aa5b-9fb8-4a41-b1d8-3573c0808136:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-03-04'::date,'ach','11205890697','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn b440aa5b-9fb8-4a41-b1d8-3573c0808136), split 1/1','System',null),
    (md5('payout_import_2026:dc4ce15a-a5c3-41fd-b78f-5edac600e3a0:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-03-04'::date,'ach','11207847736','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn dc4ce15a-a5c3-41fd-b78f-5edac600e3a0), split 1/1','System',null),
    (md5('payout_import_2026:df6694a9-7e95-4eb6-ba5e-79f397e8ef0d:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-03-04'::date,'ach','11207853741','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn df6694a9-7e95-4eb6-ba5e-79f397e8ef0d), split 1/1','System',null),
    (md5('payout_import_2026:c826d58e-60ba-4ca5-b82c-a8abada01a53:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-18'::date,'ach','11211541796','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,2900.00,2900.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c826d58e-60ba-4ca5-b82c-a8abada01a53), split 1/1','System',null),
    (md5('payout_import_2026:26c38e44-0774-4274-9f09-932f71fdcd06:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11207846018','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2250.00,2250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 26c38e44-0774-4274-9f09-932f71fdcd06), split 1/1','System',null),
    (md5('payout_import_2026:5905656f-6671-4cce-adef-f33b06da64c7:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11208733753','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 5905656f-6671-4cce-adef-f33b06da64c7), split 1/1','System',null),
    (md5('payout_import_2026:6189cb6e-47bd-46a6-a516-fd736aa03b51:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11209602590','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 6189cb6e-47bd-46a6-a516-fd736aa03b51), split 1/1','System',null),
    (md5('payout_import_2026:6e9d3d1a-1a06-4559-b3d5-5fe395b07723:1/1')::uuid,'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab'::uuid,'edb66e47-b21d-4210-8e58-546cb64f5d63'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11211563697','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 6e9d3d1a-1a06-4559-b3d5-5fe395b07723), split 1/1','System',null),
    (md5('payout_import_2026:a9e3c473-0501-464a-b256-a8d02037723e:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11209604580','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn a9e3c473-0501-464a-b256-a8d02037723e), split 1/1','System',null),
    (md5('payout_import_2026:d06f881c-8317-4bfe-971a-4c8c4389f4c8:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11211554411','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn d06f881c-8317-4bfe-971a-4c8c4389f4c8), split 1/1','System',null),
    (md5('payout_import_2026:dc573bfc-5520-40cb-9718-0412df227636:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11207855957','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2000.00,2000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn dc573bfc-5520-40cb-9718-0412df227636), split 1/1','System',null),
    (md5('payout_import_2026:f03dd019-72e3-4d07-82bd-6b5395bf4255:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11209600364','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f03dd019-72e3-4d07-82bd-6b5395bf4255), split 1/1','System',null),
    (md5('payout_import_2026:f59a6d74-8ec4-4611-88a1-df7e37303408:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11209603207','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f59a6d74-8ec4-4611-88a1-df7e37303408), split 1/1','System',null),
    (md5('payout_import_2026:660a0640-a547-4fa5-9d92-dfc21abc4b42:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-03-31'::date,'ach','11211647568','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 660a0640-a547-4fa5-9d92-dfc21abc4b42), split 1/1','System',null),
    (md5('payout_import_2026:982353fb-a88a-4604-8d25-8fa6411e642c:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-03-31'::date,'ach','11208791338','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 982353fb-a88a-4604-8d25-8fa6411e642c), split 1/1','System',null),
    (md5('payout_import_2026:e2ac4785-5e52-4941-abd9-33cf1deef221:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-03-31'::date,'ach','11208755276','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2750.00,2750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn e2ac4785-5e52-4941-abd9-33cf1deef221), split 1/1','System',null),
    (md5('payout_import_2026:27f683fb-0ac9-4a21-a378-cba434336dc0:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-04-02'::date,'ach','11211653252','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 27f683fb-0ac9-4a21-a378-cba434336dc0), split 1/1','System',null),
    (md5('payout_import_2026:443b76fa-8bfd-4cf4-a46b-1ddc48a6c987:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-04-02'::date,'ach','11209597749','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 443b76fa-8bfd-4cf4-a46b-1ddc48a6c987), split 1/1','System',null),
    (md5('payout_import_2026:54166c0e-7839-492d-9f49-3f1a2d5b393b:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-04-02'::date,'ach','11211655564','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 54166c0e-7839-492d-9f49-3f1a2d5b393b), split 1/1','System',null),
    (md5('payout_import_2026:6d38d351-9e11-4550-a0f0-71b30a6aee13:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-04-02'::date,'ach','11211656526','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 6d38d351-9e11-4550-a0f0-71b30a6aee13), split 1/1','System',null),
    (md5('payout_import_2026:7034dad0-af44-42bb-b3bb-b32dc5633ce6:1/1')::uuid,'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab'::uuid,'edb66e47-b21d-4210-8e58-546cb64f5d63'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-04-02'::date,'ach','11211655109','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 7034dad0-af44-42bb-b3bb-b32dc5633ce6), split 1/1','System',null),
    (md5('payout_import_2026:72397d44-69cd-4118-b5ef-603b4b7bd24d:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-04-02'::date,'ach','11211658679','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 72397d44-69cd-4118-b5ef-603b4b7bd24d), split 1/1','System',null),
    (md5('payout_import_2026:c680fc2e-4327-441d-853b-fe39d128f6e4:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-04-02'::date,'ach','11211656201','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c680fc2e-4327-441d-853b-fe39d128f6e4), split 1/1','System',null),
    (md5('payout_import_2026:42ee9185-6306-4805-a698-e184f240ec11:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11214238839','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,2320.00,2320.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 42ee9185-6306-4805-a698-e184f240ec11), split 1/1','System',null),
    (md5('payout_import_2026:444660c5-1a63-481e-910b-508b3323bb3e:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11211649761','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2050.00,2050.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 444660c5-1a63-481e-910b-508b3323bb3e), split 1/1','System',null),
    (md5('payout_import_2026:5447082d-db95-4a45-808e-3c8cd632a141:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11213566090','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1280.00,1280.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 5447082d-db95-4a45-808e-3c8cd632a141), split 1/1','System',null),
    (md5('payout_import_2026:7ec137b5-643b-4cca-a0a5-7848b02af415:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11213559392','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 7ec137b5-643b-4cca-a0a5-7848b02af415), split 1/1','System',null),
    (md5('payout_import_2026:98f4956b-ed72-4d48-ba6e-cb2470828ed7:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11213567347','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 98f4956b-ed72-4d48-ba6e-cb2470828ed7), split 1/1','System',null),
    (md5('payout_import_2026:abe4fcd9-fad9-4660-963c-422c4d5570d8:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11213114563','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn abe4fcd9-fad9-4660-963c-422c4d5570d8), split 1/1','System',null),
    (md5('payout_import_2026:c0a6b606-f726-48cd-8614-069508e13292:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11213565526','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c0a6b606-f726-48cd-8614-069508e13292), split 1/1','System',null),
    (md5('payout_import_2026:c40d3a2d-fe0c-4270-9f32-e13447817541:1/1')::uuid,'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab'::uuid,'edb66e47-b21d-4210-8e58-546cb64f5d63'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11213564685','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c40d3a2d-fe0c-4270-9f32-e13447817541), split 1/1','System',null),
    (md5('payout_import_2026:ea94cd19-bac8-4c1f-b056-99a784f01ffb:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11213569233','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn ea94cd19-bac8-4c1f-b056-99a784f01ffb), split 1/1','System',null),
    (md5('payout_import_2026:f4fc3087-a0ef-49cd-9409-086a17e41e47:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11211659541','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2000.00,2000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f4fc3087-a0ef-49cd-9409-086a17e41e47), split 1/1','System',null),
    (md5('payout_import_2026:2ced3d2f-5687-4b7a-a8ee-8d1c05e0753d:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-30'::date,'ach','11213154844','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 2ced3d2f-5687-4b7a-a8ee-8d1c05e0753d), split 1/1','System',null),
    (md5('payout_import_2026:4dad1fcf-3428-4d58-a6af-dbe870ee2862:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-30'::date,'ach','11213131813','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2750.00,2750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4dad1fcf-3428-4d58-a6af-dbe870ee2862), split 1/1','System',null),
    (md5('payout_import_2026:f1d57077-180b-4ce9-816f-1b4a409b84c7:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-30'::date,'ach','11215700145','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f1d57077-180b-4ce9-816f-1b4a409b84c7), split 1/1','System',null),
    (md5('payout_import_2026:1ecdf40b-9a0b-427a-9765-89088e62bc10:1/1')::uuid,'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab'::uuid,'edb66e47-b21d-4210-8e58-546cb64f5d63'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-04'::date,'ach','11215703646','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 1ecdf40b-9a0b-427a-9765-89088e62bc10), split 1/1','System',null),
    (md5('payout_import_2026:58e63bf9-f7ed-4324-a66d-8becfb56e66b:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-04'::date,'ach','11215704388','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 58e63bf9-f7ed-4324-a66d-8becfb56e66b), split 1/1','System',null),
    (md5('payout_import_2026:6e8e0006-7d70-4c9b-8464-0ce0ecb524ec:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-04'::date,'ach','11215703842','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 6e8e0006-7d70-4c9b-8464-0ce0ecb524ec), split 1/1','System',null),
    (md5('payout_import_2026:77480747-44bc-4361-a1b0-13ff85ae6a1d:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-04'::date,'ach','11215702165','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 77480747-44bc-4361-a1b0-13ff85ae6a1d), split 1/1','System',null),
    (md5('payout_import_2026:7eff6b63-c8e0-4301-8e03-606217a44e6a:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-04'::date,'ach','11213549169','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 7eff6b63-c8e0-4301-8e03-606217a44e6a), split 1/1','System',null),
    (md5('payout_import_2026:8601b92d-de7b-45f7-b5bb-cb8cd0b34c88:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-04'::date,'ach','11215704613','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 8601b92d-de7b-45f7-b5bb-cb8cd0b34c88), split 1/1','System',null),
    (md5('payout_import_2026:dea5fbb1-5dd3-4bf4-86f8-e9396297b8de:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-04'::date,'ach','11215703565','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn dea5fbb1-5dd3-4bf4-86f8-e9396297b8de), split 1/1','System',null),
    (md5('payout_import_2026:47bb5bb4-3c7e-40cb-9cea-70ae05125790:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-08'::date,'ach','11218616271','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,960.00,960.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 47bb5bb4-3c7e-40cb-9cea-70ae05125790), split 1/1','System',null),
    (md5('payout_import_2026:f78f1c78-d346-45f6-855f-5bc6205075dc:1/1')::uuid,null::uuid,'897d3a2b-7466-4a80-9ecf-e9fcc5162831'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-18'::date,'ach','11219826553','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f78f1c78-d346-45f6-855f-5bc6205075dc), split 1/1','System',null),
    (md5('payout_import_2026:1ffb0b22-293a-484a-9f16-5c7961b01c60:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11217851444','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,800.00,800.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 1ffb0b22-293a-484a-9f16-5c7961b01c60), split 1/1','System',null),
    (md5('payout_import_2026:256a7d14-0671-40cb-b632-685bce610ff4:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11219752728','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,2900.00,2900.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 256a7d14-0671-40cb-b632-685bce610ff4), split 1/1','System',null),
    (md5('payout_import_2026:31ab79b3-bfe3-4552-b5e0-1d2fb51c8b19:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11217851031','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 31ab79b3-bfe3-4552-b5e0-1d2fb51c8b19), split 1/1','System',null),
    (md5('payout_import_2026:4cb86a65-59be-48d4-ac51-5d2e5011863c:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11217850852','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4cb86a65-59be-48d4-ac51-5d2e5011863c), split 1/1','System',null),
    (md5('payout_import_2026:4e3e45b2-ccba-4487-95c5-261d7404a470:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11217295165','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4e3e45b2-ccba-4487-95c5-261d7404a470), split 1/1','System',null),
    (md5('payout_import_2026:5b3af64f-acd9-40e6-9fa8-8f48453652b8:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11215701105','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2250.00,2250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 5b3af64f-acd9-40e6-9fa8-8f48453652b8), split 1/1','System',null),
    (md5('payout_import_2026:63903fd9-9a1d-4c53-8778-bcbb21367417:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11215705711','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2000.00,2000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 63903fd9-9a1d-4c53-8778-bcbb21367417), split 1/1','System',null),
    (md5('payout_import_2026:aad22994-e41f-4485-a5b9-a01c9b92af91:1/1')::uuid,'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab'::uuid,'edb66e47-b21d-4210-8e58-546cb64f5d63'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11217850149','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn aad22994-e41f-4485-a5b9-a01c9b92af91), split 1/1','System',null),
    (md5('payout_import_2026:ab0fb1d1-3306-496c-8d31-0046ab94199c:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11217850438','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn ab0fb1d1-3306-496c-8d31-0046ab94199c), split 1/1','System',null),
    (md5('payout_import_2026:db7aba64-8f39-4f78-8a2b-b4db06505d9d:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11218621968','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1355.00,1355.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn db7aba64-8f39-4f78-8a2b-b4db06505d9d), split 1/1','System',null),
    (md5('payout_import_2026:ad89cc67-2e44-4c43-a2e3-87f0f4c48d62:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-27'::date,'ach','11217327142','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2750.00,2750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn ad89cc67-2e44-4c43-a2e3-87f0f4c48d62), split 1/1','System',null),
    (md5('payout_import_2026:9837e10d-711d-417c-864b-4db4ddcb6379:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-28'::date,'ach','11217363575','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 9837e10d-711d-417c-864b-4db4ddcb6379), split 1/1','System',null),
    (md5('payout_import_2026:1db6f836-23a1-446b-b4fe-7ccfbc3fabbf:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-05-29'::date,'ach','11219949424','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 1db6f836-23a1-446b-b4fe-7ccfbc3fabbf), split 1/1','System',null),
    (md5('payout_import_2026:4c662ae2-8e8c-4d9c-a933-8538486327ca:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-04'::date,'ach','11219951812','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1440.00,1440.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4c662ae2-8e8c-4d9c-a933-8538486327ca), split 1/1','System',null),
    (md5('payout_import_2026:647eec95-e6e2-4062-b7c2-6c78c8b29fcc:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-04'::date,'ach','11219952467','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 647eec95-e6e2-4062-b7c2-6c78c8b29fcc), split 1/1','System',null),
    (md5('payout_import_2026:837665e8-aabf-4e56-a336-aa8b36930e0d:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-04'::date,'ach','11219952360','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 837665e8-aabf-4e56-a336-aa8b36930e0d), split 1/1','System',null),
    (md5('payout_import_2026:95aad705-ced7-4589-a887-889a59c9cb4f:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-04'::date,'ach','11217845306','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 95aad705-ced7-4589-a887-889a59c9cb4f), split 1/1','System',null),
    (md5('payout_import_2026:afbac6b3-05d9-405e-920e-4a33bd4c843b:1/1')::uuid,'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab'::uuid,'edb66e47-b21d-4210-8e58-546cb64f5d63'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-04'::date,'ach','11219953377','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn afbac6b3-05d9-405e-920e-4a33bd4c843b), split 1/1','System',null),
    (md5('payout_import_2026:b8ab21eb-d108-405f-8e19-3c133dccd20b:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-04'::date,'ach','11219953495','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn b8ab21eb-d108-405f-8e19-3c133dccd20b), split 1/1','System',null),
    (md5('payout_import_2026:f43255c4-59c7-4ebd-a214-3c002f68c26d:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-04'::date,'ach','11219952694','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,800.00,800.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f43255c4-59c7-4ebd-a214-3c002f68c26d), split 1/1','System',null),
    (md5('payout_import_2026:54126f09-ff82-42da-89f2-f01b874a20a7:1/1')::uuid,'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab'::uuid,'edb66e47-b21d-4210-8e58-546cb64f5d63'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-08'::date,'ach','11222819756','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,800.00,800.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 54126f09-ff82-42da-89f2-f01b874a20a7), split 1/1','System',null),
    (md5('payout_import_2026:2f0b4686-d4d3-4caf-acd1-840b29024fe7:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11222248468','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 2f0b4686-d4d3-4caf-acd1-840b29024fe7), split 1/1','System',null),
    (md5('payout_import_2026:5443a54b-3d39-4b9a-8b49-089a1548d285:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11219952978','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2000.00,2000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 5443a54b-3d39-4b9a-8b49-089a1548d285), split 1/1','System',null),
    (md5('payout_import_2026:790158a1-8bed-4466-9230-6493431697e1:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11222247853','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 790158a1-8bed-4466-9230-6493431697e1), split 1/1','System',null),
    (md5('payout_import_2026:a42fabe4-fadb-426d-a648-fc586da64ecd:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11223967602','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,2200.00,2200.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn a42fabe4-fadb-426d-a648-fc586da64ecd), split 1/1','System',null),
    (md5('payout_import_2026:ab39ec40-2f2d-401c-96db-8465d20ddfb6:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11222251146','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn ab39ec40-2f2d-401c-96db-8465d20ddfb6), split 1/1','System',null),
    (md5('payout_import_2026:d1df5328-2cf8-4704-b4f4-956d098bcada:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11222241228','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1280.00,1280.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn d1df5328-2cf8-4704-b4f4-956d098bcada), split 1/1','System',null),
    (md5('payout_import_2026:d9fecef9-4c45-4628-9816-e85485185343:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11221432469','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn d9fecef9-4c45-4628-9816-e85485185343), split 1/1','System',null),
    (md5('payout_import_2026:f9997f9d-9da5-468c-a8a2-7eb0742202c6:1/1')::uuid,'ba4a4250-2015-447b-b642-78a6d370e291'::uuid,'91db9c90-eb80-4ed5-9b31-34c4b5528369'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11222248323','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,800.00,800.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f9997f9d-9da5-468c-a8a2-7eb0742202c6), split 1/1','System',null),
    (md5('payout_import_2026:faab788f-ec58-4835-ac12-da0c44e28822:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11219950444','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2250.00,2250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn faab788f-ec58-4835-ac12-da0c44e28822), split 1/1','System',null),
    (md5('payout_import_2026:4556249d-6023-49fe-bc85-4baae15ccf6c:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-06-30'::date,'ach','11220982288','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2750.00,2750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4556249d-6023-49fe-bc85-4baae15ccf6c), split 1/1','System',null),
    (md5('payout_import_2026:a738e140-a8a5-4838-8383-6b31db38b935:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-06-30'::date,'ach','11224031461','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn a738e140-a8a5-4838-8383-6b31db38b935), split 1/1','System',null),
    (md5('payout_import_2026:fce0368a-c853-47ca-be19-dba5c9b5e0f8:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-06-30'::date,'ach','11221144104','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn fce0368a-c853-47ca-be19-dba5c9b5e0f8), split 1/1','System',null),
    (md5('payout_import_2026:121bb522-80f5-48ef-92d5-94a492108219:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-07-02'::date,'ach','11222233247','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 121bb522-80f5-48ef-92d5-94a492108219), split 1/1','System',null),
    (md5('payout_import_2026:4baec778-8a16-4fb5-ab4d-a20736e80972:1/1')::uuid,null::uuid,'af6301bb-478e-4a9f-880b-9eb37a71cbba'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-07-02'::date,'ach','11226393631','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1050.00,1050.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4baec778-8a16-4fb5-ab4d-a20736e80972), split 1/1','System',null),
    (md5('payout_import_2026:4cd74b2e-515e-4802-ba78-0be5b6134d82:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-07-02'::date,'ach','11224036561','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4cd74b2e-515e-4802-ba78-0be5b6134d82), split 1/1','System',null),
    (md5('payout_import_2026:5c6f1246-af9d-4df9-8008-ce51732f893e:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-07-02'::date,'ach','11224042803','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 5c6f1246-af9d-4df9-8008-ce51732f893e), split 1/1','System',null),
    (md5('payout_import_2026:7b37eea3-5b09-4454-b41f-02301be2c21a:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-07-02'::date,'ach','11224042541','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 7b37eea3-5b09-4454-b41f-02301be2c21a), split 1/1','System',null),
    (md5('payout_import_2026:e4ca61f6-71eb-4392-a808-ac9fc38da823:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-07-02'::date,'ach','11224045836','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn e4ca61f6-71eb-4392-a808-ac9fc38da823), split 1/1','System',null),
    (md5('payout_import_2026:4f37a5fe-2c21-4f2e-b962-712e566cc245:1/1')::uuid,null::uuid,'b4623567-0d35-4c8e-82d9-e23dbec1f368'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-16'::date,'ach','11228329288','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2250.00,2250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 4f37a5fe-2c21-4f2e-b962-712e566cc245), split 1/1','System',null),
    (md5('payout_import_2026:07894123-02e2-4f28-963a-8fa07ab243c8:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-17'::date,'ach','11226281019','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 07894123-02e2-4f28-963a-8fa07ab243c8), split 1/1','System',null),
    (md5('payout_import_2026:1cc5bda5-1c48-4f14-9df7-0ef422d0d580:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-17'::date,'ach','11226292594','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 1cc5bda5-1c48-4f14-9df7-0ef422d0d580), split 1/1','System',null),
    (md5('payout_import_2026:484aef49-d917-4e94-9946-a7fac6075a15:1/1')::uuid,null::uuid,'af6301bb-478e-4a9f-880b-9eb37a71cbba'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-17'::date,'ach','11228314842','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1750.00,1750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 484aef49-d917-4e94-9946-a7fac6075a15), split 1/1','System',null),
    (md5('payout_import_2026:49f809d7-f2bd-4fc4-820b-83875141821e:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-17'::date,'ach','11225750153','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 49f809d7-f2bd-4fc4-820b-83875141821e), split 1/1','System',null),
    (md5('payout_import_2026:888a3171-db8d-4987-9fdb-d46cdb0d66a4:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-17'::date,'ach','11224047677','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2000.00,2000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 888a3171-db8d-4987-9fdb-d46cdb0d66a4), split 1/1','System',null),
    (md5('payout_import_2026:c4bab70f-5312-4e96-a47f-3b0485b72c55:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-17'::date,'ach','11226288751','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c4bab70f-5312-4e96-a47f-3b0485b72c55), split 1/1','System',null),
    (md5('payout_import_2026:f6fd0b70-64d4-42d2-a8f4-7991d8c83d0c:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-17'::date,'ach','11226289991','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f6fd0b70-64d4-42d2-a8f4-7991d8c83d0c), split 1/1','System',null),
    (md5('payout_import_2026:91ac9666-4c62-4a94-9ac9-ccc214204a7a:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-21'::date,'ach','11228850973','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,4500.00,4500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 91ac9666-4c62-4a94-9ac9-ccc214204a7a), split 1/1','System',null),
    (md5('payout_import_2026:c06cdbed-227d-4acd-99c6-51b29dbd0393:1/1')::uuid,'58893c82-90c8-43d0-95b0-1badcb6c02d9'::uuid,'4ce5769d-6ea4-4522-8ff5-63688d0f8e5b'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-07-27'::date,'ach','11229604994','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,200.00,200.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c06cdbed-227d-4acd-99c6-51b29dbd0393), split 1/1','System',null),
    (md5('payout_import_2026:c811f7b8-9c03-4602-aa4d-b67f7ed6d5de:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-07-30'::date,'ach','11225792501','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c811f7b8-9c03-4602-aa4d-b67f7ed6d5de), split 1/1','System',null),
    (md5('payout_import_2026:ffc8530b-9038-4a05-bbf7-422e44c3e65c:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-07-30'::date,'ach','11228433105','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn ffc8530b-9038-4a05-bbf7-422e44c3e65c), split 1/1','System',null),
    (md5('payout_import_2026:49f4f360-2322-450f-88ca-e7d83edf906c:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-08-03'::date,'ach','11230618731','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1500.00,1500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 49f4f360-2322-450f-88ca-e7d83edf906c), split 1/1','System',null),
    (md5('payout_import_2026:073909b3-2448-484b-8d1c-0a3d9226f0f2:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-08-04'::date,'ach','11226271418','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 073909b3-2448-484b-8d1c-0a3d9226f0f2), split 1/1','System',null),
    (md5('payout_import_2026:0c94c058-3371-42de-9351-8464b3ab1457:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-08-04'::date,'ach','11228434836','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 0c94c058-3371-42de-9351-8464b3ab1457), split 1/1','System',null),
    (md5('payout_import_2026:365b9f9f-c8fa-451b-a85a-ead5c44de254:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-08-04'::date,'ach','11228436145','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 365b9f9f-c8fa-451b-a85a-ead5c44de254), split 1/1','System',null),
    (md5('payout_import_2026:c72e397e-2f07-4226-b78b-68f1afcba3b3:1/1')::uuid,null::uuid,'af6301bb-478e-4a9f-880b-9eb37a71cbba'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-08-04'::date,'ach','11228437500','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1750.00,1750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c72e397e-2f07-4226-b78b-68f1afcba3b3), split 1/1','System',null),
    (md5('payout_import_2026:d8fbe461-f6da-45ed-8f7f-ac1f30c29669:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-08-04'::date,'ach','11228436062','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1250.00,1250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn d8fbe461-f6da-45ed-8f7f-ac1f30c29669), split 1/1','System',null),
    (md5('payout_import_2026:0a77670b-92ca-4527-9109-ab6bdc08b478:1/1')::uuid,'1a19e582-6834-450a-a33c-3a01a5581353'::uuid,'f5b9a5f3-fcd7-4884-80b5-5ba7bb399f05'::uuid,'LLC-0008',null::uuid,'2026-07-25'::date,'2026-08-07'::date,'2026-08-13'::date,'ach','11232328291','37c81930-fcc9-4630-862e-b00a29c62765'::uuid,160.00,160.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 0a77670b-92ca-4527-9109-ab6bdc08b478), split 1/1','System','{bb65991c-bf6f-47fb-a0d6-da774e34a8fc}'::uuid[]),
    (md5('payout_import_2026:03569331-ac1f-4652-9cfe-978bbd9b02e1:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-07-25'::date,'2026-08-07'::date,'2026-08-19'::date,'ach','11230767480','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,875.00,875.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 03569331-ac1f-4652-9cfe-978bbd9b02e1), split 1/1','System',null),
    (md5('payout_import_2026:0bf35bef-ae6f-4b9a-a82a-da26ad233bb2:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-07-25'::date,'2026-08-07'::date,'2026-08-19'::date,'ach','11228438002','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,2000.00,2000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 0bf35bef-ae6f-4b9a-a82a-da26ad233bb2), split 1/1','System',null),
    (md5('payout_import_2026:915d2445-1326-4497-99b3-0a6fa51f8e9a:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-07-25'::date,'2026-08-07'::date,'2026-08-19'::date,'ach','11230767607','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 915d2445-1326-4497-99b3-0a6fa51f8e9a), split 1/1','System',null),
    (md5('payout_import_2026:98cbbee2-913d-4f9b-a07d-1eec4c5c477c:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-07-25'::date,'2026-08-07'::date,'2026-08-19'::date,'ach','11230020223','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 98cbbee2-913d-4f9b-a07d-1eec4c5c477c), split 1/1','System',null),
    (md5('payout_import_2026:9b7472b7-75b6-4635-a027-e08615503b13:1/1')::uuid,null::uuid,'af6301bb-478e-4a9f-880b-9eb37a71cbba'::uuid,'LLC-0013',null::uuid,'2026-07-25'::date,'2026-08-07'::date,'2026-08-19'::date,'ach','11230769662','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1750.00,1750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 9b7472b7-75b6-4635-a027-e08615503b13), split 1/1','System',null),
    (md5('payout_import_2026:eb60e6ad-a507-456d-9357-c0011ce469a0:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-07-25'::date,'2026-08-07'::date,'2026-08-19'::date,'ach','11230764157','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn eb60e6ad-a507-456d-9357-c0011ce469a0), split 1/1','System',null),
    (md5('payout_import_2026:379ee965-fb8b-45e8-83fa-e1e917ca5fbf:1/1')::uuid,'f1fe972c-4a5f-4b68-979f-8a570bcdf864'::uuid,'dc69dc3c-5703-436a-a083-90ffdabb3e99'::uuid,'LLC-0008',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-08-24'::date,'ach','11233652246','37c81930-fcc9-4630-862e-b00a29c62765'::uuid,2080.00,2080.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 379ee965-fb8b-45e8-83fa-e1e917ca5fbf), split 1/1','System','{90a62452-6eae-469b-802f-109212ca8603,7152bff5-2742-42a6-ad8f-a06fe39439de,a5c2ef1d-1ff2-48ac-8bcc-1dae54604e63,59806393-f03f-4980-b894-3278c6dc390c,abb18520-c9e1-4c9f-8169-6e457af17744,1171f830-dcf2-459f-9915-d228c679f418,34893b4e-9959-4a53-a8c0-84e928ac3f85,591b2d9f-dad0-47a3-ad29-9cda1fbfbb99,0828c832-f049-4f7b-8a9e-a16907847632,8be0af73-e194-4671-8082-25d5101754d5,f594e8aa-3a34-4767-881f-4e4408cdf354,826bf9ce-09de-4c36-b750-c6a254009968,f0b26607-52a9-4186-bb71-1bf5a54e8764}'::uuid[]),
    (md5('payout_import_2026:88d89d5b-d079-44e5-8b21-ccda27f8adeb:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-08-26'::date,'ach','11233871777','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,250.00,250.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 88d89d5b-d079-44e5-8b21-ccda27f8adeb), split 1/1','System',null),
    (md5('payout_import_2026:cb41c28c-91b9-4e2d-b9c3-9745ae1055a6:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-08-26'::date,'ach','11233872151','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,150.00,150.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn cb41c28c-91b9-4e2d-b9c3-9745ae1055a6), split 1/1','System',null),
    (md5('payout_import_2026:7c3a7202-6ef2-42b5-85a2-f7d9a1c5dfed:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-08-27'::date,'ach','11234124411','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,350.00,350.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 7c3a7202-6ef2-42b5-85a2-f7d9a1c5dfed), split 1/1','System',null),
    (md5('payout_import_2026:84acd75a-9b2d-4cd1-8012-99be7bb3e482:1/1')::uuid,'752c2f06-ec34-4185-9fe0-19beb3395254'::uuid,'836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-08-31'::date,'ach','11232923257','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 84acd75a-9b2d-4cd1-8012-99be7bb3e482), split 1/1','System',null),
    (md5('payout_import_2026:9e42650a-bbb0-4b44-bdf8-e2e46cd2032e:1/1')::uuid,null::uuid,'d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-08-31'::date,'ach','11230093395','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 9e42650a-bbb0-4b44-bdf8-e2e46cd2032e), split 1/1','System',null),
    (md5('payout_import_2026:020b58bd-091b-4b09-9ad5-a196000cc995:1/1')::uuid,'482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid,'065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-09-03'::date,'ach','11232924858','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1600.00,1600.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 020b58bd-091b-4b09-9ad5-a196000cc995), split 1/1','System',null),
    (md5('payout_import_2026:46f4298b-67e8-470e-827e-f22dc70c9dae:1/1')::uuid,null::uuid,'0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-09-03'::date,'ach','11232926817','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1850.00,1850.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 46f4298b-67e8-470e-827e-f22dc70c9dae), split 1/1','System',null),
    (md5('payout_import_2026:807f07c3-3558-4f6e-8162-16726d4f17c1:1/1')::uuid,'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid,'11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-09-03'::date,'ach','11232925892','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,795.45,795.45,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 807f07c3-3558-4f6e-8162-16726d4f17c1), split 1/1','System',null),
    (md5('payout_import_2026:98b2f8ec-f844-4e3f-b32a-ca7ccf2115f2:1/1')::uuid,null::uuid,'583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-09-03'::date,'ach','11230761762','08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid,3000.00,3000.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 98b2f8ec-f844-4e3f-b32a-ca7ccf2115f2), split 1/1','System',null),
    (md5('payout_import_2026:fb3d58a3-2ef7-4eb4-a4ce-a9ff7f709cdf:1/1')::uuid,null::uuid,'af6301bb-478e-4a9f-880b-9eb37a71cbba'::uuid,'LLC-0013',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-09-03'::date,'ach','11232927341','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,1750.00,1750.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn fb3d58a3-2ef7-4eb4-a4ce-a9ff7f709cdf), split 1/1','System',null),
    (md5('payout_import_2026:08f20a65-d967-459f-8b85-d1ec5e417aa5:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2025-12-13'::date,'2025-12-26'::date,'2026-01-02'::date,'ach','11200047693','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 08f20a65-d967-459f-8b85-d1ec5e417aa5), split 1/1','System',null),
    (md5('payout_import_2026:5e631e00-2918-4761-a996-40131c0bfb1d:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2025-12-27'::date,'2026-01-09'::date,'2026-01-16'::date,'ach','11201911821','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 5e631e00-2918-4761-a996-40131c0bfb1d), split 1/1','System',null),
    (md5('payout_import_2026:ba5c22d8-aaba-4791-9e43-2a6dd6494a61:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-01-10'::date,'2026-01-23'::date,'2026-02-04'::date,'ach','11203677702','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn ba5c22d8-aaba-4791-9e43-2a6dd6494a61), split 1/1','System',null),
    (md5('payout_import_2026:dfa20bda-411b-464c-8eaf-395652df4d86:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-01-24'::date,'2026-02-06'::date,'2026-02-19'::date,'ach','11205898426','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn dfa20bda-411b-464c-8eaf-395652df4d86), split 1/1','System',null),
    (md5('payout_import_2026:b1c38ce4-e040-493c-bf3a-d1a1f93bda90:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-02-07'::date,'2026-02-20'::date,'2026-03-04'::date,'ach','11207855898','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn b1c38ce4-e040-493c-bf3a-d1a1f93bda90), split 1/1','System',null),
    (md5('payout_import_2026:93c233c9-f9bd-430d-97d1-ade7f0742849:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-02-21'::date,'2026-03-06'::date,'2026-03-19'::date,'ach','11209605054','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 93c233c9-f9bd-430d-97d1-ade7f0742849), split 1/1','System',null),
    (md5('payout_import_2026:8cadec54-90ee-41ca-84fb-7772fdb37d6d:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-03-07'::date,'2026-03-20'::date,'2026-04-02'::date,'ach','11211659489','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 8cadec54-90ee-41ca-84fb-7772fdb37d6d), split 1/1','System',null),
    (md5('payout_import_2026:0319f2de-4c89-4c33-88f4-9ec472947ac0:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-04-04'::date,'2026-04-17'::date,'2026-04-17'::date,'ach','11213572411','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 0319f2de-4c89-4c33-88f4-9ec472947ac0), split 1/1','System',null),
    (md5('payout_import_2026:122c8a1a-d250-4c04-b8e4-725bbbce6884:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-04'::date,'ach','11215705680','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 122c8a1a-d250-4c04-b8e4-725bbbce6884), split 1/1','System',null),
    (md5('payout_import_2026:841bc7ec-a963-4df0-b7d1-1bf1cb640b44:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-05-02'::date,'2026-05-15'::date,'2026-05-19'::date,'ach','11217852804','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 841bc7ec-a963-4df0-b7d1-1bf1cb640b44), split 1/1','System',null),
    (md5('payout_import_2026:d31b8227-be09-4eb0-8509-03570f46b141:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-05-16'::date,'2026-05-29'::date,'2026-06-04'::date,'ach','11219952956','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn d31b8227-be09-4eb0-8509-03570f46b141), split 1/1','System',null),
    (md5('payout_import_2026:71ddbe66-eac3-4a13-b39e-3122224e5616:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-05-30'::date,'2026-06-12'::date,'2026-06-17'::date,'ach','11222253650','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 71ddbe66-eac3-4a13-b39e-3122224e5616), split 1/1','System',null),
    (md5('payout_import_2026:38001b44-9af7-4b4c-b0ec-4057d0776565:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-06-13'::date,'2026-06-26'::date,'2026-07-02'::date,'ach','11224047605','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 38001b44-9af7-4b4c-b0ec-4057d0776565), split 1/1','System',null),
    (md5('payout_import_2026:8bc2b468-de56-49e6-b15f-32199e963324:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-17'::date,'ach','11226295677','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 8bc2b468-de56-49e6-b15f-32199e963324), split 1/1','System',null),
    (md5('payout_import_2026:c93287bb-dcce-4d90-973a-94c714c4c157:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-07-11'::date,'2026-07-24'::date,'2026-08-04'::date,'ach','11228437973','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn c93287bb-dcce-4d90-973a-94c714c4c157), split 1/1','System',null),
    (md5('payout_import_2026:2a339894-fa32-4bb2-8f2f-37eb7c988b3a:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-07-25'::date,'2026-08-07'::date,'2026-08-19'::date,'ach','11230769806','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 2a339894-fa32-4bb2-8f2f-37eb7c988b3a), split 1/1','System',null),
    (md5('payout_import_2026:f7cfe313-b6c8-4905-9ca9-865e4a8470db:1/1')::uuid,null::uuid,'6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013',null::uuid,'2026-08-08'::date,'2026-08-21'::date,'2026-09-03'::date,'ach','11232927419','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,3500.00,3500.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn f7cfe313-b6c8-4905-9ca9-865e4a8470db), split 1/1','System',null),
    (md5('payout_import_2026:b367f11d-bd56-46f0-b276-3892a7582f5b:1/1')::uuid,null::uuid,'8ff96109-64c3-4868-99aa-fe94fd21af2f'::uuid,'LLC-0013',null::uuid,'2026-04-18'::date,'2026-05-01'::date,'2026-05-08'::date,'ach','11218732434','9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid,5400.00,5400.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn b367f11d-bd56-46f0-b276-3892a7582f5b), split 1/1','System',null),
    (md5('payout_import_2026:8ba29adf-b6d1-43eb-a9f6-aefefa7bb07a:1/1')::uuid,null::uuid,'8ff96109-64c3-4868-99aa-fe94fd21af2f'::uuid,'LLC-0008',null::uuid,'2026-06-27'::date,'2026-07-10'::date,'2026-07-16'::date,'ach','11228318981','37c81930-fcc9-4630-862e-b00a29c62765'::uuid,2240.00,2240.00,0,0,'contractor_payout',true,'cleared','manual','2026 bank payout import (bank_txn 8ba29adf-b6d1-43eb-a9f6-aefefa7bb07a), split 1/1','System',null);

    -- Post-checks: anything off rolls this block back.
    select count(*), coalesce(sum(net_amount), 0) into v_n, v_sum
      from public.contractor_payment cp, unnest(v_txns) t
     where position('(bank_txn ' || t || ')' in coalesce(cp.notes, '')) > 0;
    if v_n <> 172 or v_sum <> 349860.45 then
      raise exception 'post-check failed: % rows, total %', v_n, v_sum;
    end if;
    select count(*) into v_k from public.timecard x where x.id = any (v_tc) and x.contractor_payment_id is not null;
    if v_k <> 14 then
      raise exception 'post-check failed: % of 14 time cards linked', v_k;
    end if;
    select count(*) into v_k from public.payout_import_hold h, unnest(h.timecard_ids) c
     where h.id = any (v_holds)
       and not exists (select 1 from public.timecard x where x.id = c and x.contractor_payment_id is not null);
    if v_k <> 0 then
      raise exception 'post-check failed: % hold time card(s) still unlinked', v_k;
    end if;
    raise notice 'payout_import_2026_batch2: inserted % rows, total %, linked 14 time cards', v_n, v_sum;
  exception when others then
    raise warning 'payout_import_2026_batch2 rolled back, nothing changed: %', sqlerrm;
  end;
end
$mig$;
