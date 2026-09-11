-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================================
-- bank_statement_balance — the statement balances a real bank reconciliation
-- ties out against. One row per bank account per period.
--
-- WHY. Nothing in the schema recorded a bank's opening/closing balance, so the
-- two "reconciliation" pages could never prove the money tied out — they read
-- columns and tables that do not exist (bank_transaction.reconciled,
-- bank_transaction_pairing, bank_reconciliation, financial_ledger). Real
-- reconciliation is balance-based: opening + deposits − withdrawals must equal
-- the statement's closing balance, and the gap (variance) is the whole point.
-- This table is where those balances live.
--
-- ONE TABLE, TWO WRITERS. The manual CSV workflow and the Plaid feed being
-- launched write the SAME table; only `source` differs ('manual' vs 'plaid').
-- Switching to Plaid is a change of writer, not a migration:
--   * A human entering a monthly statement writes source='manual', with
--     statement_month set (e.g. '2026-06') and period_start/period_end = the
--     statement's own dates.
--   * The Plaid feed writes source='plaid'. For a continuous daily drift check
--     it writes one snapshot per day with statement_month NULL, period_end = the
--     as-of date, and closing_balance = the bank's reported balance that day.
--
-- NOT-YET-ENTERED IS NOT ZERO. opening_balance and closing_balance are
-- NULLABLE on purpose. A period with no row, or a row whose balance is NULL,
-- reads as "not yet entered" everywhere — it must never be shown or computed as
-- $0. Nothing here is auto-created with a guessed value.
-- ============================================================================

create table if not exists public.bank_statement_balance (
  id               uuid primary key default gen_random_uuid(),
  bank_account_id  uuid not null references public.bank_account(id) on delete cascade,
  -- Convenience copy of bank_account.llc_id (text, e.g. 'LLC-0002'), stamped by
  -- the writer so per-LLC dashboards can read without a join. bank_account is
  -- the source of truth for a bank account's LLC (same posture as
  -- bank_transaction.llc_id); this is a denormalized copy, never authoritative.
  llc_id           text null,
  -- 'YYYY-MM' for a manual monthly statement row; NULL for a Plaid daily drift
  -- snapshot. The monthly reconciliation view joins bank_transaction by this.
  statement_month  text null,
  period_start     date not null,
  period_end       date not null,
  -- NULL = "not yet entered". Never defaulted, never guessed.
  opening_balance  numeric null,
  closing_balance  numeric null,
  source           text not null default 'manual' check (source in ('manual', 'plaid')),
  captured_at      timestamptz not null default now(),
  -- Who entered it: a user id/email for manual, NULL (or a feed id) for plaid.
  captured_by      text null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- One manual statement balance per account per month. Lets the entry form
-- upsert a month without ever creating a duplicate. Partial (WHERE month IS NOT
-- NULL) so it does not constrain Plaid's month-less drift snapshots.
create unique index if not exists uq_bank_statement_balance_month
  on public.bank_statement_balance (bank_account_id, statement_month)
  where statement_month is not null;

-- One Plaid drift snapshot per account per as-of date. Gives the Plaid writer a
-- stable upsert target so a re-sync or webhook retry overwrites the day's
-- snapshot instead of piling up rows — the same "don't double-insert" instinct
-- the transaction import already enforces.
create unique index if not exists uq_bank_statement_balance_drift
  on public.bank_statement_balance (bank_account_id, period_end)
  where statement_month is null;

create index if not exists idx_bank_statement_balance_account_period
  on public.bank_statement_balance (bank_account_id, period_end desc);

create index if not exists idx_bank_statement_balance_llc_period
  on public.bank_statement_balance (llc_id, period_end desc);

comment on table public.bank_statement_balance is
  'Bank statement balances a reconciliation ties out against — one row per bank account per period. source distinguishes ''manual'' (human CSV workflow) from ''plaid'' (automated feed); switching to Plaid is a change of writer, not a migration. opening_balance/closing_balance are NULLABLE: a missing row or NULL balance means "not yet entered" and must never be treated as $0.';

comment on column public.bank_statement_balance.statement_month is
  '''YYYY-MM'' for a manual monthly statement row (joined to bank_transaction.statement_month by the reconciliation view); NULL for a Plaid daily drift snapshot.';

comment on column public.bank_statement_balance.opening_balance is
  'Bank statement opening balance. NULL = not yet entered (never 0). The reconciliation view pre-fills this from the prior period''s closing balance, but the operator must confirm it — a carried-forward error propagates through every later month.';

comment on column public.bank_statement_balance.closing_balance is
  'Bank statement closing balance (or, for a Plaid drift snapshot, the bank''s reported balance as of period_end). NULL = not yet entered (never 0).';

comment on column public.bank_statement_balance.source is
  '''manual'' = entered by a person from a statement/CSV; ''plaid'' = written by the automated feed. The only thing that changes when Plaid goes live.';

-- updated_at maintained by the repo's standard public.set_updated_at() trigger.
drop trigger if exists trg_bank_statement_balance_updated_at on public.bank_statement_balance;
create trigger trg_bank_statement_balance_updated_at
  before update on public.bank_statement_balance
  for each row execute function public.set_updated_at();

-- RLS: mirror the finance tables (bank_account / bank_transaction /
-- transaction_allocation all use a permissive authenticated_all policy). The
-- Plaid writer runs with the service role, which bypasses RLS entirely.
alter table public.bank_statement_balance enable row level security;
grant select, insert, update, delete on public.bank_statement_balance to authenticated;

drop policy if exists authenticated_all on public.bank_statement_balance;
create policy authenticated_all on public.bank_statement_balance
  for all to authenticated using (true) with check (true);
