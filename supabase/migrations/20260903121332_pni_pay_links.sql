-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create table if not exists public.pni_pay_link (
  id                      uuid primary key default gen_random_uuid(),
  token                   text not null unique,
  resident_id             uuid not null references public.resident(id) on delete cascade,
  llc_id                  text not null,
  status                  text not null default 'issued'
                            check (status in ('issued', 'revoked')),
  expires_at              timestamptz,
  stripe_customer_id      text,
  last_payment_intent_id  text,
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

alter table public.pni_pay_link enable row level security;
revoke all on public.pni_pay_link from anon, authenticated;

create table if not exists public.pni_payment (
  id                 uuid primary key default gen_random_uuid(),
  resident_id        uuid not null references public.resident(id),
  llc_id             text not null,
  payment_intent_id  text not null unique,
  care_amount_cents  integer not null check (care_amount_cents > 0),
  fee_cents          integer not null default 0 check (fee_cents >= 0),
  method_kind        text not null,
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

alter table public.pni_payment enable row level security;
revoke all on public.pni_payment from anon, authenticated;
grant select on public.pni_payment to authenticated;

drop policy if exists pni_payment_authenticated_read on public.pni_payment;
create policy pni_payment_authenticated_read on public.pni_payment
  for select to authenticated using (true);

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

  v_email     := nullif(btrim(coalesce(v_row.recipient_email, '')), '');
  v_new_email := nullif(btrim(coalesce(p_recipient_email, '')), '');

  if v_email is null then
    if v_new_email is null then
      return jsonb_build_object('error', 'no_recipient_email');
    end if;
    if v_new_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      return jsonb_build_object('eligible', false, 'reason', 'That does not look like an email address');
    end if;
    update resident set responsible_party_email = v_new_email where id = p_resident_id;
    v_email := v_new_email;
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
    'email_saved',     (v_new_email is not null and v_new_email = v_email)
  );
end;
$function$;

comment on function public.get_pni_pay_link(uuid, text) is
  'Staff-facing: returns the /pay-pni/<token> hosted-checkout URL for one resident''s PNI balance, reusing the resident''s existing live token and minting only if none exists. COPY-ONLY — sends no email. Balance and llc_id come from get_pni_outstanding (never recomputed, never off resident.llc_id). Billing-office roles only. Returns {error:''no_recipient_email''} when the resident has no email on file and none was passed.';

revoke all on function public.get_pni_pay_link(uuid, text) from public, anon;
grant execute on function public.get_pni_pay_link(uuid, text) to authenticated;

notify pgrst, 'reload schema';
