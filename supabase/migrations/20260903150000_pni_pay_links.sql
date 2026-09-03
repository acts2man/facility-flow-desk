-- ============================================================================
-- PNI pay links — let a family PAY a personal-needs balance online.
--
-- WHAT PNI IS
-- Personal Needs / Incidentals. A home buys something for a resident (a
-- purchase), a family puts money in (a deposit), and
--     owed = purchases - deposits
-- is a RUNNING ACCOUNT, not an invoice. pni_statement already renders and
-- emails a snapshot of it; until now there was no way to pay one. 22 residents
-- currently owe $4,093.24 between them.
--
-- ── THE ONE RULE THAT SHAPES EVERYTHING BELOW ───────────────────────────────
-- The balance is get_pni_outstanding's to compute and NOBODY ELSE'S. Nothing in
-- this migration, in pay-portal, or in stripe-webhook re-derives
-- purchases-minus-deposits. A payment settles by inserting a DEPOSIT row into
-- pni_transaction, and owed drops out of the same arithmetic that was already
-- there. There is no new balance logic anywhere in this feature.
--
-- ── AND THE FEE NEVER TOUCHES THAT LEDGER ───────────────────────────────────
-- A card surcharge / ACH processing fee is OUR cost recovery, not resident
-- money. It is recorded on pni_payment (below) and is never written to
-- pni_transaction, because a fee row there would silently inflate `purchases`
-- and make a family owe us the cost of paying us.
--
-- ── WHAT THIS IS MODELLED ON ────────────────────────────────────────────────
-- invoice_pay_link + get_invoice_pay_link (20260810130000, 20260825120000).
-- Same anonymous 40-hex token, same service-role-only posture, same SECURITY
-- DEFINER staff endpoint with the same two-dimension role gate. Read those two
-- files before changing this one.
-- ============================================================================

begin;

-- ── 1. pni_pay_link ─────────────────────────────────────────────────────────
-- One link per RESIDENT (not per statement). A statement is a snapshot; by the
-- time a family opens it a new purchase may have posted, so the link quotes the
-- LIVE owed amount at page load and a token carries no amount at all.
--
-- LIFETIME — the link does NOT expire on a clock. expires_at exists to mirror
-- invoice_pay_link's shape and to leave a manual kill available, and every row
-- minted here leaves it NULL, which means "never expires". There is
-- deliberately no default: these tokens will be printed inside statement PDFs
-- that families open months later, and a dead link is worse than no link.
--
-- What actually kills a token: revocation (status='revoked'), or the debt
-- ending — pay-portal refuses the token the moment get_pni_outstanding stops
-- returning the resident, i.e. owed <= 0. That is re-evaluated against live
-- rows on every single request, exactly as the invoice rail does it.
create table if not exists public.pni_pay_link (
  id                      uuid primary key default gen_random_uuid(),
  token                   text not null unique,
  resident_id             uuid not null references public.resident(id) on delete cascade,
  -- TEXT LLC code ('LLC-0004'), the shape resolveStripeKey derives its secret
  -- names from. Copied off the placement chain at mint time and RE-DERIVED on
  -- every redeem, so a link cannot outlive a resident who transferred to
  -- another LLC's home.
  llc_id                  text not null,
  status                  text not null default 'issued'
                            check (status in ('issued', 'revoked')),
  -- NULL = never expires. See the lifetime note above; nothing sets this.
  expires_at              timestamptz,
  -- The Stripe Customer this link's payer resolved to, on THIS LLC's standalone
  -- account, and the last PaymentIntent the link created.
  stripe_customer_id      text,
  last_payment_intent_id  text,
  -- Double-submit guard (compare-and-swap), same mechanism as
  -- invoice_pay_link.pay_in_flight_at.
  pay_in_flight_at        timestamptz,
  created_at              timestamptz not null default now(),
  sent_at                 timestamptz,
  used_at                 timestamptz,
  revoked_at              timestamptz
);

create index if not exists idx_pni_pay_link_resident_id
  on public.pni_pay_link (resident_id);
create index if not exists idx_pni_pay_link_status
  on public.pni_pay_link (status) where status = 'issued';

comment on table public.pni_pay_link is
  'Anonymous pay-link tokens for the PNI hosted checkout page (/pay-pni/<token>). One live token per resident; it carries NO amount, so it stays correct as the running balance moves. Service-role only: RLS enabled with NO policies. The token dies on revocation or when the resident''s owed balance reaches 0 (re-checked live in pay-portal), never on age — expires_at is left NULL on every row because these links get printed into statement PDFs read months later.';

