-- Keep the derived "Out of Facility" billing flag in step with holds, whoever records the hold.
--
-- Found 2026-12-18 (CRM continuity check, read-only on live):
--   * sync_billing_flags_from_hold_event() (AFTER trigger on resident_hold_event) calls sync_resident_billing_flags(),
--     which since 20261212191350 refuses (42501) any signed-in caller that is inactive or overseer-locked. The trigger
--     swallows that as a WARNING, so when an Administrator Overseer records a hold the flag is silently never set.
--     Postgres log 2026-12-17 22:33 UTC: "flag sync failed for resident 5207f242... not authorized".
--   * 4 of the 8 residents on an active hold had no Out of Facility flag row at all.
--   * The flag is display only: run_late_fees reads only the manual "No Late Fee" flag, and no invoice, billing
--     profile or billing schedule reads Out of Facility. Nothing here touches billing tables.
--
-- What changes:
--   1. New _sync_resident_billing_flags_core(uuid): the live body of sync_resident_billing_flags (md5 of the live prosrc
--      f537dad0c090c3d406aa31df21859359 checked against 20261212191350 before this file was written) WITHOUT the
--      access guard. Not executable by PUBLIC, anon or authenticated: only definer functions, triggers and the
--      service role reach it.
--   2. sync_resident_billing_flags(uuid): same signature, same guard, same grants; it now calls the core.
--   3. sync_billing_flags_from_hold_event(): live body (md5 cfd15366d3c60fb742340861b06eb5b5) with one call changed to
--      the core. A hold row is data the writer is already allowed to write; the flag is derived from it.
--   4. Back-fill: the core runs once for each resident with an active hold (idempotent; it only adds or removes
--      derived rows for those residents).
-- Rollback: supabase/rollbacks/20261218130500_rollback_hold_billing_flag_sync.sql

create or replace function public._sync_resident_billing_flags_core(p_resident_id uuid default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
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
END $fn$;

revoke all on function public._sync_resident_billing_flags_core(uuid) from public, anon, authenticated;
grant execute on function public._sync_resident_billing_flags_core(uuid) to service_role;

create or replace function public.sync_resident_billing_flags(p_resident_id uuid default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
BEGIN
  -- >>> G access guard
  if auth.uid() is not null then
    if not exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active = true)
       or public.overseer_lock_applies()
       or (p_resident_id is null and not public.can_write_billing_data()) then
      raise exception 'not authorized' using errcode = '42501';
    end if;
  end if;
  -- <<< G access guard
  -- The work itself lives in _sync_resident_billing_flags_core (no login check), so the
  -- resident_hold_event trigger can keep the derived flags right whoever records the hold.
  RETURN public._sync_resident_billing_flags_core(p_resident_id);
END $fn$;

revoke all on function public.sync_resident_billing_flags(uuid) from public, anon;
grant execute on function public.sync_resident_billing_flags(uuid) to authenticated, service_role;

create or replace function public.sync_billing_flags_from_hold_event()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_ids uuid[];
  v_id  uuid;
begin
  if TG_OP = 'INSERT' then
    v_ids := array[NEW.resident_id];
  elsif TG_OP = 'DELETE' then
    v_ids := array[OLD.resident_id];
  else
    if NEW.status is not distinct from OLD.status
       and NEW.resident_id is not distinct from OLD.resident_id then
      return null;
    end if;
    v_ids := array[NEW.resident_id, OLD.resident_id];
  end if;

  for v_id in select distinct x from unnest(v_ids) as x where x is not null loop
    -- Resident already gone (e.g. hold cascade-deleted with its resident): its
    -- flags cascade too, nothing to sync.
    continue when not exists (select 1 from resident where id = v_id);
    begin
      perform public._sync_resident_billing_flags_core(v_id);
    exception when others then
      raise warning 'sync_billing_flags_from_hold_event: flag sync failed for resident % (op=%): % (SQLSTATE %)',
        v_id, TG_OP, sqlerrm, sqlstate;
    end;
  end loop;

  return null;
end $fn$;

revoke all on function public.sync_billing_flags_from_hold_event() from public, anon;

do $bf$
declare v_id uuid; v_n int := 0; v_rows int := 0;
begin
  for v_id in select distinct h.resident_id from public.resident_hold_event h
               join public.resident r on r.id = h.resident_id
              where h.status = 'active' loop
    v_rows := v_rows + public._sync_resident_billing_flags_core(v_id);
    v_n := v_n + 1;
  end loop;
  raise notice 'hold billing flag back-fill: % residents synced, % flag rows added', v_n, v_rows;
end $bf$;
