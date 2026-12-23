-- QuickBooks legacy import, Vita Bella (LLC-0012): attach the QuickBooks invoice PDF to the
-- 14 invoices imported by batch QB-LEGACY-2026-12-LLC0012-P3-B21.
-- The PDFs are already stored in billing-documents (uploaded 2026-12-17, 14 objects, size and md5
-- equal to the source files). This file only sets accounting_invoice.attachment_urls.
-- Guards: exact invoice ids, each tied to its own import batch; only rows whose attachment_urls is
-- still null; only when the storage object exists. Changes no amount, status, balance or any other
-- column. Re-running writes nothing.
do $$
declare v_n int;
begin
  begin
    with x(id, batch, url, path) as (values
    ('7dcf4881-acc0-4871-ba5d-13a216b33492'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/7dcf4881-acc0-4871-ba5d-13a216b33492/1797498500000-0.pdf','invoice-attachments/7dcf4881-acc0-4871-ba5d-13a216b33492/1797498500000-0.pdf'),
    ('61d2d9ca-d8e3-4ac9-9cee-1868a31f467a'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/61d2d9ca-d8e3-4ac9-9cee-1868a31f467a/1797498500000-0.pdf','invoice-attachments/61d2d9ca-d8e3-4ac9-9cee-1868a31f467a/1797498500000-0.pdf'),
    ('40c91772-9247-4477-b1b5-eeeead65a7a3'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/40c91772-9247-4477-b1b5-eeeead65a7a3/1797498500000-0.pdf','invoice-attachments/40c91772-9247-4477-b1b5-eeeead65a7a3/1797498500000-0.pdf'),
    ('5b4a30b0-0071-4de4-967b-a7d138ddb193'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/5b4a30b0-0071-4de4-967b-a7d138ddb193/1797498500000-0.pdf','invoice-attachments/5b4a30b0-0071-4de4-967b-a7d138ddb193/1797498500000-0.pdf'),
    ('91f48050-403b-407b-b528-9a59e2fe8620'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/91f48050-403b-407b-b528-9a59e2fe8620/1797498500000-0.pdf','invoice-attachments/91f48050-403b-407b-b528-9a59e2fe8620/1797498500000-0.pdf'),
    ('ba21ccda-53de-4f75-b0b0-d334e91b0c67'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/ba21ccda-53de-4f75-b0b0-d334e91b0c67/1797498500000-0.pdf','invoice-attachments/ba21ccda-53de-4f75-b0b0-d334e91b0c67/1797498500000-0.pdf'),
    ('86da2984-622c-48bd-8391-d72341e03174'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/86da2984-622c-48bd-8391-d72341e03174/1797498500000-0.pdf','invoice-attachments/86da2984-622c-48bd-8391-d72341e03174/1797498500000-0.pdf'),
    ('8390eadb-dbfd-4621-b159-37b3a222d6b4'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/8390eadb-dbfd-4621-b159-37b3a222d6b4/1797498500000-0.pdf','invoice-attachments/8390eadb-dbfd-4621-b159-37b3a222d6b4/1797498500000-0.pdf'),
    ('3b4b42a5-5823-4fd7-9631-c40332c7bd3e'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/3b4b42a5-5823-4fd7-9631-c40332c7bd3e/1797498500000-0.pdf','invoice-attachments/3b4b42a5-5823-4fd7-9631-c40332c7bd3e/1797498500000-0.pdf'),
    ('501c8d8e-fc95-49e3-8c07-33ee3f37d683'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/501c8d8e-fc95-49e3-8c07-33ee3f37d683/1797498500000-0.pdf','invoice-attachments/501c8d8e-fc95-49e3-8c07-33ee3f37d683/1797498500000-0.pdf'),
    ('b85ad059-46d9-4b5b-ac2f-53dae2979f23'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/b85ad059-46d9-4b5b-ac2f-53dae2979f23/1797498500000-0.pdf','invoice-attachments/b85ad059-46d9-4b5b-ac2f-53dae2979f23/1797498500000-0.pdf'),
    ('4b362c37-9ca6-49eb-a6cd-de219442858c'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/4b362c37-9ca6-49eb-a6cd-de219442858c/1797498500000-0.pdf','invoice-attachments/4b362c37-9ca6-49eb-a6cd-de219442858c/1797498500000-0.pdf'),
    ('d30434c5-2281-4fba-9155-8f8e286cb8ae'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/d30434c5-2281-4fba-9155-8f8e286cb8ae/1797498500000-0.pdf','invoice-attachments/d30434c5-2281-4fba-9155-8f8e286cb8ae/1797498500000-0.pdf'),
    ('4d2d1e66-b187-48f7-bad2-910ab2dee226'::uuid,'QB-LEGACY-2026-12-LLC0012-P3-B21','https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/4d2d1e66-b187-48f7-bad2-910ab2dee226/1797498500000-0.pdf','invoice-attachments/4d2d1e66-b187-48f7-bad2-910ab2dee226/1797498500000-0.pdf')
    )
    update public.accounting_invoice i
       set attachment_urls = array[x.url]
      from x
     where i.id = x.id
       and i.attachment_urls is null
       and i.import_batch_id = x.batch
       and exists (select 1 from storage.objects o where o.bucket_id = 'billing-documents' and o.name = x.path);
    get diagnostics v_n = row_count;
    raise notice 'invoice PDFs attached: %', v_n;
  exception when others then
    raise warning 'invoice PDF attach skipped, nothing written: %', sqlerrm;
  end;
end $$;
