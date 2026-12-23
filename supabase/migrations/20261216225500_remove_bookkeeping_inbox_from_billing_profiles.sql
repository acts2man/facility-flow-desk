-- Leadership (collections meeting 2026-12-16): the internal bookkeeping Gmail must not sit on a
-- resident's billing profile as if it were the payer's address. With no address the invoice lands in
-- the manual delivery queue, which is where these should go; a successor must not mistake it for the
-- family's real email.
--
-- Three active profiles carry it (read live 2026-12-16). send-invoices picks
-- billing_contact_email, then payer_email, then payer_alias.invoice_email, then
-- resident.responsible_party_email:
--   * 0cdac26b... and 4ccc0cd8...: every source is the bookkeeping inbox or blank, so after this they
--     have no recipient and go to the manual queue.
--   * cb8e88f3...: only payer_email is the bookkeeping inbox; billing_contact_email is a real contact
--     and already wins, so its delivery does not change.
-- Guarded by exact id AND the current value, so a profile someone already fixed is left alone.

update public.billing_profile
   set payer_email = null, updated_at = now()
 where id in ('0cdac26b-0b49-49ee-86a9-e3c19ca99ea2',
              'cb8e88f3-bf27-475e-a2e4-9e4a32c92776',
              '4ccc0cd8-452b-46f6-a7f2-67d97bda6e8d')
   and lower(btrim(payer_email)) = 'bookkeeping.department02@gmail.com';

update public.billing_profile
   set billing_contact_email = null, updated_at = now()
 where id = '0cdac26b-0b49-49ee-86a9-e3c19ca99ea2'
   and lower(btrim(billing_contact_email)) = 'bookkeeping.department02@gmail.com';
