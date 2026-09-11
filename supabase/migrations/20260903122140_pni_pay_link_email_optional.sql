-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function public.get_pni_pay_link(
  p_resident_id     uuid,
  p_recipient_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_platform_role   text;
  v_functional_role text;
  v_caller_email    text;
  v_row             record;
  v_placed          boolean;
  v_hosted          boolean;
  v_email           text;
  v_new_email       text;
  v_token           text;
  v_reused          boolean := false;
  v_saved           boolean := false;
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

  select * into v_row
    from get_pni_outstanding(0.01) o
   where o.resident_id = p_resident_id;

  if v_row.resident_id is null then
    return jsonb_build_object('eligible', false, 'reason', 'This resident has no PNI balance owing');
  end if;

  select exists (
    select 1
      from assignment a
      join bed b      on b.id = a.bed_id
      join room rm    on rm.id = b.room_id
      join facility f on f.id = rm.facility_id
     where a.resident_id = p_resident_id
       and a.status = 'active'
  ) into v_placed;

  if not v_placed then
    return jsonb_build_object('eligible', false, 'reason', 'Resident has no active placement');
  end if;

  if v_row.llc_id is null then
    return jsonb_build_object('eligible', false, 'reason', 'Resident has no LLC assigned');
  end if;

  select l.hosted_checkout_enabled into v_hosted
    from llc l where l.llc_id = v_row.llc_id;

  if coalesce(v_hosted, false) is not true then
    return jsonb_build_object('eligible', false, 'reason', 'LLC not enabled for online payment');
  end if;

  -- ── EMAIL IS OPTIONAL, NOT A GATE ──────────────────────────────────────────
  -- Changed 2026-09-03 on Troy's instruction. This used to return
  -- {error:'no_recipient_email'} and refuse to mint when a resident had no
  -- email, which blocked the link entirely for residents like Lindsay Crabb.
  -- A pay link does not need an email to be useful: staff copy it and send it
  -- by text, hand it over, or print it inside a statement PDF nobody emails.
  --
  -- Passing p_recipient_email still SAVES it to resident.responsible_party_email
  -- (the column get_pni_outstanding reads as recipient_email), which also
  -- un-blocks that resident's statement. It just no longer decides whether a
  -- link exists. `needs_email` tells the UI whether it is still worth asking.
  v_email     := nullif(btrim(coalesce(v_row.recipient_email, '')), '');
  v_new_email := nullif(btrim(coalesce(p_recipient_email, '')), '');

  if v_new_email is not null then
    if v_new_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      return jsonb_build_object('eligible', false, 'reason', 'That does not look like an email address');
    end if;
    update resident set responsible_party_email = v_new_email where id = p_resident_id;
    v_email := v_new_email;
    v_saved := true;
  end if;

  select l.token into v_token
    from pni_pay_link l
   where l.resident_id = p_resident_id
     and l.status = 'issued'
     and l.revoked_at is null
     and l.llc_id = v_row.llc_id
     and (l.expires_at is null or l.expires_at > now())
   order by l.created_at desc
   limit 1;

  if v_token is not null then
    v_reused := true;
  else
    v_token := encode(extensions.gen_random_bytes(20), 'hex');
    insert into pni_pay_link (token, resident_id, llc_id, status)
    values (v_token, p_resident_id, v_row.llc_id, 'issued');
  end if;

  return jsonb_build_object(
    'eligible',        true,
    'token',           v_token,
    'url',             'https://sacseniorcarecrm.com/pay-pni/' || v_token,
    'reused',          v_reused,
    'resident_name',   v_row.resident_name,
    'facility_name',   v_row.facility_name,
    'llc_id',          v_row.llc_id,
    'llc_name',        v_row.llc_name,
    'owed',            v_row.owed,
    'recipient_email', v_email,
    'needs_email',     (v_email is null),
    'email_saved',     v_saved
  );
end;
$function$;

comment on function public.get_pni_pay_link(uuid, text) is
  'Staff-facing: returns the /pay-pni/<token> hosted-checkout URL for one resident''s PNI balance, reusing the resident''s existing live token and minting only if none exists. COPY-ONLY — sends no email. Balance and llc_id come from get_pni_outstanding (never recomputed, never off resident.llc_id). Billing-office roles only. A missing recipient email NO LONGER blocks minting (changed 2026-09-03): the link is returned regardless and needs_email=true tells the UI it is still worth asking. Passing p_recipient_email saves it to resident.responsible_party_email, which also un-blocks that resident''s statement.';

revoke all on function public.get_pni_pay_link(uuid, text) from public, anon;
grant execute on function public.get_pni_pay_link(uuid, text) to authenticated;

notify pgrst, 'reload schema';
