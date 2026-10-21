import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  loanDiscrepancies, plannedShortfall, nextDeductionSentence, loanListTotals,
  repaidToDate, isDeducting, isReconciled, shortDate, scheduleRowLabel,
} from '@/lib/loanDisplay';
import { formatMoney, sumMoney, subtractMoney, toCents, compareMoney } from '@/lib/money';

// ── WHAT THESE TESTS ARE, AND ARE NOT ───────────────────────────────────────
// The loan rules live half in Postgres and half in JS. This repo's suite has no
// Postgres, so the SQL half is covered by STRUCTURAL assertions over the
// migrations: each one pins the specific clause that encodes a rule and names
// the defect it prevents. They cannot execute the SQL.
//
// The BEHAVIOUR of the SQL was verified separately, by loading the three
// migrations into a throwaway PostgreSQL 16 instance on top of a fixture of the
// live table shapes and exercising each case end to end. Confirmed there on
// 2026-09-05:
//
//   * a $500 installment on a loan lent by Legacy Senior Care attached to the
//     Legacy Senior Care row (1 day) and NOT to the Vita Bella row (3 days);
//   * the same loan with llc_id set to NULL fell back to the Vita Bella row and
//     came back llc_unassigned = true;
//   * closing a payout run while the loan was paused recorded 0 installments;
//     resuming and closing recorded 1, linked to the batch;
//   * changing the installment from $500 to $250 left the already-recorded
//     $500.00 installment row untouched and moved no balance;
//   * a $100 outside cash payment took the balance from $500 to $400 with
//     balance_matches still true;
//   * with a $500 installment against a $400 balance the offer came back $400,
//     and a first_period_start in the future suppressed the offer entirely.
//
// The JS half — the reconciliation messages, the exact-money arithmetic — is
// tested directly below.

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');

const LIFECYCLE = read('20260905140000_staff_loan_lifecycle.sql');
const OPERATIONS = read('20260905140100_staff_loan_operations.sql');
const CAPS = read('20260905140200_loan_deduction_caps.sql');

// These migrations carry long prose comments that quote the defects they fix
// and name tables they deliberately leave alone. A "must not appear" assertion
// has to be about the CODE, so strip the prose first.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

