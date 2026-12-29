-- Turn on card receipt emails for bank-feed (Plaid) card charges dated 2026-12-22 or later.
-- Owner decision 2026-12-23 ("Yes, turn it on"). Read by supabase/functions/_shared/cardReceipts.ts.
-- Data only: one app_config row. To turn it off again, delete the row or set a non-date value.
insert into public.app_config (key, value)
values ('plaid_card_receipts_from', '2026-12-22')
on conflict (key) do update set value = excluded.value, updated_at = now();
