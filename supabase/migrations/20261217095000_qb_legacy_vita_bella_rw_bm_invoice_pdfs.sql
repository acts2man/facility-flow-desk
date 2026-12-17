-- QuickBooks legacy import, Vita Bella (LLC-0012): attach the QuickBooks invoice PDF to the
-- 38 invoices imported by 20261217094137 (residents R.W. and B.M.).
-- The PDFs are already stored in billing-documents (uploaded 2026-12-17, 38 objects, 2,591,833 bytes,
-- equal to the source files). This file only sets accounting_invoice.attachment_urls.
-- Guards: exact invoice ids; only rows whose attachment_urls is still null; only when the storage
-- object exists. Changes no amount, status, balance or any other column. Re-running writes nothing.
do $$
declare v_n int;
begin
  begin
    with x(id, url, path) as (values
    ('e2b822b9-8a1b-41ba-9754-81c1e5cf19ae'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/e2b822b9-8a1b-41ba-9754-81c1e5cf19ae/1797494000000-0.pdf','invoice-attachments/e2b822b9-8a1b-41ba-9754-81c1e5cf19ae/1797494000000-0.pdf'),
    ('80daa9bc-9849-4ee2-884d-8c116d7e1143'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/80daa9bc-9849-4ee2-884d-8c116d7e1143/1797494000000-0.pdf','invoice-attachments/80daa9bc-9849-4ee2-884d-8c116d7e1143/1797494000000-0.pdf'),
    ('b3b70215-79df-4b04-b058-0d1c2ce47d8c'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/b3b70215-79df-4b04-b058-0d1c2ce47d8c/1797494000000-0.pdf','invoice-attachments/b3b70215-79df-4b04-b058-0d1c2ce47d8c/1797494000000-0.pdf'),
    ('42493138-6b2a-4481-88cd-7e35699d6c69'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/42493138-6b2a-4481-88cd-7e35699d6c69/1797494000000-0.pdf','invoice-attachments/42493138-6b2a-4481-88cd-7e35699d6c69/1797494000000-0.pdf'),
    ('d1adcd6f-a2e8-4a84-b04c-fd1c280f65b3'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/d1adcd6f-a2e8-4a84-b04c-fd1c280f65b3/1797494000000-0.pdf','invoice-attachments/d1adcd6f-a2e8-4a84-b04c-fd1c280f65b3/1797494000000-0.pdf'),
    ('f0386b27-f9a5-4015-a4c8-ab6b0a8993e3'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/f0386b27-f9a5-4015-a4c8-ab6b0a8993e3/1797494000000-0.pdf','invoice-attachments/f0386b27-f9a5-4015-a4c8-ab6b0a8993e3/1797494000000-0.pdf'),
    ('06f5f828-0130-4b06-bcb1-695312eccd92'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/06f5f828-0130-4b06-bcb1-695312eccd92/1797494000000-0.pdf','invoice-attachments/06f5f828-0130-4b06-bcb1-695312eccd92/1797494000000-0.pdf'),
    ('7ecdf008-7ce4-49ec-bbb1-eb56653bc5bf'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/7ecdf008-7ce4-49ec-bbb1-eb56653bc5bf/1797494000000-0.pdf','invoice-attachments/7ecdf008-7ce4-49ec-bbb1-eb56653bc5bf/1797494000000-0.pdf'),
    ('c505ebed-7bda-4a80-a370-b0c759be12fb'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/c505ebed-7bda-4a80-a370-b0c759be12fb/1797494000000-0.pdf','invoice-attachments/c505ebed-7bda-4a80-a370-b0c759be12fb/1797494000000-0.pdf'),
    ('f6428f6c-a227-4e59-a0fe-9877509bbad8'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/f6428f6c-a227-4e59-a0fe-9877509bbad8/1797494000000-0.pdf','invoice-attachments/f6428f6c-a227-4e59-a0fe-9877509bbad8/1797494000000-0.pdf'),
    ('eb144bcd-aa72-4c78-b765-d9413ac668e9'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/eb144bcd-aa72-4c78-b765-d9413ac668e9/1797494000000-0.pdf','invoice-attachments/eb144bcd-aa72-4c78-b765-d9413ac668e9/1797494000000-0.pdf'),
    ('4e0f5bd9-583d-4249-8a32-a262574e530d'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/4e0f5bd9-583d-4249-8a32-a262574e530d/1797494000000-0.pdf','invoice-attachments/4e0f5bd9-583d-4249-8a32-a262574e530d/1797494000000-0.pdf'),
    ('7ac7c702-27b5-4638-beb5-f3010f9ad0f0'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/7ac7c702-27b5-4638-beb5-f3010f9ad0f0/1797494000000-0.pdf','invoice-attachments/7ac7c702-27b5-4638-beb5-f3010f9ad0f0/1797494000000-0.pdf'),
    ('75f80cd4-ffb8-436f-b0a2-a1cc9b80a0e7'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/75f80cd4-ffb8-436f-b0a2-a1cc9b80a0e7/1797494000000-0.pdf','invoice-attachments/75f80cd4-ffb8-436f-b0a2-a1cc9b80a0e7/1797494000000-0.pdf'),
    ('801c21a2-5b7f-479a-984e-8273bae6862a'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/801c21a2-5b7f-479a-984e-8273bae6862a/1797494000000-0.pdf','invoice-attachments/801c21a2-5b7f-479a-984e-8273bae6862a/1797494000000-0.pdf'),
    ('8e943bed-f30f-40cd-9809-2a8e2d8e6a02'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/8e943bed-f30f-40cd-9809-2a8e2d8e6a02/1797494000000-0.pdf','invoice-attachments/8e943bed-f30f-40cd-9809-2a8e2d8e6a02/1797494000000-0.pdf'),
    ('4fbc2fa7-74b2-4d4f-9110-17ba01fd3586'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/4fbc2fa7-74b2-4d4f-9110-17ba01fd3586/1797494000000-0.pdf','invoice-attachments/4fbc2fa7-74b2-4d4f-9110-17ba01fd3586/1797494000000-0.pdf'),
    ('bebed292-9601-4a91-8af0-9eef1901dcd6'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/bebed292-9601-4a91-8af0-9eef1901dcd6/1797494000000-0.pdf','invoice-attachments/bebed292-9601-4a91-8af0-9eef1901dcd6/1797494000000-0.pdf'),
    ('35db583e-8f81-4677-8b84-ada2fff18ca9'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/35db583e-8f81-4677-8b84-ada2fff18ca9/1797494000000-0.pdf','invoice-attachments/35db583e-8f81-4677-8b84-ada2fff18ca9/1797494000000-0.pdf'),
    ('a4a3ba25-9f9b-47da-9c50-478ab623bf3f'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/a4a3ba25-9f9b-47da-9c50-478ab623bf3f/1797494000000-0.pdf','invoice-attachments/a4a3ba25-9f9b-47da-9c50-478ab623bf3f/1797494000000-0.pdf'),
    ('8ac98903-3f31-4bee-b997-7b67ea8233e2'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/8ac98903-3f31-4bee-b997-7b67ea8233e2/1797494000000-0.pdf','invoice-attachments/8ac98903-3f31-4bee-b997-7b67ea8233e2/1797494000000-0.pdf'),
    ('f37fbb68-a249-43d4-a29c-577c17dbc300'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/f37fbb68-a249-43d4-a29c-577c17dbc300/1797494000000-0.pdf','invoice-attachments/f37fbb68-a249-43d4-a29c-577c17dbc300/1797494000000-0.pdf'),
    ('3d719df7-b91a-4723-91b5-be4fe818233e'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/3d719df7-b91a-4723-91b5-be4fe818233e/1797494000000-0.pdf','invoice-attachments/3d719df7-b91a-4723-91b5-be4fe818233e/1797494000000-0.pdf'),
    ('afb2ee08-f05c-44a3-991d-bc4d6797d38d'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/afb2ee08-f05c-44a3-991d-bc4d6797d38d/1797494000000-0.pdf','invoice-attachments/afb2ee08-f05c-44a3-991d-bc4d6797d38d/1797494000000-0.pdf'),
    ('04a73060-adc1-45b5-8724-f148fe6b8555'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/04a73060-adc1-45b5-8724-f148fe6b8555/1797494000000-0.pdf','invoice-attachments/04a73060-adc1-45b5-8724-f148fe6b8555/1797494000000-0.pdf'),
    ('7f5f0092-43fe-4d46-ae4d-6fb9c2eff8a0'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/7f5f0092-43fe-4d46-ae4d-6fb9c2eff8a0/1797494000000-0.pdf','invoice-attachments/7f5f0092-43fe-4d46-ae4d-6fb9c2eff8a0/1797494000000-0.pdf'),
    ('75a18b81-92dd-42ce-9934-6002b248fc93'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/75a18b81-92dd-42ce-9934-6002b248fc93/1797494000000-0.pdf','invoice-attachments/75a18b81-92dd-42ce-9934-6002b248fc93/1797494000000-0.pdf'),
    ('48ae27a0-5c8a-42c7-b355-c8b84926c583'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/48ae27a0-5c8a-42c7-b355-c8b84926c583/1797494000000-0.pdf','invoice-attachments/48ae27a0-5c8a-42c7-b355-c8b84926c583/1797494000000-0.pdf'),
    ('a23a95fc-2219-4556-8190-7b01d8bf94ac'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/a23a95fc-2219-4556-8190-7b01d8bf94ac/1797494000000-0.pdf','invoice-attachments/a23a95fc-2219-4556-8190-7b01d8bf94ac/1797494000000-0.pdf'),
    ('99caec1c-99e2-459c-bf04-a613bb5249fb'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/99caec1c-99e2-459c-bf04-a613bb5249fb/1797494000000-0.pdf','invoice-attachments/99caec1c-99e2-459c-bf04-a613bb5249fb/1797494000000-0.pdf'),
    ('cc3a0344-ef4c-4820-80eb-eac5ab9157a3'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/cc3a0344-ef4c-4820-80eb-eac5ab9157a3/1797494000000-0.pdf','invoice-attachments/cc3a0344-ef4c-4820-80eb-eac5ab9157a3/1797494000000-0.pdf'),
    ('c760c487-3307-4cab-ae88-56aebc2240bd'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/c760c487-3307-4cab-ae88-56aebc2240bd/1797494000000-0.pdf','invoice-attachments/c760c487-3307-4cab-ae88-56aebc2240bd/1797494000000-0.pdf'),
    ('196162af-ca76-43a2-878d-4c4461e82adf'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/196162af-ca76-43a2-878d-4c4461e82adf/1797494000000-0.pdf','invoice-attachments/196162af-ca76-43a2-878d-4c4461e82adf/1797494000000-0.pdf'),
    ('3a467809-64e0-4a9d-ae28-f9dcf2c68775'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/3a467809-64e0-4a9d-ae28-f9dcf2c68775/1797494000000-0.pdf','invoice-attachments/3a467809-64e0-4a9d-ae28-f9dcf2c68775/1797494000000-0.pdf'),
    ('294dc1e9-51bf-42f5-9789-b508a912fdcf'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/294dc1e9-51bf-42f5-9789-b508a912fdcf/1797494000000-0.pdf','invoice-attachments/294dc1e9-51bf-42f5-9789-b508a912fdcf/1797494000000-0.pdf'),
    ('c7a094e9-ed1f-42ea-abbd-84fe8b5f2a99'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/c7a094e9-ed1f-42ea-abbd-84fe8b5f2a99/1797494000000-0.pdf','invoice-attachments/c7a094e9-ed1f-42ea-abbd-84fe8b5f2a99/1797494000000-0.pdf'),
    ('2ccbe67a-1e4b-45ce-867a-80b542535376'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/2ccbe67a-1e4b-45ce-867a-80b542535376/1797494000000-0.pdf','invoice-attachments/2ccbe67a-1e4b-45ce-867a-80b542535376/1797494000000-0.pdf'),
    ('6af8688b-7d8a-4390-9610-7eb105c9b84a'::uuid,'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/6af8688b-7d8a-4390-9610-7eb105c9b84a/1797494000000-0.pdf','invoice-attachments/6af8688b-7d8a-4390-9610-7eb105c9b84a/1797494000000-0.pdf')
    )
    update public.accounting_invoice i
       set attachment_urls = array[x.url]
      from x
     where i.id = x.id
       and i.attachment_urls is null
       and i.import_batch_id = 'QB-LEGACY-2026-12-LLC0012-P3-B10'
       and exists (select 1 from storage.objects o where o.bucket_id = 'billing-documents' and o.name = x.path);
    get diagnostics v_n = row_count;
    raise notice 'invoice PDFs attached: %', v_n;
  exception when others then
    raise warning 'invoice PDF attach skipped, nothing written: %', sqlerrm;
  end;
end $$;
