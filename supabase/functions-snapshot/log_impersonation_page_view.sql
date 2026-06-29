CREATE OR REPLACE FUNCTION public.log_impersonation_page_view(p_log_id uuid, p_path text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
begin
  update impersonation_log
    set pages_viewed = coalesce(pages_viewed,'[]'::jsonb) || jsonb_build_object('path', p_path, 'at', now())
    where id = p_log_id;
  return jsonb_build_object('success', true);
end; $function$
