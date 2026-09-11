-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.ensure_collection_case(p_resident_id uuid, p_llc_id text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
AS $function$
DECLARE
  v_case_id uuid;
BEGIN
  -- reuse the resident's existing open case if there is one
  SELECT id INTO v_case_id
  FROM collection_case
  WHERE resident_id = p_resident_id
    AND coalesce(llc_id,'') = coalesce(p_llc_id,'')
    AND status <> 'closed'
  LIMIT 1;

  IF v_case_id IS NOT NULL THEN
    RETURN v_case_id;
  END IF;

  -- otherwise create exactly one; immune to double-fire / races
  INSERT INTO collection_case (resident_id, llc_id)
  VALUES (p_resident_id, nullif(p_llc_id,''))
  ON CONFLICT (resident_id, coalesce(llc_id,'')) WHERE status <> 'closed'
  DO NOTHING
  RETURNING id INTO v_case_id;

  -- if a concurrent insert won the race, fetch the surviving case
  IF v_case_id IS NULL THEN
    SELECT id INTO v_case_id
    FROM collection_case
    WHERE resident_id = p_resident_id
      AND coalesce(llc_id,'') = coalesce(p_llc_id,'')
      AND status <> 'closed'
    LIMIT 1;
  END IF;

  RETURN v_case_id;
END;
$function$;
