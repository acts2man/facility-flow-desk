-- General company addresses an LLC inbox may SEND from.
-- Send only: nothing here changes how mail is received or routed. An address is
-- <local part>@<domain of the company's time report address>; the domain is
-- never stored, so a general address can never point at another company.
-- Replies to a general address still go to the company's time report address
-- (llc_sender.reply_to), which already lands in that company's inbox.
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
