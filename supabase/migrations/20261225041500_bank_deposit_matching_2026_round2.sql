-- 2026 deposit matching, round 2 (Jan 1 - Oct 31 2026), reviewed set.
-- 134 bank deposits matched to 142 existing CRM payments, total 459861.19.
-- Round 1 was 20261222161100. Same effect as the Deposit Matching screen: each deposit
-- goes through public.reconcile_deposit_to_payments__impl (the function the screen's RPC
-- calls), which links the payments (accounting_payment.bank_transaction_id) and marks the
-- deposit reconciled. Reverse one with public.unreconcile_deposit(id).
-- Rules: Bill.com reference equals the payment reference; or the only open payment of that
-- exact amount in the same company within 5 days (optionally with the resident's last name
-- in the bank line); or payments split over several invoices that add up exactly.
-- Guarded: a deposit is skipped (WARNING, nothing written for it) unless it is still an
-- unmatched pending credit of the same amount in the same LLC with no coding lines, and
-- every payment is still unlinked, live, not cash-not-deposited and in that LLC. The
-- function then re-checks everything and that the payments sum to the deposit. Each
-- deposit is its own sub-transaction; a failure never stops the deploy. No invoice or
-- payment amount, status or balance is changed. Proposals were checked by an independent
-- reviewer (PASS); ids only, no names. Re-running matches nothing new.
do $mig$
declare
  v_plan jsonb := $plan$[
{"d": "91e3b8ba-c9a6-4559-8953-476dc06717cc", "p": ["1a525846-5587-4089-9899-ffeab29ec812"], "a": "2027", "l": "LLC-0005"},
{"d": "3ccfce53-c299-4385-926f-ae460998dde7", "p": ["61723436-49f6-4963-8ca4-d1c2bfe462af"], "a": "4864.8", "l": "LLC-0003"},
{"d": "693280a8-014b-43a1-b506-8697285f4a7e", "p": ["6baa9d64-9a95-4806-8bfe-1427412e594b"], "a": "1824.3", "l": "LLC-0003"},
{"d": "7eda9b72-2d6c-4da7-9b18-7a55fc93735e", "p": ["23187ee3-677a-4aa1-9ad6-41b8a0bc58f0"], "a": "2635.1", "l": "LLC-0003"},
{"d": "abf1471e-ccb7-4f75-a96f-6e76e1691ba9", "p": ["0b934a62-598e-49b5-b3ed-31bb06fd9176"], "a": "1418.9", "l": "LLC-0003"},
{"d": "a4a1705d-1a08-4224-b095-0ef33035fd69", "p": ["048927bc-aaea-415b-8202-de88aa2f2ddf"], "a": "4500", "l": "LLC-0004"},
{"d": "b6a43e98-5e86-449b-a638-a33119fd9931", "p": ["071ef921-0a61-41fd-8570-3aed9e993200"], "a": "6200", "l": "LLC-0004"},
{"d": "4935cda7-d62f-4811-831b-accf1c07e81d", "p": ["e75f0dd9-999f-468e-8362-384a73134932"], "a": "2610", "l": "LLC-0001"},
{"d": "6ac99a40-5899-468b-864b-7eeba0cd15ae", "p": ["8b44d275-29d2-4c06-8995-de0cab64afa8"], "a": "1475.61", "l": "LLC-0012"},
{"d": "c37e8f1e-efec-4725-be09-34a26ac07734", "p": ["bfdf017a-52d3-4231-9e5b-aa11f604e93d"], "a": "5717.99", "l": "LLC-0012"},
{"d": "a09e8cad-81f8-48d4-80f3-b751c89b2f23", "p": ["2d332adf-31ce-4c06-9b4d-f8f650a78595"], "a": "1400", "l": "LLC-0003"},
{"d": "01dd1913-ec23-4516-a0a1-a0da3411cd88", "p": ["8d2159e3-9d80-4bf8-903e-56d6fffa27ae"], "a": "1420.07", "l": "LLC-0003"},
{"d": "7a5fa9b9-bf60-4ca9-bcbc-74ede47eedba", "p": ["8ea1c766-4add-4442-8049-56f7b221bb09"], "a": "500", "l": "LLC-0003"},
{"d": "bef87894-e900-423a-94bc-26c8bf73a29b", "p": ["87c37ac5-b907-45e8-87ac-2c1cf0b80a79"], "a": "652.5", "l": "LLC-0001"},
{"d": "155c8d4a-f156-4aea-9baf-2832e6739c6a", "p": ["288f2e7b-6469-420c-bf68-4130f3877e94"], "a": "4500", "l": "LLC-0004"},
{"d": "8f456742-12ba-4547-8c7a-e78b0e7b3bef", "p": ["8bfb41c6-f47b-44d9-9409-a38432633f9c"], "a": "1103.4", "l": "LLC-0004"},
{"d": "ab681e97-8f43-48c4-8504-63c502e3ae89", "p": ["070ccf6a-54ed-43e7-b7c3-5aa3c0ff49c4"], "a": "801", "l": "LLC-0003"},
{"d": "67cf7e85-7a35-4d9e-918f-803996455755", "p": ["531aa11f-36be-4ac6-b496-5199e12af288"], "a": "200", "l": "LLC-0003"},
{"d": "190a62ba-f14f-4f4c-9064-655222095a94", "p": ["3993e142-b5b6-4dd1-adbe-411700e9af9c"], "a": "571.5", "l": "LLC-0003"},
{"d": "4e4b33df-a5e9-4fda-9d00-d289578ac8b6", "p": ["35f7973c-c33b-48b2-a1d5-da72b1c88fdb", "c3b69fc3-3d1e-4865-9acf-5f4205ae694d", "d496801f-e2eb-4863-911b-39771f58d0b4"], "a": "1480.07", "l": "LLC-0003"},
{"d": "24afe28b-a60b-4ea7-bc3e-1e9c9893a536", "p": ["27499121-bf46-4841-b1ff-0ea693f6143b"], "a": "5400", "l": "LLC-0003"},
{"d": "2df18a7a-8a8a-4930-aec3-0f85762ac599", "p": ["437bc68b-9f9d-466d-a1df-509dd91e44b0"], "a": "4100", "l": "LLC-0004"},
{"d": "77429b4e-f874-4184-a509-3d1809a69265", "p": ["98663914-5306-4b22-bc12-06785c4bfb96"], "a": "1400", "l": "LLC-0003"},
{"d": "8616eb53-f79c-4f23-9043-2580ab0cd880", "p": ["ad178f5a-f523-416e-85ce-490d33c48d47"], "a": "6344.2", "l": "LLC-0003"},
{"d": "001cef7f-5f23-4611-9e44-2fd882ccce8a", "p": ["6009c7db-be1b-4524-9d65-fd9582c1c52e"], "a": "2899.8", "l": "LLC-0003"},
{"d": "0545fbfc-a3e8-414e-8839-fcaaf2b81b5a", "p": ["c0774a18-b3bf-49f2-b7a3-be948f701225", "f5d86ad4-8759-4e25-92e9-605b6bb41e8a"], "a": "6891.8", "l": "LLC-0012"},
{"d": "59dd698d-80b1-4e4c-99ff-7649926bed63", "p": ["3518edc9-f13b-493e-b699-66e1f2a8382a"], "a": "801", "l": "LLC-0003"},
{"d": "2ca7822a-6df1-458e-a36c-10a76fc1c362", "p": ["81fe51a5-aaa3-4124-a358-21008dafa4f6", "e7d8b0b1-097b-459a-983a-ad02247e3a57"], "a": "6800", "l": "LLC-0004"},
{"d": "e95f31e0-f88c-4d30-9b63-0725ee733761", "p": ["bbdea1d4-9112-4624-95b1-927958dc363d"], "a": "1420.07", "l": "LLC-0003"},
{"d": "803da37e-f7c9-420a-8c18-016613b88270", "p": ["585d5dc3-83aa-4347-b599-3f5a200c0bde"], "a": "500", "l": "LLC-0003"},
{"d": "0383142f-4a19-4911-8007-63c390f71229", "p": ["dec103d2-8064-4785-8436-c9d20f9ad2f4"], "a": "100", "l": "LLC-0004"},
{"d": "66bcc3a7-3467-434c-b195-943c370c9f4c", "p": ["346f0a24-0446-4342-a722-23b55b130431"], "a": "571.5", "l": "LLC-0003"},
{"d": "8ea6f2b8-30c0-4ff0-8a52-04a3e743fcb6", "p": ["763c0c1d-7475-490c-844e-3abdcc579925"], "a": "2059.93", "l": "LLC-0004"},
{"d": "ec0905cc-764f-4803-b1d4-d328b234285b", "p": ["981e8c3e-8899-43ec-94b4-c8fd3b0f9acf"], "a": "4500", "l": "LLC-0004"},
{"d": "2522c232-465d-4b65-a7b4-bbb05339909d", "p": ["781c5234-833f-4384-a65d-2ca2df98b74a"], "a": "6200", "l": "LLC-0004"},
{"d": "6ca448d9-f758-49ce-83e2-af26f75cb480", "p": ["2f1b91f8-c24f-4952-bb8c-a5bb81196206"], "a": "1103.4", "l": "LLC-0004"},
{"d": "255a9908-6b4f-47c3-9943-71acabda673c", "p": ["1e2bb1b3-6626-4477-8c5f-0b6a62c6c0e9", "9ddfa02b-879a-4fde-9d6d-d3a326b241bf", "9f480e6a-b360-44e8-be89-7f133b5d3989"], "a": "1971.37", "l": "LLC-0003"},
{"d": "bdfb16e1-2b9d-4746-a7f1-3c431a46ee86", "p": ["9137bee4-6086-4896-9735-21277cd69975"], "a": "1400", "l": "LLC-0003"},
{"d": "3cbd3125-3b55-4e4e-a7db-1461fb065d1e", "p": ["421537f9-8c4d-4b02-b9cd-80263c3efc18"], "a": "5400", "l": "LLC-0003"},
{"d": "6a42e718-e44a-4757-adac-183e7f086e28", "p": ["eaccf20f-96cd-427f-99c5-0bb518306ee1"], "a": "3600.2", "l": "LLC-0003"},
{"d": "7fc27b9b-3e1e-4069-b47a-3de0a9c27004", "p": ["4737775e-e535-416c-8edd-0e8a34bdd0dd"], "a": "4199", "l": "LLC-0003"},
{"d": "b1ca9501-c160-4aa6-94b3-8051f9cbc009", "p": ["6333a289-d0cc-496a-8e18-9ab02ef234cd"], "a": "6100", "l": "LLC-0003"},
{"d": "b7811b56-f8d7-49ac-b1ec-a2a856bc423d", "p": ["a6f9712d-a1f6-4434-a0c2-72975738511d"], "a": "4359.2", "l": "LLC-0003"},
{"d": "f8b274bf-2c7e-4224-8e7c-51e54c89706a", "p": ["a3b342f5-8e05-45bb-a790-c722c2f4cc61"], "a": "6344.2", "l": "LLC-0003"},
{"d": "30df63c5-756e-41e6-b967-9c2ded2d951a", "p": ["43d1c54c-6889-46c4-9184-77cf8babcd65"], "a": "2200", "l": "LLC-0004"},
{"d": "a88a663c-2ac1-4c23-af95-c99be2f1a0f4", "p": ["a5194639-ecd8-4497-a2b9-d539aba23c75"], "a": "342.4", "l": "LLC-0003"},
{"d": "20e4b12a-3729-413d-a288-293d76e7d145", "p": ["5f868888-6924-47a5-82d4-3cd1c94ee83d"], "a": "801", "l": "LLC-0003"},
{"d": "4c2eb998-31ed-4448-8fcd-81afa0f1e475", "p": ["a3b45452-ddce-4121-b02d-2834ce51cc46"], "a": "5671.3", "l": "LLC-0012"},
{"d": "57c1a3b8-43db-43c9-b780-21f440e63791", "p": ["08c1ec63-1f7f-43fc-8db3-f8e1fd1b7687"], "a": "3626.15", "l": "LLC-0012"},
{"d": "a11f3c19-76b6-4a8b-a343-7cdc57d3d4b8", "p": ["b765af8b-733b-4984-b67e-a3c3ec018d7d"], "a": "3626.15", "l": "LLC-0012"},
{"d": "b299bc28-995b-4623-b3ba-6b952dcc7006", "p": ["d6d2a1ac-44df-443b-ab02-455b6dde6c9b"], "a": "5212.1", "l": "LLC-0012"},
{"d": "c22e2684-ee68-4280-b9b4-4ebe100e38a2", "p": ["3c67f3ee-17f0-4167-a7e3-32460803b107"], "a": "3626.15", "l": "LLC-0012"},
{"d": "9942b546-4a96-4d2b-85f5-b8e59f19398d", "p": ["943a58e3-b062-48af-bf4e-4ba76ad9126a", "df6f2cf4-8875-4e5e-835d-48e24c86c704", "f68914a0-a47c-4751-a976-0159e668e8cd"], "a": "1300.33", "l": "LLC-0003"},
{"d": "7f9f7ae0-84df-4f77-9491-4018a9edbd3a", "p": ["3c248fea-425b-4201-ba33-74a64e1e7fd3"], "a": "8000", "l": "LLC-0010"},
{"d": "84454731-a466-40d1-abf0-5f5bde6b6d0c", "p": ["dc4232ab-c579-4c48-82f2-a168bb7d7a8f"], "a": "2899.8", "l": "LLC-0003"},
{"d": "38ea0dbe-fc3c-4a45-970d-c9cd77e2b51c", "p": ["4a4ad9fc-2e1c-4a39-bc92-d443a08be5b9"], "a": "8000", "l": "LLC-0010"},
{"d": "9759d49b-25cf-46fb-8766-e3176ffc2cef", "p": ["0b9dca71-3f50-4c80-a05e-20c9571f61e3"], "a": "5830.83", "l": "LLC-0003"},
{"d": "1050c08c-d952-4317-9c16-c9ea82066445", "p": ["db9b5991-d840-42df-adf6-f0840c7900be"], "a": "50", "l": "LLC-0004"},
{"d": "3300224e-803d-44c4-a2cf-e9a397f5eef3", "p": ["fd768804-2ae1-4aef-8d92-4b3f6fc024d7"], "a": "1100", "l": "LLC-0004"},
{"d": "72535589-1a0d-4454-903d-b92dedd7418a", "p": ["4f9e3cd5-5a7e-488b-adc0-b4d289f6ea8f"], "a": "200", "l": "LLC-0003"},
{"d": "5a1350a2-316e-4773-b61d-ea67baad16c5", "p": ["fe15fe2a-5bdf-415b-806d-1c4f1277a8ba"], "a": "1103.4", "l": "LLC-0004"},
{"d": "74f4c00c-87ad-4a58-b5c9-081be8ae2bb1", "p": ["ec9c73ba-ccb0-4d46-9100-a810088e2523"], "a": "1742.4", "l": "LLC-0003"},
{"d": "86fee868-c2a0-4d80-8584-c578d225d06d", "p": ["31843ff0-b109-497d-b4ca-cadcf5d5ff68"], "a": "6100", "l": "LLC-0003"},
{"d": "a5f93778-280d-4f73-b61c-4274fe384c06", "p": ["458b63e5-e0b3-4cff-b54d-c56159215280"], "a": "571.5", "l": "LLC-0003"},
{"d": "cefd8364-2dd2-4094-9b52-c25fb598e17a", "p": ["1756823a-131e-4533-a01d-6b8e0c2750ac"], "a": "6344.2", "l": "LLC-0003"},
{"d": "962e3122-6850-4725-95fa-137738930cf9", "p": ["2e4ec919-d45b-4244-b60c-74bb40409eab"], "a": "6200", "l": "LLC-0004"},
{"d": "cb6f88bd-71e8-4f52-b2e5-17a5503d0b71", "p": ["59ab87df-52f9-499d-acb3-691c67855fc3"], "a": "1440.07", "l": "LLC-0003"},
{"d": "d385b7c9-ac6a-4b52-ae68-ac079b131ce6", "p": ["e07d03ed-ba67-4056-98ff-dc7c1855cdee"], "a": "907.2", "l": "LLC-0003"},
{"d": "5da26b4f-a0c8-4dee-8ed2-e5b942d1222a", "p": ["2640a866-8adb-4db6-908a-55711d763ae7"], "a": "1420.07", "l": "LLC-0003"},
{"d": "e8c5060f-0e80-454e-ae2f-d405e339f629", "p": ["b9181cf8-4668-4df0-bf6b-45e77e854a20"], "a": "4100", "l": "LLC-0004"},
{"d": "d23cf728-3607-46fe-8638-4c286ccf0da6", "p": ["33981bb7-0a47-43da-be0b-8da947544e51"], "a": "8592.8", "l": "LLC-0003"},
{"d": "34e74696-daac-43ee-b739-b6ce7d5d96cf", "p": ["2fe1ac29-601c-49a9-8881-795efa992b4a"], "a": "3040.5", "l": "LLC-0006"},
{"d": "96117700-59ce-453e-a95c-590b9c050b13", "p": ["080db697-15c1-47c6-a56f-ecad57257d82"], "a": "6704.7", "l": "LLC-0006"},
{"d": "c959e85b-efe5-4870-ab14-b1d2a351ec72", "p": ["b78ca6ae-821f-45ea-9318-ec06305075be"], "a": "6704.7", "l": "LLC-0006"},
{"d": "d6f1039b-98d3-45de-bb0a-778374bce70c", "p": ["ca230fc5-a084-4465-be4e-567471e99eb0"], "a": "6704.7", "l": "LLC-0006"},
{"d": "5aa661a7-570c-4aa8-92c4-703eb30ec616", "p": ["eb01d9aa-17d7-4d1a-8caa-d0479d1572f6"], "a": "6113.75", "l": "LLC-0006"},
{"d": "8412ba03-d69e-4a3f-95f8-268fcab11cd3", "p": ["3c387b2c-4157-4d83-9dd7-b8612ff7107c"], "a": "6095.75", "l": "LLC-0006"},
{"d": "9027b2c1-5565-407e-83c4-433eb81f1dc7", "p": ["1aeea24f-44e5-4a58-8dce-6e521655de99"], "a": "6113.75", "l": "LLC-0006"},
{"d": "a000f300-b1bd-40a3-a840-4f10298d89b1", "p": ["89598452-b7ee-462a-ac5f-4e37d0064b91"], "a": "6095.75", "l": "LLC-0006"},
{"d": "af51157a-02e5-4157-9cbf-06495ef4ca3a", "p": ["76d319b2-7b36-4c69-a54e-c0ad16418822"], "a": "6095.75", "l": "LLC-0006"},
{"d": "f3797440-09ed-4d38-ba0c-c3dbf54b3ae8", "p": ["f0c020f2-98de-4bda-9763-ffd7934a3572"], "a": "6113.75", "l": "LLC-0006"},
{"d": "2b21dcbb-a38b-4218-ab8d-34d6d10bf672", "p": ["6b7cbc81-3fcf-4c92-b479-0f231fb0187b"], "a": "4500", "l": "LLC-0004"},
{"d": "2b7e0fd6-7045-4d98-a680-eaf6ef0b3b4a", "p": ["d3f2e9e9-c53c-4447-8e70-80e98f15a08e"], "a": "1742.4", "l": "LLC-0003"},
{"d": "8ae2ebb8-12e1-4a2d-ae18-f0ddd4a9dc6b", "p": ["25eb65dc-c7c7-428c-819f-ac690de4407d"], "a": "1440.07", "l": "LLC-0003"},
{"d": "c2b57728-2611-4fbf-af9a-456aebe0261f", "p": ["fde2a0e7-bc44-4efa-a894-271f8280e21d"], "a": "342.4", "l": "LLC-0003"},
{"d": "2283afeb-56c9-445a-86c8-7007293981cc", "p": ["e5b175fc-b547-4007-bea2-63387d2153e3"], "a": "3243.2", "l": "LLC-0007"},
{"d": "22882ded-03cc-4742-ad54-f01cff4f70c3", "p": ["1f9c9b08-6b22-4f76-8d83-342c8e379121"], "a": "3243.2", "l": "LLC-0007"},
{"d": "3fab75ab-6a62-4315-9fb2-f8b4c9630a87", "p": ["ae7ae9b2-5ed7-483d-ad44-2c3eabf361c7"], "a": "3040.5", "l": "LLC-0007"},
{"d": "5f894b9b-5490-4991-bd38-c3f389949909", "p": ["a7832bf0-fadb-43fc-a9af-8dd928b2db7e"], "a": "4888.4", "l": "LLC-0007"},
{"d": "63491006-0198-44d3-a3f8-5c197eeef52b", "p": ["807cfcef-8011-4dd4-84a0-6802f0277466"], "a": "3040.5", "l": "LLC-0007"},
{"d": "bae03593-17dc-4a63-a88a-42de4bfeb863", "p": ["240079c1-c8f6-4d63-b2cf-6f3d330d670f"], "a": "2635.1", "l": "LLC-0007"},
{"d": "d2ed4415-20fc-4427-a202-1a6a0411a060", "p": ["33f993ed-96b4-4fb3-b998-c770f8351fb1"], "a": "2432.4", "l": "LLC-0007"},
{"d": "d6cd573e-2b52-41b8-ad34-dc012c7b6270", "p": ["0bbf6628-36b2-4d68-87a8-36151a2b3be0"], "a": "3040.5", "l": "LLC-0007"},
{"d": "1116375d-3ccf-4172-a7d4-1faf670237ec", "p": ["1ad6570d-0c3d-455f-b1df-bd85fee3880b"], "a": "2229.7", "l": "LLC-0007"},
{"d": "da5bf5ce-3297-4bf0-8986-3d59ef05fe82", "p": ["3755478e-a3cd-499e-9120-4303b64738a0"], "a": "2432.4", "l": "LLC-0007"},
{"d": "3c3e2a05-c1e0-4fe9-a102-899971e2c19a", "p": ["29293062-b3f6-4af8-bd56-c166835ea2c2"], "a": "3040.5", "l": "LLC-0013"},
{"d": "4d675790-0f15-4a8e-8ff5-d9c465e3db3e", "p": ["f8d4fd27-8901-44ba-875c-77c5189caa58"], "a": "3040.5", "l": "LLC-0012"},
{"d": "6cb31720-1698-4608-88ad-f286abe60d63", "p": ["06817b61-0ab6-4ecc-890a-9d2e499c8bae"], "a": "3040.5", "l": "LLC-0013"},
{"d": "c33c7637-a688-4736-b01b-e369cd9179f0", "p": ["b023ed55-a72d-4436-b54a-2afb42bc3c35"], "a": "3040.5", "l": "LLC-0012"},
{"d": "08bf603e-0092-4d76-b25f-364c2a841f3c", "p": ["c7c01878-df30-4133-85d5-cb2d4fd0f521"], "a": "3040.5", "l": "LLC-0005"},
{"d": "11d7c4a2-a16b-4d10-98fd-8736f68a858b", "p": ["bfa95b56-3ecf-4488-ba15-87214ee6a0ef"], "a": "5459.7", "l": "LLC-0005"},
{"d": "17bcfcb0-36a1-4a16-aace-bbd12a4c4fe5", "p": ["813c11a2-c4b6-4ad4-a30d-8f7bad061eee"], "a": "7000", "l": "LLC-0005"},
{"d": "3f620b0d-5c06-4925-beb4-c37fb3530bd5", "p": ["231bcdb1-44f8-437a-8328-bc5d38914d2e"], "a": "1216.2", "l": "LLC-0005"},
{"d": "4f0a9749-5151-4336-a793-de35db98985d", "p": ["3a66c58a-f2cd-49e3-9625-b406d55e7ea7"], "a": "1216.2", "l": "LLC-0005"},
{"d": "4f20e8c5-09d6-4093-b8cc-5d195bcbfaab", "p": ["82460e0c-ddea-4fee-81f3-e55d1592fb54"], "a": "1216.2", "l": "LLC-0003"},
{"d": "5ca15e2c-6f08-45f7-8cf3-d4d58268f6d2", "p": ["5e4efaca-9b3d-486c-9335-78d2678db343"], "a": "7000", "l": "LLC-0005"},
{"d": "a86731e7-89c4-4ff1-80ef-e9e498a8d2fa", "p": ["582df793-7ef3-4bbd-a783-9519aaef08ee"], "a": "405.4", "l": "LLC-0003"},
{"d": "ad37fb87-85d5-4e14-a51a-58b2343c752b", "p": ["e166bf6a-8606-476c-9e1c-8aa58c6325ca"], "a": "4323.5", "l": "LLC-0001"},
{"d": "af6aa6b2-1ed6-418c-9b8b-52ffc82bcbad", "p": ["a18c6c23-9dfd-49b9-9d5e-60dca1d118ae"], "a": "5375", "l": "LLC-0005"},
{"d": "ed931c75-c9b6-47b7-b762-b50e3a7f4d43", "p": ["671a55bd-3126-4bc8-935c-738889ccdd8a"], "a": "5375", "l": "LLC-0005"},
{"d": "f2bf9415-fab1-4c43-89f4-78dc4f0ef65a", "p": ["a94a540c-fca2-488d-a353-6979134d3f08"], "a": "1216.2", "l": "LLC-0003"},
{"d": "6a507efb-5975-4997-b20c-10b1e465dfa4", "p": ["523a9719-d9aa-410a-95c5-e4e4ebd2e386"], "a": "3993.1", "l": "LLC-0003"},
{"d": "a7c727a6-93ba-4d1d-b799-4b50762c7897", "p": ["21243739-9ab8-4167-b25e-0e63fee7c412"], "a": "3993.1", "l": "LLC-0003"},
{"d": "b30598b1-c7de-4159-b3e3-b25af5c10829", "p": ["f72ecbb8-5701-4eab-81b7-e46ed85a1d61"], "a": "3993.1", "l": "LLC-0003"},
{"d": "d39b0d67-f9ff-4d05-ad78-88fce5e6ebbf", "p": ["2f318ab5-bfe4-497d-a484-a7785d2543db"], "a": "3993.1", "l": "LLC-0003"},
{"d": "dea36b6c-065b-47b4-bdc6-9faa096d9518", "p": ["b1c18da7-b9c6-4ccd-a1c3-323544125ade"], "a": "4323.5", "l": "LLC-0001"},
{"d": "e7e9d062-96ab-433f-a19d-2693186d3e2f", "p": ["36f6587f-3ae3-4caa-8532-c4b23f8ead48"], "a": "4323.5", "l": "LLC-0001"},
{"d": "1e746efb-b349-4e3c-a5a3-ef5c49f571b2", "p": ["1cad9b6f-0c06-4d0f-a363-b2e01d3acb9d"], "a": "6000", "l": "LLC-0011"},
{"d": "11c44359-dc0e-4466-80d6-c7ecb5f0c915", "p": ["fa1e0b61-0344-4678-a14b-6eb5958482f7"], "a": "3040.5", "l": "LLC-0012"},
{"d": "6154b8aa-b804-49ad-a892-eb48616c1c7a", "p": ["bf0a7420-b794-4136-a96f-4ea5d7b4c706"], "a": "2635.1", "l": "LLC-0012"},
{"d": "9c516b16-2de2-4da8-af8f-4f6bf0da4d81", "p": ["7f02313b-a171-4add-9827-21d7672948b7"], "a": "3040.5", "l": "LLC-0012"},
{"d": "b16c6562-ca08-4600-8106-6f062147e60d", "p": ["deb07b51-d94d-42e2-9722-a6741f2c5bc1"], "a": "2635.1", "l": "LLC-0012"},
{"d": "0381cee4-c2a8-4d76-860c-eb4415fe1299", "p": ["a5f27b0d-2e7e-4400-8490-62d66e1de2dc"], "a": "3040.5", "l": "LLC-0012"},
{"d": "0ee05b82-94cf-4505-8dd9-ac60fe42fd46", "p": ["33fb0f15-3f64-49d1-b3e1-1ae5012dbdeb"], "a": "3040.5", "l": "LLC-0012"},
{"d": "3e8fdd51-942f-47e3-8eed-60ab5f13477e", "p": ["ec77b53b-9c4c-4446-8143-3a1a01498e95"], "a": "2635.1", "l": "LLC-0012"},
{"d": "71e67f97-619f-4034-9c75-2a3760ccc31e", "p": ["717ccc30-d8cc-4733-9513-60ba853d3638"], "a": "2635.1", "l": "LLC-0012"},
{"d": "8719f63e-a22f-42f6-a989-857a309e51b7", "p": ["9bea8440-a968-4e65-b356-4ab95fccd23c"], "a": "2635.1", "l": "LLC-0012"},
{"d": "ec1252d6-b985-4808-a744-394788047359", "p": ["9ba166fb-3292-4348-a395-83658addb1fd"], "a": "3040.5", "l": "LLC-0012"},
{"d": "581b14a4-81cf-4a56-bc8d-ee32573fb2b8", "p": ["4a8354ec-24f3-4a9d-a44d-a8cce425ebe3"], "a": "2635.1", "l": "LLC-0010"},
{"d": "ac6778bd-04c4-470f-b420-a8f9d435bcb9", "p": ["e1a307ba-173c-4e01-9496-fef59afacc9c"], "a": "1013.5", "l": "LLC-0010"},
{"d": "cd02677b-8448-4477-8633-53400510a200", "p": ["50863c0e-d7d7-4598-adea-e968048fa867"], "a": "3243.2", "l": "LLC-0010"},
{"d": "1ecb18f6-c224-4f6b-afaa-927d94e56c1b", "p": ["274c9d4f-9338-45fc-b524-8bbf5c75545c"], "a": "7600", "l": "LLC-0013"},
{"d": "8f3af2b7-9d68-40ad-81c6-62cb1581bd4d", "p": ["27646277-e46d-4974-bdd5-864971b3c9b6"], "a": "7600", "l": "LLC-0013"},
{"d": "2367c833-6356-45f3-845b-22bb8f03455d", "p": ["f308ce9e-6b0a-4511-a88f-a4b2e46e2916"], "a": "4356.46", "l": "LLC-0002"}
]$plan$::jsonb;
  r record; v jsonb; n_ok int := 0; n_skip int := 0; t_ok numeric := 0;
  n_plan int; t_plan numeric; n_pay_plan int;
  v_done int; v_done_total numeric; v_linked int; v_linked_total numeric;
