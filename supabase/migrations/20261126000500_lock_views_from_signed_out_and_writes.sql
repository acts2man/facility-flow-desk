-- Lock the public views that a signed-out caller (anon) could read, and take
-- write privileges off the views that were never meant to be written to.
--
-- WHO CAN READ / WRITE AFTER THIS
--   * anon (signed out): nothing, on all seven views below.
--   * authenticated (any signed-in login): SELECT only, as before. No INSERT /
--     UPDATE / DELETE / TRUNCATE / REFERENCES / TRIGGER on any of the nine views.
--   * service_role / postgres: unchanged (they bypass these grants).
--
-- WHY (verified on live 2026-11-25, before this change)
--   * Signed-out callers could read rows from accounting_corrections_weekly (72),
--     legacy_import_drift_check (47), v_active_resident_holds (11: resident
--     names + hold reasons) and v_delivery_queue (3: resident names, invoice
--     amounts, PDF links). A view reads its tables as its OWNER, so row
--     security on the tables never applied.
--   * legacy_import_drift_check is a plain single-table view over
--     accounting_invoice, owned by postgres, not security_invoker. It is
--     auto-updatable and BOTH anon and authenticated held UPDATE and DELETE on
--     it. Whether a real row change succeeds through it was not tested; the
--     privilege alone is the hole.
--   * billing_profile_operational (added in 20261123034500 as a read-only
--     projection) is auto-updatable over billing_profile, owned by postgres,
--     and authenticated held UPDATE and DELETE on it - a way around the write
--     gate of 20261123033000. Same fix.
--   * v_invoice_remittance_state: security_invoker, so row security still
--     applied, but authenticated held write privileges on a state view.
--   * v_task_metrics: anon held write privileges (security_invoker, so task row
--     security applied). Also revoked.
--
-- WHAT THIS DOES NOT CHANGE
--   * No table, row, policy, view definition or function is touched. Grants only.
--   * Signed-in screens keep reading the same views (SELECT stays for
--     authenticated). Nothing in src/ writes to any of these views.
--   * The views are NOT made security_invoker here; that changes what rows a
--     signed-in login sees and is a separate decision.

do $$
declare
  v text;
  anon_views text[] := array[
    'accounting_corrections_weekly',
    'legacy_import_drift_check',
    'v_active_resident_holds',
    'v_delivery_queue',
    'v_insurance_verification_targets',
    'v_payout_summary',
    'v_task_metrics'
  ];
  write_locked text[] := array[
    'accounting_corrections_weekly',
    'legacy_import_drift_check',
    'v_active_resident_holds',
    'v_delivery_queue',
    'v_insurance_verification_targets',
    'v_payout_summary',
    'v_task_metrics',
    'billing_profile_operational',
    'v_invoice_remittance_state'
  ];
begin
  foreach v in array anon_views loop
    execute format('revoke all on public.%I from public, anon', v);
  end loop;

  foreach v in array write_locked loop
    execute format('revoke all on public.%I from anon', v);
    execute format(
      'revoke insert, update, delete, truncate, references, trigger on public.%I from authenticated', v);
    execute format('grant select on public.%I to authenticated', v);
  end loop;
end $$;

-- Self-check: abort the whole migration if the result is not what is claimed.
do $$
declare
  v text;
  oid_ regclass;
  bad text := '';
begin
  foreach v in array array[
    'accounting_corrections_weekly','legacy_import_drift_check','v_active_resident_holds',
    'v_delivery_queue','v_insurance_verification_targets','v_payout_summary','v_task_metrics'
  ] loop
    oid_ := ('public.' || quote_ident(v))::regclass;
    if has_table_privilege('anon', oid_, 'select')
       or has_table_privilege('anon', oid_, 'insert')
       or has_table_privilege('anon', oid_, 'update')
       or has_table_privilege('anon', oid_, 'delete') then
      bad := bad || v || ' (anon still has a privilege); ';
    end if;
  end loop;

  foreach v in array array[
    'accounting_corrections_weekly','legacy_import_drift_check','v_active_resident_holds',
    'v_delivery_queue','v_insurance_verification_targets','v_payout_summary','v_task_metrics',
    'billing_profile_operational','v_invoice_remittance_state'
  ] loop
    oid_ := ('public.' || quote_ident(v))::regclass;
    if has_table_privilege('authenticated', oid_, 'insert')
       or has_table_privilege('authenticated', oid_, 'update')
       or has_table_privilege('authenticated', oid_, 'delete') then
      bad := bad || v || ' (authenticated can still write); ';
    end if;
    if not has_table_privilege('authenticated', oid_, 'select') then
      bad := bad || v || ' (authenticated lost select); ';
    end if;
  end loop;

  if bad <> '' then
    raise exception 'lock_views self-check failed: %', bad;
  end if;
end $$;
