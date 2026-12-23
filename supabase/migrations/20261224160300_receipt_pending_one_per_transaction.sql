-- receipt_pending: at most one receipt request per bank transaction.
--
-- The receipt loop (src/lib/cardReceiptMatch.js) already checks for an existing request before it opens one, but that
-- check runs in the browser, so two imports or a double click at the same moment could both pass it and email the card
-- holder twice. This unique index makes the second insert fail instead (the loop treats that as "already handled").
--
-- Read on live before writing (2026-12-23): 11 rows, 0 bank_transaction_id values used twice, 1 row with no
-- bank_transaction_id (left alone: the index skips nulls). Nothing is changed or deleted; additive only.
-- Who can read / write receipt_pending is unchanged (policies from 20261125230253).

create unique index if not exists receipt_pending_one_per_bank_transaction
  on public.receipt_pending (bank_transaction_id)
  where bank_transaction_id is not null;

do $$
begin
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'receipt_pending_one_per_bank_transaction') then
    raise exception 'receipt_pending_one_per_bank_transaction missing';
  end if;
end $$;
