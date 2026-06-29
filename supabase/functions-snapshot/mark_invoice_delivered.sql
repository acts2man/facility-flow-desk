CREATE OR REPLACE FUNCTION public.mark_invoice_delivered(p_invoice_id uuid, p_home_admin_email text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare v_cur text; v_new text;
begin
  select delivery_status into v_cur from accounting_invoice where id = p_invoice_id;
  if not found then return jsonb_build_object('ok', false, 'reason', 'invoice not found'); end if;
  v_new := case
    when v_cur = 'portal_required'          then 'portal_uploaded'
    when v_cur = 'manual_delivery_required' then 'manual_delivered'
    else null end;
  if v_new is null then
    return jsonb_build_object('ok', false, 'reason', format('not awaiting manual delivery (status=%s)', v_cur));
  end if;
  update accounting_invoice
    set delivery_status = v_new,
        delivered_at = now(),
        delivered_by = coalesce(nullif(btrim(p_home_admin_email), ''), delivered_by),
        notes = btrim(coalesce(notes, '') || case when p_notes is not null then ' | ' || p_notes else '' end),
        last_edited_at = now()
  where id = p_invoice_id;
  return jsonb_build_object('ok', true, 'invoice_id', p_invoice_id, 'delivery_status', v_new);
end;
$function$
