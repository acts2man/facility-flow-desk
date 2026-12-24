-- 2026 bank coding, batch B5: 27 of the 343 lines batch B4 left out, the ones the
-- records settle (independent review and local dry run, 2026-12-23).
-- 27 bank lines, $52348.29, 71 allocation rows.
-- 560 Consulting Fees: the 10/06 checks of LLC-0001 ($30,000) and LLC-0009 ($13,000).
--   With the four 10/06 checks coded 560 in B4 and LLC-0002's $17,000 check (coded 900
--   earlier) they add up to the $297,000 deposit into Sacramento Senior Care's account
--   the same day.
-- 920 Owner Draw: LLC-0010 10/01 $1,500 Direct Pay with the licensee's monthly
--   salary + licensee fee memo (owner rule: owner draw).
-- 430 Professional Services: three placement fees to Sacramento Senior Placement
--   (the same amounts reached its account the next business day), to the homes the
--   memo names (the $5,000 for two residents split evenly, half of each monthly
--   rate; the $250 next day is the rest of the H#9 resident's fee).
-- 550 online bill-pay fees, 400 postage, 210 fire extinguisher service,
-- 420 job posting ad, 240 parking (LLC-0014 parking left out: not company level).
-- LLC-0013 lines are company level (no home); other lines with no named home are
-- split by resident census for the month, remainder on the largest home, as in B4.
-- Same guards as B4: a line is coded only if it is still an uncoded debit with the
-- same amount and company, no allocation and no payment; a failing line is skipped
-- with a warning; never fails the deploy; re-running codes nothing new. Ids only.
do $mig$
declare
  v_plan jsonb := $plan$[
{"t":"da93c3f4-619c-45b6-b1a5-674e02a9513f","l":"LLC-0001","a":"30000.00","p":[{"f":"d7f27084-3d7e-46de-bc6a-2166a1e8c15c","a":"14400.00","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66","n":"Consulting Fees - 2026 bank coding batch B5 - Census split - #20 Abounding Peace Elderly Care II: 12 of 25 residents (2026-10)"},{"f":"df1ccc79-5604-445d-b804-bdac3b56adc7","a":"8400.00","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66","n":"Consulting Fees - 2026 bank coding batch B5 - Census split - #5 Abounding Peace III Elderly Care: 7 of 25 residents (2026-10)"},{"f":"edb9aad7-684d-4a6a-bbda-0fe854d9a463","a":"7200.00","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66","n":"Consulting Fees - 2026 bank coding batch B5 - Census split - #15 Abounding Peace Elderly Care: 6 of 25 residents (2026-10)"}]},
{"t":"a43578d4-aa83-4992-b441-92898d178470","l":"LLC-0003","a":"3.00","p":[{"f":"4f7a2623-9014-45c4-b5d0-11dab8ad4d23","a":"0.75","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #9 Golden Heritage Senior Care IV: 6 of 24 residents (2026-01)"},{"f":"19cab6ac-b9bc-4880-9b58-ece28b0a1fe5","a":"0.75","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #12 Golden Heritage Senior Care III: 6 of 24 residents (2026-01)"},{"f":"7feffb08-9314-4cff-9ba5-c15422b500b2","a":"0.75","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #13 Golden Heritage Senior Care: 6 of 24 residents (2026-01)"},{"f":"166ea0df-3c5f-4b19-888f-31013c77e12c","a":"0.75","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #17 Golden Heritage Senior Care II: 6 of 24 residents (2026-01)"}]},
{"t":"0e19ac72-7ebf-4025-af9a-21a22b595162","l":"LLC-0003","a":"3.00","p":[{"f":"4f7a2623-9014-45c4-b5d0-11dab8ad4d23","a":"0.75","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #9 Golden Heritage Senior Care IV: 6 of 24 residents (2026-01)"},{"f":"19cab6ac-b9bc-4880-9b58-ece28b0a1fe5","a":"0.75","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #12 Golden Heritage Senior Care III: 6 of 24 residents (2026-01)"},{"f":"7feffb08-9314-4cff-9ba5-c15422b500b2","a":"0.75","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #13 Golden Heritage Senior Care: 6 of 24 residents (2026-01)"},{"f":"166ea0df-3c5f-4b19-888f-31013c77e12c","a":"0.75","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #17 Golden Heritage Senior Care II: 6 of 24 residents (2026-01)"}]},
{"t":"cce57290-3c27-400d-a1b5-821a6fa49471","l":"LLC-0003","a":"30.00","p":[{"f":"7feffb08-9314-4cff-9ba5-c15422b500b2","a":"8.58","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #13 Golden Heritage Senior Care: 6 of 21 residents (2026-08)"},{"f":"166ea0df-3c5f-4b19-888f-31013c77e12c","a":"8.57","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #17 Golden Heritage Senior Care II: 6 of 21 residents (2026-08)"},{"f":"4f7a2623-9014-45c4-b5d0-11dab8ad4d23","a":"7.14","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #9 Golden Heritage Senior Care IV: 5 of 21 residents (2026-08)"},{"f":"19cab6ac-b9bc-4880-9b58-ece28b0a1fe5","a":"5.71","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #12 Golden Heritage Senior Care III: 4 of 21 residents (2026-08)"}]},
{"t":"aba4ebef-63f0-484a-9333-5de39d07411a","l":"LLC-0003","a":"45.00","p":[{"f":"7feffb08-9314-4cff-9ba5-c15422b500b2","a":"13.70","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #13 Golden Heritage Senior Care: 7 of 23 residents (2026-10)"},{"f":"166ea0df-3c5f-4b19-888f-31013c77e12c","a":"11.74","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #17 Golden Heritage Senior Care II: 6 of 23 residents (2026-10)"},{"f":"4f7a2623-9014-45c4-b5d0-11dab8ad4d23","a":"9.78","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #9 Golden Heritage Senior Care IV: 5 of 23 residents (2026-10)"},{"f":"19cab6ac-b9bc-4880-9b58-ece28b0a1fe5","a":"9.78","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #12 Golden Heritage Senior Care III: 5 of 23 residents (2026-10)"}]},
{"t":"71191bea-5af2-4e3e-bf25-28fe65f58cef","l":"LLC-0003","a":"5000.00","p":[{"f":"166ea0df-3c5f-4b19-888f-31013c77e12c","a":"2500.00","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f","n":"Professional Services - 2026 bank coding batch B5 - placement fee for I.O. H#17 - #17 Golden Heritage Senior Care II"},{"f":"4f7a2623-9014-45c4-b5d0-11dab8ad4d23","a":"2500.00","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f","n":"Professional Services - 2026 bank coding batch B5 - placement fee for T.F. H#9 - #9 Golden Heritage Senior Care IV"}]},
{"t":"d59f6f9a-265c-4c73-a3f8-a29693b53000","l":"LLC-0003","a":"250.00","p":[{"f":"4f7a2623-9014-45c4-b5d0-11dab8ad4d23","a":"250.00","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f","n":"Professional Services - 2026 bank coding batch B5 - placement fee for T.F. H#9 (rest of the fee) - #9 Golden Heritage Senior Care IV"}]},
{"t":"a3513a3d-5c7c-410e-9129-68d6464c5ba3","l":"LLC-0003","a":"4.00","p":[{"f":"7feffb08-9314-4cff-9ba5-c15422b500b2","a":"1.22","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #13 Golden Heritage Senior Care: 7 of 23 residents (2026-10)"},{"f":"166ea0df-3c5f-4b19-888f-31013c77e12c","a":"1.04","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #17 Golden Heritage Senior Care II: 6 of 23 residents (2026-10)"},{"f":"4f7a2623-9014-45c4-b5d0-11dab8ad4d23","a":"0.87","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #9 Golden Heritage Senior Care IV: 5 of 23 residents (2026-10)"},{"f":"19cab6ac-b9bc-4880-9b58-ece28b0a1fe5","a":"0.87","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #12 Golden Heritage Senior Care III: 5 of 23 residents (2026-10)"}]},
{"t":"7fff9adf-5c87-483e-ae8d-7d3b6e01a4fa","l":"LLC-0004","a":"53.81","p":[{"f":"8c749002-251a-4a7c-8bf5-0f501f62dea8","a":"17.93","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #4 Golden Legacy Elderly Care III: 6 of 18 residents (2026-06)"},{"f":"ba9443d6-b22f-49b7-ad5f-33029cc39e7c","a":"17.94","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #21 Golden Legacy Elderly Care: 6 of 18 residents (2026-06)"},{"f":"e0c26237-b796-4fd8-8a3f-782647bca9ed","a":"17.94","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #22 Golden Legacy Elderly Care II: 6 of 18 residents (2026-06)"}]},
{"t":"9103140e-523c-450a-af74-a7d5b8f56054","l":"LLC-0004","a":"15.00","p":[{"f":"8c749002-251a-4a7c-8bf5-0f501f62dea8","a":"5.00","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #4 Golden Legacy Elderly Care III: 6 of 18 residents (2026-06)"},{"f":"ba9443d6-b22f-49b7-ad5f-33029cc39e7c","a":"5.00","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #21 Golden Legacy Elderly Care: 6 of 18 residents (2026-06)"},{"f":"e0c26237-b796-4fd8-8a3f-782647bca9ed","a":"5.00","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #22 Golden Legacy Elderly Care II: 6 of 18 residents (2026-06)"}]},
{"t":"5b684338-3f01-4fbb-bb9b-50c60676e427","l":"LLC-0006","a":"15.00","p":[{"f":"e4a9d097-b679-43d1-acb4-37be5e262d34","a":"8.08","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #28 Legacy Lane Senior Living: 14 of 26 residents (2026-05)"},{"f":"ebf47aef-5504-4508-885a-2b23a82b0018","a":"3.46","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #16 Legacy Lane Senior Living III: 6 of 26 residents (2026-05)"},{"f":"33adb4fb-e4ef-465a-8483-41d81a08410a","a":"3.46","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #29 Legacy Lane Senior Living II: 6 of 26 residents (2026-05)"}]},
{"t":"59176a6c-4876-436d-894f-11b359a52c21","l":"LLC-0006","a":"2.01","p":[{"f":"e4a9d097-b679-43d1-acb4-37be5e262d34","a":"1.04","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #28 Legacy Lane Senior Living: 14 of 27 residents (2026-06)"},{"f":"ebf47aef-5504-4508-885a-2b23a82b0018","a":"0.52","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #16 Legacy Lane Senior Living III: 7 of 27 residents (2026-06)"},{"f":"33adb4fb-e4ef-465a-8483-41d81a08410a","a":"0.45","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #29 Legacy Lane Senior Living II: 6 of 27 residents (2026-06)"}]},
{"t":"6a0c6fca-40c6-4d0f-9de9-b9a54117acb8","l":"LLC-0006","a":"1.95","p":[{"f":"e4a9d097-b679-43d1-acb4-37be5e262d34","a":"1.01","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #28 Legacy Lane Senior Living: 14 of 27 residents (2026-07)"},{"f":"ebf47aef-5504-4508-885a-2b23a82b0018","a":"0.51","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #16 Legacy Lane Senior Living III: 7 of 27 residents (2026-07)"},{"f":"33adb4fb-e4ef-465a-8483-41d81a08410a","a":"0.43","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #29 Legacy Lane Senior Living II: 6 of 27 residents (2026-07)"}]},
{"t":"4fe575ca-2707-481a-a7ef-594ff358d451","l":"LLC-0006","a":"2.10","p":[{"f":"e4a9d097-b679-43d1-acb4-37be5e262d34","a":"1.04","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #28 Legacy Lane Senior Living: 12 of 24 residents (2026-08)"},{"f":"ebf47aef-5504-4508-885a-2b23a82b0018","a":"0.53","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #16 Legacy Lane Senior Living III: 6 of 24 residents (2026-08)"},{"f":"33adb4fb-e4ef-465a-8483-41d81a08410a","a":"0.53","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #29 Legacy Lane Senior Living II: 6 of 24 residents (2026-08)"}]},
{"t":"10586b2c-f9de-4ca2-ada0-f0f2b35dfe82","l":"LLC-0006","a":"1.95","p":[{"f":"e4a9d097-b679-43d1-acb4-37be5e262d34","a":"0.93","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #28 Legacy Lane Senior Living: 11 of 23 residents (2026-09)"},{"f":"ebf47aef-5504-4508-885a-2b23a82b0018","a":"0.51","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #16 Legacy Lane Senior Living III: 6 of 23 residents (2026-09)"},{"f":"33adb4fb-e4ef-465a-8483-41d81a08410a","a":"0.51","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #29 Legacy Lane Senior Living II: 6 of 23 residents (2026-09)"}]},
{"t":"017e002f-cdc5-4cf2-88bf-88829154ed00","l":"LLC-0006","a":"1.95","p":[{"f":"e4a9d097-b679-43d1-acb4-37be5e262d34","a":"0.93","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #28 Legacy Lane Senior Living: 10 of 21 residents (2026-10)"},{"f":"33adb4fb-e4ef-465a-8483-41d81a08410a","a":"0.56","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #29 Legacy Lane Senior Living II: 6 of 21 residents (2026-10)"},{"f":"ebf47aef-5504-4508-885a-2b23a82b0018","a":"0.46","k":"aad0c79b-5aaf-475c-abb5-441b2c187d9e","n":"Bank & Merchant Fees - 2026 bank coding batch B5 - Census split - #16 Legacy Lane Senior Living III: 5 of 21 residents (2026-10)"}]},
{"t":"3a36c86d-4598-40f8-900f-4e4f6fb1eff4","l":"LLC-0007","a":"3.50","p":[{"f":"5244396a-034c-42e9-b09c-8fa7cb780dc8","a":"1.23","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #26 Legacy Senior Care: 6 of 17 residents (2026-05)"},{"f":"4530c7c8-bda0-4245-aa5d-d2f5d448a8bf","a":"1.24","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #27 Legacy Senior Care II: 6 of 17 residents (2026-05)"},{"f":"2e08ac8e-735f-421e-a2ed-3ee02fe905a7","a":"1.03","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","n":"Transportation - 2026 bank coding batch B5 - Census split - #6 Legacy Senior Care III: 5 of 17 residents (2026-05)"}]},
{"t":"19af0f9a-71cd-43b3-9a2a-a6d86d36865e","l":"LLC-0009","a":"15.00","p":[{"f":"a07a6cff-9439-43a0-a963-086afda53c75","a":"8.18","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #30 Loving Legacy Senior Care: 6 of 11 residents (2026-03)"},{"f":"85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61","a":"6.82","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #11 Loving Legacy Senior Care II: 5 of 11 residents (2026-03)"}]},
{"t":"6c835a55-93ff-4417-ba82-0b7fba723360","l":"LLC-0009","a":"2125.00","p":[{"f":"a07a6cff-9439-43a0-a963-086afda53c75","a":"2125.00","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f","n":"Professional Services - 2026 bank coding batch B5 - placement fee for E.G. H#30 - #30 Loving Legacy Senior Care"}]},
{"t":"c0b6e504-45d6-461c-a891-f463a8ced5c9","l":"LLC-0009","a":"13000.00","p":[{"f":"a07a6cff-9439-43a0-a963-086afda53c75","a":"7222.22","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66","n":"Consulting Fees - 2026 bank coding batch B5 - Census split - #30 Loving Legacy Senior Care: 5 of 9 residents (2026-10)"},{"f":"85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61","a":"5777.78","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66","n":"Consulting Fees - 2026 bank coding batch B5 - Census split - #11 Loving Legacy Senior Care II: 4 of 9 residents (2026-10)"}]},
{"t":"719071b0-3b75-4434-9c1c-a051b9284279","l":"LLC-0010","a":"1500.00","p":[{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"656.25","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","n":"Owner Draw / Owner Contribution - 2026 bank coding batch B5 - Census split - #24 Sacramento Senior Living II: 7 of 16 residents (2026-10)"},{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"562.50","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","n":"Owner Draw / Owner Contribution - 2026 bank coding batch B5 - Census split - #25 Sacramento Senior Living: 6 of 16 residents (2026-10)"},{"f":"479f5fa0-b084-4488-9a04-75c1a29e30af","a":"281.25","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","n":"Owner Draw / Owner Contribution - 2026 bank coding batch B5 - Census split - #7 Sacramento Senior Living III: 3 of 16 residents (2026-10)"}]},
{"t":"d8d78610-b6e0-413a-b0fa-ea382f7d8ca7","l":"LLC-0012","a":"50.00","p":[{"f":"9dc95263-0e93-4909-ac53-c881b802c542","a":"22.42","k":"7939f65c-c075-48a4-a110-625ca1871217","n":"Office Supplies - 2026 bank coding batch B5 - Census split - #23 Vita Bella Elderly Care III: 13 of 29 residents (2026-06)"},{"f":"383e4806-a2bf-4a24-8ec8-0742db9f2762","a":"17.24","k":"7939f65c-c075-48a4-a110-625ca1871217","n":"Office Supplies - 2026 bank coding batch B5 - Census split - #14 Vita Bella Elderly Care: 10 of 29 residents (2026-06)"},{"f":"221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc","a":"10.34","k":"7939f65c-c075-48a4-a110-625ca1871217","n":"Office Supplies - 2026 bank coding batch B5 - Census split - #18 Vita Bella Elderly Care II: 6 of 29 residents (2026-06)"}]},
{"t":"a6872d9b-f7d1-4360-a32f-6b70ebef2da6","l":"LLC-0012","a":"76.75","p":[{"f":"9dc95263-0e93-4909-ac53-c881b802c542","a":"32.89","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #23 Vita Bella Elderly Care III: 12 of 28 residents (2026-07)"},{"f":"383e4806-a2bf-4a24-8ec8-0742db9f2762","a":"27.41","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #14 Vita Bella Elderly Care: 10 of 28 residents (2026-07)"},{"f":"221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc","a":"16.45","k":"cd8ce097-0fcc-4673-9df0-846642418833","n":"Maintenance & Repairs - 2026 bank coding batch B5 - Census split - #18 Vita Bella Elderly Care II: 6 of 28 residents (2026-07)"}]},
{"t":"73d5629e-d5ed-4898-89ef-b19ed65b7a1e","l":"LLC-0013","a":"60.26","p":[{"f":null,"a":"60.26","k":"7939f65c-c075-48a4-a110-625ca1871217","n":"Office Supplies - 2026 bank coding batch B5 - company level"}]},
{"t":"a94c908e-a6fb-481b-9590-e77e9bcebd8a","l":"LLC-0013","a":"26.06","p":[{"f":null,"a":"26.06","k":"7939f65c-c075-48a4-a110-625ca1871217","n":"Office Supplies - 2026 bank coding batch B5 - company level"}]},
{"t":"1a95ab1b-1568-4f9b-863a-3f6a64548a2e","l":"LLC-0013","a":"29.00","p":[{"f":null,"a":"29.00","k":"67e076ab-3821-4b75-ad45-19bdc8aa354a","n":"Marketing & Advertising - 2026 bank coding batch B5 - company level"}]},
{"t":"9670b032-5a87-4e62-95ba-f0af4167205c","l":"LLC-0013","a":"33.95","p":[{"f":null,"a":"33.95","k":"7939f65c-c075-48a4-a110-625ca1871217","n":"Office Supplies - 2026 bank coding batch B5 - company level"}]}
]$plan$::jsonb;
  r record;
  v jsonb;
  n_coded int := 0;
  n_skip int := 0;
  n_lines int;
  n_parts int;
  v_total numeric;
  v_done_lines int;
  v_done_total numeric;
begin
  select count(*), sum((e->>'a')::numeric), sum(jsonb_array_length(e->'p'))
    into n_lines, v_total, n_parts
    from jsonb_array_elements(v_plan) e;
  if n_lines <> 27 or v_total <> 52348.29 or n_parts <> 71 then
    raise warning 'coding batch B5: plan check failed (% lines, %, % parts), nothing changed', n_lines, v_total, n_parts;
    return;
  end if;

  for r in select (e->>'t')::uuid as txn, e->>'l' as llc, (e->>'a')::numeric as amt, e->'p' as parts
             from jsonb_array_elements(v_plan) e loop
    begin
      perform 1 from public.bank_transaction b
       where b.id = r.txn and b.status = 'pending_coding' and b.direction = 'debit'
         and abs(b.amount) = r.amt and b.llc_id = r.llc
         and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
         and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
       for update;
      if not found then
        n_skip := n_skip + 1;
        raise warning 'coding batch B5: skipped % (no longer an uncoded debit as planned)', r.txn;
        continue;
      end if;

      insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount, notes)
      select r.txn, (p->>'f')::uuid, (p->>'k')::uuid, (p->>'a')::numeric, p->>'n'
        from jsonb_array_elements(r.parts) p;

      v := public.code_transaction(r.txn, null, null, null, false);
      if (v->>'success') is distinct from 'true' then
        raise exception 'code_transaction refused: %', coalesce(v->>'error', v::text);
      end if;
      n_coded := n_coded + 1;
    exception when others then
      n_skip := n_skip + 1;
      raise warning 'coding batch B5: skipped % (%)', r.txn, sqlerrm;
    end;
  end loop;

  -- post-check: how many planned lines are now coded with this batch's allocations
  select count(distinct a.bank_transaction_id), coalesce(sum(a.amount), 0)
    into v_done_lines, v_done_total
    from public.transaction_allocation a
    join public.bank_transaction b on b.id = a.bank_transaction_id and b.status = 'coded'
   where a.bank_transaction_id in (select (e->>'t')::uuid from jsonb_array_elements(v_plan) e)
     and a.notes like '%2026 bank coding batch B5%';
  raise notice 'coding batch B5: % coded, % skipped; planned lines now coded by B5: % of %, % of %',
    n_coded, n_skip, v_done_lines, n_lines, v_done_total, v_total;
  if v_done_lines < n_lines then
    raise warning 'coding batch B5: % planned line(s) not coded by this batch (see the skipped warnings)', n_lines - v_done_lines;
  end if;
exception when others then
  raise warning 'coding batch B5: stopped (%), nothing from this step was kept', sqlerrm;
end
$mig$;