comment on column public.pni_pay_link.expires_at is
  'NULL on every minted row and treated everywhere as "never expires". Present to mirror invoice_pay_link''s shape and to leave a manual kill switch; validation is always (expires_at is null or expires_at > now()).';

-- SERVICE-ROLE ONLY, for the same reason invoice_pay_link is: these rows are
-- bearer tokens for money. RLS on with zero policies denies every non-bypassing
-- role; the REVOKEs answer Supabase's default grants on new public tables.
alter table public.pni_pay_link enable row level security;
revoke all on public.pni_pay_link from anon, authenticated;

-- ── 2. pni_payment ──────────────────────────────────────────────────────────
-- WHERE THE FEE LIVES, and the settlement's idempotency key.
--
-- The care portion of a PNI payment becomes a pni_transaction DEPOSIT (written
-- by stripe-webhook). The FEE is recorded here and NOWHERE ELSE — it is not
-- resident money and must never affect owed. Desiree reconciles the merchant
-- fee out of this table.
--
-- payment_intent_id is UNIQUE and that uniqueness is load-bearing: it is what
-- makes a replayed webhook unable to credit the same deposit twice.
create table if not exists public.pni_payment (
  id                 uuid primary key default gen_random_uuid(),
  resident_id        uuid not null references public.resident(id),
  llc_id             text not null,
  payment_intent_id  text not null unique,
  -- The CARE portion only, in cents — the amount that becomes a deposit.
  care_amount_cents  integer not null check (care_amount_cents > 0),
  fee_cents          integer not null default 0 check (fee_cents >= 0),
  -- 'card' | 'us_bank_account', Stripe's own method type, stored verbatim.
  method_kind        text not null,
  -- 'processing' (ACH in flight) | 'settled' | 'succeeded'-at-create.
  status             text not null default 'processing',
  created_at         timestamptz not null default now(),
  settled_at         timestamptz
);

create index if not exists idx_pni_payment_resident_id
  on public.pni_payment (resident_id);

comment on table public.pni_payment is
  'One row per Stripe PaymentIntent raised against a PNI balance. Written by pay-portal at charge time and flipped to settled by stripe-webhook. THE FEE LIVES HERE AND ONLY HERE — no fee row is ever written to pni_transaction, because that would inflate purchases and make the resident owe the cost of paying. payment_intent_id is UNIQUE and is the idempotency key for settlement.';

comment on column public.pni_payment.fee_cents is
  'Card surcharge / ACH processing fee collected on top of the care amount. Cost recovery, not resident money: it never enters the PNI ledger and never changes owed.';

-- Service-role write, authenticated read — the same posture as
-- invoice_pending_payment and for the same reason: this table holds a resident
-- id, two amounts and a Stripe id that cannot be used to pay anything. No
-- bearer token, no email, no last4, no key. The billing office needs to read it
-- to reconcile fees.
alter table public.pni_payment enable row level security;
revoke all on public.pni_payment from anon, authenticated;
grant select on public.pni_payment to authenticated;

drop policy if exists pni_payment_authenticated_read on public.pni_payment;
create policy pni_payment_authenticated_read on public.pni_payment
  for select to authenticated using (true);

