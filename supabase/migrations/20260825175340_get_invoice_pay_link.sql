-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================================
-- get_invoice_pay_link — the STAFF-facing mint/reuse endpoint behind the
-- "Get Pay Link" button in the invoice UI.
--
-- WHAT THIS IS FOR
-- Until now the only thing that minted an invoice_pay_link was send-invoices,
-- which mints one as a side effect of EMAILING an invoice (see its
-- issuePayLinkToken()). Staff who wanted a link to hand a family over the phone
-- had no way to get one except a hand-written INSERT. This function is that
-- missing path, and it is COPY-ONLY: it returns a URL and sends NOTHING. No
-- email, no SMS, no delivery_status change, no touch of the invoice row at all.
--
-- WHY AN RPC AND NOT AN EDGE FUNCTION
-- Modeled directly on mint_autopay_enroll_link (20260824140000_resident_autopay
-- .sql), which is the proven pattern in this codebase for "staff mint an
-- anonymous token over a service-role-only table":
--   * invoice_pay_link is RLS-enabled with ZERO policies, so `authenticated`
--     cannot read or write it at all. SECURITY DEFINER is what bridges that.
--   * auth.uid() inside a SECURITY DEFINER function is a real, unforgeable
--     caller identity. An edge function with verify_jwt = true is NOT the same
--     gate: the anon key that ships in the browser bundle is itself a valid
--     JWT, so verify_jwt alone would let anyone with the bundle mint links.
--     send-invoices says this out loud at its cron-auth block ("Any signed-in
--     browser session already satisfies the platform JWT gate").
-- So the role gate below is the ENTIRE authorization check, and it must stay
-- first.
--
-- REUSE IS THE CONTRACT, NOT AN OPTIMIZATION
-- One invoice = one active link. Clicking the button ten times returns the same
-- URL ten times. This is safe here in a way it would not be for a Stripe
-- Payment Link: a Payment Link bakes in an amount and goes stale after a
-- partial payment, but a pay token carries no amount — pay-portal reads the
-- LIVE balance on every request — so one token stays correct for the entire
-- life of the debt. Re-minting on every click would instead strand every link
-- already sitting in a family's inbox.
--
-- WHAT KILLS A TOKEN: nothing in here. There is no expiry column by design.
-- pay-portal refuses the token once the invoice balance reaches 0 or the status
-- leaves 'open', and a revoked row (status='revoked') is dead immediately. That
-- is also why the eligibility check below is against the INVOICE, never against
-- the link row: nothing in this system ever flips a link to 'used', so
-- "status='issued'" is not evidence that a link is live.
-- ============================================================================

create or replace function public.get_invoice_pay_link(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_platform_role   text;
  v_functional_role text;
  v_email           text;
  v_inv             record;
  v_canonical       text;
  v_is_insurance    boolean;
  v_token           text;
  v_reused          boolean := false;
  v_hosted          boolean;
begin
  -- ── 1. AUTHORIZATION — must stay the first thing this function does ───────
  --
  -- Two role dimensions have to be consulted, and consulting only one is a bug
  -- this codebase already has. mint_autopay_enroll_link tests
  -- `user_profile.role IN ('app_manager','executive_director','admin',
  -- 'accounting_manager','home_director')` — but user_profile.role only ever
  -- holds 'admin' or 'user' in this database. The functional role (the thing
  -- that actually says "accounting_manager") lives on functional_assignment,
  -- keyed by email, and is what AuthContext resolves on the client. So that
  -- clause silently collapses to admin-only, which would lock the bookkeeper —
  -- the single most likely person to want a pay link — out of this button.
  --
  -- Here we accept EITHER dimension: platform admin, or a billing-office
  -- functional role. normalize_role() folds the legacy 'care_home_director' /
  -- 'care_home_admin' spellings the same way the rest of the app does.
  select up.role, up.email into v_platform_role, v_email
    from user_profile up
   where up.id = auth.uid()
     and up.is_active;

  if v_email is null then
    return jsonb_build_object('error', 'not_authorized');
  end if;

  select normalize_role(fa.assigned_role) into v_functional_role
    from functional_assignment fa
   where lower(fa.user_email) = lower(v_email)
   limit 1;

  if coalesce(v_platform_role, '') <> 'admin'
     and coalesce(v_functional_role, '') not in (
       'app_manager', 'executive_director', 'office_manager',
       'accounting_manager', 'home_director'
     ) then
    return jsonb_build_object('error', 'not_authorized');
  end if;

  -- ── 2. ELIGIBILITY — every check is against the live invoice ──────────────
  select i.id, i.number, i.status, i.balance, i.llc_id, i.payer_alias_id,
         coalesce(i.is_soft_deleted, false) as soft_deleted
    into v_inv
    from accounting_invoice i
   where i.id = p_invoice_id;

  if v_inv.id is null or v_inv.soft_deleted then
    return jsonb_build_object('eligible', false, 'reason', 'Invoice not found');
  end if;

  -- Status first: it is the most specific thing we can tell the user, and a
  -- paid invoice also has balance 0, so checking balance first would report the
  -- vaguer reason for the commonest case.
  if v_inv.status <> 'open' then
    return jsonb_build_object(
      'eligible', false,
      'reason', case v_inv.status
                  when 'paid'      then 'Invoice already paid'
                  when 'void'      then 'Invoice is void'
                  when 'write_off' then 'Invoice was written off'
                  when 'draft'     then 'Invoice is still a draft'
                  else 'Invoice is not open'
                end
    );
  end if;

  if coalesce(v_inv.balance, 0) <= 0 then
    return jsonb_build_object('eligible', false, 'reason', 'Invoice has no balance due');
  end if;

  if v_inv.llc_id is null then
    return jsonb_build_object('eligible', false, 'reason', 'Invoice has no LLC assigned');
  end if;

  select l.hosted_checkout_enabled into v_hosted
    from llc l where l.llc_id = v_inv.llc_id;

  if coalesce(v_hosted, false) is not true then
    return jsonb_build_object('eligible', false, 'reason', 'LLC not enabled for online payment');
  end if;

  -- ── 3. PAYER TYPE — drives a CAUTION, never a block ───────────────────────
  -- Deliberately a complement, not a list of insurers: anything that is not one
  -- of the two resident-payable private-pay aliases trips the caution. A payer
  -- alias added next year therefore defaults to "warn the user" instead of
  -- silently looking family-payable, which is the safe direction for a screen
  -- whose output gets sent to a family.
  select lower(pa.canonical) into v_canonical
    from payer_alias pa where pa.id = v_inv.payer_alias_id;

  v_is_insurance := coalesce(v_canonical, '') not in
    ('private_pay', 'private_pay_full_private_pay');

  -- ── 4. REUSE, THEN MINT ───────────────────────────────────────────────────
  -- llc_id is part of the match so a link can never outlive a re-attributed
  -- invoice — the same rule pay-portal re-proves on every redeem.
  select l.token into v_token
    from invoice_pay_link l
   where l.invoice_id = v_inv.id
     and l.status = 'issued'
     and l.revoked_at is null
     and l.llc_id = v_inv.llc_id
   order by l.created_at desc
   limit 1;

  if v_token is not null then
    v_reused := true;
  else
    -- 40 lowercase hex chars, matching the shape send-invoices mints and
    -- pay-portal validates. gen_random_bytes is a CSPRNG and lives in the
    -- `extensions` schema, which the pinned search_path above cannot see — so
    -- it is called SCHEMA-QUALIFIED rather than by widening search_path, which
    -- would be the riskier trade inside a SECURITY DEFINER function.
    v_token := encode(extensions.gen_random_bytes(20), 'hex');
    insert into invoice_pay_link (token, invoice_id, llc_id, status)
    values (v_token, v_inv.id, v_inv.llc_id, 'issued');
  end if;

  -- sent_at is deliberately NOT stamped. This endpoint sends nothing; that
  -- column means "an invoice email carrying this link went out" and is
  -- send-invoices' to write.

  return jsonb_build_object(
    'eligible',        true,
    'token',           v_token,
    'url',             'https://sacseniorcarecrm.com/pay/' || v_token,
    'is_insurance',    v_is_insurance,
    'reused',          v_reused,
    'invoice_number',  v_inv.number,
    'payer_canonical', v_canonical
  );
end;
$function$;

comment on function public.get_invoice_pay_link(uuid) is
  'Staff-facing: returns the /pay/<token> hosted-checkout URL for one open invoice, reusing the invoice''s existing live token and minting one only if none exists. COPY-ONLY — sends no email and does not modify the invoice. Billing-office roles only (platform admin OR an app_manager / executive_director / office_manager / accounting_manager / home_director functional assignment); the role gate is the whole authorization check because the function is SECURITY DEFINER over a service-role-only table. Returns {eligible:false, reason} for a paid/void/written-off/zero-balance invoice or an LLC without hosted_checkout_enabled.';

revoke all on function public.get_invoice_pay_link(uuid) from public, anon;
grant execute on function public.get_invoice_pay_link(uuid) to authenticated;
