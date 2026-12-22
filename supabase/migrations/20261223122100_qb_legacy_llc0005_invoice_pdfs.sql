-- QuickBooks import, Golden Residence (LLC-0005): attach the QuickBooks invoice PDF to the 51 invoices of
-- batches QB-LEGACY-2026-12-LLC0005-P3-B01..B05. Only sets accounting_invoice.attachment_urls. pdf_url is not touched.
-- DO NOT MERGE before the 51 PDFs are uploaded to billing-documents (see PDF_ATTACH_LOG.md): rows without a stored
-- object are skipped, and this file runs only once.
-- Guards: exact invoice ids, each tied to its own import batch; only rows whose attachment_urls is still null; only when
-- the storage object exists. Re-running writes nothing. A failure is reported as a warning and never fails the deploy.
do $$
declare v_n int; v_linked int;
begin
  begin
    with x(id, batch, url, path) as (values
    ('06235196-d1fb-4e18-857f-e82db87eef67'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/06235196-d1fb-4e18-857f-e82db87eef67/1797570000000-0.pdf','invoice-attachments/06235196-d1fb-4e18-857f-e82db87eef67/1797570000000-0.pdf'),
    ('0b664b60-bc25-4790-9d9f-62feb3a0f1ff'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/0b664b60-bc25-4790-9d9f-62feb3a0f1ff/1797570000000-0.pdf','invoice-attachments/0b664b60-bc25-4790-9d9f-62feb3a0f1ff/1797570000000-0.pdf'),
    ('11b5b1ce-b6b6-4532-9b55-5dcca84c72c2'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B03'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/11b5b1ce-b6b6-4532-9b55-5dcca84c72c2/1797570000000-0.pdf','invoice-attachments/11b5b1ce-b6b6-4532-9b55-5dcca84c72c2/1797570000000-0.pdf'),
    ('120da29f-a658-4e52-b6d0-7a7bc388e378'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/120da29f-a658-4e52-b6d0-7a7bc388e378/1797570000000-0.pdf','invoice-attachments/120da29f-a658-4e52-b6d0-7a7bc388e378/1797570000000-0.pdf'),
    ('126bffa9-1656-4b9b-b9a9-dcca612d8837'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/126bffa9-1656-4b9b-b9a9-dcca612d8837/1797570000000-0.pdf','invoice-attachments/126bffa9-1656-4b9b-b9a9-dcca612d8837/1797570000000-0.pdf'),
    ('15abc788-0ad7-4f7b-924b-5758c86a1bb7'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/15abc788-0ad7-4f7b-924b-5758c86a1bb7/1797570000000-0.pdf','invoice-attachments/15abc788-0ad7-4f7b-924b-5758c86a1bb7/1797570000000-0.pdf'),
    ('22ad336b-e5eb-4266-a81c-2978a354df15'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B02'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/22ad336b-e5eb-4266-a81c-2978a354df15/1797570000000-0.pdf','invoice-attachments/22ad336b-e5eb-4266-a81c-2978a354df15/1797570000000-0.pdf'),
    ('22b63bfc-0354-48a2-881f-0c5aa925cd03'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/22b63bfc-0354-48a2-881f-0c5aa925cd03/1797570000000-0.pdf','invoice-attachments/22b63bfc-0354-48a2-881f-0c5aa925cd03/1797570000000-0.pdf'),
    ('23ed5903-c756-4d2c-9a22-447f0a463ff2'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/23ed5903-c756-4d2c-9a22-447f0a463ff2/1797570000000-0.pdf','invoice-attachments/23ed5903-c756-4d2c-9a22-447f0a463ff2/1797570000000-0.pdf'),
    ('28263a36-e445-4a27-bae2-e75cf5bfe796'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B03'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/28263a36-e445-4a27-bae2-e75cf5bfe796/1797570000000-0.pdf','invoice-attachments/28263a36-e445-4a27-bae2-e75cf5bfe796/1797570000000-0.pdf'),
    ('2ae0c9c9-21df-4a79-ade1-7b55db8e3bf4'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B02'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/2ae0c9c9-21df-4a79-ade1-7b55db8e3bf4/1797570000000-0.pdf','invoice-attachments/2ae0c9c9-21df-4a79-ade1-7b55db8e3bf4/1797570000000-0.pdf'),
    ('2c7a00e4-ec94-489e-8ae1-14aa927a9b81'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/2c7a00e4-ec94-489e-8ae1-14aa927a9b81/1797570000000-0.pdf','invoice-attachments/2c7a00e4-ec94-489e-8ae1-14aa927a9b81/1797570000000-0.pdf'),
    ('351e5884-5435-4ec3-846f-2be43c103655'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/351e5884-5435-4ec3-846f-2be43c103655/1797570000000-0.pdf','invoice-attachments/351e5884-5435-4ec3-846f-2be43c103655/1797570000000-0.pdf'),
    ('3cc82584-9bc5-4f46-9522-36b8a405bc97'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/3cc82584-9bc5-4f46-9522-36b8a405bc97/1797570000000-0.pdf','invoice-attachments/3cc82584-9bc5-4f46-9522-36b8a405bc97/1797570000000-0.pdf'),
    ('487f8031-4dc2-4b2c-afd9-b1fc2157d1b4'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/487f8031-4dc2-4b2c-afd9-b1fc2157d1b4/1797570000000-0.pdf','invoice-attachments/487f8031-4dc2-4b2c-afd9-b1fc2157d1b4/1797570000000-0.pdf'),
    ('4cd4cbfe-e8aa-4003-9aee-c8df67e93d3c'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B03'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/4cd4cbfe-e8aa-4003-9aee-c8df67e93d3c/1797570000000-0.pdf','invoice-attachments/4cd4cbfe-e8aa-4003-9aee-c8df67e93d3c/1797570000000-0.pdf'),
    ('5e8b4690-cee6-481d-9cfb-8e299d5712be'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B02'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/5e8b4690-cee6-481d-9cfb-8e299d5712be/1797570000000-0.pdf','invoice-attachments/5e8b4690-cee6-481d-9cfb-8e299d5712be/1797570000000-0.pdf'),
    ('64c92c3b-c976-4108-849d-f69c17318bf6'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/64c92c3b-c976-4108-849d-f69c17318bf6/1797570000000-0.pdf','invoice-attachments/64c92c3b-c976-4108-849d-f69c17318bf6/1797570000000-0.pdf'),
    ('66707591-1dce-4be4-8b27-807b5f789cab'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B02'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/66707591-1dce-4be4-8b27-807b5f789cab/1797570000000-0.pdf','invoice-attachments/66707591-1dce-4be4-8b27-807b5f789cab/1797570000000-0.pdf'),
    ('6775fd59-e9e4-4ab1-8828-25b89b2d0d33'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/6775fd59-e9e4-4ab1-8828-25b89b2d0d33/1797570000000-0.pdf','invoice-attachments/6775fd59-e9e4-4ab1-8828-25b89b2d0d33/1797570000000-0.pdf'),
    ('6e70164f-1d2e-4681-8b8d-14ec007767e0'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/6e70164f-1d2e-4681-8b8d-14ec007767e0/1797570000000-0.pdf','invoice-attachments/6e70164f-1d2e-4681-8b8d-14ec007767e0/1797570000000-0.pdf'),
    ('72c57ab6-570d-400c-b7e4-a4f2f06fbbeb'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/72c57ab6-570d-400c-b7e4-a4f2f06fbbeb/1797570000000-0.pdf','invoice-attachments/72c57ab6-570d-400c-b7e4-a4f2f06fbbeb/1797570000000-0.pdf'),
    ('75c1db81-c8cb-4b41-8ed3-da0b8589dc0b'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/75c1db81-c8cb-4b41-8ed3-da0b8589dc0b/1797570000000-0.pdf','invoice-attachments/75c1db81-c8cb-4b41-8ed3-da0b8589dc0b/1797570000000-0.pdf'),
    ('75df0ae5-90ec-45d5-b6b3-f55143ba46eb'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/75df0ae5-90ec-45d5-b6b3-f55143ba46eb/1797570000000-0.pdf','invoice-attachments/75df0ae5-90ec-45d5-b6b3-f55143ba46eb/1797570000000-0.pdf'),
    ('76e17bbd-37bc-4ee4-9979-b30562891c32'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/76e17bbd-37bc-4ee4-9979-b30562891c32/1797570000000-0.pdf','invoice-attachments/76e17bbd-37bc-4ee4-9979-b30562891c32/1797570000000-0.pdf'),
    ('7842300f-22dd-477f-8fa3-72bd86fb8f78'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/7842300f-22dd-477f-8fa3-72bd86fb8f78/1797570000000-0.pdf','invoice-attachments/7842300f-22dd-477f-8fa3-72bd86fb8f78/1797570000000-0.pdf'),
    ('7aae9e12-f690-4619-9416-15b9c43b72e9'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/7aae9e12-f690-4619-9416-15b9c43b72e9/1797570000000-0.pdf','invoice-attachments/7aae9e12-f690-4619-9416-15b9c43b72e9/1797570000000-0.pdf'),
    ('82f06e29-b449-4c51-8470-7078055f5431'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/82f06e29-b449-4c51-8470-7078055f5431/1797570000000-0.pdf','invoice-attachments/82f06e29-b449-4c51-8470-7078055f5431/1797570000000-0.pdf'),
    ('83ef7a45-0441-4702-bf8c-04a80a31476e'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/83ef7a45-0441-4702-bf8c-04a80a31476e/1797570000000-0.pdf','invoice-attachments/83ef7a45-0441-4702-bf8c-04a80a31476e/1797570000000-0.pdf'),
    ('8761b11e-783a-4608-a73b-0a4af068b21a'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/8761b11e-783a-4608-a73b-0a4af068b21a/1797570000000-0.pdf','invoice-attachments/8761b11e-783a-4608-a73b-0a4af068b21a/1797570000000-0.pdf'),
    ('973b8a69-8ba2-4f91-82ac-e5b8a675b7d7'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B03'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/973b8a69-8ba2-4f91-82ac-e5b8a675b7d7/1797570000000-0.pdf','invoice-attachments/973b8a69-8ba2-4f91-82ac-e5b8a675b7d7/1797570000000-0.pdf'),
    ('995ed2e8-bf30-4e3c-95be-4851b7b94652'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/995ed2e8-bf30-4e3c-95be-4851b7b94652/1797570000000-0.pdf','invoice-attachments/995ed2e8-bf30-4e3c-95be-4851b7b94652/1797570000000-0.pdf'),
    ('ae287de1-2292-412d-8040-7ccd9c6683b0'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B02'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/ae287de1-2292-412d-8040-7ccd9c6683b0/1797570000000-0.pdf','invoice-attachments/ae287de1-2292-412d-8040-7ccd9c6683b0/1797570000000-0.pdf'),
    ('b392ba25-c105-411d-9e41-d82f15e077dc'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B03'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/b392ba25-c105-411d-9e41-d82f15e077dc/1797570000000-0.pdf','invoice-attachments/b392ba25-c105-411d-9e41-d82f15e077dc/1797570000000-0.pdf'),
    ('b73a0819-fed2-4e01-a545-5c51ea5f58a5'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/b73a0819-fed2-4e01-a545-5c51ea5f58a5/1797570000000-0.pdf','invoice-attachments/b73a0819-fed2-4e01-a545-5c51ea5f58a5/1797570000000-0.pdf'),
    ('b8bf7508-430a-4563-8123-e75b6f1fadc1'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/b8bf7508-430a-4563-8123-e75b6f1fadc1/1797570000000-0.pdf','invoice-attachments/b8bf7508-430a-4563-8123-e75b6f1fadc1/1797570000000-0.pdf'),
    ('bbbbfdc3-f7df-4701-93e6-876caab1dd11'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/bbbbfdc3-f7df-4701-93e6-876caab1dd11/1797570000000-0.pdf','invoice-attachments/bbbbfdc3-f7df-4701-93e6-876caab1dd11/1797570000000-0.pdf'),
    ('bfa82b4d-395e-4534-9eb3-a8a2b8877848'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/bfa82b4d-395e-4534-9eb3-a8a2b8877848/1797570000000-0.pdf','invoice-attachments/bfa82b4d-395e-4534-9eb3-a8a2b8877848/1797570000000-0.pdf'),
    ('c8e3393f-f08c-4ba9-85af-96fca6479c01'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/c8e3393f-f08c-4ba9-85af-96fca6479c01/1797570000000-0.pdf','invoice-attachments/c8e3393f-f08c-4ba9-85af-96fca6479c01/1797570000000-0.pdf'),
    ('d486c9ec-2e85-4e83-9696-fbda95fbd397'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/d486c9ec-2e85-4e83-9696-fbda95fbd397/1797570000000-0.pdf','invoice-attachments/d486c9ec-2e85-4e83-9696-fbda95fbd397/1797570000000-0.pdf'),
    ('d526121b-90d5-4336-aec5-4e52da38f60c'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/d526121b-90d5-4336-aec5-4e52da38f60c/1797570000000-0.pdf','invoice-attachments/d526121b-90d5-4336-aec5-4e52da38f60c/1797570000000-0.pdf'),
    ('d5ff0eb7-932d-4d34-87ba-0f587cc249cc'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/d5ff0eb7-932d-4d34-87ba-0f587cc249cc/1797570000000-0.pdf','invoice-attachments/d5ff0eb7-932d-4d34-87ba-0f587cc249cc/1797570000000-0.pdf'),
    ('dce729b4-3403-48e9-999e-0ce4be8f2279'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/dce729b4-3403-48e9-999e-0ce4be8f2279/1797570000000-0.pdf','invoice-attachments/dce729b4-3403-48e9-999e-0ce4be8f2279/1797570000000-0.pdf'),
    ('e13776e1-3a48-4b57-b56b-0acd6e19df19'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/e13776e1-3a48-4b57-b56b-0acd6e19df19/1797570000000-0.pdf','invoice-attachments/e13776e1-3a48-4b57-b56b-0acd6e19df19/1797570000000-0.pdf'),
    ('e52f5ac2-0edb-4000-b4f3-0e83edccf820'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/e52f5ac2-0edb-4000-b4f3-0e83edccf820/1797570000000-0.pdf','invoice-attachments/e52f5ac2-0edb-4000-b4f3-0e83edccf820/1797570000000-0.pdf'),
    ('e86810d6-8188-4700-af8c-47f38eb94819'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/e86810d6-8188-4700-af8c-47f38eb94819/1797570000000-0.pdf','invoice-attachments/e86810d6-8188-4700-af8c-47f38eb94819/1797570000000-0.pdf'),
    ('eafae0cb-f144-4e3c-8abc-c1b61c1b8d49'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B02'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/eafae0cb-f144-4e3c-8abc-c1b61c1b8d49/1797570000000-0.pdf','invoice-attachments/eafae0cb-f144-4e3c-8abc-c1b61c1b8d49/1797570000000-0.pdf'),
    ('f0111513-d56e-4456-9eca-edc004d0a034'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B05'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/f0111513-d56e-4456-9eca-edc004d0a034/1797570000000-0.pdf','invoice-attachments/f0111513-d56e-4456-9eca-edc004d0a034/1797570000000-0.pdf'),
    ('f42ba105-f1e8-41bc-86ed-f597626a2ec0'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B01'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/f42ba105-f1e8-41bc-86ed-f597626a2ec0/1797570000000-0.pdf','invoice-attachments/f42ba105-f1e8-41bc-86ed-f597626a2ec0/1797570000000-0.pdf'),
    ('faac4c24-3365-4cb2-b687-f1f3c0dab95a'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B02'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/faac4c24-3365-4cb2-b687-f1f3c0dab95a/1797570000000-0.pdf','invoice-attachments/faac4c24-3365-4cb2-b687-f1f3c0dab95a/1797570000000-0.pdf'),
    ('faf16d4e-6657-4cce-b9d6-94dc6ffb05a9'::uuid,'QB-LEGACY-2026-12-LLC0005-P3-B04'::text,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/faf16d4e-6657-4cce-b9d6-94dc6ffb05a9/1797570000000-0.pdf','invoice-attachments/faf16d4e-6657-4cce-b9d6-94dc6ffb05a9/1797570000000-0.pdf')
    )
    update public.accounting_invoice i
       set attachment_urls = array[x.url]
      from x
     where i.id = x.id
       and i.attachment_urls is null
       and i.import_batch_id is not distinct from x.batch
       and exists (select 1 from storage.objects o where o.bucket_id = 'billing-documents' and o.name = x.path);
    get diagnostics v_n = row_count;
    raise notice 'invoice PDFs attached: %', v_n;

    select count(*) into v_linked
      from public.accounting_invoice i
     where i.id in (
    '06235196-d1fb-4e18-857f-e82db87eef67'::uuid,
    '0b664b60-bc25-4790-9d9f-62feb3a0f1ff'::uuid,
    '11b5b1ce-b6b6-4532-9b55-5dcca84c72c2'::uuid,
    '120da29f-a658-4e52-b6d0-7a7bc388e378'::uuid,
    '126bffa9-1656-4b9b-b9a9-dcca612d8837'::uuid,
    '15abc788-0ad7-4f7b-924b-5758c86a1bb7'::uuid,
    '22ad336b-e5eb-4266-a81c-2978a354df15'::uuid,
    '22b63bfc-0354-48a2-881f-0c5aa925cd03'::uuid,
    '23ed5903-c756-4d2c-9a22-447f0a463ff2'::uuid,
    '28263a36-e445-4a27-bae2-e75cf5bfe796'::uuid,
    '2ae0c9c9-21df-4a79-ade1-7b55db8e3bf4'::uuid,
    '2c7a00e4-ec94-489e-8ae1-14aa927a9b81'::uuid,
    '351e5884-5435-4ec3-846f-2be43c103655'::uuid,
    '3cc82584-9bc5-4f46-9522-36b8a405bc97'::uuid,
    '487f8031-4dc2-4b2c-afd9-b1fc2157d1b4'::uuid,
    '4cd4cbfe-e8aa-4003-9aee-c8df67e93d3c'::uuid,
    '5e8b4690-cee6-481d-9cfb-8e299d5712be'::uuid,
    '64c92c3b-c976-4108-849d-f69c17318bf6'::uuid,
    '66707591-1dce-4be4-8b27-807b5f789cab'::uuid,
    '6775fd59-e9e4-4ab1-8828-25b89b2d0d33'::uuid,
    '6e70164f-1d2e-4681-8b8d-14ec007767e0'::uuid,
    '72c57ab6-570d-400c-b7e4-a4f2f06fbbeb'::uuid,
    '75c1db81-c8cb-4b41-8ed3-da0b8589dc0b'::uuid,
    '75df0ae5-90ec-45d5-b6b3-f55143ba46eb'::uuid,
    '76e17bbd-37bc-4ee4-9979-b30562891c32'::uuid,
    '7842300f-22dd-477f-8fa3-72bd86fb8f78'::uuid,
    '7aae9e12-f690-4619-9416-15b9c43b72e9'::uuid,
    '82f06e29-b449-4c51-8470-7078055f5431'::uuid,
    '83ef7a45-0441-4702-bf8c-04a80a31476e'::uuid,
    '8761b11e-783a-4608-a73b-0a4af068b21a'::uuid,
    '973b8a69-8ba2-4f91-82ac-e5b8a675b7d7'::uuid,
    '995ed2e8-bf30-4e3c-95be-4851b7b94652'::uuid,
    'ae287de1-2292-412d-8040-7ccd9c6683b0'::uuid,
    'b392ba25-c105-411d-9e41-d82f15e077dc'::uuid,
    'b73a0819-fed2-4e01-a545-5c51ea5f58a5'::uuid,
    'b8bf7508-430a-4563-8123-e75b6f1fadc1'::uuid,
    'bbbbfdc3-f7df-4701-93e6-876caab1dd11'::uuid,
    'bfa82b4d-395e-4534-9eb3-a8a2b8877848'::uuid,
    'c8e3393f-f08c-4ba9-85af-96fca6479c01'::uuid,
    'd486c9ec-2e85-4e83-9696-fbda95fbd397'::uuid,
    'd526121b-90d5-4336-aec5-4e52da38f60c'::uuid,
    'd5ff0eb7-932d-4d34-87ba-0f587cc249cc'::uuid,
    'dce729b4-3403-48e9-999e-0ce4be8f2279'::uuid,
    'e13776e1-3a48-4b57-b56b-0acd6e19df19'::uuid,
    'e52f5ac2-0edb-4000-b4f3-0e83edccf820'::uuid,
    'e86810d6-8188-4700-af8c-47f38eb94819'::uuid,
    'eafae0cb-f144-4e3c-8abc-c1b61c1b8d49'::uuid,
    'f0111513-d56e-4456-9eca-edc004d0a034'::uuid,
    'f42ba105-f1e8-41bc-86ed-f597626a2ec0'::uuid,
    'faac4c24-3365-4cb2-b687-f1f3c0dab95a'::uuid,
    'faf16d4e-6657-4cce-b9d6-94dc6ffb05a9'::uuid)
       and i.attachment_urls[1] like '%/1797570000000-0.pdf';
    if v_linked <> 51 then
      raise warning 'post-check: % of 51 Golden Residence invoices carry the PDF link', v_linked;
    else
      raise notice 'post-check: 51 of 51 Golden Residence invoices carry the PDF link';
    end if;
  exception when others then
    raise warning 'invoice PDF attach skipped, nothing written: %', sqlerrm;
  end;
end $$;
