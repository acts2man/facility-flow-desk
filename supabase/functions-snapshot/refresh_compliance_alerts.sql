CREATE OR REPLACE FUNCTION public.refresh_compliance_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare a text; b text; c text; d text; e text;
begin
  a := public.generate_compliance_alerts();
  b := public.sync_compliance_system_alerts();
  c := public.sync_income_followup_alerts();
  d := public.sync_motivecare_prep_alerts();
  e := public.sync_revised_sba_alerts();
  return a || '  ||  ' || b || '  ||  ' || c || '  ||  ' || d || '  ||  ' || e;
end; $function$
