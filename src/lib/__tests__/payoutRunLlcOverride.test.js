import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// get_period_payout_preview has always resolved the paying company as
// coalesce(staff.payout_llc_override, facility.llc_id). generate_disbursement_
// batch — which builds the run payout_run_open opens — read facility.llc_id
// alone, in both passes, for the grouping AND for the p_llc_id filter.
//
// So the Vita Bella draft run for 2026-08-22 → 2026-09-04 carried Sera and
// Timoci Nakalevu's $4,290 on Vita Bella's books while the preview one screen
// away showed Golden Legacy paying them. The run is the one that writes.
//
// The rule lives in Postgres and this repo's suite has no Postgres, so these
// are STRUCTURAL assertions over the migration: each pins a clause and names
// the defect it prevents. They cannot execute the SQL. The migration itself was
// compiled against a real PostgreSQL 16 before it was committed.

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');

const FIX = read('20260904130000_payout_run_llc_override_and_discard.sql');
const PREVIEW = read('20260904120100_payout_preview_confirmed_semantics.sql');

// SQL line comments quote the OLD buggy code by design, so a "must not appear"
// assertion has to be about the CODE.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

// The body of one CREATE FUNCTION, bounded by its own dollar-quote tag, so an
// assertion about one function cannot be satisfied by a clause somewhere else
// in the file — including the one-off DO block at the bottom, which is the last
// thing in it and issues DELETEs of its own.
function functionBody(sql, name) {
  const start = sql.indexOf(`FUNCTION public.${name}(`);
  expect(start, `${name} must exist`).toBeGreaterThanOrEqual(0);
  const tag = /AS (\$[A-Za-z_]*\$)/.exec(sql.slice(start));
  expect(tag, `${name} must have a dollar-quoted body`).toBeTruthy();
  const bodyStart = start + tag.index + tag[0].length;
  const end = sql.indexOf(`${tag[1]};`, bodyStart);
  expect(end, `${name}'s body must be closed`).toBeGreaterThan(bodyStart);
  return sql.slice(start, end);
}

