-- Care-home "W-9" tab (owner request 2026-12-30): a W-9 upload area per home.
-- Stored as facility_document rows of the existing private entity_type 'company_filing' (same restrictive policies and
-- storage-folder lock, can_use_facility_ops_records() seats only). Only change: the document_type list gains 'w9'.
-- Same list as 20261223131700 plus that value. No table, function, view, bucket or policy is added or altered.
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
    'payment_proof', 'w9'
  ]::text[]));

-- The Dropbox import (2026-12-24) already filed 11 W-9s on homes as Company Filings with type 'other' and a title that
-- starts "W-9 - ". Re-type exactly those so they show on the new W-9 tab. Nothing is moved, copied or deleted.
update public.facility_document
   set document_type = 'w9'
 where entity_type = 'company_filing'
   and document_type = 'other'
   and title like 'W-9 - %(Dropbox import)';
