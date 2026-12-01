-- Fix: sync_resident_billing_flags failed with "DELETE requires a WHERE clause" for every call made through the API.
--
-- WHY: migration 20261118043100 added `DELETE FROM _want;` (empty a temporary working table at the start of the
-- function). The database login the API uses (`authenticator`) loads the `safeupdate` extension, which refuses any
-- DELETE or UPDATE with no WHERE clause (SQLSTATE 21000), even on a temporary table. So since 2026-11-18 every API
-- call to this function has failed: 3 billing-profile saves (a "Billing flags not refreshed" message, the save itself
-- is kept), and 22 hold-event flag syncs that the hold trigger swallows with a warning (16 residents). A read of all
-- live function bodies on 2026-11-26 found no other bare DELETE or UPDATE.
--
-- WHAT THIS CHANGES: ONE line, `DELETE FROM _want;` -> `DELETE FROM _want WHERE true;`. Same rows are deleted (all of
-- them). Nothing else in the function, no table, no policy, no grant and no data is touched. It does NOT re-sync any
-- existing flag: flags that went stale since 2026-11-18 stay as they are until the next normal sync for that resident
-- (a separate decision).
--
-- GRANTS (required by the repo's definer-grant guard, which fails any migration that re-creates an owner-rights function
-- without revoking PUBLIC and anon): the two lines at the end remove signed-out access to this one function and keep
-- authenticated and service_role EXECUTE exactly as they are. That is the same end state pull request #1198 gives this
-- function, so the two PRs do not conflict whichever merges first. The rollback restores the function text only, not the
-- old signed-out grant.
--
-- SECOND REVIEWER REQUIRED: billing-adjacent function; this needs an independent reviewer before it merges.
--
-- ROLLBACK: supabase/rollbacks/20261126021500_rollback_fix_sync_billing_flags_delete.sql (restores the bare DELETE, i.e. the bug).

CREATE OR REPLACE FUNCTION public.sync_resident_billing_flags(p_resident_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_count integer;
BEGIN
  -- May run more than once per transaction (the hold trigger fires per row).
  CREATE TEMP TABLE IF NOT EXISTS _want (resident_id uuid, rule_key text) ON COMMIT DROP;
  DELETE FROM _want WHERE true;   -- was a bare DELETE: the API login (authenticator) loads the safeupdate extension, which refuses it

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'ceps' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active
     AND (bp.billing_contact_email ILIKE '%cepsonline.org%' OR bp.billing_contact_name ILIKE '%CEPS%')
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'charity' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active
     AND bp.payer_name = 'Charity (Subsidy)'
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT h.resident_id, 'out_of_facility' FROM resident_hold_event h
   WHERE h.status = 'active'
     AND (p_resident_id IS NULL OR h.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'rate_exception' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active AND bp.rate_exception
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT a.resident_id,
         CASE WHEN a.method_kind ILIKE '%ach%' OR a.method_kind ILIKE '%bank%'
              THEN 'autopay_ach' ELSE 'autopay_cc' END
    FROM resident_autopay a
   WHERE a.status = 'active'
     AND (p_resident_id IS NULL OR a.resident_id = p_resident_id);

  -- Income status ladder. The UI (IncomeSetupSection) writes:
  --   not_started, packet_in_progress, submitted_to_payee, approved, established,
  --   declined_temp.  'established' and 'packet_in_progress' were previously
  --   unmapped, so marking a resident Established left "No Income Yet" stuck on.
  --   Legacy ssi_* values are still honored for older records.
  --   'no_income' / 'na' suppress the group entirely.
  INSERT INTO _want
  SELECT r.id,
    CASE
      WHEN r.income_setup_status IN ('approved','established') THEN 'income_established'
      WHEN r.income_setup_status = 'submitted_to_payee' THEN 'income_ceps_pending'
      WHEN r.income_setup_status IN ('packet_in_progress','needs_ssi_application',
                                     'ssi_applied','ssi_approved','payee_service_needed')
           THEN 'income_in_process'
      WHEN COALESCE(r.income_setup_status,'') NOT IN ('no_income','na')
           AND EXISTS (SELECT 1 FROM billing_profile b
                        WHERE b.resident_id = r.id AND b.billing_active
                          AND coalesce(b.is_soft_deleted,false)=false
                          AND b.payer_name = 'Charity (Subsidy)')
           THEN 'income_none'
    END
  FROM resident r
  WHERE coalesce(r.is_soft_deleted,false)=false
    AND (p_resident_id IS NULL OR r.id = p_resident_id);

  DELETE FROM _want WHERE rule_key IS NULL;

  -- Only the rule keys computed above. Other derived flags (e.g. 'payment_plan',
  -- kept by sync_payment_plan_billing_flag()) belong to their own sync.
  DELETE FROM resident_billing_flag rbf
   USING billing_flag bf
   WHERE rbf.billing_flag_id = bf.id
     AND rbf.source = 'derived'
     AND rbf.dismissed_at IS NULL          -- dismissed rows are history: never deleted
     AND bf.derived_rule_key IN ('ceps','charity','out_of_facility','rate_exception',
                                 'autopay_ach','autopay_cc',
                                 'income_established','income_ceps_pending',
                                 'income_in_process','income_none')
     AND (p_resident_id IS NULL OR rbf.resident_id = p_resident_id)
     AND NOT EXISTS (SELECT 1 FROM _want w
                      WHERE w.resident_id = rbf.resident_id AND w.rule_key = bf.derived_rule_key);

  -- A dismissed row is never deleted above. An ACTIVE row always blocks a new one
  -- (one active row per resident and flag, resident_billing_flag_active_uq). A
  -- DISMISSED row blocks too, except a dismissed Out of Facility row made BEFORE the
  -- start of the current active hold: that dismissal belonged to an earlier hold.
  INSERT INTO resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source, created_by)
  SELECT DISTINCT w.resident_id, bf.id, bf.name, bf.group_key, 'derived', 'system'
    FROM _want w
    JOIN billing_flag bf ON bf.derived_rule_key = w.rule_key AND bf.is_active
   WHERE NOT EXISTS (SELECT 1 FROM resident_billing_flag x
                      WHERE x.resident_id = w.resident_id AND x.billing_flag_id = bf.id
                        AND (x.dismissed_at IS NULL
                             OR w.rule_key <> 'out_of_facility'
                             OR x.dismissed_at >= (SELECT max(h.hold_start) FROM resident_hold_event h
                                                    WHERE h.resident_id = w.resident_id
                                                      AND h.status = 'active')));

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $function$;

revoke all on function public.sync_resident_billing_flags(uuid) from public, anon;
grant execute on function public.sync_resident_billing_flags(uuid) to authenticated, service_role;
