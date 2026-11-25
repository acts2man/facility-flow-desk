-- Intercompany transfer: "cash transfer only" settlement type.
--
-- WHY. An intercompany transfer (ICT) used to require a target invoice with an
-- open balance, and confirming one always posted an `intercompany` payment on
-- that invoice. Some cash transfers settle invoices that are ALREADY paid; they
-- need a close that posts no payment and touches no invoice.
--
-- WHAT. One nullable column, settlement_type:
--     'apply_to_invoice'  the existing behaviour (the default)
--     'cash_only'         no invoice, no payment, no collections hold
-- plus two CHECKs. Nothing else changes: no data is rewritten, no trigger, no
-- function, no grant, no RLS change (the table has RLS off today; this does not
-- change that). Existing rows read as 'apply_to_invoice' through the column
-- default, which PostgreSQL 11+ applies without rewriting the table.
--
-- LIVE FACTS (read 2026-11-25): 101 rows (confirmed 83, in_transit 11, pending 4,
-- canceled 3). 10 of them already have a NULL invoice_id; they are 'apply_to_invoice'
-- by default and the app now offers to convert them to cash-only. The constraints
-- below only bind rows whose settlement_type is 'cash_only', so no existing row can
-- violate them.
--
-- DB GUARANTEE for a cash_only row (the app enforces the same, but this is the
-- backstop): no invoice, no linked payment, BOTH bank accounts, and a non-blank
-- note (the `reason` details column). A cash-only row can therefore never carry a
-- payment or an invoice link.
--
-- NOT TOUCHED: from/to_bank_account_id, reason_id, check_group_id and
-- transfer_started_date exist live but in no committed migration (the earlier
-- drift); this file neither adds nor depends on creating them.
--
-- No DROP: the constraints are added only when absent, so the file is idempotent
-- and can be dry-run as BEGIN ... ROLLBACK.

alter table public.intercompany_transfer
  add column if not exists settlement_type text default 'apply_to_invoice';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.intercompany_transfer'::regclass
      and conname = 'intercompany_transfer_settlement_type_check'
  ) then
    alter table public.intercompany_transfer
      add constraint intercompany_transfer_settlement_type_check
      check (settlement_type is null or settlement_type in ('apply_to_invoice', 'cash_only'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.intercompany_transfer'::regclass
      and conname = 'intercompany_transfer_cash_only_shape_check'
  ) then
    alter table public.intercompany_transfer
      add constraint intercompany_transfer_cash_only_shape_check
      check (
        settlement_type is distinct from 'cash_only'
        or (
          invoice_id is null
          and confirmed_payment_id is null
          and from_bank_account_id is not null
          and to_bank_account_id is not null
          and length(btrim(coalesce(reason, ''))) > 0
        )
      );
  end if;
end $$;

comment on column public.intercompany_transfer.settlement_type is
  'apply_to_invoice (default): confirming posts an intercompany payment on the target invoice. '
  'cash_only: confirming posts no payment and touches no invoice (the invoices were already paid). '
  'NULL is read as apply_to_invoice.';
