-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
DO $patch$
DECLARE
  v_oid   oid;
  v_def   text;
  v_new   text;
  v_n_old int;
  v_n_new int;
  c_needle      text := E'status = CASE WHEN balance_remaining - v_loan_amount <= 0 THEN ''paid_off'' ELSE status END,';
  c_replacement text := E'status = CASE WHEN balance_remaining - v_loan_amount <= 0 THEN ''paid'' ELSE status END,';
BEGIN
  SELECT p.oid INTO v_oid
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'record_contractor_payment';

  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'public.record_contractor_payment does not exist';
  END IF;

  v_def := pg_get_functiondef(v_oid);
  v_n_old := (length(v_def) - length(replace(v_def, c_needle, ''))) / length(c_needle);
  v_n_new := (length(v_def) - length(replace(v_def, c_replacement, ''))) / length(c_replacement);

  IF v_n_old = 0 AND v_n_new = 1 THEN
    RAISE NOTICE 'record_contractor_payment is already patched - left alone';
    RETURN;
  END IF;

  IF v_n_old <> 1 THEN
    RAISE EXCEPTION
      'Refusing to patch record_contractor_payment: expected 1 occurrence, found %. The live function is not what this was written against.', v_n_old;
  END IF;

  v_new := replace(v_def, c_needle, c_replacement);

  IF length(v_new) <> length(v_def) + (length(c_replacement) - length(c_needle)) THEN
    RAISE EXCEPTION 'Patch changed the definition length unexpectedly';
  END IF;

  EXECUTE v_new;
  RAISE NOTICE 'Patched record_contractor_payment - a cleared loan now goes to status ''paid'', not ''paid_off''';
END
$patch$;

NOTIFY pgrst, 'reload schema';
