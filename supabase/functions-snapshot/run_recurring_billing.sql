CREATE OR REPLACE FUNCTION public.run_recurring_billing(p_run_date date DEFAULT NULL::date, p_budget_seconds integer DEFAULT 240)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_start timestamptz := clock_timestamp();
  prof record; v_res jsonb;
  v_candidates int := 0; v_processed int := 0; v_created int := 0;
  v_skipped int := 0; v_errors int := 0; v_remaining int := 0;
  v_partial boolean := false; v_results jsonb := '[]'::jsonb;
begin
  select count(*) into v_candidates from billing_profile
   where recurring_enabled = true and status = 'active' and billing_active = true
     and next_invoice_date is not null and next_invoice_date <= v_run;

  for prof in
    select id from billing_profile
     where recurring_enabled = true and status = 'active' and billing_active = true
       and next_invoice_date is not null and next_invoice_date <= v_run
     order by next_invoice_date, id
  loop
    -- Budget guard: stop processing; remaining keep their date for the next run.
    if extract(epoch from (clock_timestamp() - v_start)) > p_budget_seconds then
      v_partial := true; v_remaining := v_remaining + 1; continue;
    end if;

    -- Per-profile isolation: an error rolls back only this profile's writes.
    begin
      v_res := generate_invoices_for_profile(prof.id, v_run);
      v_processed := v_processed + 1;
      if coalesce((v_res->>'created')::boolean, false) then
        v_created := v_created + coalesce((v_res->>'invoices_created')::int, 1);
      else
        v_skipped := v_skipped + 1;
      end if;
      v_results := v_results || jsonb_build_object('profile_id', prof.id, 'result', v_res);
    exception when others then
      v_errors := v_errors + 1;
      v_results := v_results || jsonb_build_object('profile_id', prof.id, 'error', SQLERRM);
    end;
  end loop;

  return jsonb_build_object(
    'run_date', to_char(v_run, 'YYYY-MM-DD'),
    'candidates', v_candidates,
    'processed', v_processed,
    'invoices_created', v_created,
    'skipped_no_new_invoice', v_skipped,
    'errors', v_errors,
    'partial_completion', v_partial,
    'remaining_unprocessed', v_remaining,
    'elapsed_seconds', round(extract(epoch from (clock_timestamp() - v_start))::numeric, 2),
    'results', v_results);
end; $function$
