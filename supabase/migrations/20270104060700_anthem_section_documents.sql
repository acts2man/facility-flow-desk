-- Anthem section on the company offices (owner request 2027-01-01): a place to file Anthem contract and compliance papers
-- (starting with the secure-email vendor's business associate agreement terms).
-- Same design as Company Filings (20261221223000): facility_document rows of a new entity_type 'anthem' (no owning record),
-- readable and writable only by public.can_use_facility_ops_records() seats (accounting_manager, executive_director,
-- app_manager, office_manager, home_director, compliance_manager). Administrator Overseers and every other role: no rows,
-- no uploads, no storage access. Restrictive policies on the table and on the private bucket folder <facility_id>/anthem/.
-- No new table, function, view or bucket. The document_type list gains 'business_associate_agreement' and 'anthem_contract'.

set local lock_timeout = '3s';

alter table public.facility_document drop constraint if exists facility_document_entity_type_check;
alter table public.facility_document add constraint facility_document_entity_type_check
  check (entity_type = any (array['general', 'insurance_policy', 'lease', 'license', 'utility_account', 'association',
                                  'service_contract', 'maintenance', 'licensing_visit', 'fire_extinguisher', 'tax',
                                  'company_filing', 'anthem']));

alter table public.facility_document drop constraint if exists chk_facdoc_entity;
alter table public.facility_document add constraint chk_facdoc_entity
  check (entity_type in ('general', 'tax', 'company_filing', 'anthem') or entity_id is not null);

alter table public.facility_document drop constraint if exists facility_document_document_type_check;
alter table public.facility_document add constraint facility_document_document_type_check
  check (document_type = any (array[
    'lease_agreement', 'lease_amendment', 'insurance_policy', 'certificate_of_insurance',
    'admin_certificate', 'background_clearance', 'lic500', 'business_license',
    'ccld_license', 'fire_clearance', 'inspection_report', 'deficiency_notice',
    'plan_of_correction', 'civil_penalty', 'invoice', 'receipt', 'warranty',
    'service_agreement', 'utility_bill', 'photo', 'correspondence', 'other',
    'meal_plan', 'diet_order', 'staff_association',
    'tax_return', 'tax_payment', 'tax_notice',
    'articles_of_organization', 'statement_of_information', 'ein_letter', 'operating_agreement', 'cdss_application',
    'payment_proof', 'w9',
    'business_associate_agreement', 'anthem_contract'
  ]::text[]));

drop policy if exists facility_document_anthem_access on public.facility_document;
create policy facility_document_anthem_access on public.facility_document
  as restrictive
  for all to authenticated
  using (entity_type is distinct from 'anthem' or (select public.can_use_facility_ops_records()))
  with check (entity_type is distinct from 'anthem' or (select public.can_use_facility_ops_records()));

drop policy if exists facility_documents_anthem_access on storage.objects;
create policy facility_documents_anthem_access on storage.objects
  as restrictive
  for all to authenticated
  using (
    bucket_id is distinct from 'facility-documents'
    or (storage.foldername(name))[2] is distinct from 'anthem'
    or (select public.can_use_facility_ops_records())
  )
  with check (
    bucket_id is distinct from 'facility-documents'
    or (storage.foldername(name))[2] is distinct from 'anthem'
    or (select public.can_use_facility_ops_records())
  );
