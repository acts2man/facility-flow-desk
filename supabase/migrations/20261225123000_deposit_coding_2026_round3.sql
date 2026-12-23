-- 2026 deposit coding, round 3: credits that are money one of our own companies
-- sent to another of our companies, coded on the receiving side to match how the
-- paying side is already coded.
-- 27 bank credits, $2640977.12, 52 allocation rows, backed by 52 coded debits.
-- (8 LLC-0006 900 credits dropped on review: forwarded MasterCare resident money, owner ICT process.)
--   paying side coded 560 Consulting (home company -> LLC-0013) -> 670 Consulting Fee Income
--   paying side coded 430 Placement (home company -> LLC-0014)  -> 660 Placement Fee Income
--   paying side coded 900 Intercompany Transfers                 -> 900 Intercompany Transfers
-- A credit is in the plan only when a debit at another of our companies has the
-- same exact amount, is dated 0-5 days before (or the same day), is already coded
-- to the one category above, and the pair is unique both ways (no other coded or
-- uncoded debit fits the credit, no other credit fits the debit). An LLC-0013
-- lump deposit is in the plan only when exactly one set of coded 560 debits in
-- that window adds up to it and no uncoded debit could stand in. Each debit backs
-- one credit only. LLC-0013 / LLC-0014 lines go to the company's office facility;
-- 900 lines at a home company are split by resident census for the month
-- (remainder on the largest home), or go to the company's only home.
-- Left out (see excluded.csv): MasterCare pass-through and other wrong-account
-- resident money (owner ICT process), lumps with no unique all-560 set, groups of
-- equal amounts, lines with an uncoded or second candidate, lines next to open
-- resident payments of the same amount, and everything with no coded match.
-- A credit is coded only if it is still an uncoded, unmatched credit with the same
-- amount and company, no allocation and no payment, and every backing debit is
-- still coded at its company with the planned amount, all of it to the planned
-- category. code_transaction then checks the split and marks it coded. A line that
-- fails is skipped with a warning; the rest still go in. Ids only. Never fails
-- the deploy. Re-running codes nothing new.
do $mig$
declare
  v_plan jsonb := $plan$[
{"t":"b4dec24c-d73a-4911-a861-88ab264fef5b","l":"LLC-0008","a":"1000","k":"900","d":[{"id":"22b9a342-dc0d-4826-945a-c142e73429e6","l":"LLC-0013","a":"1000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f"}],"p":[{"f":"34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8","a":"1000.00","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","n":"Intercompany transfer in - 2026 deposit coding round 3 - backing debit 22b9a342-dc0d-4826-945a-c142e73429e6 - Census split - #2 Love and Serenity II: 6 of 6 residents (2026-01)"}]},
{"t":"78fc8fbd-09b3-483f-b0f8-be489b7171ee","l":"LLC-0011","a":"5000","k":"900","d":[{"id":"e4c143c5-eb3d-47a9-acc0-8c9bf451be53","l":"LLC-0013","a":"5000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f"}],"p":[{"f":"f2f884b9-b5cd-47d3-aa70-04e5ab50284f","a":"5000.00","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","n":"Intercompany transfer in - 2026 deposit coding round 3 - backing debit e4c143c5-eb3d-47a9-acc0-8c9bf451be53 - Census split - #19 Villa Natomas Elderly Care: 5 of 5 residents (2026-02)"}]},
{"t":"b2ca30b8-c49e-4228-b397-90b7f9fe1a75","l":"LLC-0011","a":"8000","k":"900","d":[{"id":"28bed11e-693f-43af-9c3d-cf133c98a72b","l":"LLC-0013","a":"8000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f"}],"p":[{"f":"f2f884b9-b5cd-47d3-aa70-04e5ab50284f","a":"8000.00","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","n":"Intercompany transfer in - 2026 deposit coding round 3 - backing debit 28bed11e-693f-43af-9c3d-cf133c98a72b - Census split - #19 Villa Natomas Elderly Care: 6 of 6 residents (2026-03)"}]},
{"t":"159dd71e-8e73-4154-b99d-97b62bb94b65","l":"LLC-0013","a":"5000","k":"670","d":[{"id":"a1636755-3888-42d7-a2b6-4820375daa5e","l":"LLC-0012","a":"5000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"5000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit a1636755-3888-42d7-a2b6-4820375daa5e"}]},
{"t":"4fe11810-35eb-4688-9ea7-90b09c0eb8f2","l":"LLC-0013","a":"26000","k":"670","d":[{"id":"e1a295cf-b586-4bea-9636-bf2944686558","l":"LLC-0004","a":"26000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"26000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit e1a295cf-b586-4bea-9636-bf2944686558"}]},
{"t":"589eb5c7-11b2-4251-8f87-7ed51bd18ffa","l":"LLC-0013","a":"5000","k":"670","d":[{"id":"a1e6f095-3d4f-48bb-8f64-2571c7dec443","l":"LLC-0012","a":"5000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"5000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit a1e6f095-3d4f-48bb-8f64-2571c7dec443"}]},
{"t":"6d46af75-3edb-4370-856d-8f2382e47018","l":"LLC-0013","a":"1485000","k":"670","d":[{"id":"49e50e77-1863-4ebe-a3ba-bcdad39ffccb","l":"LLC-0010","a":"250000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"4cd0f91f-3026-4202-a33b-62ac7d6350b8","l":"LLC-0001","a":"225000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"83714a19-49bf-4590-a986-61d131135b05","l":"LLC-0005","a":"150000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"f3b4e303-a713-4b4c-b74d-cafcab334a88","l":"LLC-0004","a":"90000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"c0bf6726-dc62-4c54-aaac-c7f3e1fe63f7","l":"LLC-0002","a":"110000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"902ddd0d-4847-45aa-9d8e-c666171ec022","l":"LLC-0009","a":"85000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"3dd9636f-2b97-4178-a12e-bfb28713856c","l":"LLC-0007","a":"275000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"89adbe8a-e12a-42db-b581-4f4d738747b7","l":"LLC-0006","a":"300000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"250000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 49e50e77-1863-4ebe-a3ba-bcdad39ffccb"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"225000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 4cd0f91f-3026-4202-a33b-62ac7d6350b8"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"150000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 83714a19-49bf-4590-a986-61d131135b05"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"90000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit f3b4e303-a713-4b4c-b74d-cafcab334a88"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"110000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit c0bf6726-dc62-4c54-aaac-c7f3e1fe63f7"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"85000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 902ddd0d-4847-45aa-9d8e-c666171ec022"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"275000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 3dd9636f-2b97-4178-a12e-bfb28713856c"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"300000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 89adbe8a-e12a-42db-b581-4f4d738747b7"}]},
{"t":"74621555-ab98-4717-9b3c-7b681b10cf2a","l":"LLC-0013","a":"69000","k":"670","d":[{"id":"d248faa2-c25b-4ca7-888c-717fd6808e07","l":"LLC-0006","a":"7000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"de34506b-8130-478f-a1ac-867d661d98c1","l":"LLC-0006","a":"8000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"1d63c03f-2c1f-43f2-b227-f9cce8fe3780","l":"LLC-0006","a":"8000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"22bd6ae6-cdca-412e-ab97-2d6d549f8cf9","l":"LLC-0006","a":"8000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"44eb84f8-e7f1-4a87-87f4-8fbf6737968e","l":"LLC-0006","a":"8000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"72023790-e217-410c-9af7-1d7a9277735e","l":"LLC-0006","a":"8000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"ee51de7b-e63f-4139-99d2-6c4eb135d827","l":"LLC-0006","a":"8000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"ebd19db2-1816-45e2-999a-74dd9b3d5664","l":"LLC-0006","a":"8000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"11d831a7-928e-4ddf-aefa-b715903b46cb","l":"LLC-0006","a":"6000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"7000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit d248faa2-c25b-4ca7-888c-717fd6808e07"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"8000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit de34506b-8130-478f-a1ac-867d661d98c1"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"8000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 1d63c03f-2c1f-43f2-b227-f9cce8fe3780"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"8000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 22bd6ae6-cdca-412e-ab97-2d6d549f8cf9"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"8000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 44eb84f8-e7f1-4a87-87f4-8fbf6737968e"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"8000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 72023790-e217-410c-9af7-1d7a9277735e"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"8000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit ee51de7b-e63f-4139-99d2-6c4eb135d827"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"8000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit ebd19db2-1816-45e2-999a-74dd9b3d5664"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"6000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 11d831a7-928e-4ddf-aefa-b715903b46cb"}]},
{"t":"948c19a8-4044-4fd9-bbd4-fd3de4c579c3","l":"LLC-0013","a":"6000","k":"670","d":[{"id":"64d7c0c7-b227-4222-85a9-b73d5e37ff82","l":"LLC-0006","a":"6000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"6000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 64d7c0c7-b227-4222-85a9-b73d5e37ff82"}]},
{"t":"95d0241d-8b32-456e-8975-82427475ddd3","l":"LLC-0013","a":"5000","k":"670","d":[{"id":"2651fc2e-59a5-42e9-8269-8905849e5da4","l":"LLC-0012","a":"5000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"5000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 2651fc2e-59a5-42e9-8269-8905849e5da4"}]},
{"t":"ae2931c0-fca7-4a9b-bd70-7efd51964394","l":"LLC-0013","a":"136000","k":"670","d":[{"id":"883deebb-d315-4f8d-a6b0-8461a4f17727","l":"LLC-0003","a":"136000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"136000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 883deebb-d315-4f8d-a6b0-8461a4f17727"}]},
{"t":"d30a5ff5-3b49-413d-8a2b-cb175f27f32c","l":"LLC-0013","a":"735000","k":"670","d":[{"id":"947b3f92-fd03-4da3-8b4f-16197b0b9ba9","l":"LLC-0003","a":"330000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"6782edb4-55d6-40da-a897-bacbf240bacd","l":"LLC-0004","a":"52000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"3098dd1a-3581-4281-a5d5-da203b3332b0","l":"LLC-0011","a":"53000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"49d3c939-7157-46b1-8660-8bd5efa277fb","l":"LLC-0012","a":"300000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"330000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 947b3f92-fd03-4da3-8b4f-16197b0b9ba9"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"52000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 6782edb4-55d6-40da-a897-bacbf240bacd"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"53000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 3098dd1a-3581-4281-a5d5-da203b3332b0"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"300000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 49d3c939-7157-46b1-8660-8bd5efa277fb"}]},
{"t":"f171a2ae-b885-4443-853c-9b80eece6d67","l":"LLC-0013","a":"50000","k":"670","d":[{"id":"d79f411c-beb9-4868-9e77-9cba458f75b5","l":"LLC-0004","a":"7000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"42949593-77f6-4cb6-b17d-9395c56257d2","l":"LLC-0004","a":"7000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"772d098b-0a82-4e74-8ee4-4b486394be4f","l":"LLC-0004","a":"5000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"794af301-0aa4-467c-b41c-4106b2cd7102","l":"LLC-0004","a":"7000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"8679961a-98b9-425d-b231-a5298d839d11","l":"LLC-0004","a":"6000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"8cd46c00-fdb9-4148-b426-8d2d6039f743","l":"LLC-0004","a":"5000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"f082552e-d4a9-4d3d-9f47-761e100d3105","l":"LLC-0004","a":"7000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"},{"id":"f3ece556-09f6-45ef-a2c2-e9a0af650ae3","l":"LLC-0004","a":"6000","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66"}],"p":[{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"7000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit d79f411c-beb9-4868-9e77-9cba458f75b5"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"7000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 42949593-77f6-4cb6-b17d-9395c56257d2"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"5000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 772d098b-0a82-4e74-8ee4-4b486394be4f"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"7000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 794af301-0aa4-467c-b41c-4106b2cd7102"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"6000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 8679961a-98b9-425d-b231-a5298d839d11"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"5000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit 8cd46c00-fdb9-4148-b426-8d2d6039f743"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"7000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit f082552e-d4a9-4d3d-9f47-761e100d3105"},{"f":"fe0433b0-2835-4d89-8d10-1c1300f87036","a":"6000","k":"67472abb-be6a-490b-a254-2ec7e5b8cce8","n":"Consulting fee income - 2026 deposit coding round 3 - backing debit f3ece556-09f6-45ef-a2c2-e9a0af650ae3"}]},
{"t":"0024cb61-ca6e-45d3-9cba-059ee4d39933","l":"LLC-0014","a":"3031.05","k":"660","d":[{"id":"3eb41481-c6eb-4d62-91c2-67a48f3d5679","l":"LLC-0012","a":"3031.05","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"3031.05","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit 3eb41481-c6eb-4d62-91c2-67a48f3d5679"}]},
{"t":"1535c16f-f024-442c-a2bd-6a0d8fbe5270","l":"LLC-0014","a":"3031.05","k":"660","d":[{"id":"2fb6f239-2cbe-4e70-9751-6cedd4595328","l":"LLC-0007","a":"3031.05","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"3031.05","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit 2fb6f239-2cbe-4e70-9751-6cedd4595328"}]},
{"t":"27f2920f-23b0-4a9d-958f-e806facea70a","l":"LLC-0014","a":"8000","k":"900","d":[{"id":"7553b666-847f-4691-ac2c-ebf691824e53","l":"LLC-0013","a":"8000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"8000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","n":"Intercompany transfer in - 2026 deposit coding round 3 - backing debit 7553b666-847f-4691-ac2c-ebf691824e53"}]},
{"t":"3dca5b37-1589-4893-b3a0-ba90f624e174","l":"LLC-0014","a":"2250","k":"660","d":[{"id":"840d77d7-e3eb-408a-9a79-af81caa14118","l":"LLC-0006","a":"2250","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"2250","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit 840d77d7-e3eb-408a-9a79-af81caa14118"}]},
{"t":"3f6fa731-141a-455c-b710-2c5ff1f86269","l":"LLC-0014","a":"1913.14","k":"660","d":[{"id":"60c5a88d-b392-4738-b3c6-01dfc1612ddd","l":"LLC-0001","a":"1913.14","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"1913.14","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit 60c5a88d-b392-4738-b3c6-01dfc1612ddd"}]},
{"t":"541cd89d-77b9-4623-9435-c6d4566a4201","l":"LLC-0014","a":"2828.98","k":"660","d":[{"id":"c2c387b7-6ffb-47d7-9322-6e0dc93ccde4","l":"LLC-0010","a":"2828.98","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"2828.98","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit c2c387b7-6ffb-47d7-9322-6e0dc93ccde4"}]},
{"t":"7bc38143-d22e-4dad-b42d-84f0d5f4de0f","l":"LLC-0014","a":"3031.05","k":"660","d":[{"id":"fa6d8886-36bc-409b-bcde-c2994d14af61","l":"LLC-0003","a":"3031.05","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"3031.05","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit fa6d8886-36bc-409b-bcde-c2994d14af61"}]},
{"t":"7f080650-694e-497f-bf2b-52a8b7adb3ac","l":"LLC-0014","a":"2500","k":"660","d":[{"id":"5c8a1be6-7f83-4e9e-bdb3-a40c3a0c066d","l":"LLC-0008","a":"2500","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"2500","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit 5c8a1be6-7f83-4e9e-bdb3-a40c3a0c066d"}]},
{"t":"a3b54231-b935-4a80-bf87-54deb10e50e0","l":"LLC-0014","a":"3250","k":"660","d":[{"id":"456d00f7-9105-40fd-94a3-dda92c6b7ed8","l":"LLC-0006","a":"3250","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"3250","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit 456d00f7-9105-40fd-94a3-dda92c6b7ed8"}]},
{"t":"c3fe303c-1020-4f7d-b5d3-576004e536d5","l":"LLC-0014","a":"3141.85","k":"660","d":[{"id":"23b514c3-7aac-4662-85a6-56a0d4e6eeda","l":"LLC-0012","a":"3141.85","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"3141.85","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit 23b514c3-7aac-4662-85a6-56a0d4e6eeda"}]},
{"t":"cb970509-77bc-4304-84ac-cf0561a71b11","l":"LLC-0014","a":"3000","k":"660","d":[{"id":"68bca7ef-f470-4d6e-bedf-2471a5fa3c86","l":"LLC-0001","a":"3000","k":"c64466ab-1e09-4953-9dc6-3a4e15112c8f"}],"p":[{"f":"18b09d25-23da-4fcf-8082-37f73dfb503c","a":"3000","k":"c80d6d36-20c6-426b-9277-8a71b5b82790","n":"Placement fee income - 2026 deposit coding round 3 - backing debit 68bca7ef-f470-4d6e-bedf-2471a5fa3c86"}]},
{"t":"21792fae-4b5c-4c03-bab9-1b2a0ecf7676","l":"LLC-0015","a":"10000","k":"900","d":[{"id":"3033fa66-3d30-4b78-8f8a-58779c36b5ed","l":"LLC-0013","a":"10000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f"}],"p":[{"f":"8c84e811-331c-4671-99fd-90645726a398","a":"10000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","n":"Intercompany transfer in - 2026 deposit coding round 3 - backing debit 3033fa66-3d30-4b78-8f8a-58779c36b5ed - only home of the company (#32 Peaceful Living); no census rows for 2026-08"}]},
{"t":"5fed8d10-7513-4b73-ab23-4b8599b7f860","l":"LLC-0015","a":"55000","k":"900","d":[{"id":"105e008f-dc14-46ef-bad2-a44a76c8715c","l":"LLC-0013","a":"55000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f"}],"p":[{"f":"8c84e811-331c-4671-99fd-90645726a398","a":"55000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","n":"Intercompany transfer in - 2026 deposit coding round 3 - backing debit 105e008f-dc14-46ef-bad2-a44a76c8715c - only home of the company (#32 Peaceful Living); no census rows for 2026-10"}]},
{"t":"c34f4a9f-38d7-4154-939f-83278064e9fd","l":"LLC-0015","a":"4000","k":"900","d":[{"id":"59d4315a-d2e7-41ed-ba42-2bd1dfc1044d","l":"LLC-0013","a":"4000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f"}],"p":[{"f":"8c84e811-331c-4671-99fd-90645726a398","a":"4000","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","n":"Intercompany transfer in - 2026 deposit coding round 3 - backing debit 59d4315a-d2e7-41ed-ba42-2bd1dfc1044d - only home of the company (#32 Peaceful Living); no census rows for 2026-05"}]}
]$plan$::jsonb;
  r record;
  v jsonb;
  n_coded int := 0;
  n_skip int := 0;
  n_lines int;
  n_parts int;
  n_debits int;
  v_total numeric;
  v_done_lines int;
  v_done_total numeric;
begin
  select count(*), sum((e->>'a')::numeric), sum(jsonb_array_length(e->'p')), sum(jsonb_array_length(e->'d'))
    into n_lines, v_total, n_parts, n_debits
    from jsonb_array_elements(v_plan) e;
  if n_lines <> 27 or v_total <> 2640977.12 or n_parts <> 52 or n_debits <> 52
     or (select count(distinct d->>'id') from jsonb_array_elements(v_plan) e, jsonb_array_elements(e->'d') d) <> 52 then
    raise warning 'deposit coding round 3: plan check failed (% lines, %, % parts, % debits), nothing changed', n_lines, v_total, n_parts, n_debits;
    return;
  end if;

  for r in select (e->>'t')::uuid as txn, e->>'l' as llc, (e->>'a')::numeric as amt, e->'p' as parts, e->'d' as debits
             from jsonb_array_elements(v_plan) e loop
    begin
      perform 1 from public.bank_transaction b
       where b.id = r.txn and b.status = 'pending_coding' and b.direction = 'credit'
         and abs(b.amount) = r.amt and b.llc_id = r.llc
         and not coalesce(b.has_matched_payments, false)
         and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
         and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
       for update;
      if not found then
        n_skip := n_skip + 1;
        raise warning 'deposit coding round 3: skipped % (no longer an uncoded credit as planned)', r.txn;
        continue;
      end if;

      if exists (
        select 1
          from jsonb_array_elements(r.debits) d
          left join public.bank_transaction b on b.id = (d->>'id')::uuid
         where b.id is null
            or b.status is distinct from 'coded'
            or b.direction is distinct from 'debit'
            or b.llc_id is distinct from d->>'l'
            or abs(b.amount) <> (d->>'a')::numeric
            or (select count(*) from public.transaction_allocation a
                 where a.bank_transaction_id = b.id
                   and a.expense_category_id is distinct from (d->>'k')::uuid) > 0
            or (select coalesce(sum(a.amount), 0) from public.transaction_allocation a
                 where a.bank_transaction_id = b.id) <> (d->>'a')::numeric
      ) then
        n_skip := n_skip + 1;
        raise warning 'deposit coding round 3: skipped % (a backing debit changed since the plan)', r.txn;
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
      raise warning 'deposit coding round 3: skipped % (%)', r.txn, sqlerrm;
    end;
  end loop;

  -- post-check: how many planned lines are now coded with this round's allocations
  select count(distinct a.bank_transaction_id), coalesce(sum(a.amount), 0)
    into v_done_lines, v_done_total
    from public.transaction_allocation a
    join public.bank_transaction b on b.id = a.bank_transaction_id and b.status = 'coded'
   where a.bank_transaction_id in (select (e->>'t')::uuid from jsonb_array_elements(v_plan) e)
     and a.notes like '%2026 deposit coding round 3%';
  raise notice 'deposit coding round 3: % coded, % skipped; planned lines now coded by round 3: % of %, % of %',
    n_coded, n_skip, v_done_lines, n_lines, v_done_total, v_total;
  if v_done_lines < n_lines then
    raise warning 'deposit coding round 3: % planned line(s) not coded by this round (see the skipped warnings)', n_lines - v_done_lines;
  end if;
exception when others then
  raise warning 'deposit coding round 3: stopped (%), nothing from this step was kept', sqlerrm;
end
$mig$;
