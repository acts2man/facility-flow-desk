-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================================
-- Autopay PR1 — enrollment + saved payment method.
--
-- WHAT THIS MIGRATION DOES *NOT* DO
-- It charges nobody. There is no scheduler, no job, no trigger, and no code
-- path anywhere in this PR that moves money off a saved method. This migration
-- creates the RECORD OF AN AUTHORIZATION and the token table that lets staff
-- send a resident an enrollment page. The recurring charge (PR2) and decline
-- handling (PR3) are separate work and read these rows; they do not exist yet.
--
-- THE AUTHORIZATION IS THE POINT. A saved card is worthless — and a recurring
-- debit is unlawful — without evidence that the payer agreed to it. So a row in
-- resident_autopay is not "a card on file": it is the tuple (who authorized,
-- when, what words they were shown, which method, which day of the month). All
-- five are columns. Never write a row with the method and drop the consent.
--
-- ── HOW A CHARGE WILL BE TIMED (stored now, executed in PR2) ────────────────
-- 1:00 PM Pacific on charge_day_of_month, for the current month's open invoice
-- balance. A month that lacks the stored day (day 31 in February) charges on
-- the LAST day of that month — clamped forward is wrong, because a February
-- enrollment must not slip into March and skip a month entirely.
--
-- Nothing here computes that date. It is written down so PR2 has one definition
-- to implement instead of inventing a second one. Per CLAUDE.md rule #10, when
-- PR2 does compute it, the calendar date comes from
-- (now() at time zone 'America/Los_Angeles')::date — never a UTC slice.
--
-- ── WHY ACH CAN BE 'paused' AT BIRTH ───────────────────────────────────────
-- A us_bank_account PaymentMethod is only chargeable off_session once the bank
-- account is VERIFIED. Instant (bank-login) verification finishes inside the
-- enrollment request; microdeposit verification takes days and finishes when
-- the payer comes back and enters two amounts. Enrollment must survive that
-- gap, so the row is written at status 'paused' with status_note explaining
-- what is still outstanding, and only becomes 'active' once Stripe reports the
-- SetupIntent succeeded. A 'paused' row is NOT chargeable — PR2 must select on
-- status = 'active' and nothing else.
-- ============================================================================

