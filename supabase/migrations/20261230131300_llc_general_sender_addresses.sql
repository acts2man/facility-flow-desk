-- A second inbox for each company: its general address (the first entry of general_local_parts).
-- The address is <local part>@<domain of the company's time report address>; the domain is never
-- stored, so it can never point at another company. The time report address, its inbox and its
-- Reply-To are not changed. Mail to the general address is filed by resend-inbound into the
-- company's general inbox (its own inbox id, "<llc>:general"), and mail sent from it carries the
-- same address as Reply-To.
-- Table is small and read-only for signed-in logins (llc_sender_select_signed_in);
-- the list itself is set directly in the live table by the owner.
set local lock_timeout = '3s';

alter table public.llc_sender
  add column if not exists general_local_parts text[] not null default '{}';

alter table public.llc_sender
  drop constraint if exists llc_sender_general_local_parts_chk;
alter table public.llc_sender
  add constraint llc_sender_general_local_parts_chk
  check (array_to_string(general_local_parts, ',') ~ '^([a-z0-9._-]{1,40}(,[a-z0-9._-]{1,40})*)?$');

-- No addresses are listed here on purpose: each company gets its own, different names,
-- set in the live table by the owner, so a public file never lists them together.
