// ============================================================================
// A payroll adjustment carries a DATE, and the office can write to three
// periods at once.
//
// ── WHAT WAS WRONG ──────────────────────────────────────────────────────────
// staff_payroll_adjustment was period-level only. "Lyft/Uber ride — $26.96"
// against a fortnight names no ride and no day, so nobody can check it, and a
// Contractor Payment Statement cannot line it up against the days worked.
//
// And the form offered CURRENT and NEXT. Payout lands the FRIDAY AFTER a period
// ends, so on any Monday the office also needs LAST — and a receipt that turns
// up three weeks late needs a period older than that.
//
// ── WHAT THESE TESTS ARE ────────────────────────────────────────────────────
// The validators and the write path are JavaScript and are exercised for real.
// The column, the CHECK constraint and the RPC live in Postgres and this repo's
// suite has no Postgres, so those are STRUCTURAL assertions over the migration
// — each one naming the mistake it prevents. They cannot execute the SQL.
// ============================================================================
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const created = [];
const rpcCalls = [];
let rpcResult = { data: { ok: true }, error: null };

vi.mock('@/api/base44Client', () => ({
  base44: {
    entities: {
      StaffPayrollAdjustment: {
        create: (row) => { created.push(row); return Promise.resolve({ id: 'adj-1', ...row }); },
        filter: () => Promise.resolve([]),
      },
      PayPeriod: { list: () => Promise.resolve(PAY_PERIODS) },
      LlcSender: { list: () => Promise.resolve(LLC_SENDERS) },
    },
  },
}));
vi.mock('@/lib/supabaseClient', () => ({
  supabase: {
    rpc: (name, args) => { rpcCalls.push({ name, args }); return Promise.resolve(rpcResult); },
  },
}));

import {
  BACKDATE_REASONS,
  backdateReasonLabel,
  backdateReasonRequiresNote,
  createAdjustment,
  createExtraDaysPayout,
  getAdjustmentPeriods,
  getLlcLabelMap,
  llcLookupRange,
  payoutOutlook,
  requiresBackdateReason,
  serviceDateError,
  serviceDateLabel,
} from '@/lib/payrollAdjustments';

const PAY_PERIODS = [
  { id: 'p1', period_start: '2026-07-25', period_end: '2026-08-07' },
  { id: 'p2', period_start: '2026-08-08', period_end: '2026-08-21' },
  { id: 'p3', period_start: '2026-08-22', period_end: '2026-09-04' },
  { id: 'p4', period_start: '2026-09-05', period_end: '2026-09-18' },
  { id: 'p5', period_start: '2026-09-19', period_end: '2026-10-02' },
];
const LLC_SENDERS = [
  { llc_id: 'LLC-0001', display_name: 'Abounding Peace' },
  { llc_id: 'LLC-0006', display_name: 'Golden Residence' },
];

const LAST = { slot: 'last', period_start: '2026-08-22', period_end: '2026-09-04', runs_started: 1 };
const CURRENT = { slot: 'current', period_start: '2026-09-05', period_end: '2026-09-18', runs_started: 0 };
const NEXT = { slot: 'next', period_start: '2026-09-19', period_end: '2026-10-02', runs_started: 0 };

const base = (over = {}) => ({
  staffId: 'staff-1',
  llcId: 'LLC-0001',
  type: 'deduction',
  amount: 26.96,
  reason: 'lyft_uber_ride',
  note: '',
  period: CURRENT,
  approvedBy: 'Troy',
  ...over,
});

beforeEach(() => {
  created.length = 0;
  rpcCalls.length = 0;
  rpcResult = { data: { ok: true, adjustment_id: 'adj-9' }, error: null };
});

// ── PART 1 — the date ───────────────────────────────────────────────────────

