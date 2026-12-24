-- QuickBooks import follow-up: link the QuickBooks PDF to 6 legacy invoices that had none (uploaded 2026-12-24, size checked
-- against the QuickBooks files; each QuickBooks invoice's doc number and total equal the CRM invoice's). Sets attachment_urls only
-- where it is still empty and the object exists. All-or-nothing; reports a warning instead of failing the deploy.
do $$
declare v_n int;
begin
  with x(id, path) as (values
    ('d2b09177-9f7c-459a-b4e5-a9c0c8e7b16c'::uuid, 'invoice-attachments/d2b09177-9f7c-459a-b4e5-a9c0c8e7b16c/1798300000000-0.pdf'),
    ('5e55b772-977c-4541-93d1-b6f8b0a2b744'::uuid, 'invoice-attachments/5e55b772-977c-4541-93d1-b6f8b0a2b744/1798300000000-0.pdf'),
    ('d55f4ecb-821a-49ce-bfe6-cd955e736812'::uuid, 'invoice-attachments/d55f4ecb-821a-49ce-bfe6-cd955e736812/1798300000000-0.pdf'),
    ('df0750de-0902-4652-ba6f-e3cc8a6c3441'::uuid, 'invoice-attachments/df0750de-0902-4652-ba6f-e3cc8a6c3441/1798300000000-0.pdf'),
    ('fec098aa-68ac-4dcc-92c8-b506144a9ef3'::uuid, 'invoice-attachments/fec098aa-68ac-4dcc-92c8-b506144a9ef3/1798300000000-0.pdf'),
    ('caad3e1c-ea10-44a5-a015-921b2cd6bebe'::uuid, 'invoice-attachments/caad3e1c-ea10-44a5-a015-921b2cd6bebe/1798300000000-0.pdf')
  ), u as (
    update public.accounting_invoice i set attachment_urls = array['https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/billing-documents/' || x.path]
    from x
    where i.id = x.id and coalesce(i.is_legacy_import, false)
      and coalesce(i.is_soft_deleted, false) = false
      and (i.attachment_urls is null or cardinality(i.attachment_urls) = 0)
      and exists (select 1 from storage.objects o where o.bucket_id = 'billing-documents' and o.name = x.path)
    returning 1)
  select count(*) into v_n from u;
  if v_n <> 6 then raise exception 'expected 6 links, got %', v_n; end if;
  raise notice 'QB PDFs linked: 6';
exception when others then
  raise warning 'QB PDF link skipped: %', sqlerrm;
end
$$;