-- ── 1. resident_autopay ─────────────────────────────────────────────────────
create table if not exists public.resident_autopay (
  id                        uuid primary key default gen_random_uuid(),
  resident_id               uuid not null references public.resident(id) on delete cascade,

  -- TEXT LLC code ('LLC-0013'), the canonical finance key (CLAUDE.md rule #3),
  -- and the same shape resolveStripeKey derives its secret name from. It is
  -- part of the identity of the saved method, not decoration: each LLC has its
  -- OWN standalone Stripe account, so a customer id and a payment method id
  -- from LLC-0013 are meaningless on LLC-0007's account. Never charge a saved
  -- method with a key resolved from anything but THIS column.
  llc_id                    text not null,
  stripe_customer_id        text not null,
  stripe_payment_method_id  text not null,

  method_kind               text not null
                              check (method_kind in ('card', 'us_bank_account')),
  -- 'credit' | 'debit' | 'prepaid' | 'unknown', read off Stripe. Recorded, not
  -- gated: ALL card fundings are allowed to enroll, prepaid included. Many
  -- residents are paid through SSI onto a prepaid card and blocking that would
  -- lock the people most likely to need autopay out of it. This column exists
  -- so PR2 can compute the surcharge (only 'credit' is ever surchargeable —
  -- see _shared/paymentFees.ts), not so anything can refuse an enrollment.
  card_funding              text,
  method_last4              text,
  method_brand              text,

  -- 1–31. See the timing note at the top of this file for what a month too
  -- short for this day does.
  charge_day_of_month       int not null
                              check (charge_day_of_month between 1 and 31),

  -- active    — verified, authorized, chargeable by PR2.
  -- paused    — enrolled but NOT chargeable (ACH awaiting microdeposit
  --             verification; or a human paused it). status_note says why.
  -- failed    — PR3 territory: charges are failing and the method needs
  --             attention. Written by nothing in this PR.
  -- cancelled — the payer withdrew authorization, or staff removed it.
  status                    text not null default 'active'
                              check (status in ('active', 'paused', 'failed', 'cancelled')),
  -- Why this row is not 'active', in words a human can act on. Never a
  -- substitute for status: read the status, show the note.
  status_note               text,

  -- ── The authorization record ──────────────────────────────────────────────
  -- The EXACT words the payer was shown when they opted in. Written by the
  -- server from its own template (pay-portal composes it and hands it to the
  -- page to display), never taken from the browser: a consent record a client
  -- can author is not evidence of anything.
  consent_text              text,
  -- The staff user who enrolled them, or NULL for resident/family self-serve
  -- on the hosted pages — where there IS no CRM user, and inventing one would
  -- falsify the record. NULL means "the payer did this themselves".
  enrolled_by               text,
  enrolled_at               timestamptz not null default now(),

  last_charged_at           timestamptz,
  updated_at                timestamptz not null default now()
);

-- ONE active autopay per resident. Partial, so the history of cancelled and
-- failed enrollments is kept — a resident who cancels and re-enrolls next year
-- leaves two rows, and the old authorization stays readable as evidence.
create unique index if not exists ux_resident_autopay_one_active
  on public.resident_autopay (resident_id)
  where status = 'active';

-- The two paths PR2 will actually take: "who is due today" and "this resident's
-- enrollment".
create index if not exists idx_resident_autopay_active_day
  on public.resident_autopay (charge_day_of_month)
  where status = 'active';
create index if not exists idx_resident_autopay_resident
  on public.resident_autopay (resident_id);

comment on table public.resident_autopay is
  'Per-resident autopay enrollment: the saved Stripe method PLUS the recurring authorization behind it (who enrolled, when, and the exact consent wording shown). Service-role only. One active row per resident. Charging is NOT implemented here — PR2 reads status = ''active'' rows; a ''paused'' row (e.g. ACH awaiting microdeposit verification) must never be charged.';

comment on column public.resident_autopay.charge_day_of_month is
  'Day of month (1-31) to charge at 1:00 PM Pacific. If a month has no such day (31 in February), the charge falls on the LAST day of that month — never rolled into the next month, which would skip a month.';

comment on column public.resident_autopay.enrolled_by is
  'Staff user who enrolled the resident, or NULL when the payer enrolled themselves on /pay/<token> or /enroll/<token> (those pages have no CRM login, so there is no user to name).';

-- SERVICE-ROLE ONLY, same posture as invoice_pay_link and for the same reason:
-- these rows point at a chargeable payment method. RLS enabled with zero
-- policies denies every row to anon and authenticated (PostgREST), while the
-- service role bypasses RLS entirely, so pay-portal is unaffected. The REVOKEs
-- are belt-and-braces against Supabase's default grants on new public tables.
alter table public.resident_autopay enable row level security;
revoke all on public.resident_autopay from anon, authenticated;

-- updated_at is maintained by the writer (pay-portal sets it on every upsert).
-- No trigger, to match the rest of this schema.

-- ── 2. autopay_enroll_link ──────────────────────────────────────────────────
-- The token behind /enroll/<token>, for a resident who is enrolling WITHOUT
-- paying an invoice today.
--
-- WHY NOT REUSE invoice_pay_link. That token's whole lifetime is the debt: it
-- resolves through an invoice and dies the moment the balance reaches zero.
-- Enrollment has no invoice by definition, so an enroll token must resolve
-- resident -> LLC directly. Same 40-hex shape, same service-role-only posture,
-- same "the token is the only identity" rule.
create table if not exists public.autopay_enroll_link (
  id           uuid primary key default gen_random_uuid(),
  token        text not null unique,
  resident_id  uuid not null references public.resident(id) on delete cascade,
  -- Copied at mint time from Assignment -> Bed -> Room -> Facility -> llc_id
  -- (CLAUDE.md rule #3), never from resident.llc_id, and re-proven against the
  -- LLC row on every redeem.
  llc_id       text not null,
  status       text not null default 'issued'
                 check (status in ('issued', 'used', 'revoked')),
  -- Unlike a pay link, this one HAS an expiry: there is no debt to bound it, so
  -- an enroll token that never dies is a permanent standing invitation to
  -- attach a payment method to a resident. Default 30 days from mint.
  expires_at   timestamptz not null default (now() + interval '30 days'),
  created_at   timestamptz not null default now(),
  sent_at      timestamptz,
  used_at      timestamptz,
  revoked_at   timestamptz
);

create index if not exists idx_autopay_enroll_link_resident
  on public.autopay_enroll_link (resident_id);

comment on table public.autopay_enroll_link is
  'Anonymous enrollment tokens for /enroll/<token> — autopay sign-up with no invoice attached. Service-role only (RLS enabled, no policies). Unlike invoice_pay_link there is no debt to bound the lifetime, so these expire (expires_at, 30 days by default).';

alter table public.autopay_enroll_link enable row level security;
revoke all on public.autopay_enroll_link from anon, authenticated;

-- ── 3. mint_autopay_enroll_link ─────────────────────────────────────────────
-- How staff get a link to send. SECURITY DEFINER because the table is
-- service-role only and the CRM front end runs as `authenticated`; the role
-- gate below is therefore the ENTIRE authorization check and must stay first.
--
-- Billing-office roles only. A caregiver has no business minting a page that
-- attaches a payment method to a resident.
create or replace function public.mint_autopay_enroll_link(p_resident_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_role  text;
  v_llc   text;
  v_token text;
  v_res   record;
begin
  select role into v_role from user_profile where id = auth.uid();
  if coalesce(v_role, '') not in
     ('app_manager', 'executive_director', 'admin', 'accounting_manager', 'home_director') then
    return jsonb_build_object('error', 'not_authorized');
  end if;

  select id, first_name, last_name into v_res from resident where id = p_resident_id;
  if v_res.id is null then
    return jsonb_build_object('error', 'resident_not_found');
  end if;

  -- LLC from the placement chain, per CLAUDE.md rule #3. resident.llc_id is a
  -- denormalized convenience copy and is deliberately not consulted here.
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

  -- Fail at MINT, not at click. pay-portal refuses an enroll token for an LLC
  -- that is not live on hosted checkout, so without this check staff would send
  -- a link that dead-ends on the resident's screen with nothing they can do
  -- about it.
  if not exists (select 1 from llc where llc_id = v_llc and hosted_checkout_enabled) then
    return jsonb_build_object('error', 'hosted_checkout_disabled');
  end if;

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
    update autopay_enroll_link set sent_at = now() where token = v_token;
  end if;

  return jsonb_build_object(
    'success', true,
    'token', v_token,
    'llc_id', v_llc,
    'path', '/enroll/' || v_token
  );
end;
$function$;

comment on function public.mint_autopay_enroll_link(uuid) is
  'Mints (or reuses) an /enroll/<token> autopay enrollment link for a resident. Billing-office roles only — the role gate is the whole authorization check, because the function is SECURITY DEFINER over a service-role-only table. LLC is derived from Assignment -> Bed -> Room -> Facility.';

revoke all on function public.mint_autopay_enroll_link(uuid) from public, anon;
grant execute on function public.mint_autopay_enroll_link(uuid) to authenticated;

-- ── 4. upsert_resident_autopay ──────────────────────────────────────────────
-- The ONLY writer of resident_autopay. pay-portal calls this instead of doing
-- its own read-then-write, for two reasons:
--
-- 1. ATOMICITY. "One active autopay per resident" is a partial unique index, so
--    replacing an enrollment means superseding the old row and inserting the
--    new one. Split across two edge-function round trips that sequence has a
--    window where the resident has NO active autopay (or, worse, the insert
--    fails and the old authorization is already cancelled). Inside one
--    plpgsql function it is one transaction: both happen or neither does.
--
-- 2. THE ACH PAUSED -> ACTIVE PATH. Microdeposit verification finishes days
--    after enrollment, and when it does we must flip the EXISTING row to
--    'active', not stack a second row on the same authorization. So a call
--    naming the SAME (llc, customer, payment method) as a live row updates
--    that row in place; anything else supersedes.
--
-- Superseded rows are kept as 'cancelled', never deleted: the consent wording,
-- the timestamp and who enrolled them are the evidence that a past charge was
-- authorized, and that evidence outlives the method.
--
-- SECURITY DEFINER with NO grant to anon or authenticated — this is reachable
-- only by the service role (which already bypasses RLS; the function exists for
-- the transaction, not for privilege). Do not grant it to the CRM front end.
create or replace function public.upsert_resident_autopay(
  p_resident_id              uuid,
  p_llc_id                   text,
  p_stripe_customer_id       text,
  p_stripe_payment_method_id text,
  p_method_kind              text,
  p_charge_day_of_month      int,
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
set search_path = public
as $function$
declare
  v_existing resident_autopay%rowtype;
  v_id       uuid;
begin
  -- Enrollment may only ever produce 'active' or 'paused'. 'failed' is PR3's to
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

  -- Same method, same account, same resident => this is the SAME authorization
  -- being confirmed or adjusted (ACH finishing verification, or a day change).
  select * into v_existing
    from resident_autopay
   where resident_id = p_resident_id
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
  update resident_autopay set
    status      = 'cancelled',
    status_note = 'Superseded by a new autopay enrollment on ' ||
                  to_char((now() at time zone 'America/Los_Angeles')::date, 'Mon FMDD, YYYY'),
    updated_at  = now()
   where resident_id = p_resident_id
     and status in ('active', 'paused');

  insert into resident_autopay (
    resident_id, llc_id, stripe_customer_id, stripe_payment_method_id,
    method_kind, card_funding, method_last4, method_brand,
    charge_day_of_month, status, status_note, consent_text, enrolled_by
  ) values (
    p_resident_id, p_llc_id, p_stripe_customer_id, p_stripe_payment_method_id,
    p_method_kind, p_card_funding, p_method_last4, p_method_brand,
    p_charge_day_of_month, p_status, p_status_note, p_consent_text, p_enrolled_by
  )
  returning id into v_id;

  return jsonb_build_object('success', true, 'id', v_id, 'status', p_status, 'replaced', true);
end;
$function$;

comment on function public.upsert_resident_autopay is
  'The only writer of resident_autopay. Confirms an existing authorization in place when the (llc, customer, payment method) match — which is how ACH microdeposit verification flips a ''paused'' row to ''active'' — and otherwise supersedes the resident''s live enrollment (marking it ''cancelled'', never deleting it) and inserts a new one, all in one transaction. Service-role only: NOT granted to anon or authenticated.';

-- Revoking from PUBLIC removes the default EXECUTE grant from every role that
-- had it only through PUBLIC — the service role included — so it is granted
-- back explicitly. Without that line pay-portal's rpc() call fails with
-- "permission denied for function upsert_resident_autopay".
revoke all on function public.upsert_resident_autopay(
  uuid, text, text, text, text, int, text, text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.upsert_resident_autopay(
  uuid, text, text, text, text, int, text, text, text, text, text, text, text
) to service_role;
;
