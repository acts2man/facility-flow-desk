-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================================
-- mint_autopay_enroll_link — fix the role gate, and stop minting links that
-- dead-end on the payer's screen.
--
-- WHY THIS EXISTS
-- The function was introduced in 20260824140000_resident_autopay.sql with a
-- gate that cannot do its job:
--
--   select role into v_role from user_profile where id = auth.uid();
--   if coalesce(v_role,'') not in ('app_manager','executive_director','admin',
--                                  'accounting_manager','home_director') ...
--
-- Four of those five values CANNOT occur. user_profile.role only ever holds
-- 'admin' or 'user' in this database, so the list silently collapses to
-- role='admin'. The functional role — the thing that actually says
-- "accounting_manager" — lives on functional_assignment, keyed by email, and is
-- what AuthContext resolves on the client. The bookkeeper and the office
-- manager, the two people most likely to want an enrollment link, were locked
-- out of a function nominally written for them.
--
-- 20260825120000_get_invoice_pay_link.sql already diagnosed this bug BY NAME
-- and shipped the correct pattern for the same problem on the pay-link side.
-- This migration applies that pattern here. The allow-list is aligned with it,
-- office_manager included, because minting a pay link and minting an enrollment
-- link are the same tier of billing-office work.
--
-- ── WHAT ELSE CHANGED, AND WHAT DELIBERATELY DID NOT ───────────────────────
-- Two additions beyond the gate:
--
--   1. A BILLING-EMAIL PRE-CHECK. pay-portal's enroll_only action hard-fails
--      409 no_billing_identity when a resident has no email to build a Stripe
--      Customer from — enrolling is the only thing that request does, so there
--      is no payment to protect and nothing to fall back to. Without this check
--      staff would send a link that dies on the family's screen with nothing
--      they can do about it. Same reasoning as the hosted_checkout_enabled
--      check already here: FAIL AT MINT, NOT AT CLICK. The precedence mirrors
--      resolveResidentPayerEmail() in supabase/functions/pay-portal/index.ts
--      exactly — newest active billing_profile whose billing_contact_email or
--      payer_email is set, then resident.responsible_party_email.
--
--   2. The full URL alongside the path, matching get_invoice_pay_link, so the
--      staff-facing button has a copyable string without pasting a host prefix
--      together on the client.
--
-- NOT changed, on purpose: the resident lookup, the LLC derivation from the
-- placement chain (Assignment -> Bed -> Room -> Facility, per CLAUDE.md rule
-- #3), the hosted_checkout_enabled check, the token reuse-or-mint logic, and
-- the md5-based token generation. The token generator is worth revisiting —
-- get_invoice_pay_link uses the schema-qualified CSPRNG
-- encode(extensions.gen_random_bytes(20),'hex') instead — but that is a
-- separate change with its own reasoning, and this migration is about
-- reachability. Both produce 40 lowercase hex chars, the shape pay-portal
-- validates.
--
-- Still SECURITY DEFINER over a service-role-only table, still search_path
-- pinned, still granted only to `authenticated`. The role gate remains the
-- ENTIRE authorization check and must stay first.
-- ============================================================================

create or replace function public.mint_autopay_enroll_link(p_resident_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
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
begin
  -- ── 1. AUTHORIZATION — must stay the first thing this function does ───────
  --
  -- Two role dimensions, either one sufficient. Consulting only user_profile
  -- (what this function used to do) collapses to admin-only; consulting only
  -- functional_assignment would drop a platform admin with no functional row.
  -- normalize_role() folds the legacy 'care_home_director' / 'care_home_admin'
  -- spellings the same way the rest of the app does.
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

  -- ── 2. RESIDENT ───────────────────────────────────────────────────────────
  select id, first_name, last_name into v_res from resident where id = p_resident_id;
  if v_res.id is null then
    return jsonb_build_object('error', 'resident_not_found');
  end if;

  -- ── 3. LLC from the placement chain ──────────────────────────────────────
  -- Per CLAUDE.md rule #3. resident.llc_id is a denormalized convenience copy
  -- and is deliberately not consulted here.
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

  -- ── 4. LLC must be live on hosted checkout ───────────────────────────────
  -- Fail at MINT, not at click. pay-portal refuses an enroll token for an LLC
  -- that is not live on hosted checkout, so without this check staff would send
  -- a link that dead-ends on the resident's screen with nothing they can do
  -- about it.
  if not exists (select 1 from llc where llc_id = v_llc and hosted_checkout_enabled) then
    return jsonb_build_object('error', 'hosted_checkout_disabled');
  end if;

  -- ── 5. A billing email must exist ────────────────────────────────────────
  -- Checked LAST of the eligibility ladder because it is the most fixable: a
  -- resident with no placement has a bigger problem than a missing address, and
  -- naming the structural failure first is the more useful answer.
  --
  -- The precedence mirrors resolveResidentPayerEmail() in pay-portal: within
  -- one profile, billing_contact_email then payer_email; across profiles,
  -- newest active first; then the resident's responsible party. Blank strings
  -- are treated as absent, because findOrCreateCustomer trims before deciding
  -- and an all-whitespace column would otherwise pass here and fail there.
  select coalesce(nullif(btrim(bp.billing_contact_email), ''),
                  nullif(btrim(bp.payer_email), ''))
    into v_payer_email
    from billing_profile bp
   where bp.resident_id = p_resident_id
     and bp.status = 'active'
     and coalesce(nullif(btrim(bp.billing_contact_email), ''),
                  nullif(btrim(bp.payer_email), '')) is not null
   order by bp.created_at desc nulls last
   limit 1;

  if v_payer_email is null then
    select nullif(btrim(r.responsible_party_email), '')
      into v_payer_email
      from resident r
     where r.id = p_resident_id;
  end if;

  if v_payer_email is null then
    return jsonb_build_object('error', 'no_billing_email');
  end if;

  -- ── 6. REUSE, THEN MINT ──────────────────────────────────────────────────
  -- Reuse a live token rather than minting a second one, so a resident who was
  -- sent the link twice does not end up with two live enrollment pages.
  select token into v_token
    from autopay_enroll_link
   where resident_id = p_resident_id
     and status = 'issued'
     and expires_at > now()
     and llc_id = v_llc
   order by created_at desc
   limit 1;

  if v_token is null then
    -- 40 lowercase hex chars, the same shape send-invoices mints pay tokens in
    -- (two UUIDs, hex, truncated) and the same shape pay-portal validates.
    -- Core functions only: gen_random_bytes lives in pgcrypto, which Supabase
    -- installs into the `extensions` schema — unreachable from the pinned
    -- search_path above, and widening that search_path to reach it would be a
    -- worse trade in a SECURITY DEFINER function than using md5 here.
    v_token := md5(gen_random_uuid()::text) || substr(md5(gen_random_uuid()::text), 1, 8);
    insert into autopay_enroll_link (token, resident_id, llc_id, sent_at)
    values (v_token, p_resident_id, v_llc, now());
  else
    v_reused := true;
    update autopay_enroll_link set sent_at = now() where token = v_token;
  end if;

  return jsonb_build_object(
    'success', true,
    'token',   v_token,
    'llc_id',  v_llc,
    'path',    '/enroll/' || v_token,
    'url',     'https://sacseniorcarecrm.com/enroll/' || v_token,
    'reused',  v_reused
  );
end;
$function$;

comment on function public.mint_autopay_enroll_link(uuid) is
  'Mints (or reuses) an /enroll/<token> autopay enrollment link for a resident. Billing-office roles only (platform admin OR an app_manager / executive_director / office_manager / accounting_manager / home_director functional assignment); the role gate is the whole authorization check because the function is SECURITY DEFINER over a service-role-only table. LLC is derived from Assignment -> Bed -> Room -> Facility. Refuses to mint when the resident has no active placement, when the LLC is not hosted_checkout_enabled, or when there is no billing email on file — all three would otherwise dead-end on the payer''s screen. Returns {success, token, llc_id, path, url, reused} or {error}.';

revoke all on function public.mint_autopay_enroll_link(uuid) from public, anon;
grant execute on function public.mint_autopay_enroll_link(uuid) to authenticated;

notify pgrst, 'reload schema';
