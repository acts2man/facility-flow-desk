CREATE OR REPLACE FUNCTION public.enforce_mc_recup_billing_type()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_canonical TEXT;
BEGIN
  -- Resolve the payer alias's canonical name
  SELECT canonical INTO v_canonical
  FROM payer_alias
  WHERE id = NEW.payer_alias_id;

  -- If this profile is for MC Recuperative, billing_type MUST be 'recuperative'
  IF v_canonical = 'mastercare_recuperative' AND NEW.billing_type IS DISTINCT FROM 'recuperative' THEN
    RAISE EXCEPTION 'billing_type must be ''recuperative'' for mastercare_recuperative profiles (got: %)', NEW.billing_type
      USING HINT = 'Check the payer_alias_id and billing_type. Use CANONICAL_TO_BILLING_TYPE to derive billing_type from the payer alias.';
  END IF;

  RETURN NEW;
END;
$function$