describe('the paying company is one expression, not two', () => {
  it('states it once, exactly as the preview inlines it', () => {
    expect(FIX).toContain('CREATE OR REPLACE FUNCTION public.payout_paying_llc(');
    expect(FIX).toContain('SELECT coalesce(st.payout_llc_override, f.llc_id)');
    // …and that is the same text the preview uses, so the two cannot drift.
    expect(PREVIEW).toContain('coalesce(st.payout_llc_override, f.llc_id)');
  });

  it('resolves NULL rather than guessing when the home is unknown', () => {
    const fn = functionBody(FIX, 'payout_paying_llc');
    expect(fn).toContain('FROM facility f');
    expect(fn).toContain('LEFT JOIN staff st ON st.id = p_staff_id');
    // No COALESCE onto a literal anywhere — an invented 'UNASSIGNED' is how a
    // payment lands on a company nobody chose.
    expect(code(fn)).not.toMatch(/coalesce\([^)]*'[A-Z]/i);
  });

  it('never joins staff_role_assignment', () => {
    // That table carries duplicate active rows for ten people. Joining it here
    // would fan out every day row behind the LLC lookup.
    expect(functionBody(FIX, 'payout_paying_llc')).not.toContain('staff_role_assignment');
  });
});

describe('the run builder groups by the company that actually pays', () => {
  const fn = functionBody(FIX, 'generate_disbursement_batch');

  it('resolves the LLC through payout_paying_llc in BOTH passes', () => {
    const hits = fn.match(/v_llc := public\.payout_paying_llc\(rec\.staff_id, rec\.facility_id\);/g) || [];
    expect(hits.length, 'PASS 1 (daily) and PASS 2 (monthly)').toBe(2);
  });

  it('no longer reads facility.llc_id into the paying company', () => {
    // The defect, verbatim: `select f.llc_id, f.name into v_llc, v_facname`.
    expect(code(fn)).not.toMatch(/into\s+v_llc\s*,\s*v_facname/i);
    expect(code(fn)).not.toMatch(/select\s+f\.llc_id[^;]*into\s+v_llc/i);
  });

  it('filters on the override-aware company, which is the whole fix', () => {
    // v_llc is now the overridden company, so this line is what moves Sera
    // Nakalevu's Vita Bella days onto the Golden Legacy run.
    const hits = fn.match(/if p_llc_id is not null and coalesce\(v_llc,''\) <> p_llc_id then continue; end if;/g) || [];
    expect(hits.length).toBe(2);
  });

  it('does not change how days are counted', () => {
    // Whether an unconfirmed day should pay at all is a separate decision. PASS
    // 1 still reads approved timecards only, and still sums pay_days.
    expect(fn).toContain("where t.status='approved' and t.is_time_off=false and coalesce(t.pay_code,'regular')='regular'");
    expect(fn).toContain('sum(coalesce(t.pay_days, 1.0))::numeric as days');
  });

  it('does not change the gross, the net, or the adjustment matching', () => {
    expect(fn).toContain('v_gross := round(coalesce(v_rate,0) * rec.days, 2);');
    expect(fn).toContain('net_disbursement  = round(gross_disbursement + v_adj_sum, 2)');
    expect(fn).toContain('and a.llc_id   = arec.llc');
  });
});

describe('the two remaining bare facility.llc_id fallbacks', () => {
  it('mark_disbursement_entry_paid resolves its last resort through the helper', () => {
    const fn = functionBody(FIX, 'mark_disbursement_entry_paid');
    expect(fn).toContain('v_facility_llc := public.payout_paying_llc(v_entry.staff_id, v_entry.facility_id);');
    expect(fn).toContain('v_llc := COALESCE(v_entry.llc_id, v_batch.llc_id, v_facility_llc);');
    // The defect: SELECT f.llc_id INTO v_facility_llc FROM facility f ...
    expect(code(fn)).not.toMatch(/SELECT\s+f\.llc_id\s+INTO\s+v_facility_llc/i);
  });

  it('mark_disbursement_entry_paid changes NOTHING about writing the payment', () => {
    // The brief allows the LLC-resolution fix and nothing else. These are the
    // lines that move money; every one of them is carried over verbatim.
    const fn = functionBody(FIX, 'mark_disbursement_entry_paid');
    expect(fn).toContain('v_amount := v_entry.net_disbursement;');
    expect(fn).toContain("RAISE EXCEPTION 'Net payout is % — there is nothing to pay', COALESCE(v_amount, 0);");
    expect(fn).toContain('INSERT INTO check_register');
    expect(fn).toContain('INSERT INTO contractor_payment');
    expect(fn).toContain("RAISE EXCEPTION 'A live check needs its check number';");
    // matched_bank_transaction_id is the matcher's, and stays untouched.
    expect(fn).not.toContain('matched_bank_transaction_id');
  });

  it('get_payout_run_entries resolves bank accounts through the helper, twice', () => {
    const fn = functionBody(FIX, 'get_payout_run_entries');
    const hits = fn.match(/public\.payout_paying_llc\(de\.staff_id, de\.facility_id\)/g) || [];
    expect(hits.length, 'the account list, and the default account').toBe(2);
    expect(code(fn)).not.toContain('COALESCE(de.llc_id, db.llc_id, f.llc_id)');
  });

  it('get_payout_run_entries keeps every column, in order', () => {
    // PayoutRunDetail reads these by name and the payout dialog reads
    // bank_accounts. A reorder or a rename is a silently blank column.
    const sig = FIX.slice(
      FIX.indexOf('FUNCTION public.get_payout_run_entries(p_batch_id uuid)'),
      FIX.indexOf(') LANGUAGE plpgsql STABLE SECURITY DEFINER'),
    );
    const cols = [
      'entry_id', 'staff_id', 'staff_name', 'facility_name', 'llc_id', 'llc_name',
      'pay_basis', 'rate', 'days_worked', 'gross_disbursement', 'adjustments_total',
      'net_disbursement', 'default_method', 'payment_method', 'paid_date',
      'payment_reference', 'payment_status', 'payment_note', 'paid_at', 'paid_by_name',
      'vendor_id', 'vendor_name', 'facility_id', 'voided_at', 'voided_reason',
      'reissued_from_entry_id', 'check_register_id', 'check_number', 'check_status',
      'contractor_payment_id', 'bank_account_id', 'bank_account_label', 'bank_accounts',
    ];
    let cursor = -1;
    for (const c of cols) {
      const at = sig.indexOf(`  ${c} `);
      expect(at, `${c} must still be in the result, in order`).toBeGreaterThan(cursor);
      cursor = at;
    }
  });
});

describe('the functions that were already right are not touched', () => {
  it('does not redefine payout_run_mark_paid, payout_run_close or get_payout_runs', () => {
    // payout_run_mark_paid resolves no LLC at all — it delegates. payout_run_
    // close works from the batch's own llc_id and from get_period_loan_
    // attachment, which reads the preview. get_payout_runs already wrote the
    // coalesce in its pending-timecard CTE.
    for (const fn of ['payout_run_mark_paid', 'payout_run_close', 'get_payout_runs',
                      'payout_run_open', 'payout_run_approve']) {
      expect(code(FIX), `${fn} must not be redefined here`)
        .not.toMatch(new RegExp(`FUNCTION public\\.${fn}\\(`));
    }
  });

  it('does not redefine or call record_contractor_payment / void_contractor_payment', () => {
    // They were correct (#731). The only place either name appears in this file
    // is a COMMENT explaining that an approved run unwinds through the void
    // path — never a definition, and never a call.
    for (const fn of ['record_contractor_payment', 'void_contractor_payment']) {
      expect(code(FIX)).not.toMatch(new RegExp(`FUNCTION public\\.${fn}\\(`));
      expect(code(FIX)).not.toMatch(new RegExp(`(SELECT|PERFORM|:=)[^;\\n]*public\\.${fn}\\(`, 'i'));
    }
  });

  it('touches no billing function', () => {
    for (const fn of ['generate_invoices_for_profile', 'claim_invoice_number',
                      'activate_resident', 'compute_admission_catchup',
                      'generate_admission_catchup_for_profile']) {
      expect(FIX, `${fn} is a protected billing path`).not.toContain(fn);
    }
  });
});

describe('a draft can finally be thrown away', () => {
  const fn = functionBody(FIX, 'payout_run_discard');

  it('is dry-run by default', () => {
    expect(FIX).toContain('p_dry_run  boolean DEFAULT true');
    expect(fn).toContain('IF p_dry_run THEN');
    // The dry run returns before any write.
    expect(fn.indexOf('IF p_dry_run THEN')).toBeLessThan(fn.indexOf('DELETE FROM disbursement_entry'));
  });

  it('refuses anything that is not a draft', () => {
    expect(fn).toContain("IF b.status IS DISTINCT FROM 'draft' THEN");
    // …and points at the path that DOES know how to unwind a paid run.
    expect(fn).toContain('Unwind a % run through the void path on each payment instead.');
  });

  it('refuses a draft anybody has been paid out of, and names them', () => {
    expect(fn).toContain("COALESCE(e.payment_status, 'pending') <> 'pending'");
    expect(fn).toContain('OR e.paid_at IS NOT NULL');
    expect(fn).toContain('OR e.check_register_id IS NOT NULL');
    expect(fn).toContain('OR e.contractor_payment_id IS NOT NULL');
    expect(fn).toContain('This draft already has recorded payments (%)');
  });

  it('requires a typed reason and writes it to the audit trail', () => {
    expect(fn).toContain("RAISE EXCEPTION 'Discarding a draft needs a reason';");
    // The batch row is gone afterwards, so audit_log is the only place left.
    expect(fn).toContain('INSERT INTO public.audit_log (');
    expect(fn).toContain("'payout_run_discard', 'disbursement_batch'");
  });

  it('deletes the entries and the batch, and nothing else', () => {
    expect(fn).toContain('DELETE FROM disbursement_entry WHERE batch_id = p_batch_id;');
    expect(fn).toContain('DELETE FROM disbursement_batch WHERE id = p_batch_id;');
    // No other DELETE anywhere in the function.
    expect((code(fn).match(/DELETE FROM/g) || []).length).toBe(2);
    // No timecard, loan or ledger write.
    expect(code(fn)).not.toMatch(/UPDATE\s+timecard/i);
    expect(code(fn)).not.toMatch(/UPDATE\s+staff_loan\b/i);
    expect(code(fn)).not.toMatch(/(UPDATE|DELETE FROM)\s+(check_register|contractor_payment|staff_loan_installment)/i);
  });

  it('PROVES it left the timecards and the loan installments alone', () => {
    // Counted before and after, and a mismatch raises — which rolls the whole
    // discard back rather than reporting a number nobody checks.
    expect(fn).toContain('INTO v_tc_before');
    expect(fn).toContain('INTO v_tc_after');
    expect(fn).toContain('IF v_tc_after <> v_tc_before THEN');
    expect(fn).toContain('INTO v_inst_before');
    expect(fn).toContain('INTO v_inst_after');
    expect(fn).toContain('IF v_inst_after <> v_inst_before THEN');
    // The count is taken over the company that actually PAYS, or it would be
    // counting a different set of workers than the run does.
    expect(fn).toContain('AND public.payout_paying_llc(t.staff_id, t.facility_id) = b.llc_id');
  });

  it('hands back exactly the adjustments THIS batch consumed', () => {
    // generate_disbursement_batch applies adjustments at BUILD time. Deleting
    // the batch and leaving them applied would strand them against an id that
    // no longer exists — they would never be payable to anyone again.
    expect(fn).toContain('WHERE a.applied_batch_id = p_batch_id AND a.applied;');
    expect(fn).toContain('SET applied = false, applied_at = NULL, applied_batch_id = NULL');
    expect(fn).toContain('WHERE id = ANY(v_adj_ids);');
    // Reported, never silent.
    expect(fn).toContain("'adjustments_to_hand_back'");
    expect(fn).toContain("'adjustments_handed_back'");
  });

  it('is gated on the same tier as every other payout-run write', () => {
    expect(fn).toContain('PERFORM public.assert_payout_run_access();');
    expect(FIX).toContain('REVOKE EXECUTE ON FUNCTION public.payout_run_discard(uuid, text, boolean) FROM public, anon;');
    expect(FIX).toContain('GRANT EXECUTE ON FUNCTION public.payout_run_discard(uuid, text, boolean) TO authenticated, service_role;');
  });
});

describe('the one-off that clears the broken Vita Bella draft', () => {
  const block = FIX.slice(FIX.indexOf('DO $discard$'), FIX.indexOf('$discard$;'));

  it('is scoped to the one period', () => {
    expect(block).toContain("b.period_start = DATE '2026-08-22'");
    expect(block).toContain("b.period_end   = DATE '2026-09-04'");
  });

  it('deletes DRAFTS ONLY — never an approved, paid, closed or legacy run', () => {
    expect(block).toContain("b.status = 'draft'");
    expect(block).toContain('b.approved_at IS NULL');
    expect(block).toContain('b.approved_by IS NULL');
    expect(block).toContain('b.closed_at   IS NULL');
    expect(block).toContain('b.closed_by   IS NULL');
    // No status list, no <>, no IN — one status and only one.
    expect(code(block)).not.toMatch(/status\s+in\s*\(/i);
    expect(code(block)).not.toMatch(/status\s*<>/i);
  });

  it('excludes any run with a payment or a settled timecard against it', () => {
    expect(block).toContain("COALESCE(e.payment_status, 'pending') <> 'pending'");
    expect(block).toContain('OR e.check_register_id IS NOT NULL');
    expect(block).toContain('WHERE t.disbursement_batch_id = b.id');
  });

  it('asserts the approved-timecard count is unchanged, and rolls back if not', () => {
    expect(block).toContain('IF v_tc_after <> v_tc_before THEN');
    expect(block).toContain('Rolled back.');
  });

  it('records why, in the same append-only place the function does', () => {
    expect(block).toContain('INSERT INTO public.audit_log (');
    expect(block).toContain("'payout_run_discard', 'disbursement_batch'");
  });
});
