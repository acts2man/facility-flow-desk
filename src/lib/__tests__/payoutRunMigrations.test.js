import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// Two properties in these migrations are the whole point of the feature, and
// both are invisible in a screenshot:
//
//   1. Marking a worker paid writes timecard.status AND
//      timecard.disbursement_batch_id in the SAME statement. 2,190 timecards
//      say 'paid' today and every single one has disbursement_batch_id NULL,
//      because somebody flips the flag by hand. Writing one without the other
//      recreates exactly that orphan.
//
//   2. Closing a period marks the period's adjustments applied EXACTLY ONCE.
//      Applying twice would rewrite applied_batch_id and double-count against a
//      contractor's payout.
//
// The suite has no Postgres, so these are structural assertions over the
// migration text, each naming the defect it prevents.

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');

const FIELDS = read('20260902130000_disbursement_payment_fields.sql');
const MACHINE = read('20260902130300_payout_run_state_machine.sql');

// SQL line comments carry the WHY for each of these migrations, including
// quotations of the OLD buggy code and references to tables this change
// deliberately leaves alone. A "must not appear" assertion has to be about the
// CODE, so strip the prose first.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

// The body of one CREATE FUNCTION, so an assertion about "the close" cannot be
// accidentally satisfied by a clause somewhere else in the file.
function functionBody(sql, name) {
  const start = sql.indexOf(`FUNCTION public.${name}(`);
  expect(start, `${name} must exist`).toBeGreaterThanOrEqual(0);
  const next = sql.indexOf('CREATE OR REPLACE FUNCTION', start + 1);
  return sql.slice(start, next === -1 ? sql.length : next);
}

