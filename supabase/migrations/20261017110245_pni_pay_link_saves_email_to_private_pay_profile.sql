-- PNI pay link: "save email" goes to the resident's private-pay billing profile
-- (Troy, 2026-10-17). Merge AFTER 20261017105904_pni_recipient_email_from_billing_profile
-- (PR 1, #938): this calls public.pni_recipient_profile_id and
-- public.pni_is_valid_email, which that migration creates.
--
-- Before: an email typed into the Get Pay Link popover was saved to
-- resident.responsible_party_email. Once PR 1 is live that column no longer
-- feeds the PNI recipient, so the save would stop doing anything for the
-- statement while still changing invoices that fall back to it.
--
-- Now:
--   * The email is saved to billing_contact_email on the ONE private-pay profile
--     public.pni_recipient_profile_id() picks (active, private_pay or
--     private_pay_full_private_pay; valid email, then primary, then oldest, id).
--     Nothing else is written: not resident.responsible_party_email, not any
--     MasterCare or other payer's profile.
--   * No private-pay profile → nothing is written and no profile is created.
--     The response says has_private_pay_profile:false and
--     email_save_blocked:'no_private_pay_profile'; the popover shows
--     "No private-pay profile — add one" instead of asking for an email.
--   * An invalid email on file counts as blank, so the popover asks
--     (needs_email). A typed email must pass public.pni_is_valid_email.
--   * The link itself is unchanged: still minted or reused whether or not an
--     email exists. The signature, SECURITY DEFINER, role gate and grants are
--     unchanged (same name and arguments, so CREATE OR REPLACE keeps the ACL).
--
-- Invoices: a save changes the invoice recipient of THAT private-pay profile
-- only (billing_contact_email is first in the invoice chain). Invoices that
-- already stored a delivery_email keep it. No email is sent.

create or replace function public.get_pni_pay_link(p_resident_id uuid, p_recipient_email text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_profile_id      uuid;
  v_save_blocked    text;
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
  -- A pay link does not need an email to be useful (Troy, 2026-09-03): staff
  -- copy it, text it, hand it over, or print it inside a statement PDF.
  --
  -- The recipient is the chosen private-pay profile's email (get_pni_outstanding
  -- .recipient_email, PR 1). Text that is not a valid address counts as none,
  -- so the UI asks (Troy, 2026-10-17). Passing p_recipient_email saves it to
  -- that profile's billing_contact_email; with no private-pay profile nothing
  -- is written and the UI says to add one.
  v_profile_id := public.pni_recipient_profile_id(p_resident_id);
  v_email      := case when public.pni_is_valid_email(v_row.recipient_email)
                       then btrim(v_row.recipient_email) end;
  v_new_email  := nullif(btrim(coalesce(p_recipient_email, '')), '');

  if v_new_email is not null then
    if not public.pni_is_valid_email(v_new_email) then
      return jsonb_build_object('eligible', false, 'reason', 'That does not look like an email address');
    end if;
    if v_profile_id is null then
      v_save_blocked := 'no_private_pay_profile';
    else
      update billing_profile
         set billing_contact_email = v_new_email
       where id = v_profile_id;
      v_email := v_new_email;
      v_saved := true;
    end if;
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
    'eligible',                true,
    'token',                   v_token,
    'url',                     'https://sacseniorcarecrm.com/pay-pni/' || v_token,
    'reused',                  v_reused,
    'resident_name',           v_row.resident_name,
    'facility_name',           v_row.facility_name,
    'llc_id',                  v_row.llc_id,
    'llc_name',                v_row.llc_name,
    'owed',                    v_row.owed,
    'recipient_email',         v_email,
    'has_private_pay_profile', (v_profile_id is not null),
    'needs_email',             (v_email is null and v_profile_id is not null),
    'email_saved',             v_saved,
    'email_save_blocked',      v_save_blocked
  );
end;
$function$;

-- Grants unchanged in live: {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}.
-- Restated explicitly so this file alone fixes the ACL.
revoke all on function public.get_pni_pay_link(uuid, text) from public, anon;
grant execute on function public.get_pni_pay_link(uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';
