-- 2026 payouts / 1099: remove 129 double-counted payments. Ids only, no names.
-- Re-running changes nothing. One DO block, all or nothing; on any problem it
-- raises a WARNING, keeps nothing, and never fails the deploy.
--
-- Each pair below is ONE real payment recorded twice: once by the old
-- disbursement backfill (pay batch: method 'other', no check number, no bank
-- account) and once by the check register backfill (method check, check
-- number, bank account, linked to its register row). Same staff, same company,
-- same net amount, pay dates within 10 days, one pay batch line and one
-- register check behind both. Both rows are taxable, so the 1099 report counts
-- the payment twice.
--
-- The pay batch copy is voided; the check copy stays. Checked before writing:
-- the pay batch copy has no time cards, no payout hold, no loan or adjustment,
-- no transport or placement link, no bank allocation and no check register
-- link; both copies have the same net, loan deduction (0) and adjustments (0).
-- The check copy has no home, so the pay batch copy's home is copied to it
-- (only where it is empty), so per-home costs keep the home.
--
-- Left out on purpose (their own questions): one pair where BOTH rows have a
-- bank payment behind them (0b91a3a0), three pairs whose check never cleared
-- the bank (8d4fb599, 332ec9b5, 450a75b1), and the check 1866 pair.
do $d$
declare
  c_tag constant text := 'payouts 1099 dupe pairs';
  n int; s numeric;