describe('the payout entry can finally say how the money moved', () => {
  it('adds every payment field, all nullable', () => {
    for (const col of [
      'payment_method', 'paid_date', 'payment_reference', 'payment_status',
      'paid_by', 'paid_at', 'matched_bank_transaction_id', 'payment_note',
    ]) {
      expect(FIELDS).toContain(`ADD COLUMN IF NOT EXISTS ${col}`);
    }
    // No NOT NULL anywhere in the ALTER — an existing row must stay valid.
    expect(code(FIELDS)).not.toMatch(/ADD COLUMN IF NOT EXISTS \w+[^,;]*NOT NULL/);
  });

  it('sets the payment_status default SEPARATELY, so no existing row is backfilled', () => {
    // ADD COLUMN ... DEFAULT 'pending' would stamp 'pending' on all 3,743
    // existing entries across 703 batches — asserting that contractors paid
    // months ago are awaiting payment. NULL is the honest value: the old
    // batches never recorded how the money moved. A separate SET DEFAULT
    // touches no existing row and still gives new entries 'pending'.
    expect(code(FIELDS)).not.toMatch(/ADD COLUMN IF NOT EXISTS\s+payment_status[^,;]*DEFAULT/i);
    expect(FIELDS).toContain('ALTER COLUMN payment_status SET DEFAULT');
    // …and the SET DEFAULT comes after the column is added.
    expect(FIELDS.indexOf('ALTER COLUMN payment_status SET DEFAULT'))
      .toBeGreaterThan(FIELDS.indexOf('ADD COLUMN IF NOT EXISTS payment_status'));
  });

  it('backfills nothing at all', () => {
    // No UPDATE of any kind in this migration — the whole file is DDL.
    expect(code(FIELDS)).not.toMatch(/\bUPDATE\s+/i);
  });

  it('constrains the two enumerated columns to exactly the documented values', () => {
    expect(FIELDS).toContain(
      "CHECK (payment_method IS NULL\n         OR payment_method IN ('direct_deposit','live_check','cash','zelle','other'))",
    );
    expect(FIELDS).toContain(
      "CHECK (payment_status IS NULL\n         OR payment_status IN ('pending','sent','cleared','returned','voided'))",
    );
  });

  it('indexes paid_date and the bank-transaction link', () => {
    expect(FIELDS).toContain('idx_disbursement_entry_paid_date\n  ON public.disbursement_entry(paid_date)');
    expect(FIELDS).toContain('ON public.disbursement_entry(matched_bank_transaction_id)');
  });

  it('adds the reconciliation column but no matching logic', () => {
    // The column exists so the matcher needs no second migration. Building the
    // matcher here would be scope this change was told to leave alone.
    expect(FIELDS).toContain('matched_bank_transaction_id uuid REFERENCES public.bank_transaction(id)');
    expect(code(FIELDS)).not.toMatch(/UPDATE\s+public\.disbursement_entry[\s\S]*matched_bank_transaction_id\s*=/i);
    expect(code(MACHINE)).not.toContain('matched_bank_transaction_id');
  });

  it('keeps the legacy exported status valid and migrates no historical row', () => {
    expect(FIELDS).toContain(
      "CHECK (status IN ('draft','approved','exported','paid','closed'))",
    );
    // 703 rows are 'exported'. Rewriting them would invent a payment history.
    expect(code(FIELDS)).not.toMatch(/UPDATE\s+public\.disbursement_batch/i);
    expect(code(FIELDS)).not.toMatch(/\bINSERT\s+INTO\b/i);
  });

  it('records who approved and who closed', () => {
    for (const col of ['approved_by', 'approved_at', 'closed_by', 'closed_at']) {
      expect(FIELDS).toContain(`ADD COLUMN IF NOT EXISTS ${col}`);
    }
  });

  it('reloads the PostgREST schema cache after the DDL', () => {
    expect(FIELDS.trimEnd().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
    expect(MACHINE.trimEnd().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
  });
});

describe('marking a worker paid settles their timecards to the run', () => {
  const body = functionBody(MACHINE, 'payout_run_mark_paid');

  it('writes status AND disbursement_batch_id in one statement', () => {
    // Either one alone reproduces the 2,190 orphans.
    expect(body).toContain("set status = 'paid', disbursement_batch_id = p_batch_id");
  });

  it('settles only this worker, this home, and only days inside the run period', () => {
    expect(body).toContain('t.staff_id  = rec.staff_id');
    expect(body).toContain('t.facility_id = rec.facility_id');
    expect(body).toContain('t.work_date between b.period_start and b.period_end');
  });

  it('settles only approved, payable days', () => {
    expect(body).toContain("t.status = 'approved'");
    expect(body).toContain('coalesce(t.is_time_off, false) = false');
    expect(body).toContain("coalesce(t.pay_code, 'regular') = 'regular'");
  });

  it('records the payment itself — method, date, reference, who, when', () => {
    for (const clause of [
      'payment_method    = p_method',
      'paid_date         = p_paid_date',
      'payment_reference = nullif(btrim(coalesce(p_reference',
      'paid_by           = auth.uid()',
      'paid_at           = now()',
    ]) {
      expect(body).toContain(clause);
    }
  });

  it('refuses the whole call if any entry belongs to another run', () => {
    // Paying a subset silently would leave the operator believing the rest went
    // out too.
    expect(body).toContain('Some selected entries do not belong to this payout run');
  });

  it('advances the run to paid only when no entry is still pending', () => {
    expect(body).toContain("coalesce(e.payment_status, 'pending') = 'pending'");
    expect(body).toContain("if v_remaining = 0 and b.status <> 'paid' then");
  });

  it('does not fall over on an adjustment-only line, which has no home or days', () => {
    expect(body).toContain('if rec.facility_id is not null then');
  });
});

describe('closing a run settles the period exactly once', () => {
  const body = functionBody(MACHINE, 'payout_run_close');

  it('marks adjustments applied only while they are still unapplied', () => {
    // `applied = false` is what makes it exactly-once: generate_disbursement_batch
    // already flips these when it builds the run, so the close is a backstop and
    // is normally a no-op. Without the guard, a second close would rewrite
    // applied_batch_id on adjustments another run already claimed.
    expect(body).toContain('where a.applied = false');
    expect(body).toContain('set applied = true, applied_at = now(), applied_batch_id = p_batch_id');
  });

  it('claims only this company and only this run\'s own workers', () => {
    expect(body).toContain('a.llc_id = b.llc_id');
    expect(body).toContain('where e.batch_id = p_batch_id and e.staff_id = a.staff_id');
  });

  it('records a loan installment only if this period has not already taken it', () => {
    expect(body).toContain('where not exists (');
    expect(body).toContain('i.period_start = b.period_start');
    expect(body).toContain('i.period_end   = b.period_end');
    // …and only bumps the loan when a row was actually inserted.
    expect(body).toContain('if FOUND then');
    expect(body).toContain('installments_paid = l.installments_paid + 1');
  });

  it('records installments against the company the preview actually charged', () => {
    expect(body).toContain('public.get_period_loan_attachment(b.period_start, b.period_end)');
    expect(body).toContain('la.attached_llc_id = b.llc_id');
  });

  it('closes the pay period only when no run for it is still in flight', () => {
    // One company closing its run must not settle the period out from under
    // every other company.
    expect(body).toContain("x.status in ('draft','approved','paid')");
    expect(body).toContain('if v_runs_left = 0 then');
    expect(body).toContain("set status = 'closed'");
  });

  it('does not re-close a period that is already closed', () => {
    expect(body).toContain("and p.status <> 'closed'");
  });
});

describe('pay_period learns the closed status', () => {
  it('widens the constraint without disturbing any existing value', () => {
    // LIVE: 31 rows 'open', 25 rows 'locked'. Both stay valid.
    expect(MACHINE).toContain("CHECK (status IN ('open','locked','finalized','closed'))");
    expect(code(MACHINE)).not.toMatch(/UPDATE\s+public\.pay_period\s+SET/i);
  });
});

describe('every payout-run write is gated, and none of them touches billing', () => {
  it('checks finance access before any state change', () => {
    for (const fn of ['payout_run_open', 'payout_run_approve', 'payout_run_mark_paid', 'payout_run_close']) {
      expect(functionBody(MACHINE, fn)).toContain('perform public.assert_payout_run_access();');
    }
  });

  it('never marks timecards paid while merely building the draft', () => {
    // generate_disbursement_batch CAN mark timecards paid. Passing true here
    // would settle days before anyone approved the amounts, let alone paid them.
    const body = functionBody(MACHINE, 'payout_run_open');
    expect(body).toContain('false,  -- p_mark_paid: never here.');
  });

  it('refuses to reopen a legacy exported batch as a run', () => {
    const body = functionBody(MACHINE, 'payout_run_open');
    expect(body).toContain('A legacy exported batch already covers this LLC and pay period');
  });

  it('insists a run names its paying company', () => {
    const body = functionBody(MACHINE, 'payout_run_open');
    expect(body).toContain('A payout run must name the paying LLC');
  });

  it('creates, merges or modifies no vendor row anywhere', () => {
    // Vendor linkage is READ on the run and the staff profile. Matching the 53
    // unlinked 1099 vendors is its own piece of work.
    for (const sql of [FIELDS, MACHINE]) {
      expect(code(sql)).not.toMatch(/\b(INSERT\s+INTO|UPDATE)\s+(public\.)?vendor\b/i);
    }
    expect(MACHINE).toContain('left join vendor v       on v.staff_id = e.staff_id');
  });

  it('touches no billing object', () => {
    for (const name of [
      'recurringBillingRun', 'claimInvoiceNumber', 'accounting_invoice',
      'accounting_payment', 'bed_lease_payout_obligation', 'timesheet_link',
    ]) {
      expect(code(FIELDS)).not.toContain(name);
      expect(code(MACHINE)).not.toContain(name);
    }
  });
});

describe('user-facing strings name the company, never a bare code', () => {
  it('resolves llc_id to llc.name in every read the screens use', () => {
    for (const fn of ['get_payout_runs', 'get_payout_run_entries', 'get_staff_payout_entries']) {
      const body = functionBody(MACHINE, fn);
      expect(body).toMatch(/llc l\s+on l\.llc_id =/);
      expect(body).toContain('coalesce(l.name');
    }
  });
});
