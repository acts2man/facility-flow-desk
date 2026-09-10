-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE VIEW public.v_delivery_queue AS
 SELECT ai.id AS invoice_id,
    ai.number,
    ai.delivery_status,
    ai.date,
    ai.due_date,
    ai.period_start,
    ai.period_end,
    ai.total,
    ai.balance,
    ai.pdf_url,
    (r.first_name || ' '::text) || r.last_name AS resident,
    regexp_replace(COALESCE(f.name, ''::text), '^#\d+\s*'::text, ''::text) AS facility,
    ai.llc_id,
    pa.alias AS payer,
    pa.canonical AS payer_canonical,
    ai.portal_alert_sent
   FROM accounting_invoice ai
     LEFT JOIN resident r ON r.id = ai.resident_id
     LEFT JOIN facility f ON f.id = ai.facility_id
     LEFT JOIN payer_alias pa ON pa.id = ai.payer_alias_id
  WHERE (ai.delivery_status = ANY (ARRAY['portal_required'::text, 'manual_delivery_required'::text]))
    AND ai.status <> 'void'::text
    AND ai.is_legacy_import = false
    AND COALESCE(ai.invoice_type, 'standard'::text) <> 'credit_memo'::text
  ORDER BY ai.due_date, ai.number;

NOTIFY pgrst, 'reload schema';