begin
  if exists (select 1 from public.contractor_payment where notes like '%(' || c_tag || ')%') then
    raise notice 'payouts dupe pairs: already applied, nothing changed'; return;
  end if;

  create temp table _dp (did uuid primary key, rid uuid unique, amt numeric(12,2), fac uuid) on commit drop;
  insert into _dp values
    ('01b67175-c1d1-48bb-8417-9184e721ebbf'::uuid, '63158f2e-ca38-488b-8d71-6a59310329a6'::uuid, 400.00, 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'::uuid),
    ('0237f32e-4af1-454b-b61e-f705438a00d4'::uuid, 'e52e1043-0aa2-40e0-b69d-4de6af705229'::uuid, 1760.00, 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c'::uuid),
    ('0289455e-2805-441f-9a32-7f89201c6671'::uuid, 'e66859e6-8152-4336-9f56-940da9e4ac53'::uuid, 960.00, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('05772ee5-9d5c-426f-9165-0510eafe9a16'::uuid, '9b18c677-0da1-42b7-8479-8671abdc53fd'::uuid, 1785.00, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('05987472-de03-4100-82f2-0a1cd95a3192'::uuid, '8f542493-99c9-49df-940a-b7c9ad787f84'::uuid, 160.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('0ae866c9-4fbb-4247-ae6a-841fbe8e393d'::uuid, 'cea70a8a-3f5d-4948-8dc8-1fdb01a20247'::uuid, 340.00, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('0b3b97d8-4daf-49de-97dd-2c9153ac9c36'::uuid, 'b20ba1ad-cd35-45ed-be03-ba81d80944d1'::uuid, 400.00, 'e0c26237-b796-4fd8-8a3f-782647bca9ed'::uuid),
    ('0ea591c1-f778-40d5-b3e7-83fdbe193833'::uuid, '578b87dc-5a44-4181-bfc4-42ad5a3d92e3'::uuid, 600.00, 'a07a6cff-9439-43a0-a963-086afda53c75'::uuid),
    ('0fcba648-0238-471c-a1b3-9ef9d3a79e2d'::uuid, 'b390b912-43b6-4a7d-a248-28da861e5a72'::uuid, 289.04, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('121476ed-828b-4051-98a4-46c2def08370'::uuid, '062be553-9c2c-4fbf-bff0-218dbab83bd9'::uuid, 558.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('17de9af1-d012-4c2e-8069-1a62d759d0ad'::uuid, '8f5663bc-57dc-4e1d-80f6-3ff7672c61d2'::uuid, 480.00, 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c'::uuid),
    ('19c6c5fd-d94e-4947-bee9-e0aaa93987e4'::uuid, '0fb37a19-e0cc-42d3-8830-fd53b8466cd3'::uuid, 1042.50, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('1bc0ac9b-6749-4c1b-9c09-757e4bc6898b'::uuid, '8360cf4d-5579-4392-b85a-5b05ec0b0cbc'::uuid, 160.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('1bcb0c4e-e544-41e1-83e8-14de4eafbab6'::uuid, '7a46a435-6751-4b1e-9fde-f849f79bb7d8'::uuid, 160.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('1ce81560-f441-42b4-86fc-57b15f0dc8bc'::uuid, '543b99e9-c7ed-46a5-b5e9-6af519b3de28'::uuid, 510.00, '0d81c832-0670-42ca-9380-7f64c5b2ebb2'::uuid),
    ('1d232ac3-53cc-478f-a8a5-358ab72db570'::uuid, '08aaba7f-056a-4cf5-aceb-216c3972749e'::uuid, 510.00, '0d81c832-0670-42ca-9380-7f64c5b2ebb2'::uuid),
    ('1fa6ea8c-b203-407f-8d9a-35407b373781'::uuid, '99aa1e31-0e99-4acd-84e6-89f851e706f8'::uuid, 136.02, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('21265b7b-5be5-445d-ac02-71759c429f78'::uuid, 'f2d5c414-ebb3-4673-9ed9-799865043895'::uuid, 1600.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('21776a00-14d5-401e-aba2-d6405de739e5'::uuid, '6226ca22-58a6-4f91-b56c-f046647d663d'::uuid, 320.00, '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61'::uuid),
    ('21dfe20f-50a6-439d-8a84-f0d0d9e6e224'::uuid, '6765b2ae-2ea2-49f1-a26d-4b08ea7d1042'::uuid, 1200.00, 'e0c26237-b796-4fd8-8a3f-782647bca9ed'::uuid),
    ('23a0ae8d-93eb-4fb8-ad52-a6254220a99b'::uuid, '8ad9852b-5647-4efe-bd2b-069954d9a53e'::uuid, 1600.00, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('264667ec-ef50-4b1d-a089-e5b644cbd47d'::uuid, '922e7322-3173-4c8d-9901-55a66ff89b5e'::uuid, 960.00, '2e08ac8e-735f-421e-a2ed-3ee02fe905a7'::uuid),
    ('27a4139e-5e71-4576-80f6-4aab6c8d6af7'::uuid, '748be385-a671-407b-be71-5f329cdca102'::uuid, 2240.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('2876cc33-d66d-407f-9213-f32c05b22b72'::uuid, '2f2c3297-6e49-41c1-9853-7126c7d032f3'::uuid, 320.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('2b8a5a78-798a-4a91-ad16-14a7c63d64c1'::uuid, '23f26140-9784-426e-8148-559234303651'::uuid, 640.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('2bc592a7-5269-4c95-be99-050f2df39302'::uuid, 'c87b0f86-146f-4e10-a198-4018e94eed49'::uuid, 160.00, '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61'::uuid),
    ('2fa8c2b0-5183-4d2f-bd1b-f1fd19991d86'::uuid, 'ba9baff1-c1f9-41a3-94d8-bf476fac9954'::uuid, 160.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('30865197-17f2-421d-9829-f46989139b1d'::uuid, 'c6a7cf8e-c1c7-4ed6-99d2-d5bd114d6744'::uuid, 480.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('3362f795-fe0f-45bb-9646-f2b8fe39b1fe'::uuid, '9ec3a1c4-74f0-422e-b6dd-6e9e20fafba1'::uuid, 560.00, '4f7a2623-9014-45c4-b5d0-11dab8ad4d23'::uuid),
    ('33ac05a2-2f19-4bd8-8a83-1477217f547d'::uuid, 'd75a4ef4-c305-467c-ba2b-d6aee959cea2'::uuid, 340.00, '5244396a-034c-42e9-b09c-8fa7cb780dc8'::uuid),
    ('3524d13d-919f-4912-9279-cfa902aecc8b'::uuid, 'e81d75d9-2c1a-4150-a0ff-79d84686c570'::uuid, 960.00, '4f7a2623-9014-45c4-b5d0-11dab8ad4d23'::uuid),
    ('383f6f0e-3384-4fbf-a188-1a7de0c91148'::uuid, '2678d92e-8317-44cd-985d-e8d6cbed2c09'::uuid, 510.00, '5244396a-034c-42e9-b09c-8fa7cb780dc8'::uuid),
    ('3e376a0d-7113-4fc7-a719-c818e51d8fb6'::uuid, '1b36ff08-24cb-4944-bc91-800e55aabcf9'::uuid, 680.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('3ec72696-1b8e-47e0-a8e7-3b7692d02b54'::uuid, '2fd7238b-6c82-4194-b63c-0d8b93f29248'::uuid, 1900.00, 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f'::uuid),
    ('3fcfb35b-032f-4e00-90b9-6af6ac813226'::uuid, '47e913e2-7808-4aec-b7b8-97201ca0971c'::uuid, 1440.00, 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c'::uuid),
    ('409bdad0-89e8-42ca-bd80-e9b5da30f780'::uuid, '4346a420-24b6-4284-a866-677a2600664f'::uuid, 960.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('41223079-d6a8-4844-af3f-250418f2a826'::uuid, '494a593c-af20-479a-b1ed-32042c28a924'::uuid, 510.00, 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f'::uuid),
    ('438622f5-9818-4004-8344-9a8bd02b2cce'::uuid, '6f27ca15-9e62-4ee6-99f9-68d1c6bd2b70'::uuid, 480.00, 'e0c26237-b796-4fd8-8a3f-782647bca9ed'::uuid),
    ('458f58e2-76d4-4424-8aa7-c96dc37f2b60'::uuid, 'b0a9cdcb-8b05-4ec1-a603-cee281da51f8'::uuid, 1600.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('4c686efb-e0d7-4f80-b5f0-aa19201b9652'::uuid, '2449de78-6fab-46e7-ac1e-d584000048e0'::uuid, 1280.00, '5244396a-034c-42e9-b09c-8fa7cb780dc8'::uuid),
    ('511820c2-0e91-4261-8c09-c954a250ed6c'::uuid, '2b7bdd51-bda6-479f-ac12-4caef4b1c8f2'::uuid, 640.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('512d6297-d100-4ea7-9999-bcff4de158c0'::uuid, '9cd5699d-c234-43d9-b2bc-5fbc5ad77e69'::uuid, 480.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('54bfdbc1-bf83-4fdb-b1f1-40907a35955b'::uuid, 'ade878b5-d91e-491f-a192-d6f0bf03b251'::uuid, 386.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('56f320d8-a487-4da9-bbbf-eaf2e2d26315'::uuid, '7325db51-fec7-4798-81ba-f54f621109f4'::uuid, 1710.00, '33adb4fb-e4ef-465a-8483-41d81a08410a'::uuid),
    ('5be1b401-e5f2-4e36-98e1-21395363f258'::uuid, '20841e0f-981f-49e5-a081-90085276a8c4'::uuid, 800.00, 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'::uuid),
    ('5d4b1ca5-7420-4d37-a9e9-4eaf29ddfdbb'::uuid, '69b80626-89a5-426b-8826-80da49651290'::uuid, 160.00, 'e0c26237-b796-4fd8-8a3f-782647bca9ed'::uuid),
    ('5db56256-b8b6-4127-a044-16652bea3dbe'::uuid, 'dff6c840-b821-454c-a760-54ee59d667c0'::uuid, 923.71, '33adb4fb-e4ef-465a-8483-41d81a08410a'::uuid),
    ('5f2da54b-0df8-4b4e-bd93-7bb462457300'::uuid, 'cb90f427-7cde-4c89-a723-68ead057e0ff'::uuid, 340.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('60cf3ad7-41c2-4583-b066-a7242a3657e7'::uuid, '65759cdb-e181-4dd0-b54c-e8c27f050b3c'::uuid, 800.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('62c8dc48-dbcc-420d-a352-611e0896b64c'::uuid, '430d5a59-d01d-4e40-a950-c63e28bd68fe'::uuid, 960.00, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('683b09bc-2e68-4064-9ab9-149803f32736'::uuid, '5e4f71ea-72cf-41af-900f-b479393c931a'::uuid, 600.00, 'a07a6cff-9439-43a0-a963-086afda53c75'::uuid),
    ('6e58e06e-1faf-4b05-bceb-834b7527bb69'::uuid, 'f61dfe2b-c44c-4919-962f-9ff4419be0ae'::uuid, 320.00, 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f'::uuid),
    ('6f125feb-a708-4279-9bef-0a3ea2fe2f08'::uuid, '5c78a03a-a5b2-46be-99b5-6cb07179d11f'::uuid, 480.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('72d38630-0971-4fb3-9911-78c285609ade'::uuid, 'c8b4e567-0654-4df1-98c5-535098fb3e2e'::uuid, 1710.00, 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'::uuid),
    ('7423e618-a894-4d1d-b6e6-0387820af1ef'::uuid, '74f0d42b-2cd3-4830-923e-fe874bb3094d'::uuid, 2240.00, 'df1ccc79-5604-445d-b804-bdac3b56adc7'::uuid),
    ('74684e2c-cc8e-4748-be6f-9b93801f128e'::uuid, '5077f06d-1bf6-42fa-9dd6-70fc68d5f6b2'::uuid, 760.00, 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f'::uuid),
    ('76d5849c-a216-4e09-8f26-4a38c41296d0'::uuid, 'a8777f62-cd59-4f82-889c-073ebb15fa63'::uuid, 160.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('7a4c182d-7fb4-4667-b685-25881bea8236'::uuid, '3294abc6-7c63-4556-8136-9876d3516130'::uuid, 1920.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('7acb51d3-474a-409b-ba4d-5b0792a30ed2'::uuid, '428ef801-be90-4d3e-84ba-ebf2ba429ed5'::uuid, 1920.00, 'df1ccc79-5604-445d-b804-bdac3b56adc7'::uuid),
    ('7b5ea203-6846-4846-bcae-feceb3e0f53b'::uuid, 'ee3f4539-571b-4d69-bae6-1332667faac0'::uuid, 720.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('7cb78293-0e7c-4169-bcf6-6ab43ed7253b'::uuid, 'ec13a7c9-fc5f-438e-9e3c-81bbdbea6410'::uuid, 160.00, '19cab6ac-b9bc-4880-9b58-ece28b0a1fe5'::uuid),
    ('7eb4aec0-b413-4a72-8f0c-8f3a0ef5e192'::uuid, '4272810c-2bfe-4cea-96c4-fdf27cfb23f0'::uuid, 840.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('81a80a8f-de91-47f8-a3ca-3528537e9a3d'::uuid, '93353a62-4147-4179-89bd-bf4d2b8d83df'::uuid, 1920.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('83464893-642b-4183-b1d0-985c927b4f0d'::uuid, '49bad692-f96a-449a-9386-75be57e52ba7'::uuid, 960.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('85c03a80-8fef-410d-97f0-45cd8fc764ac'::uuid, '84ae5fad-764e-48be-ad11-13fecc8cb319'::uuid, 170.00, 'a07a6cff-9439-43a0-a963-086afda53c75'::uuid),
    ('87c1b1c4-e8fc-4a0a-99f5-2c0c3d9def1f'::uuid, 'f5921304-82f8-41f0-8ee1-247f26a713e8'::uuid, 320.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('8aac30a5-3276-4f1e-a799-49ffcd8c267a'::uuid, '3f5b84d3-7d78-424a-8f05-9475d75e67b8'::uuid, 180.00, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('8ba4bc6e-d5e5-4f0b-9036-b3aaafef6895'::uuid, '947f1770-1dcb-4610-a702-3fad01877444'::uuid, 160.00, '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61'::uuid),
    ('8d5b09c6-a85c-4710-957c-c9d979d34e0b'::uuid, '4506965b-b3dd-4b0d-bf51-2991fa53d8b8'::uuid, 320.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('9067a8bd-862a-4ee2-bf14-2ff58743a7a8'::uuid, '47b55460-ec2c-4c29-affc-c99fcc7afbdf'::uuid, 160.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('92e75089-b685-4e33-98e1-ce47d4f8e60b'::uuid, '65b33581-d4ac-4f67-9a4f-6d7eadd159a2'::uuid, 480.00, 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c'::uuid),
    ('958d29a6-55de-454c-a1d0-a5a44e5de43d'::uuid, 'd3ea579e-ca4c-4833-a5bf-676d2de8094c'::uuid, 320.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('9743526f-c6ed-4240-82d9-f8300efc2c2e'::uuid, 'c85240cc-3c03-48d0-86c3-717b73d3e0c7'::uuid, 1412.05, '33adb4fb-e4ef-465a-8483-41d81a08410a'::uuid),
    ('989afc47-1f6b-4066-9be9-aef1274f59cc'::uuid, '078c5675-ac6a-4be1-809a-de92b58dfa56'::uuid, 180.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('98d15210-e3b3-45f6-8a04-90ba3f2d0ad3'::uuid, 'c6580a96-303f-4ef4-80f9-a3db08229e4a'::uuid, 2240.00, 'ebf47aef-5504-4508-885a-2b23a82b0018'::uuid),
    ('9bbdf006-b9a0-48c6-9c85-370bd8389b70'::uuid, 'ee5548bd-5ceb-4385-91ef-34b88a300a2b'::uuid, 297.98, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('9cc2ba72-c5cd-4268-9cb0-767c699aa27e'::uuid, '9f9e0f90-a57f-4896-b0ab-89a89e440ac9'::uuid, 1600.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('9e5cad4c-8935-48a0-88d7-7e36ffce4734'::uuid, 'cfc384ac-e39c-404a-a52b-e7355b65cf26'::uuid, 480.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('9f508712-8138-4de4-9612-14efbe04b2ae'::uuid, '195452ef-223a-4793-8043-b05a8d11c090'::uuid, 320.00, '4f7a2623-9014-45c4-b5d0-11dab8ad4d23'::uuid),
    ('a398d62f-037f-4db7-b97c-3ec481207129'::uuid, 'a0e1ed2f-c91a-47c1-a224-54d142f99f18'::uuid, 180.00, '0df788e6-131c-4e3e-bbec-31ba29c43026'::uuid),
    ('a449af76-c75c-493e-83da-bbb738536bc8'::uuid, '33a1e70c-2335-4d62-beaa-0f3f2f11b395'::uuid, 452.03, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('a7308a23-144a-442a-8ca3-5a28cc370d3d'::uuid, '375127bc-f35b-443f-94a8-020dd4631d8a'::uuid, 160.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('a762102b-e388-4e6f-a8df-9459031a42d5'::uuid, 'c340428f-a394-41d5-823b-700610e3eda2'::uuid, 1245.06, 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c'::uuid),
    ('a7931d5a-4447-4857-b003-d72649320526'::uuid, 'd4145c7f-bbb4-446f-aaea-72c0a620c072'::uuid, 950.00, 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'::uuid),
    ('a8de3e67-98c2-43af-b084-fa17e06ed347'::uuid, '9edb0645-6611-473c-b27e-47dfff3aa1ca'::uuid, 160.00, '4f7a2623-9014-45c4-b5d0-11dab8ad4d23'::uuid),
    ('a9893634-244d-4548-8078-82e80fc2cea0'::uuid, 'c5aec828-947d-4d80-af6b-58f52e5f5489'::uuid, 1760.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('adcb936b-064c-4537-b701-2ae0c34da5ec'::uuid, '3a165603-cdb5-40b9-a012-f62a9c55b2ed'::uuid, 1120.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('b07727f4-ef9e-41dc-be46-2e7ac989c0fb'::uuid, '4837c678-9af4-47df-b511-28a86518d11c'::uuid, 132.00, 'e0c26237-b796-4fd8-8a3f-782647bca9ed'::uuid),
    ('b3539f8a-6ee5-4713-8483-f9eba907ceaf'::uuid, 'c5fc5e2b-0ed6-4dff-b097-18bddac4bfec'::uuid, 2800.00, '221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc'::uuid),
    ('b407b4d6-eb26-49b9-93b3-098cae9e7497'::uuid, '7922c264-7441-4e72-8fb0-02b99f3e3971'::uuid, 800.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('b7652634-0392-458f-918a-2965ff193194'::uuid, 'b4760117-e6bd-41c2-ae74-c59f06ef8280'::uuid, 833.00, '0d81c832-0670-42ca-9380-7f64c5b2ebb2'::uuid),
    ('b7ca5cef-bede-4921-86d8-4fb94e4b7999'::uuid, '4f97fdf8-5032-4569-9f03-5e6c5b68c7d7'::uuid, 640.00, 'a07a6cff-9439-43a0-a963-086afda53c75'::uuid),
    ('b834ac4b-8fbe-4347-9146-f98ff62badf9'::uuid, '0a9d7b11-9654-4f56-82f9-4e559949a9aa'::uuid, 480.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('b9259a6c-2bef-456f-a249-7b3fba425f20'::uuid, 'f30a020e-4d58-4492-9a0b-d8fc90fcdfbf'::uuid, 1330.00, 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'::uuid),
    ('b9a8e32c-5aa0-44ce-a2a5-7b8635df9481'::uuid, '6c6fce1e-5ed5-472e-b287-9b3ced85586c'::uuid, 1760.00, 'e0c26237-b796-4fd8-8a3f-782647bca9ed'::uuid),
    ('baa997a2-5e05-463a-8f70-dad99b17c712'::uuid, '64e53dd8-151c-4866-ab52-a637fa32a17f'::uuid, 320.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('bcfc7e62-665a-461d-affb-2960c1c70487'::uuid, '46176cf5-948a-4ed3-87cf-e86a2cb5b349'::uuid, 2080.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('c1ae5199-9587-4604-bb25-34dfaa6d7148'::uuid, '7d21df8b-7ff9-4646-91ce-1fd225bb1e96'::uuid, 1440.00, 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'::uuid),
    ('c27a3ba8-8168-491a-b731-45207eff732f'::uuid, 'd99d4d8b-cd73-4ed6-bef5-ff54b6c17f5c'::uuid, 2240.00, 'df1ccc79-5604-445d-b804-bdac3b56adc7'::uuid),
    ('c40654b3-21f1-41d9-b67c-79cde51de27b'::uuid, 'ca896978-157a-4932-b4cd-cc5b8e99f799'::uuid, 720.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('c57e8efe-afa4-476b-ab4c-68498c154358'::uuid, '1e2f6d6d-c699-43e8-b949-32ffb7a5ad28'::uuid, 160.00, 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f'::uuid),
    ('c697e99f-20e0-413a-84a1-ac9f74826b29'::uuid, 'f32bd60c-2ca7-46df-a62f-0ea493b97da5'::uuid, 480.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('c8227b18-a243-4465-82d7-76667d845a3a'::uuid, '7cac3c6d-1141-4f97-9510-8de6ab96b1b3'::uuid, 320.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('c8822236-3630-47fd-9a85-981ad15700f0'::uuid, '80eab53f-775d-456c-9130-966d237cb646'::uuid, 480.00, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('cc3efc16-8b0a-4c16-8e14-d062d67a9efe'::uuid, '52eea4ed-f124-45f4-ae26-be278d40e935'::uuid, 320.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('d047ff2c-c99a-40a6-b490-7ce1db9f8e18'::uuid, 'c93306f9-f464-4da6-bf2a-7990c00e51bc'::uuid, 950.00, '33adb4fb-e4ef-465a-8483-41d81a08410a'::uuid),
    ('d059eada-b9db-4e12-9ca3-7edaa412af23'::uuid, '2369b37a-70c9-4b11-9e38-4738377dceac'::uuid, 720.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('d14f3584-28ac-47b7-8ca3-8762ecfcddd9'::uuid, 'bcdf8ee2-c3a1-458e-8a06-5d5a445d609b'::uuid, 320.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('d1b88ea6-ba5c-4ef1-8b80-7be9423cdad1'::uuid, 'cd258b78-2f3a-4647-8ab4-ce401fda2697'::uuid, 1600.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('d1e4a7c7-8ad6-49c0-bebc-116fff125cf1'::uuid, '85cb1271-034e-494c-97f8-411908a84733'::uuid, 1600.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('d5b766fe-d25e-49cc-b0b3-fbcd2b4366a4'::uuid, 'f5f98030-3a17-4451-9a52-444cff49da9b'::uuid, 320.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('d7a115a9-68b2-4cfc-8cc8-5565444bed4a'::uuid, '0305c213-eff2-4f08-a7a8-30d9e82150b0'::uuid, 510.00, 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f'::uuid),
    ('d940c25d-00eb-43bd-9c93-bb87e4fc9f1b'::uuid, 'd68d7a67-2462-4ebd-a480-183f84579e53'::uuid, 1440.00, '33adb4fb-e4ef-465a-8483-41d81a08410a'::uuid),
    ('da83fdbf-f3b2-4835-8052-ac07a5a74984'::uuid, 'd460d968-c994-40d1-8a65-831974295a0e'::uuid, 2240.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('df441e5f-cfb0-4eb1-9449-8a25ec2d4c47'::uuid, '448e13f5-a6a0-4760-8810-de23ad69bd4d'::uuid, 480.00, 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c'::uuid),
    ('df7833a8-4a7a-4603-a947-5dd3ae6e1c3d'::uuid, 'da370e5f-c760-42fc-a975-bebe74e999d4'::uuid, 160.00, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('e1fe5127-7ea5-4b18-a3d7-14a730fa7f1a'::uuid, '0ef887eb-d4e5-471c-aea7-cbd859dcc6ed'::uuid, 160.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('e3d70794-efd2-4b63-ac4b-e2849e9888bc'::uuid, '35774a6e-5e6d-4e5a-8037-3dc2dd8427a4'::uuid, 400.00, '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61'::uuid),
    ('e3ec874e-bd91-41f1-aa76-56c3d67cccf5'::uuid, '6cf2e9c9-1a68-40bb-b7a7-0930a6cd015e'::uuid, 1600.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('e58ec7d8-c523-4aa2-8a73-f066da8aec72'::uuid, 'ced81cb0-5e7d-47dd-b708-2a31692f8d5e'::uuid, 800.00, 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'::uuid),
    ('e64d2684-34f4-4c80-8f90-724cf9b00c47'::uuid, 'c42da725-01e8-4def-b5ab-f2b931e0f7ed'::uuid, 1280.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('e9563f48-e2ea-419d-8753-5811d2579425'::uuid, '1d997650-2ef6-43da-a461-1a25667a7e55'::uuid, 800.00, '33adb4fb-e4ef-465a-8483-41d81a08410a'::uuid),
    ('ebcc3b7d-8295-4dd2-ba8a-4ea4b11bb73e'::uuid, 'dbf3cb5c-4fe4-4627-ab85-8d85a9383e82'::uuid, 626.06, '9dc95263-0e93-4909-ac53-c881b802c542'::uuid),
    ('ec706bf3-fb69-469a-8393-6331aa1fa734'::uuid, 'd03625c7-eeb6-4abd-ba9a-51652fc1a086'::uuid, 1600.00, '73b2db90-3961-4e3e-9df7-3289eb0c9412'::uuid),
    ('ef6d5ef1-0a6a-4313-81a1-6a77c7f70cc6'::uuid, 'd8e6083f-2d75-4936-9ebe-b968df1efc1a'::uuid, 320.00, 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'::uuid),
    ('fa8ce97d-bee8-40cf-a08b-4697fd36fdce'::uuid, 'ef6054d3-e8f3-41d4-8b06-c77bbdba3c96'::uuid, 960.00, 'ba9443d6-b22f-49b7-ad5f-33029cc39e7c'::uuid),
    ('fb6e32ca-6a96-41e6-8710-7bd271596dd8'::uuid, '92694cfc-899c-45bc-b5f5-265da4938f29'::uuid, 380.00, '383e4806-a2bf-4a24-8ec8-0742db9f2762'::uuid),
    ('fb7fa66f-697f-4a1d-b43e-5079d9923b0c'::uuid, '8945d4f4-4077-48fa-9fa4-98a479382b84'::uuid, 240.00, '479f5fa0-b084-4488-9a04-75c1a29e30af'::uuid),
    ('fbb3ea9c-3fb2-44ba-a046-00621cdead73'::uuid, '382e5d8e-8dd9-424c-b7cf-44144cbf31f1'::uuid, 480.00, '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61'::uuid);

  select count(*), sum(amt) into n, s from _dp;
  if n <> 129 or s <> 105048.45 then raise exception 'plan list changed (% rows, %)', n, s; end if;

  -- preconditions: every pair exactly as planned
  select count(*) into n
    from _dp p
    join public.contractor_payment d on d.id = p.did
    join public.contractor_payment r on r.id = p.rid
   where d.status = 'recorded' and d.source = 'disbursement_backfill' and d.taxable_1099
     and d.method = 'other' and d.reference is null and d.bank_account_id is null and d.check_register_id is null
     and d.net_amount = p.amt and d.facility_id = p.fac
     and coalesce(d.loan_deduction, 0) = 0 and coalesce(d.adjustments_total, 0) = 0
     and d.loan_id is null and d.loan_installment_id is null
     and coalesce(cardinality(d.covered_timecard_ids), 0) = 0 and coalesce(cardinality(d.applied_adjustment_ids), 0) = 0
     and d.transport_ride_ids is null
     and r.status = 'recorded' and r.source = 'check_register_backfill' and r.taxable_1099
     and r.method = 'check' and r.reference is not null and r.check_register_id is not null
     and r.staff_id = d.staff_id and r.llc_id = d.llc_id and r.net_amount = d.net_amount
     and coalesce(r.loan_deduction, 0) = 0 and coalesce(r.adjustments_total, 0) = 0
     and r.payment_type = d.payment_type and abs(r.pay_date - d.pay_date) <= 10;
  if n <> 129 then raise exception 'pairs are not as planned (% of 129)', n; end if;

  -- nothing points at a pay batch copy
  if exists (select 1 from public.timecard t join _dp p on t.contractor_payment_id = p.did)
     or exists (select 1 from public.disbursement_entry e join _dp p on e.contractor_payment_id = p.did)
     or exists (select 1 from public.resident_transportation t join _dp p on t.contractor_payment_id = p.did)
     or exists (select 1 from public.placement_payout_payment t join _dp p on t.contractor_payment_id = p.did)
     or exists (select 1 from public.placement_payout_line t join _dp p on t.contractor_payment_id = p.did)
     or exists (select 1 from public.placement_company_item t join _dp p on t.contractor_payment_id = p.did)
     or exists (select 1 from public.bed_lease_payout_obligation t join _dp p on t.payout_payment_id = p.did)
     or exists (select 1 from public.transaction_allocation a join _dp p on a.notes like '%' || p.did::text || '%')
  then
    raise exception 'a pay batch copy is linked to something';
  end if;

  -- 1. the check copy takes the home where it has none
  update public.contractor_payment r
     set facility_id = p.fac
    from _dp p
   where r.id = p.rid and r.facility_id is null;

  -- 2. void the pay batch copy
  update public.contractor_payment d
     set status = 'voided',
         notes = btrim(coalesce(d.notes, '') || ' | Voided: the same payment is recorded as check '
                 || r.reference || ' (payment ' || p.rid::text || '); kept once for the 1099 (' || c_tag || ')')
    from _dp p
    join public.contractor_payment r on r.id = p.rid
   where d.id = p.did;
  update public.contractor_payment r
     set notes = btrim(coalesce(r.notes, '') || ' | Duplicate pay batch record ' || p.did::text
                 || ' voided; this check is the payment (' || c_tag || ')')
    from _dp p
   where r.id = p.rid;

  -- post-checks
  select count(*), sum(d.net_amount) into n, s
    from _dp p join public.contractor_payment d on d.id = p.did
   where d.status = 'voided';
  if n <> 129 or s <> 105048.45 then raise exception 'post-check voided failed (%, %)', n, s; end if;
  select count(*) into n
    from _dp p join public.contractor_payment r on r.id = p.rid
   where r.status = 'recorded' and r.facility_id = p.fac;
  if n <> 129 then raise exception 'post-check kept rows failed (%)', n; end if;
  raise notice 'payouts dupe pairs: 129 pay batch copies voided ($105,048.45), check copies kept';
exception when others then
  raise warning 'payouts dupe pairs: stopped (%), nothing was kept', sqlerrm;
end
$d$;
