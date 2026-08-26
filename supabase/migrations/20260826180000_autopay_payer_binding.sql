-- ============================================================================
-- Autopay payer binding (PR3a)
-- ============================================================================
-- WHAT THIS FIXES
--
-- resident_autopay and autopay_enroll_link carried resident_id + llc_id and
-- NOTHING about who is paying. A resident is not a payer. 23% of residents with
-- an open balance owe a private-pay invoice AND a program/insurer invoice at the
-- same moment, so "charge the resident's saved card for the balance due" is an
-- ambiguous instruction that resolves, some of the time, to charging a family's
-- card for a debt MasterCare or CalAIM owes. This migration removes the
-- ambiguity BEFORE any charge job exists to act on it (that job is PR3b — there
-- is still nothing in this codebase that charges an autopay row).
--
-- THE BINDING IS TWO COLUMNS, NOT ONE, and each answers a different question:
--
--   payer_alias_id      the CLASS guard. Only category = 'private' may ever be
--                       autopaid. A government or insurance payer is billed to
--                       the program, and a family card must never stand behind
--                       that balance.
--
--   billing_profile_id  the IDENTITY guard. The class guard alone is not enough:
--                       a resident can hold two profiles on the SAME Private Pay
--                       alias — the daughter who pays from her own account, and
--                       a payee/representative-payee service that pays from the
--                       resident's benefit funds. Those are different payers with
--                       different money, and only the profile tells them apart.
--
-- WHY ONE ACTIVE PER (resident, billing_profile) AND NOT PER RESIDENT
-- The old unique index allowed exactly one active autopay per resident, which
-- silently made enrolling a second payer a REPLACEMENT of the first. With the
-- binding in place, a resident whose daughter autopays her share and whose payee
-- service autopays another share is two legitimate authorizations, not a
-- conflict. Uniqueness moves to the pair.
-- ============================================================================

begin;

-- ── resident_autopay ────────────────────────────────────────────────────────
-- NOT NULL with no default and no backfill is only safe because this table is
-- empty (verified: 0 rows at time of writing). It is deliberately NOT nullable:
-- a nullable binding is a binding the charge job would have to guess around, and
-- guessing is the entire failure this migration exists to prevent.
alter table public.resident_autopay
  add column payer_alias_id     uuid not null references public.payer_alias(id),
  add column billing_profile_id uuid not null references public.billing_profile(id);

comment on column public.resident_autopay.payer_alias_id is
  'Class guard. The payer_alias this authorization is for. Only category = ''private'' is autopay-eligible; a government/insurance balance is never charged to a saved card.';
comment on column public.resident_autopay.billing_profile_id is
  'Identity guard. WHICH payer on that alias — a family member vs a payee/representative-payee service can share one Private Pay alias and are not the same payer.';

create index if not exists idx_resident_autopay_profile
  on public.resident_autopay (billing_profile_id);

-- One active autopay per PAYER, not per resident. See the header.
drop index if exists public.ux_resident_autopay_one_active;
create unique index ux_resident_autopay_one_active_per_profile
  on public.resident_autopay (resident_id, billing_profile_id)
  where status = 'active';

-- ── autopay_enroll_link ─────────────────────────────────────────────────────
-- Nullable here, unlike resident_autopay, because rows already exist and an
-- audit trail is not something to rewrite. Non-nullness is enforced where it
-- matters instead: mint_autopay_enroll_link always writes both, and
-- loadEnrollContext in pay-portal refuses a token missing either. A column
-- constraint would have forced either a fabricated backfill or a delete, and
-- both destroy evidence of what was actually sent.
alter table public.autopay_enroll_link
  add column payer_alias_id     uuid references public.payer_alias(id),
  add column billing_profile_id uuid references public.billing_profile(id);

comment on column public.autopay_enroll_link.payer_alias_id is
  'Payer class this link enrolls for. NULL only on pre-binding rows, which are revoked.';
comment on column public.autopay_enroll_link.billing_profile_id is
  'Payer identity this link enrolls for. NULL only on pre-binding rows, which are revoked.';

