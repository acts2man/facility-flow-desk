-- Rollback of 20261229201700_overseer_form_renewal_tasks.sql. Puts refresh_compliance_alerts() back to its 20261224000500 text and
-- removes the task maker. Tasks it already created stay as history (close them by hand if wanted).
CREATE OR REPLACE FUNCTION public.refresh_compliance_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare a text; b text; c text; d text; e text; f text; g text; h text; i text; j text; k text;
begin
  a := public.generate_compliance_alerts();
  b := public.sync_compliance_system_alerts();
  c := public.sync_income_followup_alerts();
  d := public.sync_motivecare_prep_alerts();
  e := public.sync_revised_sba_alerts();
  f := public.sync_insurance_address_verify_alerts();
  g := public.sync_insurance_renewal_due_alerts();
  h := public.sync_ils_auth_expiry_alerts();
  begin
    i := public.sync_cpr_renewal_alerts();
  exception when others then
    i := 'cpr_renewal: FAILED ' || sqlerrm;
    begin
      perform public.cpr_renewal_job_failed_alert(sqlerrm);
    exception when others then
      i := i || ' (failure alert not written: ' || sqlerrm || ')';
    end;
  end;
  begin
    j := public.sync_tb_test_alerts();
  exception when others then
    j := 'tb_test: FAILED ' || sqlerrm;
  end;
  begin
    k := public.sync_lic_alert_routing();
  exception when others then
    k := 'lic_routing: FAILED ' || sqlerrm;
  end;
  return a||'  ||  '||b||'  ||  '||c||'  ||  '||d||'  ||  '||e||'  ||  '||f||'  ||  '||g||'  ||  '||h||'  ||  '||i||'  ||  '||j||'  ||  '||k;
end; $function$;

drop function if exists public.generate_overseer_form_renewal_tasks(boolean, date);
drop index if exists public.uq_task_overseer_form_renewals_once;