describe('serviceDateError — a day outside its period is refused', () => {
  it('refuses a date after the period ends', () => {
    // The case this exists for: the fortnight closed on the 4th and somebody
    // dates the ride the 8th. The row would be attributed to a period the ride
    // did not happen in, and the CHECK constraint would refuse it with a
    // constraint name nobody can act on.
    const msg = serviceDateError('2026-09-20', CURRENT);
    expect(msg).toMatch(/outside the pay period/i);
    expect(msg).toContain('9/5');
    expect(msg).toContain('9/18');
  });

  it('refuses a date before the period starts', () => {
    expect(serviceDateError('2026-09-04', CURRENT)).toMatch(/outside the pay period/i);
  });

  it('accepts both boundaries — the first and last day are inside', () => {
    expect(serviceDateError('2026-09-05', CURRENT)).toBe(null);
    expect(serviceDateError('2026-09-18', CURRENT)).toBe(null);
  });

  it('accepts a blank date — service_date is nullable on purpose', () => {
    expect(serviceDateError('', CURRENT)).toBe(null);
    expect(serviceDateError(null, CURRENT)).toBe(null);
    expect(serviceDateError(undefined, CURRENT)).toBe(null);
  });

  it('refuses something that is not a date at all', () => {
    expect(serviceDateError('last tuesday', CURRENT)).toMatch(/as a date/i);
  });

  it('asks for a period before judging a date', () => {
    expect(serviceDateError('2026-09-08', null)).toMatch(/pay period/i);
  });
});

describe('createAdjustment — the date reaches the table, or the write is refused', () => {
  it('sends service_date when one is given', async () => {
    await createAdjustment(base({ serviceDate: '2026-09-08' }));
    expect(created).toHaveLength(1);
    expect(created[0].service_date).toBe('2026-09-08');
  });

  it('sends NULL, never a guess, when no date is given', async () => {
    // 30 rows on file have no date. Backfilling one — the period start, the
    // created_at, the midpoint — would be inventing a fact about paid money.
    await createAdjustment(base());
    expect(created[0].service_date).toBe(null);
  });

  it('a null service_date changes nothing else about the row', async () => {
    await createAdjustment(base());
    const row = created[0];
    expect(row.adjustment_type).toBe('deduction');
    expect(row.amount).toBe(-26.96);
    expect(row.period_start).toBe('2026-09-05');
    expect(row.period_end).toBe('2026-09-18');
    expect(row.description).toBe('Lyft/Uber ride');
    // Still derived by the database, still never sent from here.
    expect('taxable_1099' in row).toBe(false);
  });

  it('refuses a date outside the period before it reaches Postgres', async () => {
    await expect(createAdjustment(base({ serviceDate: '2026-10-01' })))
      .rejects.toThrow(/outside the pay period/i);
    expect(created).toHaveLength(0);
  });
});