-- Every link minted before the binding existed is unbound, and an unbound link
-- is exactly the ambiguity above with a live URL attached. Revoke, do not
-- delete: these rows are the record of what was handed out and to whom.
update public.autopay_enroll_link
   set status     = 'revoked',
       revoked_at = now()
 where billing_profile_id is null
   and status <> 'revoked';

-- ── mint_autopay_enroll_link ────────────────────────────────────────────────
-- The 1-arg version is DROPPED rather than left as an overload. Leaving it would
-- leave a callable path that mints exactly the unbound link this migration just
-- revoked, and PostgREST would happily route to it.
drop function if exists public.mint_autopay_enroll_link(uuid);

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

  -- ── 3. THE PAYER — new, and the whole point of this version ──────────────
  -- Validated BEFORE the placement/LLC ladder because a link bound to the wrong
  -- payer is a worse outcome than a link that could not be minted, and because
  -- the refusal a caller most needs to read is "this payer cannot be autopaid",
  -- not "no active placement".
  select bp.id, bp.resident_id, bp.status, bp.payer_alias_id,
         pa.category as alias_category, pa.alias as alias_name,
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

  -- The class guard, in plain English and NAMING THE PAYER. "Not eligible" tells
  -- an office manager nothing; "MasterCare is billed to the program, not the
  -- family" tells them why and stops the next attempt.
  if coalesce(v_profile.alias_category, '') <> 'private' then
    return jsonb_build_object(
      'error', 'payer_not_autopay_eligible',
      'message', 'Autopay is not available for ' ||
                 coalesce(nullif(btrim(v_profile.alias_name), ''), 'this payer') ||
                 ' invoices — those are billed to the program, not the family. ' ||
                 'Autopay can only be set up on a private-pay billing profile.'
    );
  end if;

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
  -- a link that dead-ends on the resident's screen with nothing they can do
  -- about it.
  if not exists (select 1 from llc where llc_id = v_llc and hosted_checkout_enabled) then
    return jsonb_build_object('error', 'hosted_checkout_disabled');
  end if;

  -- ── 6. A billing email must exist ON THIS PROFILE ────────────────────────
  -- CHANGED, and this is a correctness fix, not a tightening. The old check
  -- scanned every active profile on the resident and accepted the newest address
  -- it found, which for 51 of 127 residents meant a government or insurer
  -- contact address — the Stripe Customer for a family's saved card was being
  -- built around an insurer's inbox. The bound profile is the only profile whose
  -- email means anything here.
  --
  -- Blank strings are treated as absent, because findOrCreateCustomer trims
  -- before deciding and an all-whitespace column would otherwise pass here and
  -- fail there. No fallback to another profile and no fallback to the resident's
  -- responsible party: both reintroduce the bug this replaces.
  v_payer_email := v_profile.resolved_email;
  if v_payer_email is null then
    return jsonb_build_object('error', 'no_billing_email');
  end if;

  -- ── 7. REUSE, THEN MINT ──────────────────────────────────────────────────
  -- Reuse is now scoped to the PAYER as well. A resident with two private-pay
  -- profiles gets one live link each, rather than the second request handing
  -- back the first payer's link.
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
    -- (two UUIDs, hex, truncated) and the same shape pay-portal validates.
    -- Core functions only: gen_random_bytes lives in pgcrypto, which Supabase
    -- installs into the `extensions` schema — unreachable from the pinned
    -- search_path above, and widening that search_path to reach it would be a
    -- worse trade in a SECURITY DEFINER function than using md5 here.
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

-- Same grants the 1-arg version carried (authenticated + service_role); the
-- role gate inside the function, not the grant, is what restricts it to the
-- billing office.
revoke all on function public.mint_autopay_enroll_link(uuid, uuid) from public, anon;
grant execute on function public.mint_autopay_enroll_link(uuid, uuid) to authenticated, service_role;

