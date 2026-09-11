-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
comment on column public.resident_autopay.payer_alias_id is
  'The payer_alias this authorization is for. Every category is eligible — program, insurer and private alike. Must equal the alias carried by billing_profile_id; upsert_resident_autopay refuses a mismatch.';
comment on column public.resident_autopay.billing_profile_id is
  'WHICH payer. The binding that decides what may be charged: this authorization is chargeable only for invoices carrying this same billing_profile_id. Two profiles can share one alias (a family member vs a payee/representative-payee service) and are not the same payer.';

create or replace function public.mint_autopay_enroll_link(
  p_resident_id        uuid,
  p_billing_profile_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_platform_role   text;
  v_functional_role text;
  v_caller_email    text;
  v_llc             text;
  v_token           text;
  v_payer_email     text;
  v_reused          boolean := false;
  v_res             record;
  v_profile         record;
begin
  select up.role, up.email into v_platform_role, v_caller_email
    from user_profile up
   where up.id = auth.uid()
     and up.is_active;

  if v_caller_email is null then
    return jsonb_build_object('error', 'not_authorized');
  end if;

  select normalize_role(fa.assigned_role) into v_functional_role
    from functional_assignment fa
   where lower(fa.user_email) = lower(v_caller_email)
   limit 1;

  if coalesce(v_platform_role, '') <> 'admin'
     and coalesce(v_functional_role, '') not in (
       'app_manager', 'executive_director', 'office_manager',
       'accounting_manager', 'home_director'
     ) then
    return jsonb_build_object('error', 'not_authorized');
  end if;

  select id, first_name, last_name into v_res from resident where id = p_resident_id;
  if v_res.id is null then
    return jsonb_build_object('error', 'resident_not_found');
  end if;

  select bp.id, bp.resident_id, bp.status, bp.payer_alias_id,
         pa.alias as alias_name,
         coalesce(nullif(btrim(bp.billing_contact_email), ''),
                  nullif(btrim(bp.payer_email), '')) as resolved_email
    into v_profile
    from billing_profile bp
    left join payer_alias pa on pa.id = bp.payer_alias_id
   where bp.id = p_billing_profile_id;

  if v_profile.id is null then
    return jsonb_build_object('error', 'profile_not_found');
  end if;
  if v_profile.resident_id <> p_resident_id then
    return jsonb_build_object('error', 'profile_not_for_resident');
  end if;
  if coalesce(v_profile.status, '') <> 'active' then
    return jsonb_build_object('error', 'profile_not_active');
  end if;

  -- NO CATEGORY CHECK. Removed on purpose: every payer type enrolls. What stops
  -- one payer's method being charged for another payer's invoice is the binding
  -- this function writes below, not a filter on who was allowed to reach it.

  select f.llc_id into v_llc
    from assignment a
    join bed b   on b.id = a.bed_id
    join room rm on rm.id = b.room_id
    join facility f on f.id = rm.facility_id
   where a.resident_id = p_resident_id
     and a.status = 'active'
   order by a.created_at desc
   limit 1;

  if v_llc is null then
    return jsonb_build_object('error', 'no_active_placement');
  end if;

  if not exists (select 1 from llc where llc_id = v_llc and hosted_checkout_enabled) then
    return jsonb_build_object('error', 'hosted_checkout_disabled');
  end if;

  v_payer_email := v_profile.resolved_email;
  if v_payer_email is null then
    return jsonb_build_object('error', 'no_billing_email');
  end if;

  select token into v_token
    from autopay_enroll_link
   where resident_id = p_resident_id
     and status = 'issued'
     and expires_at > now()
     and llc_id = v_llc
     and billing_profile_id = p_billing_profile_id
   order by created_at desc
   limit 1;

  if v_token is null then
    v_token := md5(gen_random_uuid()::text) || substr(md5(gen_random_uuid()::text), 1, 8);
    insert into autopay_enroll_link (
      token, resident_id, llc_id, sent_at, payer_alias_id, billing_profile_id
    )
    values (
      v_token, p_resident_id, v_llc, now(), v_profile.payer_alias_id, p_billing_profile_id
    );
  else
    v_reused := true;
    update autopay_enroll_link set sent_at = now() where token = v_token;
  end if;

  return jsonb_build_object(
    'success',            true,
    'token',              v_token,
    'llc_id',             v_llc,
    'billing_profile_id', p_billing_profile_id,
    'payer_alias_id',     v_profile.payer_alias_id,
    'payer_name',         v_profile.alias_name,
    'path',               '/enroll/' || v_token,
    'url',                'https://sacseniorcarecrm.com/enroll/' || v_token,
    'reused',             v_reused
  );
end;
$function$;

revoke all on function public.mint_autopay_enroll_link(uuid, uuid) from public, anon;
grant execute on function public.mint_autopay_enroll_link(uuid, uuid) to authenticated, service_role;

create or replace function public.upsert_resident_autopay(
  p_resident_id              uuid,
  p_llc_id                   text,
  p_payer_alias_id           uuid,
  p_billing_profile_id       uuid,
  p_stripe_customer_id       text,
  p_stripe_payment_method_id text,
  p_method_kind              text,
  p_charge_day_of_month      integer,
  p_status                   text,
  p_card_funding             text default null,
  p_method_last4             text default null,
  p_method_brand             text default null,
  p_status_note              text default null,
  p_consent_text             text default null,
  p_enrolled_by              text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing resident_autopay%rowtype;
  v_id       uuid;
  v_profile  record;
begin
  if p_status not in ('active', 'paused') then
    return jsonb_build_object('error', 'invalid_enrollment_status');
  end if;
  if p_method_kind not in ('card', 'us_bank_account') then
    return jsonb_build_object('error', 'invalid_method_kind');
  end if;
  if p_charge_day_of_month is null or p_charge_day_of_month < 1 or p_charge_day_of_month > 31 then
    return jsonb_build_object('error', 'invalid_charge_day');
  end if;
  if p_resident_id is null or coalesce(btrim(p_llc_id), '') = ''
     or coalesce(btrim(p_stripe_customer_id), '') = ''
     or coalesce(btrim(p_stripe_payment_method_id), '') = '' then
    return jsonb_build_object('error', 'missing_identity');
  end if;
  if p_billing_profile_id is null or p_payer_alias_id is null then
    return jsonb_build_object('error', 'missing_payer_binding');
  end if;

  select bp.id, bp.resident_id, bp.status, bp.payer_alias_id
    into v_profile
    from billing_profile bp
   where bp.id = p_billing_profile_id;

  if v_profile.id is null or v_profile.resident_id <> p_resident_id then
    return jsonb_build_object('error', 'profile_not_for_resident');
  end if;
  if v_profile.payer_alias_id is distinct from p_payer_alias_id then
    return jsonb_build_object('error', 'payer_alias_mismatch');
  end if;

  select * into v_existing
    from resident_autopay
   where resident_id = p_resident_id
     and billing_profile_id = p_billing_profile_id
     and status in ('active', 'paused')
     and llc_id = p_llc_id
     and stripe_customer_id = p_stripe_customer_id
     and stripe_payment_method_id = p_stripe_payment_method_id
   limit 1;

  if v_existing.id is not null then
    update resident_autopay set
      method_kind         = p_method_kind,
      card_funding        = p_card_funding,
      method_last4        = p_method_last4,
      method_brand        = p_method_brand,
      charge_day_of_month = p_charge_day_of_month,
      status              = p_status,
      status_note         = p_status_note,
      consent_text        = coalesce(p_consent_text, consent_text),
      enrolled_by         = coalesce(p_enrolled_by, enrolled_by),
      updated_at          = now()
     where id = v_existing.id;
    return jsonb_build_object('success', true, 'id', v_existing.id, 'status', p_status, 'replaced', false);
  end if;

  update resident_autopay set
    status      = 'cancelled',
    status_note = 'Superseded by a new autopay enrollment on ' ||
                  to_char((now() at time zone 'America/Los_Angeles')::date, 'Mon FMDD, YYYY'),
    updated_at  = now()
   where resident_id = p_resident_id
     and billing_profile_id = p_billing_profile_id
     and status in ('active', 'paused');

  insert into resident_autopay (
    resident_id, llc_id, payer_alias_id, billing_profile_id,
    stripe_customer_id, stripe_payment_method_id,
    method_kind, card_funding, method_last4, method_brand,
    charge_day_of_month, status, status_note, consent_text, enrolled_by
  ) values (
    p_resident_id, p_llc_id, p_payer_alias_id, p_billing_profile_id,
    p_stripe_customer_id, p_stripe_payment_method_id,
    p_method_kind, p_card_funding, p_method_last4, p_method_brand,
    p_charge_day_of_month, p_status, p_status_note, p_consent_text, p_enrolled_by
  )
  returning id into v_id;

  return jsonb_build_object('success', true, 'id', v_id, 'status', p_status, 'replaced', true);
end;
$function$;

revoke all on function public.upsert_resident_autopay(
  uuid, text, uuid, uuid, text, text, text, integer, text, text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.upsert_resident_autopay(
  uuid, text, uuid, uuid, text, text, text, integer, text, text, text, text, text, text, text
) to service_role;

drop function if exists public.list_autopay_eligible_profiles(uuid);

create or replace function public.list_autopay_billing_profiles(p_resident_id uuid)
returns table (
  billing_profile_id   uuid,
  payer_alias_id       uuid,
  payer_alias_name     text,
  payer_alias_category text,
  billing_contact_name text,
  billing_contact_type text,
  payer_name           text,
  resolved_email       text,
  has_active_autopay   boolean
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_platform_role   text;
  v_functional_role text;
  v_caller_email    text;
begin
  select up.role, up.email into v_platform_role, v_caller_email
    from user_profile up
   where up.id = auth.uid()
     and up.is_active;

  if v_caller_email is null then
    return;
  end if;

  select normalize_role(fa.assigned_role) into v_functional_role
    from functional_assignment fa
   where lower(fa.user_email) = lower(v_caller_email)
   limit 1;

  if coalesce(v_platform_role, '') <> 'admin'
     and coalesce(v_functional_role, '') not in (
       'app_manager', 'executive_director', 'office_manager',
       'accounting_manager', 'home_director'
     ) then
    return;
  end if;

  return query
  select
    bp.id,
    pa.id,
    pa.alias,
    pa.category,
    bp.billing_contact_name,
    bp.billing_contact_type,
    bp.payer_name,
    coalesce(nullif(btrim(bp.billing_contact_email), ''),
             nullif(btrim(bp.payer_email), '')),
    exists (
      select 1 from resident_autopay ra
       where ra.resident_id = bp.resident_id
         and ra.billing_profile_id = bp.id
         and ra.status = 'active'
    )
  from billing_profile bp
  join payer_alias pa on pa.id = bp.payer_alias_id
  where bp.resident_id = p_resident_id
    and bp.status = 'active'
    and coalesce(bp.is_soft_deleted, false) = false
  order by pa.alias asc nulls last, bp.created_at desc nulls last;
end;
$function$;

revoke all on function public.list_autopay_billing_profiles(uuid) from public, anon;
grant execute on function public.list_autopay_billing_profiles(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