-- ── 3. get_pni_pay_link ─────────────────────────────────────────────────────
-- The staff-facing mint/reuse endpoint behind the "Get Pay Link" button on the
-- PNI Outstanding report. COPY-ONLY: it returns a URL and sends NOTHING.
--
-- The ONE thing it writes besides a token: resident.responsible_party_email,
-- and only when the resident has no recipient email on file and the caller
-- supplied one. That column is what get_pni_outstanding reads as
-- recipient_email, so filling it in is what un-blocks both the pay link AND the
-- statement that was already blocked for the same reason.
--
-- WHY AN RPC RATHER THAN AN EDGE FUNCTION — verbatim the reasoning in
-- 20260825120000_get_invoice_pay_link.sql: pni_pay_link is RLS-enabled with
-- zero policies so `authenticated` cannot touch it, SECURITY DEFINER bridges
-- that, and auth.uid() inside a SECURITY DEFINER function is an unforgeable
-- caller identity in a way `verify_jwt = true` is not (the anon key shipped in
-- the browser bundle is itself a valid JWT). The role gate below is therefore
-- the ENTIRE authorization check and must stay first.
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
begin
  -- ── 1. AUTHORIZATION — must stay the first thing this function does ───────
  -- Two role dimensions, either one sufficient, identical to
  -- get_invoice_pay_link. user_profile.role only ever holds 'admin' or 'user'
  -- in this database; the role that actually names a job lives on
  -- functional_assignment, keyed by email. Checking only one locks out either
  -- the bookkeeper or nobody at all.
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

  -- ── 2. THE BALANCE — read, never recomputed ──────────────────────────────
  -- get_pni_outstanding is the single source of truth for owed, and it already
  -- derives llc_id from the placement chain (Assignment -> Bed -> Room ->
  -- Facility) rather than off resident.llc_id, per CLAUDE.md rule #3. It also
  -- FILTERS to owed >= p_min_owed, so "no row" IS "owes nothing" — which is
  -- why there is no separate owed <= 0 test below.
  select * into v_row
    from get_pni_outstanding(0.01) o
   where o.resident_id = p_resident_id;

  if v_row.resident_id is null then
    return jsonb_build_object('eligible', false, 'reason', 'This resident has no PNI balance owing');
  end if;

  -- ── 3. PLACEMENT ─────────────────────────────────────────────────────────
  -- get_pni_outstanding falls back to resident.assigned_facility_id when the
  -- assignment chain comes up empty, so its llc_id alone is not proof of a live
  -- placement. Ask the chain directly, the way mint_autopay_enroll_link does.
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

  -- ── 4. EMAIL — fill the gap, or say so and let the UI ask ────────────────
  -- 22 residents owe money and several of them have no recipient email; that
  -- is the SAME gap that blocks their statement. If the caller passed one,
  -- persist it to resident.responsible_party_email (the column
  -- get_pni_outstanding reads) so this fixes both surfaces at once. If not,
  -- return 'no_recipient_email' so the button can prompt rather than minting a
  -- link nobody can be sent.
  --
  -- Note recipient_email arrives as '' rather than NULL for some residents, so
  -- the test is on the trimmed string.
  v_email     := nullif(btrim(coalesce(v_row.recipient_email, '')), '');
  v_new_email := nullif(btrim(coalesce(p_recipient_email, '')), '');

  if v_email is null then
    if v_new_email is null then
      return jsonb_build_object('error', 'no_recipient_email');
    end if;
    -- Cheapest possible shape check. The real validation is a family failing to
    -- receive an email, which no regex prevents.
    if v_new_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      return jsonb_build_object('eligible', false, 'reason', 'That does not look like an email address');
    end if;
    update resident set responsible_party_email = v_new_email where id = p_resident_id;
    v_email := v_new_email;
  end if;

  -- ── 5. REUSE, THEN MINT ──────────────────────────────────────────────────
  -- One resident = one active link. Clicking the button ten times returns the
  -- same URL ten times, which is what keeps every copy already sitting in a
  -- family's inbox — or printed in a statement PDF — alive. A token carries no
  -- amount, so one token stays correct for the whole life of the account.
  --
  -- llc_id is part of the match so a link cannot survive a transfer to another
  -- LLC's home; pay-portal re-proves the same thing on every redeem.
  --
  -- `expires_at is null or expires_at > now()` is the null-tolerant form used
  -- everywhere this token is validated. Every row minted here leaves the column
  -- NULL, i.e. never expires.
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
    -- 40 lowercase hex chars, the shape pay-portal validates. gen_random_bytes
    -- is a CSPRNG living in the `extensions` schema, which the pinned
    -- search_path cannot see — so it is called SCHEMA-QUALIFIED rather than by
    -- widening search_path inside a SECURITY DEFINER function.
    v_token := encode(extensions.gen_random_bytes(20), 'hex');
    insert into pni_pay_link (token, resident_id, llc_id, status)
    values (v_token, p_resident_id, v_row.llc_id, 'issued');
  end if;

  -- sent_at is deliberately NOT stamped: this endpoint sends nothing.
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
    'email_saved',     (v_new_email is not null and v_new_email = v_email)
  );
end;
$function$;

comment on function public.get_pni_pay_link(uuid, text) is
  'Staff-facing: returns the /pay-pni/<token> hosted-checkout URL for one resident''s PNI balance, reusing the resident''s existing live token and minting only if none exists. COPY-ONLY — sends no email. Balance and llc_id come from get_pni_outstanding (never recomputed, never off resident.llc_id). Billing-office roles only (platform admin OR an app_manager / executive_director / office_manager / accounting_manager / home_director functional assignment). Returns {error:''no_recipient_email''} when the resident has no email on file and none was passed, so the UI can prompt; passing p_recipient_email then saves it to resident.responsible_party_email and mints.';

revoke all on function public.get_pni_pay_link(uuid, text) from public, anon;
grant execute on function public.get_pni_pay_link(uuid, text) to authenticated;

commit;

-- PostgREST caches the schema; without this the new RPC 404s until the API
-- restarts on its own.
notify pgrst, 'reload schema';
