CREATE OR REPLACE FUNCTION public.sweep_abandoned_invoice_drafts(p_older_than_minutes integer DEFAULT 60)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_deleted integer;
BEGIN
  WITH doomed AS (
    SELECT ai.id
    FROM accounting_invoice ai
    WHERE ai.status = 'draft'
      AND coalesce(ai.total, 0)    = 0
      AND coalesce(ai.subtotal, 0) = 0
      AND coalesce(ai.balance, 0)  = 0
      AND ai.created_at < now() - make_interval(mins => greatest(p_older_than_minutes, 0))
      AND NOT EXISTS (SELECT 1 FROM invoice_line_item li WHERE li.invoice_id = ai.id)
      AND NOT EXISTS (SELECT 1 FROM accounting_payment ap WHERE ap.invoice_id = ai.id)
  )
  DELETE FROM accounting_invoice a
  USING doomed d
  WHERE a.id = d.id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END $function$
