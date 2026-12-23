-- Care-home Meals & Diet Menus and Staff Association tabs (2026-12-15).
-- Both tabs read the retired ComplianceTask table and always showed nothing. They now list facility_document rows
-- of three new document types, uploaded through the existing facility-documents flow (entity_type 'general').
-- This only widens the allowed document_type list; no row, policy, grant or bucket rule changes.
-- Who can read / write: unchanged facility_document policies (any signed-in login except that an Administrator
-- Overseer reads only her homes' rows and cannot insert, per facility_document_overseer_home_lock).

alter table public.facility_document drop constraint if exists facility_document_document_type_check;
alter table public.facility_document add constraint facility_document_document_type_check
  check (document_type = any (array[
    'lease_agreement', 'lease_amendment', 'insurance_policy', 'certificate_of_insurance',
    'admin_certificate', 'background_clearance', 'lic500', 'business_license',
    'ccld_license', 'fire_clearance', 'inspection_report', 'deficiency_notice',
    'plan_of_correction', 'civil_penalty', 'invoice', 'receipt', 'warranty',
    'service_agreement', 'utility_bill', 'photo', 'correspondence', 'other',
    'meal_plan', 'diet_order', 'staff_association'
  ]::text[]));
