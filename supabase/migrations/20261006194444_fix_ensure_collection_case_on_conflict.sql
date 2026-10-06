-- ensure_collection_case: match its ON CONFLICT target to the live unique index.
--
-- The function (20260714210607) inferred against an index on
--   (resident_id, coalesce(llc_id,'')) WHERE status <> 'closed'
-- but the only partial unique index on collection_case is now
--   uq_open_case_per_resident_payer (resident_id, COALESCE(llc_id,''),
--     COALESCE(payer_alias_id,'00000000-0000-0000-0000-000000000000'::uuid))
--     WHERE status <> 'closed'
-- so every call that reached the INSERT (a resident with no open case for that
-- LLC) failed with 42P10 "there is no unique or exclusion constraint matching
-- the ON CONFLICT specification". Collections > Log Activity calls this RPC
-- whenever it has no open case in hand.
--
-- Changes:
--   * ON CONFLICT target now names the index's exact column/expression list.
--     The inserted row has payer_alias_id NULL, so it only conflicts with a
--     concurrent unattributed open case for the same resident/LLC — the race
--     this guard was written for.
--   * The reuse lookups stay resident + LLC (no payer filter: callers do not
--     pass a payer, and a payer filter would miss every attributed open case
--     and open a duplicate unattributed one). They are now deterministic —
--     newest open case first, matching the tab's "-created_date" ordering —
--     instead of an unordered LIMIT 1 across residents with several open
--     payer cases.
-- Signature, volatility, security (invoker) and grants are unchanged.

CREATE OR REPLACE FUNCTION public.ensure_collection_case(p_resident_id uuid, p_llc_id text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
AS $function$
DECLARE
  v_case_id uuid;
BEGIN
  -- reuse the resident's existing open case if there is one (newest first)
  SELECT id INTO v_case_id
  FROM collection_case
  WHERE resident_id = p_resident_id
    AND coalesce(llc_id,'') = coalesce(p_llc_id,'')
    AND status <> 'closed'
  ORDER BY created_at DESC NULLS LAST, id DESC
  LIMIT 1;

  IF v_case_id IS NOT NULL THEN
    RETURN v_case_id;
  END IF;

  -- otherwise create exactly one; immune to double-fire / races.
  -- Target must match uq_open_case_per_resident_payer exactly.
  INSERT INTO collection_case (resident_id, llc_id)
  VALUES (p_resident_id, nullif(p_llc_id,''))
  ON CONFLICT (resident_id, coalesce(llc_id,''), coalesce(payer_alias_id,'00000000-0000-0000-0000-000000000000'::uuid))
    WHERE status <> 'closed'
  DO NOTHING
  RETURNING id INTO v_case_id;

  -- if a concurrent insert won the race, fetch the surviving case
  IF v_case_id IS NULL THEN
    SELECT id INTO v_case_id
    FROM collection_case
    WHERE resident_id = p_resident_id
      AND coalesce(llc_id,'') = coalesce(p_llc_id,'')
      AND status <> 'closed'
    ORDER BY created_at DESC NULLS LAST, id DESC
    LIMIT 1;
  END IF;

  RETURN v_case_id;
END;
$function$;
