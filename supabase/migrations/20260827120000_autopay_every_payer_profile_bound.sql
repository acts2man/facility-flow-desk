-- ============================================================================
-- Autopay: every payer may enroll. The binding is the only rule. (PR3a-fix)
-- ============================================================================
-- WHAT THIS CHANGES
--
-- PR3a (20260826180000_autopay_payer_binding.sql) did two things. The FIRST is
-- correct and is kept in full: an autopay authorization is bound to a payer —
-- payer_alias_id (the alias) and billing_profile_id (which payer on that alias)
-- — so a saved method is never charged for somebody else's balance.
--
-- The SECOND was never asked for and is removed here: a rule that only
-- payer_alias.category = 'private' could enroll. There is no such policy. A
-- program, an insurer and a family are all payers, and a payer with a bank
-- account or a card may authorize a recurring debit for the invoices that are
-- theirs. MasterCare Recuperative, MasterCare Long-Term, CalAIM ASC, ILS,
-- Kaiser, ASC, Alta, Sutter, Private Pay (Full), Private Pay (Resident's
-- Portion) and Charity (Subsidy) — all eleven aliases in this database, in all
-- three categories — are eligible after this migration.
--
-- ── THE RULE THAT REPLACES IT, AND IT IS THE ONLY RULE ──────────────────────
-- An autopay authorization belongs to a BILLING PROFILE. It may only ever be
-- charged for invoices carrying that same billing_profile_id. A profile's saved
-- method is never charged for another profile's invoice, in either direction,
-- and that is true BY CONSTRUCTION rather than by convention:
--
--   * resident_autopay.billing_profile_id is NOT NULL, so no row can exist
--     without naming the profile it answers for (PR3a, unchanged).
--   * ux_resident_autopay_one_active_per_profile keys uniqueness on
--     (resident_id, billing_profile_id), so a second payer is an additional
--     authorization rather than a silent replacement of the first (PR3a,
--     unchanged).
--   * upsert_resident_autopay refuses a write whose alias is not the alias the
--     named profile actually carries (payer_alias_mismatch, kept below), and
--     refuses either half missing (missing_payer_binding, kept below).
--   * selection for a charge matches on (resident_id, billing_profile_id) and
--     nothing else — supabase/functions/_shared/autopayBinding.ts, which is the
--     one place that decision is made and is covered by
--     src/lib/__tests__/autopayBinding.test.js.
--
-- Category never protected anything the binding does not already protect. Two
-- profiles on the SAME Private Pay alias — a daughter paying from her own
-- account and a representative-payee service paying from the resident's benefit
-- funds — were always the harder case, and only the profile tells them apart.
--
-- NOTHING HERE CHARGES ANYTHING. There is still no job in this codebase that
-- debits an autopay row; that is PR3b.
-- ============================================================================

begin;

-- ── Column comments: the class-guard language is no longer true ─────────────
comment on column public.resident_autopay.payer_alias_id is
  'The payer_alias this authorization is for. Every category is eligible — program, insurer and private alike. Must equal the alias carried by billing_profile_id; upsert_resident_autopay refuses a mismatch.';
comment on column public.resident_autopay.billing_profile_id is
  'WHICH payer. The binding that decides what may be charged: this authorization is chargeable only for invoices carrying this same billing_profile_id. Two profiles can share one alias (a family member vs a payee/representative-payee service) and are not the same payer.';

-- ── mint_autopay_enroll_link ────────────────────────────────────────────────
-- Identical to PR3a's version with ONE block removed: the
-- 'payer_not_autopay_eligible' refusal on a non-private alias. The role gate,
-- the profile-belongs-to-this-resident check, the profile-is-active check, the
-- LLC placement chain, the hosted_checkout_enabled check, the billing-email
-- check against the BOUND profile, and reuse scoped to the profile are all
-- unchanged and deliberately re-stated verbatim.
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
  -- ── 1. AUTHORIZATION — must stay the first thing this function does ───────
  --
  -- Two role dimensions, either one sufficient. Consulting only user_profile
  -- collapses to admin-only; consulting only functional_assignment would drop a
  -- platform admin with no functional row. normalize_role() folds the legacy
  -- 'care_home_director' / 'care_home_admin' spellings the same way the rest of
  -- the app does.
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

  -- ── 3. THE PAYER ──────────────────────────────────────────────────────────
  -- Still validated BEFORE the placement/LLC ladder: a link bound to the wrong
  -- payer is a worse outcome than a link that could not be minted.
  --
  -- pa.category is no longer selected. It is not read anywhere in this function
  -- now, and leaving it would invite the deleted check to grow back.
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
  -- A profile belonging to somebody else is not a validation slip, it is a
  -- cross-resident binding. Refused by identity, not by message.
  if v_profile.resident_id <> p_resident_id then
    return jsonb_build_object('error', 'profile_not_for_resident');
  end if;
  if coalesce(v_profile.status, '') <> 'active' then
    return jsonb_build_object('error', 'profile_not_active');
  end if;

  -- NO CATEGORY CHECK. Removed on purpose, and this comment is the marker:
  -- every payer type enrolls. What stops one payer's method being charged for
  -- another payer's invoice is the binding this function writes below, not a
  -- filter on who was allowed to reach it.

  -- ── 4. LLC from the placement chain ──────────────────────────────────────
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

  -- ── 5. LLC must be live on hosted checkout ───────────────────────────────
  -- Fail at MINT, not at click. pay-portal refuses an enroll token for an LLC
  -- that is not live on hosted checkout, so without this check staff would send
  -- a link that dead-ends on the payer's screen with nothing they can do.
  if not exists (select 1 from llc where llc_id = v_llc and hosted_checkout_enabled) then
    return jsonb_build_object('error', 'hosted_checkout_disabled');
  end if;

  -- ── 6. A billing email must exist ON THIS PROFILE ────────────────────────
  -- The bound profile is the only profile whose email means anything here. No
  -- fallback to another profile and no fallback to the resident's responsible
  -- party: both reintroduce the bug this replaced. Blank strings count as
  -- absent, because findOrCreateCustomer trims before deciding.
  v_payer_email := v_profile.resolved_email;
  if v_payer_email is null then
    return jsonb_build_object('error', 'no_billing_email');
  end if;

  -- ── 7. REUSE, THEN MINT ──────────────────────────────────────────────────
  -- Reuse is scoped to the PAYER. A resident with two profiles gets one live
  -- link each, rather than the second request handing back the first payer's
  -- link.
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
    -- 40 lowercase hex chars, the same shape send-invoices mints pay tokens in
    -- and the same shape pay-portal validates. Core functions only:
    -- gen_random_bytes lives in pgcrypto, in the `extensions` schema, which is
    -- unreachable from the pinned search_path above.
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