-- ── upsert_resident_autopay ─────────────────────────────────────────────────
-- DROPPED and recreated rather than CREATE OR REPLACE'd: two new REQUIRED
-- parameters change the signature, and adding them with defaults instead would
-- leave an overload that can still write an unbound row. Required with no
-- default is the point — a caller that forgets the payer gets an error, not a
-- guess.
--
-- The only caller is pay-portal (service role), which invokes it by named
-- argument, so parameter ORDER here is documentation rather than an interface.
drop function if exists public.upsert_resident_autopay(
  uuid, text, text, text, text, integer, text, text, text, text, text, text, text
);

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
  -- write and 'cancelled' is a withdrawal, not an enrollment — neither is a
  -- legitimate outcome of somebody signing up, so they are refused here rather
  -- than trusted from a caller.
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
  -- pay-portal already checks all three of these before it gets here. This is
  -- the backstop that makes the check unconditional: this function is the ONLY
  -- way a row lands in resident_autopay, so a future caller that forgets — a
  -- back-office tool, a repair script, PR3b — is refused by the database rather
  -- than by whichever caller happened to remember.
  select bp.id, bp.resident_id, bp.status, bp.payer_alias_id, pa.category as alias_category
    into v_profile
    from billing_profile bp
    left join payer_alias pa on pa.id = bp.payer_alias_id
   where bp.id = p_billing_profile_id;

  if v_profile.id is null or v_profile.resident_id <> p_resident_id then
    return jsonb_build_object('error', 'profile_not_for_resident');
  end if;
  -- The alias the caller named must be the alias the profile actually carries.
  -- A mismatch means the two halves of the binding came from different places,
  -- and a binding assembled from two sources is not a binding.
  if v_profile.payer_alias_id is distinct from p_payer_alias_id then
    return jsonb_build_object('error', 'payer_alias_mismatch');
  end if;
  if coalesce(v_profile.alias_category, '') <> 'private' then
    return jsonb_build_object('error', 'payer_not_autopay_eligible');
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
  -- SCOPED TO THIS PAYER. This is the behaviour change with the sharpest edge:
  -- superseding by resident alone meant the daughter enrolling cancelled the
  -- payee service's authorization, silently, in a table nobody can read from
  -- the UI. The unique index is per (resident, billing_profile) for the same
  -- reason, and these two must agree or an insert below would fail.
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

-- Service role only, exactly as the old signature was. This function writes a
-- payment authorization; nothing holding an end-user JWT has any business
-- calling it directly.
revoke all on function public.upsert_resident_autopay(
  uuid, text, uuid, uuid, text, text, text, integer, text, text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.upsert_resident_autopay(
  uuid, text, uuid, uuid, text, text, text, integer, text, text, text, text, text, text, text
) to service_role;

-- ── list_autopay_eligible_profiles ──────────────────────────────────────────
-- The question the "Set Up Autopay" button now has to ask before it can mint:
-- WHICH payer is this link for? Nearly every resident has exactly one
-- private-pay profile and the button auto-selects it with no prompt; the picker
-- only appears when there is a genuine choice to make, and it shows the billing
-- contact name and type so a family payer is distinguishable from a payee
-- service at a glance.
--
-- SECURITY DEFINER for the same reason mint is: billing_profile and payer_alias
-- are readable enough, but resident_autopay is RLS-enabled with zero policies
-- and no grant to `authenticated`, and the has_active_autopay flag below reads
-- it. Only that one boolean crosses the boundary — no Stripe ids, no method
-- details, no consent text.
create or replace function public.list_autopay_eligible_profiles(p_resident_id uuid)
returns table (
  billing_profile_id   uuid,
  payer_alias_id       uuid,
  payer_alias_name     text,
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
  -- same billing-office knowledge as minting the link, so it gets the same list;
  -- a shared helper would be tidier and would also be one edit away from
  -- changing both gates at once by accident.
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
    bp.billing_contact_name,
    bp.billing_contact_type,
    bp.payer_name,
    -- Same precedence, and the same blank-is-absent rule, that
    -- mint_autopay_enroll_link and pay-portal's bound-profile lookup use. The
    -- button renders this so staff can see the missing email BEFORE they mint a
    -- link that would be refused.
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
    -- The class guard, applied here so an ineligible payer is never OFFERED.
    -- The picker showing MasterCare and mint refusing it afterwards would be a
    -- worse experience than not showing it, and would teach staff to expect a
    -- refusal they cannot act on.
    and pa.category = 'private'
  order by bp.created_at desc nulls last;
end;
$function$;

revoke all on function public.list_autopay_eligible_profiles(uuid) from public, anon;
grant execute on function public.list_autopay_eligible_profiles(uuid) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
