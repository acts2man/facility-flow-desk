-- Keeps bank_transaction.has_matched_payments in step with the three link tables.
-- Adds no data changes: existing flag values are left exactly as they are.

CREATE OR REPLACE FUNCTION public.bank_transaction_is_linked(p_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_id IS NOT NULL AND (
       EXISTS (SELECT 1 FROM public.bank_payment_match m
                WHERE m.bank_transaction_id = p_id)
    OR EXISTS (SELECT 1 FROM public.accounting_payment ap
                WHERE ap.bank_transaction_id = p_id
                  AND COALESCE(ap.is_soft_deleted, false) = false)
    OR EXISTS (SELECT 1 FROM public.pni_transaction pt
                WHERE pt.bank_transaction_id = p_id
                  AND pt.voided_at IS NULL
                  AND pt.deleted_at IS NULL)
  );
$$;

CREATE OR REPLACE FUNCTION public.recompute_has_matched_payments(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_id IS NULL THEN RETURN; END IF;
  UPDATE public.bank_transaction bt
     SET has_matched_payments = public.bank_transaction_is_linked(p_id)
   WHERE bt.id = p_id
     AND COALESCE(bt.has_matched_payments, false)
         IS DISTINCT FROM public.bank_transaction_is_linked(p_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_sync_has_matched_payments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') THEN
    PERFORM public.recompute_has_matched_payments(OLD.bank_transaction_id);
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') THEN
    PERFORM public.recompute_has_matched_payments(NEW.bank_transaction_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_bpm_sync_matched_flag ON public.bank_payment_match;
CREATE TRIGGER trg_bpm_sync_matched_flag
AFTER INSERT OR DELETE OR UPDATE OF bank_transaction_id ON public.bank_payment_match
FOR EACH ROW EXECUTE FUNCTION public.trg_sync_has_matched_payments();

DROP TRIGGER IF EXISTS trg_ap_sync_matched_flag ON public.accounting_payment;
CREATE TRIGGER trg_ap_sync_matched_flag
AFTER INSERT OR DELETE OR UPDATE OF bank_transaction_id, is_soft_deleted ON public.accounting_payment
FOR EACH ROW EXECUTE FUNCTION public.trg_sync_has_matched_payments();

DROP TRIGGER IF EXISTS trg_pni_sync_matched_flag ON public.pni_transaction;
CREATE TRIGGER trg_pni_sync_matched_flag
AFTER INSERT OR DELETE OR UPDATE OF bank_transaction_id, voided_at, deleted_at ON public.pni_transaction
FOR EACH ROW EXECUTE FUNCTION public.trg_sync_has_matched_payments();

CREATE OR REPLACE FUNCTION public.trg_guard_has_matched_payments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.has_matched_payments := public.bank_transaction_is_linked(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bt_guard_matched_flag ON public.bank_transaction;
CREATE TRIGGER trg_bt_guard_matched_flag
BEFORE UPDATE OF has_matched_payments ON public.bank_transaction
FOR EACH ROW EXECUTE FUNCTION public.trg_guard_has_matched_payments();