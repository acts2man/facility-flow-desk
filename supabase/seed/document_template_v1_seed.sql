-- Admission Packet Generator — Piece 1: v1 seed for the nine merge templates.
--
-- DO NOT run this until the nine .docx TEMPLATE files are uploaded to the private
-- `document-templates` bucket at the EXACT storage_path values below — the
-- generator resolves each template by (form_type, variant, is_current) → storage_path,
-- so a mismatch means the file is not found.
--
-- uploaded_by is Nina's user id (7c46209b-2489-4f63-a2eb-8dacb8e0f1a0).
--
-- Nine rows: lic_604, admissions_addendum, fee_schedule, rate_disclosure each in
-- private_pay + program_funded (8), plus house_rules/shared (1).
--
-- Apply order and verification: docs/document_generator/piece1_apply.md.

insert into public.document_template
  (form_type, variant, version, is_current, storage_path, original_filename, display_name, tokens, uploaded_by) values
('lic_604','private_pay',1,true,'private_pay/lic_604/v1/Privay_Pay_LIC604_TEMPLATE.docx','Privay_Pay_LIC604_TEMPLATE.docx','LIC 604 Admission Agreement — Private Pay','["resident_name","facility_name","facility_license_number","facility_phone","facility_address","facility_city_state","facility_zip","licensee_name","licensee_phone","licensee_mailing_address","licensee_city_state","licensee_zip","facility_payment_address"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
('lic_604','program_funded',1,true,'program_funded/lic_604/v1/Program_Funded_LIC604_TEMPLATE.docx','Program_Funded_LIC604_TEMPLATE.docx','LIC 604 Admission Agreement — Program-Funded','["resident_name","facility_name","facility_license_number","facility_phone","facility_address","facility_city_state","facility_zip","licensee_name","licensee_phone","licensee_mailing_address","licensee_city_state","licensee_zip","facility_payment_address"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
('admissions_addendum','private_pay',1,true,'private_pay/admissions_addendum/v1/Privay_Pay_Admissions_Addendum_TEMPLATE.docx','Privay_Pay_Admissions_Addendum_TEMPLATE.docx','Admissions Agreement Addendum — Private Pay','["resident_name","facility_name","effective_date"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
('admissions_addendum','program_funded',1,true,'program_funded/admissions_addendum/v1/Program_Funded_Admissions_Addendum_TEMPLATE.docx','Program_Funded_Admissions_Addendum_TEMPLATE.docx','Admissions Agreement Addendum — Program-Funded','["resident_name","facility_name","effective_date"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
('fee_schedule','private_pay',1,true,'private_pay/fee_schedule/v1/Privay_Pay_Fee_Schedule_TEMPLATE.docx','Privay_Pay_Fee_Schedule_TEMPLATE.docx','Optional Services & Fee Schedule — Private Pay','["resident_name","facility_name","effective_date"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
('fee_schedule','program_funded',1,true,'program_funded/fee_schedule/v1/Program_Funded_Fee_Schedule_TEMPLATE.docx','Program_Funded_Fee_Schedule_TEMPLATE.docx','Optional Services & Fee Schedule — Program-Funded','["resident_name","facility_name","effective_date"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
('rate_disclosure','private_pay',1,true,'private_pay/rate_disclosure/v1/Privay_Pay_Rate_Disclosure_Change_TEMPLATE.docx','Privay_Pay_Rate_Disclosure_Change_TEMPLATE.docx','Rate Disclosure & Change Addendum — Private Pay','["resident_name","facility_name"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
('rate_disclosure','program_funded',1,true,'program_funded/rate_disclosure/v1/Program_Funded_Rate_Disclosure_Change_TEMPLATE.docx','Program_Funded_Rate_Disclosure_Change_TEMPLATE.docx','Rate Disclosure & Change Addendum — Program-Funded','["resident_name","facility_name"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
('house_rules','shared',1,true,'shared/house_rules/v1/House_Rules_TEMPLATE.docx','House_Rules_TEMPLATE.docx','House Rules','["resident_name","facility_name","effective_date"]'::jsonb,'7c46209b-2489-4f63-a2eb-8dacb8e0f1a0');