begin
  select count(*), sum((e->>'a')::numeric), sum(jsonb_array_length(e->'p')) into n_plan, t_plan, n_pay_plan
    from jsonb_array_elements(v_plan) e;
  if n_plan <> 134 or t_plan <> 459861.19 or n_pay_plan <> 142 then
    raise warning 'deposit matching 2026 round 2: plan check failed (% deposits, %, % payments), nothing changed', n_plan, t_plan, n_pay_plan;
    return;
  end if;

  for r in select * from (select (e->>'d')::uuid as dep_id, array(select jsonb_array_elements_text(e->'p'))::uuid[] as pay_ids,
                    (e->>'a')::numeric as amt, e->>'l' as llc from jsonb_array_elements(v_plan) e) x loop
    begin
      if not exists (select 1 from public.bank_transaction b
                      where b.id = r.dep_id and b.direction = 'credit' and b.status = 'pending_coding'
                        and coalesce(b.has_matched_payments, false) = false
                        and b.amount = r.amt and b.llc_id = r.llc
                        and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)) then
        raise warning 'deposit % skipped: no longer an unmatched pending credit of %', r.dep_id, r.amt;
        n_skip := n_skip + 1; continue;
      end if;
      if (select count(*) from public.accounting_payment p
           where p.id = any(r.pay_ids) and p.bank_transaction_id is null
             and coalesce(p.is_soft_deleted, false) = false
             and coalesce(p.cash_not_deposited, false) = false
             and p.llc_id = r.llc) <> cardinality(r.pay_ids) then
        raise warning 'deposit % skipped: a payment is linked, deleted or in another company', r.dep_id;
        n_skip := n_skip + 1; continue;
      end if;
      v := public.reconcile_deposit_to_payments__impl(r.dep_id, r.pay_ids, '{}'::uuid[]);
      if coalesce((v->>'ok')::boolean, false) then
        n_ok := n_ok + 1; t_ok := t_ok + r.amt;
      else
        raise warning 'deposit % refused: %', r.dep_id, v->>'error';
        n_skip := n_skip + 1;
      end if;
    exception when others then
      raise warning 'deposit % failed: %', r.dep_id, sqlerrm;
      n_skip := n_skip + 1;
    end;
  end loop;

  -- post-check: planned deposits now reconciled to exactly their planned payments
  select count(*), coalesce(sum(x.amt), 0) into v_done, v_done_total
    from (select (e->>'d')::uuid as dep_id, array(select jsonb_array_elements_text(e->'p'))::uuid[] as pay_ids,
                    (e->>'a')::numeric as amt, e->>'l' as llc from jsonb_array_elements(v_plan) e) x join public.bank_transaction b on b.id = x.dep_id
   where b.status = 'reconciled' and b.has_matched_payments
     and (select count(*) from public.accounting_payment p
           where p.id = any(x.pay_ids) and p.bank_transaction_id = x.dep_id) = cardinality(x.pay_ids);
  select count(*), coalesce(sum(p.amount), 0) into v_linked, v_linked_total
    from (select (e->>'d')::uuid as dep_id, array(select jsonb_array_elements_text(e->'p'))::uuid[] as pay_ids,
                    (e->>'a')::numeric as amt, e->>'l' as llc from jsonb_array_elements(v_plan) e) x join public.accounting_payment p on p.id = any(x.pay_ids) and p.bank_transaction_id = x.dep_id;
  raise notice 'deposit matching 2026 round 2: % matched (% total), % skipped, of %; planned deposits now reconciled: % (%), payments linked to them: % (%)',
    n_ok, t_ok, n_skip, n_plan, v_done, v_done_total, v_linked, v_linked_total;
  if v_done < n_plan then
    raise warning 'deposit matching 2026 round 2: % planned deposit(s) not reconciled as planned (see the warnings above)', n_plan - v_done;
  end if;
exception when others then
  raise warning 'deposit matching 2026 round 2: stopped (%), nothing from this step was kept', sqlerrm;
end
$mig$;
