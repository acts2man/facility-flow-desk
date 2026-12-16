-- Rolled-back proof: run AFTER the migration text in the same call. Always ends in RAISE EXCEPTION.
do $$
declare r jsonb; r2 jsonb; n_before int; n_after int; v_nid date; out text := '';
  cf uuid := '247a97ea-f48d-4713-8350-0f630cd02522'; jl uuid := 'c41edca6-67b1-4551-974b-975360e09044';
begin
  -- Cheryl's profile: guard used to hold 2026-11-21; must now advance to 2026-12-21 (Dec already covered).
  r := generate_invoices_for_profile(cf, '2026-12-16');
  select next_invoice_date into v_nid from billing_profile where id = cf;
  out := out || format(E'\nCF run1 %s nid=%s %s', r->>'reason', v_nid, case when v_nid='2026-12-21' then 'PASS' else 'FAIL' end);
  -- The guard still blocks a real skip: move Cheryl's date back to 2026-11-21 (backward moves pass),
  -- then try 2026-11-21 -> 2027-01-21, which would step over the unbilled January period.
  update billing_profile set next_invoice_date = '2026-11-21' where id = cf;
  update billing_profile set next_invoice_date = '2027-01-21' where id = cf;
  select next_invoice_date into v_nid from billing_profile where id = cf;
  out := out || format(E'\nGUARD real skip held nid=%s %s', v_nid, case when v_nid='2026-11-21' then 'PASS' else 'FAIL' end);
  update billing_profile set next_invoice_date = '2026-12-21' where id = cf;
  -- then the January invoice is created on the next date
  r := generate_invoices_for_profile(cf, '2026-12-21');
  out := out || format(E'\nCF run2 created=%s period=%s..%s amt=%s %s', r->>'created', r->>'period_start', r->>'period_end', r->>'amount',
     case when (r->>'created')::boolean and r->>'period_start'='2027-01-01' then 'PASS' else 'FAIL' end);
  -- James's profile: period Oct lies before start 11-01 -> advance to 11-30, then bill November.
  r := generate_invoices_for_profile(jl, '2026-12-16');
  select next_invoice_date into v_nid from billing_profile where id = jl;
  out := out || format(E'\nJL run1 %s nid=%s %s', r->>'reason', v_nid, case when v_nid='2026-11-30' then 'PASS' else 'FAIL' end);
  r := generate_invoices_for_profile(jl, '2026-12-16');
  select next_invoice_date into v_nid from billing_profile where id = jl;
  out := out || format(E'\nJL run2 created=%s inv=%s nid=%s %s', r->>'invoices_created', r->'invoices', v_nid,
     case when (r->>'invoices_created')::int = 1 and v_nid='2026-12-31' then 'PASS' else 'FAIL' end);
  raise exception 'ROLLBACK PROOF:%', out;
end $$;