describe('the payout functions are PATCHED, never re-emitted', () => {
  // #749 dropped and recreated get_period_payout_preview on 2026-09-05: three
  // more columns (supplemental, supplemental_note, adjustment_lines) and a
  // whole UNION ALL branch emitting one supplemental row per (worker, LLC).
  // An earlier draft of this work re-emitted that function from a copy taken
  // before any of it existed; executing it would have deleted a live feature.
  it('does not re-emit get_period_payout_preview', () => {
    expect(code(CAPS)).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.get_period_payout_preview/i);
  });

  it('does not re-emit any of the four functions it changes', () => {
    for (const fn of ['get_period_payout_preview', 'get_period_loan_attachment',
      'payout_run_close', 'void_contractor_payment']) {
      expect(code(CAPS)).not.toMatch(
        new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${fn}`, 'i'));
    }
  });

  it('patches each function from its own pg_get_functiondef', () => {
    expect(CAPS).toContain('v_def := pg_get_functiondef(v_oid);');
    expect(CAPS).toContain('EXECUTE v_new;');
  });

  it('refuses to guess: a wrong match count RAISEs and rolls back', () => {
    expect(CAPS).toContain('IF v_n_old <> r.expected THEN');
    expect(CAPS).toContain('The live function is not what this migration was written against');
  });

  it('checks the length moved by exactly the substitution arithmetic', () => {
    expect(CAPS).toContain(
      'IF length(v_new) <> length(v_def)\n                        + r.expected * (length(r.replacement) - length(r.needle)) THEN');
  });

  it('is re-runnable — an already-patched function is left alone', () => {
    expect(CAPS).toContain('IF v_n_old = 0 AND v_n_new = r.expected THEN');
    expect(CAPS).toContain('CONTINUE;');
  });

  it('matches the function by identity arguments, so an overload cannot be hit', () => {
    expect(CAPS).toContain('pg_get_function_identity_arguments(p.oid) = r.args');
  });

  it('asserts out loud that the preview kept what #749 gave it', () => {
    expect(CAPS).toContain("'%supplemental boolean, supplemental_note text, adjustment_lines jsonb%'");
    expect(CAPS).toContain("lost its supplemental branch");
    expect(CAPS).toContain("'%order by 2, 4, 18;%'");
  });

  it('every needle literal carrying a newline escape is E-prefixed', () => {
    // A plain '...\n' literal would embed a backslash and an n, and the needle
    // would never match. Only the E form interprets the escape.
    const block = CAPS.slice(CAPS.indexOf('SELECT * FROM (VALUES'),
                             CAPS.indexOf('AS t(proname, args, needle, replacement, expected)'));
    for (const line of block.split('\n')) {
      if (line.includes('\\n')) expect(line.trim().startsWith("E'")).toBe(true);
    }
  });

  it('concatenates needles explicitly, not by adjacency', () => {
    // Implicit concatenation needs a newline to survive between the literals.
    const block = CAPS.slice(CAPS.indexOf('SELECT * FROM (VALUES'),
                             CAPS.indexOf('AS t(proname, args, needle, replacement, expected)'));
    expect(block).toContain("' ||");
  });
});

describe('a deduction never takes more than is owed', () => {
  it('caps the offer at the balance in the preview', () => {
    expect(CAPS).toContain('least(l.installment_amount, l.balance_remaining) amt');
  });

  it('caps it identically in the attachment the close reads', () => {
    expect(CAPS).toContain('least(l.installment_amount, l.balance_remaining) as installment_amount');
  });

  it('does not offer a loan with nothing left owing', () => {
    expect((CAPS.match(/l\.balance_remaining > 0/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  it('stops clamping the stored balance now that the amount cannot overshoot', () => {
    // greatest(balance - amount, 0) hid the defect: the worker's payout had
    // already been reduced by the full installment.
    expect(CAPS).toContain("'balance_remaining = greatest(l.balance_remaining - rec.amount, 0),'");
    expect(CAPS).toContain("'balance_remaining = l.balance_remaining - rec.amount,'");
  });

  it('says out loud that the cap is a no-op on the current data, and why', () => {
    expect(CAPS).toContain("ON TODAY'S DATA THIS CHANGES NOTHING");
    expect(CAPS).toContain('0 have installment_amount > balance_remaining');
  });
});

describe('deductions do not start before the agreed pay period', () => {
  it('honours first_period_start in both functions', () => {
    expect(CAPS).toContain('l.first_period_start is null or l.first_period_start <= s');
    expect(CAPS).toContain('l.first_period_start is null or l.first_period_start <= p_start');
  });
});

describe('the attachment reads only rows the preview actually charges', () => {
  // The supplemental rows carry days = 0 and loan_deduction = 0 — the preview
  // charges no loan against them — but get_period_loan_attachment joined to
  // them anyway. Reproduced against production on 2026-09-05: Isikeli
  // Tuikenatabua's loan came back twice, $200 and $200.
  it('filters the supplemental rows out of pv', () => {
    expect(CAPS).toContain('from get_period_payout_preview(p_start, p_end) v where not v.supplemental)');
  });

  it('names the defect and why the close only survived it by luck', () => {
    expect(CAPS).toContain('returns his');
    expect(CAPS).toContain('NOT EXISTS guard makes the second insert a no-op');
  });
});

describe('a paused loan is skipped', () => {
  it('the patch never widens the status filter', () => {
    // Both needles and both replacements keep status = 'active'. Pausing works
    // BECAUSE of that filter, so a replacement that dropped it would silently
    // resume every paused loan.
    expect((CAPS.match(/where l\.status\s*=\s*''active''/g) || []).length).toBe(4);
  });

  it('pause is a real status the constraint allows', () => {
    expect(LIFECYCLE).toContain("CHECK (status IN ('active','paused','paid','written_off'))");
  });

  it('resume refuses a loan with nothing left to collect', () => {
    expect(OPERATIONS).toContain('Nothing is left owing on that loan');
  });
});

describe('the lending company still decides where the deduction lands', () => {
  // This was already correct before this work and is NOT rebuilt — the patch
  // must not disturb it, which is why nothing here appears in a needle.
  it('the caps migration touches no part of the attachment rule', () => {
    expect(code(CAPS)).not.toContain('coalesce(m.pl, p.pl)');
    expect(code(CAPS)).not.toContain('left join primary_row');
  });

  it('and says so, so the next reader does not redo it', () => {
    expect(CAPS).toContain('ALREADY attaches a loan installment to the');
  });
});

describe('a loan with no lending company keeps the old behaviour, and says so', () => {
  it('never drops a null-company loan from the company filter on the list', () => {
    expect(OPERATIONS).toContain('(p_llc_id is null or l.llc_id = p_llc_id or l.llc_id is null)');
  });

  it('the column stays nullable — no existing loan gets a guessed company', () => {
    expect(code(LIFECYCLE)).not.toMatch(/staff_loan[\s\S]{0,200}alter column llc_id set not null/i);
  });
});

describe('changing the installment amount never rewrites history', () => {
  it('updates one column and nothing else', () => {
    const fn = OPERATIONS.slice(
      OPERATIONS.indexOf('FUNCTION public.staff_loan_set_installment'),
      OPERATIONS.indexOf('-- 4. RECORD AN OUTSIDE CASH PAYMENT'),
    );
    expect(fn).toContain('set installment_amount = p_new_amount');
    // The three things a rewrite of history would have to touch.
    expect(code(fn)).not.toMatch(/update\s+staff_loan_installment/i);
    expect(code(fn)).not.toMatch(/delete\s+from\s+staff_loan_installment/i);
    expect(code(fn)).not.toMatch(/set[\s\S]{0,80}installments_paid\s*=/i);
    expect(code(fn)).not.toMatch(/set[\s\S]{0,80}balance_remaining\s*=/i);
  });

  it('keeps the previous figure, which survives nowhere else', () => {
    expect(OPERATIONS).toContain("to_char(v.installment_amount, 'FM999999990.00')");
  });

  it('no lifecycle operation updates or deletes an installment row', () => {
    expect(code(OPERATIONS)).not.toMatch(/update\s+staff_loan_installment/i);
    expect(code(OPERATIONS)).not.toMatch(/delete\s+from\s+staff_loan_installment/i);
  });
});

describe('an outside cash payment keeps the balance consistent', () => {
  it('refuses more than is owed', () => {
    expect(OPERATIONS).toContain('is more than the balance');
  });

  it('reduces the balance by exactly the amount', () => {
    expect(OPERATIONS).toContain('v_new_balance := v.balance_remaining - p_amount;');
  });

  it('does NOT move the installment counter — no payout was involved', () => {
    const fn = OPERATIONS.slice(
      OPERATIONS.indexOf('FUNCTION public.staff_loan_record_cash_payment'),
      OPERATIONS.indexOf('-- 5. WRITE OFF'),
    );
    expect(code(fn)).not.toMatch(/installments_paid/);
  });

  it('closes the loan only when the balance reaches exactly zero', () => {
    expect(OPERATIONS).toContain("case when v_new_balance = 0 then 'paid' else v.status end");
  });
});

describe('the three legacy staff_loan_payment rows are never counted', () => {
  it('classifies them rather than deleting them', () => {
    expect(LIFECYCLE).toContain("SET kind = 'legacy_deduction'");
    expect(LIFECYCLE).toContain('counts_toward_balance = false');
  });

  it('bounds the reclassification so a later real payment is untouched', () => {
    expect(LIFECYCLE).toContain("created_at < timestamptz '2026-09-05 00:00:00-07'");
  });

  it('every balance reads the flag rather than assuming', () => {
    expect((OPERATIONS.match(/p\.counts_toward_balance/g) || []).length).toBeGreaterThanOrEqual(3);
  });
});

describe('every change records who made it', () => {
  it('writes an event for each of the five operations plus creation', () => {
    for (const type of ['created', 'paused', 'resumed', 'installment_changed',
      'cash_payment_recorded', 'written_off']) {
      expect(OPERATIONS).toContain(`'${type}'`);
    }
  });

  it('records the actor from auth.uid(), not from a client-supplied name', () => {
    expect((OPERATIONS.match(/insert into staff_loan_event[\s\S]{0,400}?auth\.uid\(\)/g) || []).length)
      .toBeGreaterThanOrEqual(6);
  });

  it('the trail cannot be edited from the screen that produces it', () => {
    expect(LIFECYCLE).toContain('REVOKE INSERT, UPDATE, DELETE ON public.staff_loan_event');
  });

  it('reconstructs a created event for the four hand-typed loans with a NULL actor', () => {
    expect(LIFECYCLE).toContain('created directly in SQL before');
    expect(LIFECYCLE).toContain("SELECT l.id, 'created', NULL");
  });
});

// These pin the 2026-09-05 migration text. The gate itself was later moved to
// can_run_payout() by 20261012013412_outstanding_payouts_role_check (Part 2);
// see outstandingPayoutsRoleCheck.test.js.
describe('every write is behind the same gate as the payout runs', () => {
  it('refuses anyone without finance access', () => {
    expect(OPERATIONS).toContain('Not authorized to change worker loans');
    expect(OPERATIONS).toContain('public.has_finance_access()');
  });

  it('every operation asserts it', () => {
    expect((OPERATIONS.match(/perform public\.assert_loan_write_access\(\);/g) || []).length).toBe(6);
  });
});

describe('voiding a payment makes the restored debt collectable again', () => {
  // The live function tested for status = 'paid_off', a value nothing in this
  // database ever writes. The branch never fired, so voiding the payment that
  // cleared a loan restored the balance and left the loan 'paid' — and only an
  // 'active' loan is ever deducted. The debt came back and stopped collecting.
  it('replaces the branch that never fired', () => {
    expect(CAPS).toContain("'status = CASE WHEN status = ''paid_off'' THEN ''active'' ELSE status END,'");
    expect(CAPS).toContain(
      "'status = CASE WHEN status = ''paid'' AND balance_remaining + v_inst_amount > 0 THEN ''active'' ELSE status END,'");
  });

  it('does not reopen a loan somebody deliberately wrote off', () => {
    expect(CAPS).toMatch(/A loan somebody deliberately wrote off stays written\s*--\s*off/);
  });
});

describe('a deduction is linked to the payout run it came out of', () => {
  it('the close records the batch', () => {
    expect(CAPS).toContain('period_end, amount, batch_id, notes)');
    expect(CAPS).toContain('b.period_end, rec.amount, p_batch_id,');
  });

  it('historical rows are left unlinked rather than guessed', () => {
    expect(LIFECYCLE).toContain('DELIBERATELY NOT guessed');
  });
});

describe('the schema reload is issued after every DDL migration', () => {
  it.each([
    ['lifecycle', LIFECYCLE],
    ['operations', OPERATIONS],
    ['caps', CAPS],
  ])('%s', (_name, sql) => {
    expect(sql.trimEnd().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
  });
});

describe('the migrations do not collide with what is already applied', () => {
  const TAKEN = [
    '20260905120000_payroll_adjustment_service_date.sql',
    '20260905120100_payout_preview_supplemental_lines.sql',
    '20260905120200_payout_entry_adjustment_lines.sql',
  ];

  it('the three timestamps #749 took are not reused', () => {
    // The three this work adds — not 20260902130100_staff_loan_llc_id.sql,
    // which is already on main and named the lending-company column, and not
    // the 2026090508xxxx files recovered from the ledger in #806, which carry
    // the same names at the versions the direct applies recorded.
    const named = fs.readdirSync(MIGRATIONS)
      .filter((f) => /_(staff_loan_lifecycle|staff_loan_operations|loan_deduction_caps)\.sql$/.test(f));
    const mine = named.filter((f) => /^20260905140[0-2]00_/.test(f));
    expect(mine.length).toBe(3);
    // Every file with one of these names, recovered ones included, stays off
    // #749's timestamps.
    for (const f of named) {
      const stamp = f.slice(0, 14);
      expect(TAKEN.some((t) => t.startsWith(stamp))).toBe(false);
    }
  });

  it('every timestamp #749 took still belongs to #749', () => {
    for (const f of TAKEN) {
      expect(fs.existsSync(path.join(MIGRATIONS, f))).toBe(true);
    }
  });
});

// ── The JS half ─────────────────────────────────────────────────────────────

const LOAN = {
  id: 'l1',
  llc_id: 'LLC-0007',
  llc_name: 'Legacy Senior Care LLC',
  status: 'active',
  original_principal: '1000.00',
  installment_amount: '500.00',
  total_installments: 2,
  installments_paid: 1,
  installment_rows: 1,
  installments_sum: '500.00',
  cash_payments_sum: '0',
  written_off_amount: null,
  balance_remaining: '500.00',
  expected_balance: '500.00',
  balance_matches: true,
  counter_matches: true,
  next_period_start: '2026-09-05',
  next_period_end: '2026-09-18',
  next_pay_date: '2026-09-25',
  next_deduction: '500.00',
};

describe('money is exact', () => {
  it('formats a decimal string without going through a float', () => {
    expect(formatMoney('1234567.5')).toBe('$1,234,567.50');
    expect(formatMoney('0')).toBe('$0.00');
    expect(formatMoney('-40.5')).toBe('-$40.50');
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney('not a number')).toBe('—');
  });

  it('adds without the drift a float sum would introduce', () => {
    // 0.1 + 0.2 !== 0.3 in IEEE-754. It does here.
    expect(sumMoney(['0.10', '0.20'])).toBe('0.30');
    expect(sumMoney(['1000.00', '2500.00', '400.55'])).toBe('3900.55');
    expect(sumMoney([])).toBe('0.00');
    expect(sumMoney(['12.34', null, 'nonsense'])).toBe('12.34');
  });

  it('subtracts and compares exactly', () => {
    expect(subtractMoney('1000.00', '600.00')).toBe('400.00');
    expect(compareMoney('400.00', '400')).toBe(0);
    expect(compareMoney('400.01', '400.00')).toBe(1);
    expect(toCents('19.99')).toBe(1999n);
  });
});

describe('the screen states what does not add up rather than picking a winner', () => {
  it('says nothing when everything agrees', () => {
    expect(loanDiscrepancies(LOAN)).toEqual([]);
    expect(isReconciled(LOAN)).toBe(true);
  });

  it('names the counter disagreement without deciding which side is right', () => {
    const [d] = loanDiscrepancies({ ...LOAN, counter_matches: false, installments_paid: 3, installment_rows: 0 });
    expect(d.severity).toBe('error');
    expect(d.detail).toContain('3 installments taken');
    expect(d.detail).toContain('0 installment rows');
    // The engine reads the balance, so the operator is pointed at the bank.
    expect(d.detail).toContain('check which one matches the bank');
  });

  it('shows both balances when they disagree, and says which one will be used', () => {
    const found = loanDiscrepancies({
      ...LOAN, balance_matches: false, expected_balance: '400.00', balance_remaining: '500.00',
    }).find((d) => d.key === 'balance');
    expect(found.detail).toContain('$400.00');
    expect(found.detail).toContain('$500.00');
    expect(found.detail).toContain('will deduct against the stored figure');
  });

  it('calls a missing lending company an error, not a nicety', () => {
    const found = loanDiscrepancies({ ...LOAN, llc_id: null }).find((d) => d.key === 'no-lending-company');
    expect(found.severity).toBe('error');
    expect(found.detail).toContain('1099');
  });

  it('surfaces a pause with its reason', () => {
    const found = loanDiscrepancies({ ...LOAN, status: 'paused', pause_reason: 'Unpaid leave' })
      .find((d) => d.key === 'paused');
    expect(found.severity).toBe('warning');
    expect(found.detail).toContain('Unpaid leave');
  });

  it('spots a plan that does not cover the advance', () => {
    const short = plannedShortfall({
      installment_amount: '200.00', total_installments: 4, original_principal: '1000.00',
    });
    expect(short.title).toBe('The plan does not cover the advance');
    expect(short.detail).toContain('$800.00');
  });

  it('spots a plan that would collect too much, and says the cap saves it', () => {
    const over = plannedShortfall({
      installment_amount: '500.00', total_installments: 3, original_principal: '1000.00',
    });
    expect(over.title).toBe('The plan collects more than was advanced');
    expect(over.detail).toContain('capped at the balance still owed');
  });

  it('says nothing when the plan is exact', () => {
    expect(plannedShortfall(LOAN)).toBeNull();
  });
});

describe('what the next payout will take', () => {
  it('names the amount, the pay date and the period', () => {
    expect(nextDeductionSentence(LOAN)).toBe('$500.00 on the 09/25/26 pay date (09/05/26–09/18/26)');
  });

  it('a paused loan says so instead of naming a date', () => {
    expect(nextDeductionSentence({ ...LOAN, status: 'paused' })).toContain('Paused');
  });

  it('a written-off loan collects nothing further', () => {
    expect(nextDeductionSentence({ ...LOAN, status: 'written_off' })).toContain('nothing further');
  });

  it('is honest when no period is scheduled', () => {
    expect(nextDeductionSentence({ ...LOAN, next_period_start: null }))
      .toBe('No pay period is scheduled to deduct from yet.');
  });
});

describe('list totals', () => {
  const rows = [
    LOAN,
    { ...LOAN, id: 'l2', balance_remaining: '400.00', original_principal: '1000.00', status: 'paused' },
    { ...LOAN, id: 'l3', balance_remaining: '0.00', original_principal: '2500.00', status: 'paid', llc_id: null },
  ];

  it('sums outstanding and advanced exactly', () => {
    const t = loanListTotals(rows);
    expect(t.outstanding).toBe('900.00');
    expect(t.advanced).toBe('4500.00');
    expect(t.count).toBe(3);
    expect(t.paused).toBe(1);
  });

  it('counts the rows a person has to look at', () => {
    expect(loanListTotals(rows).needsAttention).toBe(1); // the one with no lending company
  });
});

describe('small helpers', () => {
  it('only an active loan with a balance is deducting', () => {
    expect(isDeducting(LOAN)).toBe(true);
    expect(isDeducting({ ...LOAN, status: 'paused' })).toBe(false);
    expect(isDeducting({ ...LOAN, balance_remaining: '0.00' })).toBe(false);
  });

  it('repaid to date is principal less the balance the engine reads', () => {
    expect(repaidToDate(LOAN)).toBe('500.00');
  });

  it('formats an ISO date without constructing a JS Date', () => {
    // new Date('2026-09-05') is midnight UTC, which is 09/04 in Los Angeles.
    expect(shortDate('2026-09-05')).toBe('09/05/26');
  });

  it('names a legacy row for what it is', () => {
    expect(scheduleRowLabel('legacy_deduction')).toBe('Legacy record — not counted');
  });
});
