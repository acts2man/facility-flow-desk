import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_NAV_ITEMS as NAV_ITEMS } from '../navConfig';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// The suite has no Postgres. The behavioural proof of the ACH-inference
// migration runs against a throwaway cluster (scripts/verify-ach-inference-sql.sh,
// supabase/tests/ach_inference/02_behaviour.sql). These are the structural
// properties that would be invisible in a screenshot and are the whole point:
//
//   1. the write is a TRIGGER on contractor_payment, so both live writers —
//      record_contractor_payment and mark_disbursement_entry_paid — are
//      covered without either money function being re-emitted or patched;
//   2. it fires only on a LIVE ACH ('payments_ui' / 'batch', status 'recorded'),
//      never on a backfill;
//   3. it never writes staff.payment_method, never touches another company,
//      and never invents bank details;
//   4. the void REVERTS rather than DELETES, so sync_ach_enrollment_to_task
//      sees an active→not-active UPDATE and reopens the gap alert.

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const FILE = '20260907120000_ach_enrollment_inferred_from_payment.sql';
const SQL = fs.readFileSync(path.join(MIGRATIONS, FILE), 'utf8');
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');
const CODE = code(SQL);

function functionBody(name) {
  const start = SQL.indexOf(`FUNCTION public.${name}(`);
  expect(start, `${name} must exist`).toBeGreaterThanOrEqual(0);
  const next = SQL.indexOf('CREATE OR REPLACE FUNCTION', start + 1);
  return code(SQL.slice(start, next === -1 ? SQL.length : next));
}

describe('the ACH-inference migration', () => {
  it('is later than the last applied migration and ends with the schema reload', () => {
    expect(FILE > '20260905140200_loan_deduction_caps.sql').toBe(true);
    expect(SQL.trimEnd().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
  });

  it('is a trigger on contractor_payment, and re-emits no money function', () => {
    expect(CODE).toMatch(/CREATE TRIGGER trg_contractor_payment_infer_ach_enrollment\s+AFTER INSERT ON public\.contractor_payment/);
    expect(CODE).toMatch(/CREATE TRIGGER trg_contractor_payment_void_reverts_inferred_ach\s+AFTER UPDATE OF status ON public\.contractor_payment/);
    for (const fn of [
      'record_contractor_payment', 'void_contractor_payment', 'mark_disbursement_entry_paid',
      'payout_run_mark_paid', 'payout_run_close', 'get_period_loan_attachment',
      'get_period_payout_preview', 'check_ach_enrollment_gaps', 'sync_ach_enrollment_to_task',
    ]) {
      expect(CODE, `${fn} must not be redefined`).not.toMatch(new RegExp(`FUNCTION public\\.${fn}\\(`));
    }
  });

  it('fires only on a LIVE ACH that was actually recorded', () => {
    const body = functionBody('tg_contractor_payment_infer_ach_enrollment');
    expect(body).toContain("NEW.method IS DISTINCT FROM 'ach'");
    expect(body).toContain("NEW.status IS DISTINCT FROM 'recorded'");
    expect(body).toContain("COALESCE(NEW.source, 'manual') NOT IN ('payments_ui', 'batch')");
  });

  it('creates or promotes for THAT company only, and leaves an active row alone', () => {
    const body = functionBody('tg_contractor_payment_infer_ach_enrollment');
    expect(body).toMatch(/WHERE staff_id = NEW\.staff_id AND llc_id = NEW\.llc_id/);
    expect(body).toMatch(/IF v_found AND e\.status = 'active' THEN\s+RETURN NEW;/);
    expect(body).toContain("INSERT INTO staff_llc_ach_enrollment (staff_id, llc_id, status, approved_on, notes)");
    // Only the pair's own row is ever updated.
    expect(body).toMatch(/UPDATE staff_llc_ach_enrollment[\s\S]*?WHERE id = e\.id/);
  });

  it('stamps approved_on and a note naming the reference, and invents no bank details', () => {
    const body = functionBody('tg_contractor_payment_infer_ach_enrollment');
    expect(body).toContain('approved_on = COALESCE(approved_on, NEW.pay_date)');
    expect(body).toContain("COALESCE(NEW.reference, 'with no reference')");
    expect(body).toContain('[ach-inferred payment=%s prior=%s]');
    for (const col of ['account_last4', 'bank_name', 'payee_name_at_bank']) {
      expect(body, `${col} must not be written`).not.toMatch(new RegExp(`\\b${col}\\s*=`));
    }
  });

  it('never writes staff.payment_method — the per-worker default is a different fact', () => {
    expect(CODE).not.toMatch(/UPDATE\s+staff\b/i);
    expect(CODE).not.toMatch(/payment_method\s*=/);
  });

  it('never lets an enrolment write fail a payment', () => {
    for (const fn of ['tg_contractor_payment_infer_ach_enrollment', 'tg_contractor_payment_void_reverts_inferred_ach']) {
      expect(functionBody(fn)).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
    }
  });

  it('the void reverts an inferred-and-unused enrolment, and DELETEs nothing', () => {
    const body = functionBody('tg_contractor_payment_void_reverts_inferred_ach');
    expect(body).toContain("NEW.status IS DISTINCT FROM 'voided' OR COALESCE(OLD.status, '') = 'voided'");
    // Only a row this payment inferred.
    expect(body).toContain("v_marker := '[ach-inferred payment=' || NEW.id::text || ' prior='");
    expect(body).toContain('position(v_marker IN COALESCE(notes, \'\')) > 0');
    // Only when no other live ACH stands behind the pair.
    expect(body).toMatch(/c\.method\s+= 'ach'[\s\S]*c\.status\s+<> 'voided'[\s\S]*c\.id\s+<> NEW\.id/);
    expect(body).toMatch(/IF v_others > 0 THEN[\s\S]*?enrolment kept active/);
    // Back to pending or inactive; never gone.
    expect(body).toContain("CASE WHEN v_prior = 'pending' THEN 'pending' ELSE 'inactive' END");
    expect(CODE).not.toMatch(/DELETE\s+FROM/i);
    // Only the date the inference stamped is withdrawn.
    expect(body).toContain('approved_on = CASE WHEN approved_on = NEW.pay_date THEN NULL ELSE approved_on END');
  });
});

describe('Payments sits under Payroll, next to Payout Runs', () => {
  it('is in the Payroll group with its label and route unchanged', () => {
    const item = NAV_ITEMS.find((i) => i.path === '/payments');
    expect(item).toBeDefined();
    expect(item.group).toBe('Payroll');
    expect(item.label).toBe('Payments');
  });
  it('is adjacent to Payout Runs', () => {
    const payroll = NAV_ITEMS.filter((i) => i.group === 'Payroll').map((i) => i.path);
    const runs = payroll.indexOf('/payout-runs');
    const pay = payroll.indexOf('/payments');
    expect(runs).toBeGreaterThanOrEqual(0);
    expect(Math.abs(pay - runs)).toBe(1);
  });
  it('is no longer under Workforce', () => {
    expect(NAV_ITEMS.filter((i) => i.group === 'Workforce').map((i) => i.path)).not.toContain('/payments');
  });
});