-- ── upsert_resident_autopay ─────────────────────────────────────────────────
-- Same signature, so CREATE OR REPLACE rather than a drop. One check removed
-- ('payer_not_autopay_eligible'); the two that make the binding real are kept:
--
--   missing_payer_binding  both ids required, no nulls. A row that names a
--                          resident and no payer is the ambiguity PR3a exists
--                          to remove.
--   payer_alias_mismatch   the alias passed in must equal the alias the profile
--                          actually carries. That is a consistency check on two
--                          halves that must come from one source — not a filter
--                          on who the payer is — so it stays.
--
-- The join to payer_alias goes with the category check: bp.payer_alias_id is
-- what the mismatch check compares, and it lives on billing_profile.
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
  -- Enrollment may only ever produce 'active' or 'paused'. 'failed' is PR3b's to
  -- write and 'cancelled' is a withdrawal, not an enrollment.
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

  -- ── The binding is re-proved here, not trusted from the caller ───────────
  -- This function is the ONLY way a row lands in resident_autopay, so a future
  -- caller that forgets — a back-office tool, a repair script, PR3b — is
  -- refused by the database rather than by whichever caller remembered.
  select bp.id, bp.resident_id, bp.status, bp.payer_alias_id
    into v_profile
    from billing_profile bp
   where bp.id = p_billing_profile_id;

  if v_profile.id is null or v_profile.resident_id <> p_resident_id then
    return jsonb_build_object('error', 'profile_not_for_resident');
  end if;
  -- A mismatch means the two halves of the binding came from different places,
  -- and a binding assembled from two sources is not a binding.
  if v_profile.payer_alias_id is distinct from p_payer_alias_id then
    return jsonb_build_object('error', 'payer_alias_mismatch');
  end if;

  -- Same method, same account, same resident, SAME PAYER => this is the SAME
  -- authorization being confirmed or adjusted (ACH finishing verification, or a
  -- day change). Without billing_profile_id in this predicate, a second payer
  -- reusing a card would be folded into the first payer's row.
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
      -- Consent is only ever ADDED to a row, never blanked: a later call that
      -- carries no wording (the ACH verification callback) must not erase the
      -- wording the payer actually agreed to at sign-up.
      consent_text        = coalesce(p_consent_text, consent_text),
      enrolled_by         = coalesce(p_enrolled_by, enrolled_by),
      updated_at          = now()
     where id = v_existing.id;
    return jsonb_build_object('success', true, 'id', v_existing.id, 'status', p_status, 'replaced', false);
  end if;

  -- A different method: the old authorization is over. Keep the row.
  --
  -- SCOPED TO THIS PAYER. Superseding by resident alone meant one payer
  -- enrolling cancelled another payer's authorization, silently. The unique
  -- index is per (resident, billing_profile) for the same reason, and these two
  -- must agree or the insert below would fail.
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

-- ── list_autopay_billing_profiles (was list_autopay_eligible_profiles) ──────
-- RENAMED, and the old name is dropped rather than kept as a synonym.
-- "Eligible" meant "category = 'private'" and nothing else; with that filter
-- gone the word describes no subset, and a name that no longer means anything
-- is a name the next reader will guess at. This returns every billing profile
-- on the resident that could be enrolled: active, not soft-deleted.
--
-- payer_alias_category is ADDED to the row so the picker can show it. It is
-- display information — "MasterCare Long-Term (government)" — not a gate.
--
-- SECURITY DEFINER for the same reason mint is: has_active_autopay reads
-- resident_autopay, which is RLS-enabled with zero policies and no grant to
-- `authenticated`. Only that one boolean crosses the boundary — no Stripe ids,
-- no method details, no consent text.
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
  -- The SAME gate as mint_autopay_enroll_link, duplicated verbatim rather than
  -- factored out. Knowing which payers a resident could be enrolled under is the
  -- same billing-office knowledge as minting the link; a shared helper would be
  -- tidier and would also be one edit away from changing both gates at once.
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
    -- Same precedence, and the same blank-is-absent rule, that
    -- mint_autopay_enroll_link and pay-portal's bound-profile lookup use. The
    -- picker renders this so staff see a missing email BEFORE minting a link
    -- that would be refused.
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
    -- NO category filter. Every payer type may enroll; the picker names the
    -- payer so staff choose one deliberately, and the binding on the row it
    -- mints is what keeps one payer's method off another payer's invoice.
  order by pa.alias asc nulls last, bp.created_at desc nulls last;
end;
$function$;

revoke all on function public.list_autopay_billing_profiles(uuid) from public, anon;
grant execute on function public.list_autopay_billing_profiles(uuid) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
