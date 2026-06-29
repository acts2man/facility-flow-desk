CREATE OR REPLACE FUNCTION public.stop_impersonation(p_log_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
begin
  update impersonation_log set ended_at = now() where id = p_log_id and ended_at is null;
  return jsonb_build_object('success', true);
end; $function$
