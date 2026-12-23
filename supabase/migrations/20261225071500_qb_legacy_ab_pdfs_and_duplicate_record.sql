-- QuickBooks import follow-ups (Vita Bella LLC-0012 and Sacramento Senior Living LLC-0010).
-- Part 1: link the QuickBooks PDF to the 9 Vita Bella fill-in invoices for resident A.B. (uploaded 2026-12-23, size and md5
--   checked against the QuickBooks files). Sets attachment_urls only where it is still empty and the object exists.
-- Part 2: remove the empty duplicate resident record 65dc2242 (placeholder Qz./Bz., LLC-0010), per leadership decision.
--   Its only invoice was moved to the main record by 20261224190500. Removed only if it still has no assignment, billing
--   profile, invoice, line, payment, collection, PNI or other restricting row; its stay row and note go with it.
-- Each part is all-or-nothing and reports a warning instead of failing the deploy.
do $$
declare v_n int;
begin
  begin
    with x(id, url, path) as (values
  ('ce8ae0cc-8bb6-4a56-bea5-80c60e5ba9c8'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/ce8ae0cc-8bb6-4a56-bea5-80c60e5ba9c8/1798200000000-0.pdf', 'invoice-attachments/ce8ae0cc-8bb6-4a56-bea5-80c60e5ba9c8/1798200000000-0.pdf'),
  ('6af1589c-6f12-4cff-bd59-932dc339d18e'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/6af1589c-6f12-4cff-bd59-932dc339d18e/1798200000000-0.pdf', 'invoice-attachments/6af1589c-6f12-4cff-bd59-932dc339d18e/1798200000000-0.pdf'),
  ('a0a4e2da-5556-4880-ad63-b3bbaa9a4490'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/a0a4e2da-5556-4880-ad63-b3bbaa9a4490/1798200000000-0.pdf', 'invoice-attachments/a0a4e2da-5556-4880-ad63-b3bbaa9a4490/1798200000000-0.pdf'),
  ('c7c74c1f-9e62-458b-ba1a-28de9bf438a2'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/c7c74c1f-9e62-458b-ba1a-28de9bf438a2/1798200000000-0.pdf', 'invoice-attachments/c7c74c1f-9e62-458b-ba1a-28de9bf438a2/1798200000000-0.pdf'),
  ('123eb969-33e5-470e-b183-7b6b79d7323f'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/123eb969-33e5-470e-b183-7b6b79d7323f/1798200000000-0.pdf', 'invoice-attachments/123eb969-33e5-470e-b183-7b6b79d7323f/1798200000000-0.pdf'),
  ('222f938f-ab80-428f-94d4-b750492f0776'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/222f938f-ab80-428f-94d4-b750492f0776/1798200000000-0.pdf', 'invoice-attachments/222f938f-ab80-428f-94d4-b750492f0776/1798200000000-0.pdf'),
  ('dd561492-db7f-4e10-9aa9-cfe2b4f03ea1'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/dd561492-db7f-4e10-9aa9-cfe2b4f03ea1/1798200000000-0.pdf', 'invoice-attachments/dd561492-db7f-4e10-9aa9-cfe2b4f03ea1/1798200000000-0.pdf'),
  ('2f29fa72-5df8-4138-8011-bdf99f1b09cc'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/2f29fa72-5df8-4138-8011-bdf99f1b09cc/1798200000000-0.pdf', 'invoice-attachments/2f29fa72-5df8-4138-8011-bdf99f1b09cc/1798200000000-0.pdf'),
  ('5851cf45-e159-4881-9683-14353b4036cd'::uuid, 'https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/invoice-attachments/5851cf45-e159-4881-9683-14353b4036cd/1798200000000-0.pdf', 'invoice-attachments/5851cf45-e159-4881-9683-14353b4036cd/1798200000000-0.pdf')
    ), u as (
      update public.accounting_invoice i set attachment_urls = array[x.url]
      from x
      where i.id = x.id and i.llc_id = 'LLC-0012' and i.legacy_qb_invoice_number is not null
        and coalesce(i.is_soft_deleted, false) = false
        and (i.attachment_urls is null or cardinality(i.attachment_urls) = 0)
        and exists (select 1 from storage.objects o where o.bucket_id = 'billing-documents' and o.name = x.path)
      returning 1)
    select count(*) into v_n from u;
    raise notice 'AB PDFs linked: % of 9', v_n;
  exception when others then
    raise warning 'AB PDF link skipped: %', sqlerrm;
  end;

  begin
    if exists (select 1 from public.resident r where r.id = '65dc2242-0453-5012-a21e-8896111a5b6c'
                 and r.first_name = 'Qz.' and r.last_name = 'Bz.' and r.llc_id = 'LLC-0010')
       and not exists (select 1 from public.assignment where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.billing_profile where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.accounting_invoice where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.invoice_line_item where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.accounting_payment where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.collection_case where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.collection_effort where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.collection_payment_plan where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.pni_payment where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.resident_document where resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
       and not exists (select 1 from public.lead where converted_resident_id = '65dc2242-0453-5012-a21e-8896111a5b6c')
    then
      delete from public.resident where id = '65dc2242-0453-5012-a21e-8896111a5b6c';
      raise notice 'duplicate resident record removed';
    else
      raise warning 'duplicate resident record kept: not found or still has rows';
    end if;
  exception when others then
    raise warning 'duplicate resident removal skipped: %', sqlerrm;
  end;
end $$;
