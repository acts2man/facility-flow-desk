-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

CREATE OR REPLACE FUNCTION public.log_collection_effort(
  p_collection_case_id uuid,
  p_contact_method text DEFAULT NULL,
  p_outcome text DEFAULT NULL,
  p_amount_collected numeric DEFAULT 0,
  p_promised_amount numeric DEFAULT NULL,
  p_follow_up_date date DEFAULT NULL,
  p_contact_name text DEFAULT NULL,
  p_performed_by text DEFAULT NULL,
  p_invoice_id uuid DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_contact_date date DEFAULT NULL,
  p_dry_run boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
AS $function$
declare
  cc collection_case%rowtype;
  v_date date := coalesce(p_contact_date, (now() at time zone 'America/Los_Angeles')::date);
  v_new_status text;
  v_effort_id uuid;
  v_method text;
  v_outcome text;
  n text;
begin
  select * into cc from collection_case where id = p_collection_case_id;
  if not found then return jsonb_build_object('ok',false,'error','collection_case not found'); end if;

  -- Normalize contact_method to a constraint-valid value (permanent guard: nothing invalid can reach the insert)
  n := nullif(replace(replace(lower(btrim(coalesce(p_contact_method,''))),' ','_'),'-','_'),'');
  v_method := case
    when n is null then null
    when n in ('phone','text','email','in_person','mail','other','system') then n
    when n in ('call','called','phone_call','phonecall','voicemail','vm','left_voicemail') then 'phone'
    when n in ('sms','text_message','texted') then 'text'
    when n in ('e_mail','emailed') then 'email'
    when n in ('inperson','face_to_face','visit') then 'in_person'
    when n in ('letter','sent_letter','postal','postal_mail','usps','mailed') then 'mail'
    when n in ('system_generated','automated') then 'system'
    else 'other'
  end;

  -- Normalize outcome to a constraint-valid value
  n := nullif(replace(replace(lower(btrim(coalesce(p_outcome,''))),' ','_'),'-','_'),'');
  v_outcome := case
    when n is null then null
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received','disputed','refused','escalated','bad_contact','other') then n
    when n in ('no_commitment','spoke','contacted','reached') then 'spoke_to_rp'
    when n in ('ptp','promise_to_pay','promised','ptp_received') then 'payment_promised'
    when n in ('partial_payment','partial','paid_partial','payment','paid','collected') then 'payment_received'
    when n in ('referred','referral') then 'escalated'
    when n in ('voicemail','vm') then 'left_voicemail'
    when n in ('bad_number','wrong_number','disconnected') then 'bad_contact'
    else 'other'
  end;

  v_new_status := case
    when v_outcome = 'payment_promised' then 'promise_to_pay'
    when v_outcome = 'escalated'        then 'sent_to_collections'
    else cc.status end;

  if p_dry_run then
    return jsonb_build_object('ok',true,'dry_run',true,'case_id',p_collection_case_id,
      'would_log', jsonb_build_object('contact_date',v_date,'method',v_method,'outcome',v_outcome,
        'amount_collected',p_amount_collected,'promised_amount',p_promised_amount,'follow_up_date',p_follow_up_date),
      'case_after', jsonb_build_object('attempt_count',cc.attempt_count+1,'last_attempt_date',v_date,
        'last_attempt_method',v_method,'next_follow_up_date',coalesce(p_follow_up_date,cc.next_follow_up_date),
        'status',v_new_status));
  end if;

  insert into collection_effort (collection_case_id, resident_id, llc_id, payer_alias_id, invoice_id,
    contact_date, contact_method, outcome, amount_collected, promised_amount, follow_up_date,
    contact_name, performed_by, notes)
  values (p_collection_case_id, cc.resident_id, cc.llc_id, cc.payer_alias_id, p_invoice_id,
    v_date, v_method, v_outcome, coalesce(p_amount_collected,0), p_promised_amount, p_follow_up_date,
    p_contact_name, p_performed_by, p_notes)
  returning id into v_effort_id;

  update collection_case set
    attempt_count       = attempt_count + 1,
    last_attempt_date   = v_date,
    last_attempt_method = case when v_method in ('phone','text','email','in_person','mail','other')
                               then v_method else last_attempt_method end,
    last_activity_at    = now(),
    next_follow_up_date = coalesce(p_follow_up_date, next_follow_up_date),
    status              = v_new_status
  where id = p_collection_case_id;

  return jsonb_build_object('ok',true,'dry_run',false,'effort_id',v_effort_id,
    'case_id',p_collection_case_id,'new_status',v_new_status,'attempt_count',cc.attempt_count+1);
end; $function$;
;