describe('createExtraDaysPayout — the day path carries the date too', () => {
  it('passes p_service_date to the RPC', async () => {
    await createExtraDaysPayout({
      staffId: 'staff-1', llcId: 'LLC-0001', days: 2, note: 'Weekend off',
      period: CURRENT, serviceDate: '2026-09-12',
    });
    expect(rpcCalls[0].name).toBe('create_extra_days_payout');
    expect(rpcCalls[0].args.p_service_date).toBe('2026-09-12');
  });

  it('passes null rather than an empty string when no day is given', async () => {
    await createExtraDaysPayout({
      staffId: 'staff-1', llcId: 'LLC-0001', days: 2, note: 'Weekend off', period: CURRENT,
    });
    expect(rpcCalls[0].args.p_service_date).toBe(null);
  });

  it('refuses a date outside the period without calling the RPC', async () => {
    const res = await createExtraDaysPayout({
      staffId: 'staff-1', llcId: 'LLC-0001', days: 2, note: 'Weekend off',
      period: CURRENT, serviceDate: '2026-08-30',
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/outside the pay period/i);
    expect(rpcCalls).toHaveLength(0);
  });

  // The whole reason the day path exists: the seats that authorise these
  // payouts may not see a pay rate, and nothing here may compute one.
  it('still sends days and never an amount', async () => {
    await createExtraDaysPayout({
      staffId: 'staff-1', llcId: 'LLC-0001', days: 2, note: 'Weekend off', period: CURRENT,
    });
    expect(rpcCalls[0].args.p_days).toBe(2);
    expect(Object.keys(rpcCalls[0].args)).not.toContain('p_amount');
    expect(Object.keys(rpcCalls[0].args)).not.toContain('p_rate');
  });
});

describe('serviceDateLabel', () => {
  it('prints the day the string says, not the day the browser is in', () => {
    // A YYYY-MM-DD parsed as UTC and rendered in a Pacific browser slides to
    // the day before. Every date in this system is a calendar date.
    expect(serviceDateLabel('2026-09-08')).toBe('Sep 8');
    expect(serviceDateLabel('2026-01-01')).toBe('Jan 1');
    expect(serviceDateLabel(null)).toBe('');
  });
});

// ── PART 2 — the write window ───────────────────────────────────────────────

describe('the three-period window', () => {
  it('reads last, current and next from the server, and does not invent them', async () => {
    rpcResult = { data: [LAST, CURRENT, NEXT], error: null };
    const w = await getAdjustmentPeriods();
    expect(rpcCalls[0].name).toBe('get_adjustment_period_window');
    expect(w.last.period_start).toBe('2026-08-22');
    expect(w.current.period_start).toBe('2026-09-05');
    expect(w.next.period_start).toBe('2026-09-19');
    expect(w.all).toHaveLength(PAY_PERIODS.length);
  });

  it('reports no current period rather than guessing one', async () => {
    // current_open_pay_period() returning nothing is a real condition the
    // office has to fix. Picking "the most recent period that has started"
    // would pin money to a window no batch runs for.
    rpcResult = { data: [], error: null };
    const w = await getAdjustmentPeriods();
    expect(w.current).toBe(null);
    expect(w.last).toBe(null);
    expect(w.next).toBe(null);
  });
});

const WIN = { last: LAST, current: CURRENT, next: NEXT };

describe('requiresBackdateReason — where the window ends', () => {
  it('does not fire for last, current or next', () => {
    // All three are ordinary writes. Payout lands the FRIDAY AFTER a period
    // ends, so all three are live at once and demanding a reason for the last
    // one would put a dialog in front of the most common entry of the week.
    expect(requiresBackdateReason(LAST, WIN)).toBe(false);
    expect(requiresBackdateReason(CURRENT, WIN)).toBe(false);
    expect(requiresBackdateReason(NEXT, WIN)).toBe(false);
  });

  it('fires for anything older than last', () => {
    expect(requiresBackdateReason(
      { period_start: '2026-08-08', period_end: '2026-08-21' }, WIN,
    )).toBe(true);
  });

  it('falls back to current when there is no last period on file', () => {
    expect(requiresBackdateReason(
      { period_start: '2026-08-22', period_end: '2026-09-04' }, { current: CURRENT },
    )).toBe(true);
  });

  it('says no when there is nothing to compare against', () => {
    expect(requiresBackdateReason(null, WIN)).toBe(false);
    expect(requiresBackdateReason(CURRENT, {})).toBe(false);
  });
});

describe('payoutOutlook — what actually happens to the money', () => {
  it('current joins the payout being drafted now', () => {
    expect(payoutOutlook(CURRENT, WIN)).toBe('normal');
  });

  it('next is held back on purpose', () => {
    expect(payoutOutlook(NEXT, WIN)).toBe('prestaged');
  });

  it('last still joins its own run while that run has not been built', () => {
    expect(payoutOutlook({ ...LAST, runs_started: 0 }, { ...WIN, last: { ...LAST, runs_started: 0 } }))
      .toBe('joins_open_run');
  });

  it('last becomes a supplemental once its payout has been built', () => {
    // This is the case the brief names: the run is out, so nothing will carry
    // the adjustment and it has to surface on the CURRENT preview instead.
    expect(payoutOutlook({ ...LAST, runs_started: 2 }, WIN)).toBe('supplemental');
  });

  it('anything older is always a supplemental', () => {
    // runs_started is only known for the three window slots. Telling somebody
    // a July adjustment "will join that period's payout" would be a promise
    // nothing keeps.
    expect(payoutOutlook({ period_start: '2026-07-25', period_end: '2026-08-07' }, WIN))
      .toBe('supplemental');
  });
});

describe('backdating takes a reason, and the reason travels with the money', () => {
  const OLD = { period_start: '2026-08-08', period_end: '2026-08-21' };

  it('refuses a backdated adjustment with no reason', async () => {
    await expect(createAdjustment(base({ period: OLD, backdated: true })))
      .rejects.toThrow(/why this is being filed/i);
    expect(created).toHaveLength(0);
  });

  it('refuses "Other" with no description', async () => {
    await expect(createAdjustment(base({
      period: OLD, backdated: true, backdateReason: 'other', backdateNote: '   ',
    }))).rejects.toThrow(/needs a description/i);
    expect(created).toHaveLength(0);
  });

  it('writes the reason onto the description, where every screen already looks', async () => {
    await createAdjustment(base({
      period: OLD, backdated: true, backdateReason: 'late_receipt',
    }));
    expect(created[0].description).toBe(
      'Lyft/Uber ride [Backdated to 2026-08-08–2026-08-21: Receipt or invoice arrived late]',
    );
    // The period written is the one the money BELONGS to, not today's.
    expect(created[0].period_start).toBe('2026-08-08');
  });

  it('uses the typed description when the reason is Other', async () => {
    await createAdjustment(base({
      period: OLD, backdated: true, backdateReason: 'other',
      backdateNote: 'Found in the glovebox',
    }));
    expect(created[0].description).toContain('Found in the glovebox');
  });

  it('leaves an in-window adjustment description untouched', async () => {
    await createAdjustment(base());
    expect(created[0].description).toBe('Lyft/Uber ride');
    expect(created[0].description).not.toMatch(/backdated/i);
  });

  it('carries the reason into the day path through the note', async () => {
    await createExtraDaysPayout({
      staffId: 'staff-1', llcId: 'LLC-0001', days: 1, note: 'Covered two homes',
      period: OLD, backdated: true, backdateReason: 'missed_entry',
    });
    expect(rpcCalls[0].args.p_note).toContain('Covered two homes');
    expect(rpcCalls[0].args.p_note).toContain('Missed when the period was open');
  });

  it('every reason has a label, and only Other needs free text', () => {
    expect(BACKDATE_REASONS.length).toBeGreaterThan(1);
    BACKDATE_REASONS.forEach(r => expect(backdateReasonLabel(r.value)).toBeTruthy());
    const needText = BACKDATE_REASONS.filter(r => backdateReasonRequiresNote(r.value));
    expect(needText.map(r => r.value)).toEqual(['other']);
  });
});

describe('llcLookupRange — the picker follows the period actually chosen', () => {
  it('spans the whole window when the selection is inside it', () => {
    expect(llcLookupRange({ last: LAST, current: CURRENT, next: NEXT, selected: CURRENT }))
      .toEqual({ from: '2026-08-22', to: '2026-10-02' });
  });

  it('stretches back when an older period is chosen', () => {
    // Backdating into July has to offer the companies they worked in JULY.
    // Offering only this fortnight's companies would make a legitimate
    // adjustment unfileable.
    expect(llcLookupRange({
      last: LAST, current: CURRENT, next: NEXT,
      selected: { period_start: '2026-07-25', period_end: '2026-08-07' },
    })).toEqual({ from: '2026-07-25', to: '2026-10-02' });
  });

  it('returns nothing when there is no period at all', () => {
    expect(llcLookupRange({})).toBe(null);
  });
});

describe('getLlcLabelMap — no bare LLC code in front of an office user', () => {
  it('maps codes to the names the rest of the payroll screens use', async () => {
    const map = await getLlcLabelMap();
    expect(map['LLC-0001']).toBe('Abounding Peace');
    expect(map['LLC-0006']).toBe('Golden Residence');
  });
});

// ── The migration ───────────────────────────────────────────────────────────

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
const SQL = read('20260905120000_payroll_adjustment_service_date.sql');
// The prose carries quotations of old code and names of tables this change
// deliberately leaves alone, so a "must not appear" assertion strips it first.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

describe('the migration adds a date without touching the rows already there', () => {
  it('adds service_date NULLABLE', () => {
    expect(SQL).toMatch(/ADD COLUMN IF NOT EXISTS service_date date;/);
    expect(code(SQL)).not.toMatch(/service_date date NOT NULL/i);
  });

  it('backfills nothing — 30 rows have no date and a guessed one is a lie', () => {
    expect(code(SQL)).not.toMatch(/UPDATE\s+public\.staff_payroll_adjustment/i);
    expect(code(SQL)).not.toMatch(/SET\s+service_date\s*=/i);
  });

  it('constrains the date to its period, NULL-tolerantly so no existing row can violate it', () => {
    expect(SQL).toContain('CHECK (service_date IS NULL');
    expect(SQL).toContain('service_date >= period_start AND service_date <= period_end');
    // A NOT VALID constraint would mean the rule is not actually enforced on
    // the rows it was added for. It is not needed: every row has NULL.
    expect(code(SQL)).not.toMatch(/NOT VALID/i);
  });

  it('indexes it ALONGSIDE staff_id, which is how it is always read', () => {
    expect(SQL).toMatch(/CREATE INDEX IF NOT EXISTS idx_spa_staff_service_date\s*\n?\s*ON public\.staff_payroll_adjustment \(staff_id, service_date\)/);
  });
});

describe('the write window is derived, not redefined', () => {
  it('builds "current" from current_open_pay_period() and nothing else', () => {
    expect(SQL).toContain('FROM current_open_pay_period() c');
    // A second definition of "today's period" is how two screens start
    // disagreeing about which fortnight it is.
    expect(code(SQL)).not.toMatch(/BETWEEN pp\.period_start AND pp\.period_end/i);
  });

  it('READS last and next out of pay_period instead of adding 14 days', () => {
    expect(SQL).toContain('WHERE pp.period_end < cur.period_start');
    expect(SQL).toContain('WHERE pp.period_start > cur.period_end');
    expect(code(SQL)).not.toMatch(/interval\s+'14 days'/i);
  });

  it('returns exactly the three slots', () => {
    expect(SQL).toContain("'current'::text AS slot");
    expect(SQL).toContain("'last'");
    expect(SQL).toContain("'next'");
  });

  it('counts runs already started so the form can warn, and does not block on it', () => {
    expect(SQL).toContain('runs_started int');
    expect(code(SQL)).not.toMatch(/RAISE EXCEPTION[^;]*period/i);
  });
});

describe('create_extra_days_payout is REPLACED, not overloaded', () => {
  it('drops the old seven-argument signature explicitly', () => {
    // CREATE OR REPLACE with a changed argument list makes an OVERLOAD, and
    // then a call with named arguments becomes ambiguous.
    expect(SQL).toContain(
      'DROP FUNCTION IF EXISTS public.create_extra_days_payout(uuid, text, numeric, text, date, date, text);',
    );
  });

  it('appends p_service_date with a default, so existing callers are unaffected', () => {
    expect(SQL).toMatch(/p_service_date date DEFAULT NULL::date/);
  });

  it('validates the date in words rather than letting the CHECK raise', () => {
    expect(SQL).toContain('is outside the pay period');
  });

  it('writes service_date on the inserted row', () => {
    expect(SQL).toMatch(/period_start, period_end, applied, approved_by, service_date/);
  });

  it('re-issues the grant the DROP took away, and keeps anon off a money write', () => {
    expect(SQL).toMatch(/REVOKE EXECUTE ON FUNCTION public\.create_extra_days_payout[\s\S]*FROM public, anon;/);
    expect(SQL).toMatch(/GRANT EXECUTE ON FUNCTION public\.create_extra_days_payout[\s\S]*TO authenticated, service_role;/);
  });

  it('reloads PostgREST so the new argument is callable', () => {
    expect(SQL).toContain("NOTIFY pgrst, 'reload schema'");
  });
});
