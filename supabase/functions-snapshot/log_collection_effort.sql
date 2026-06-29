CREATE OR REPLACE FUNCTION public.log_collection_effort(p_collection_case_id uuid, p_contact_method text DEFAULT NULL::text, p_outcome text DEFAULT NULL::text, p_amount_collected numeric DEFAULT 0, p_promised_amount numeric DEFAULT NULL::numeric, p_follow_up_date date DEFAULT NULL::date, p_contact_name text DEFAULT NULL::text, p_performed_by text DEFAULT NULL::text, p_invoice_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text, p_contact_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  cc collection_case%rowtype;
  v_date date := coalesce(p_contact_date, (now() at time zone 'America/Los_Angeles')::date);
  v_new_status text;
  v_effort_id uuid;
begin
  select * into cc from collection_case where id = p_collection_case_id;
  if not found then return jsonb_build_object('ok',false,'error','collection_case not found'); end if;

  v_new_status := case
    when p_outcome = 'payment_promised' then 'promise_to_pay'
    when p_outcome = 'escalated'        then 'sent_to_collections'
    else cc.status end;

  if p_dry_run then
    return jsonb_build_object('ok',true,'dry_run',true,'case_id',p_collection_case_id,
      'would_log', jsonb_build_object('contact_date',v_date,'method',p_contact_method,'outcome',p_outcome,
        'amount_collected',p_amount_collected,'promised_amount',p_promised_amount,'follow_up_date',p_follow_up_date),
      'case_after', jsonb_build_object('attempt_count',cc.attempt_count+1,'last_attempt_date',v_date,
        'last_attempt_method',p_contact_method,'next_follow_up_date',coalesce(p_follow_up_date,cc.next_follow_up_date),
        'status',v_new_status));
  end if;

  insert into collection_effort (collection_case_id, resident_id, llc_id, payer_alias_id, invoice_id,
    contact_date, contact_method, outcome, amount_collected, promised_amount, follow_up_date,
    contact_name, performed_by, notes)
  values (p_collection_case_id, cc.resident_id, cc.llc_id, cc.payer_alias_id, p_invoice_id,
    v_date, p_contact_method, p_outcome, coalesce(p_amount_collected,0), p_promised_amount, p_follow_up_date,
    p_contact_name, p_performed_by, p_notes)
  returning id into v_effort_id;

  update collection_case set
    attempt_count       = attempt_count + 1,
    last_attempt_date   = v_date,
    last_attempt_method = case when p_contact_method in ('phone','text','email','in_person','mail','other')
                               then p_contact_method else last_attempt_method end,
    last_activity_at    = now(),
    next_follow_up_date = coalesce(p_follow_up_date, next_follow_up_date),
    status              = v_new_status
  where id = p_collection_case_id;

  return jsonb_build_object('ok',true,'dry_run',false,'effort_id',v_effort_id,
    'case_id',p_collection_case_id,'new_status',v_new_status,'attempt_count',cc.attempt_count+1);
end; $function$
