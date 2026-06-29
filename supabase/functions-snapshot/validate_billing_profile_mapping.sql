CREATE OR REPLACE FUNCTION public.validate_billing_profile_mapping(p_payer_alias_id uuid, p_payer_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if p_payer_alias_id is null then
    return jsonb_build_object('valid', false, 'error', 'No payer alias selected.');
  end if;

  if exists (select 1 from payer_alias where id = p_payer_alias_id) then
    return jsonb_build_object('valid', true);
  end if;

  return jsonb_build_object('valid', false, 'error', 'Selected payer alias not found.');
end;
$function$
