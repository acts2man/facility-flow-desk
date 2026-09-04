import { describe, it, expect } from 'vitest';
import {
  parseAmount, parseImportDate, normalizeMethod, nameKey,
  matchStaff, matchLlc, candidateGroups, buildImportPreview,
  resolveRow, summarize, groupKeyOf, ROW_STATUS,
} from '@/lib/paymentReconciliation';

const staff = [
  { id: 's1', first_name: 'Nina', last_name: 'Okafor', aka_names: null },
  { id: 's2', first_name: 'Donnovan', last_name: 'Williams', aka_names: ['Snr'] },
  { id: 's3', first_name: 'Donovan', last_name: 'Williams', aka_names: ['Jr', 'Dillion'] },
  { id: 's4', first_name: 'John', last_name: 'Conteh', aka_names: [] },
];

const llcs = [
  { llc_id: 'LLC-0005', name: 'Golden Residence Senior Care LLC', dba_name: 'Golden Residence Senior Care' },
  { llc_id: 'LLC-0012', name: 'Vita Bella Elderly Care LLC', dba_name: null },
];

const groups = [
  { staff_id: 's1', llc_id: 'LLC-0005', period_start: '2026-08-08', period_end: '2026-08-21', days_count: 14, estimated: 2240 },
  { staff_id: 's4', llc_id: 'LLC-0012', period_start: '2026-08-08', period_end: '2026-08-21', days_count: 14, estimated: 2240 },
  { staff_id: 's4', llc_id: 'LLC-0012', period_start: '2026-07-25', period_end: '2026-08-07', days_count: 4, estimated: 640 },
];

describe('parseAmount', () => {
  it('reads the shapes a bank statement actually uses', () => {
    expect(parseAmount('$2,240.00')).toBe(2240);
    expect(parseAmount('2240')).toBe(2240);
    expect(parseAmount(' 640.50 ')).toBe(640.5);
    expect(parseAmount('(160.00)')).toBe(-160);
  });
  it('refuses anything that is not a number rather than importing a zero', () => {
    expect(parseAmount('n/a')).toBeNull();
    expect(parseAmount('')).toBeNull();
    expect(parseAmount(null)).toBeNull();
  });
});

describe('parseImportDate', () => {
  it('keeps a calendar date a calendar date', () => {
    expect(parseImportDate('2026-08-28')).toBe('2026-08-28');
    expect(parseImportDate('8/28/2026')).toBe('2026-08-28');
    expect(parseImportDate('08-28-2026')).toBe('2026-08-28');
    expect(parseImportDate('8/28/26')).toBe('2026-08-28');
  });

  // The bug this guards: `new Date('2026-08-28')` is UTC midnight, which is
  // Aug 27 in Los Angeles. A pay date that slides a day lands the payment in
  // the wrong period. See CLAUDE.md §3.10.
  it('does not shift the day for a Pacific-time reader', () => {
    expect(parseImportDate('2026-01-01')).toBe('2026-01-01');
    expect(parseImportDate('2026-12-31')).toBe('2026-12-31');
  });

  it('reports an unparseable date instead of guessing one', () => {
    expect(parseImportDate('last Tuesday')).toBeNull();
    expect(parseImportDate('')).toBeNull();
    expect(parseImportDate('13/45/2026')).toBeNull();
  });
});

describe('normalizeMethod', () => {
  it('maps bank vocabulary onto the ledger vocabulary', () => {
    expect(normalizeMethod('ACH')).toBe('ach');
    expect(normalizeMethod('Direct Deposit')).toBe('ach');
    expect(normalizeMethod('live check')).toBe('check');
    expect(normalizeMethod('Check')).toBe('check');
    expect(normalizeMethod('Zelle')).toBe('zelle');
    expect(normalizeMethod('CASH')).toBe('cash');
  });
  it('falls back to other rather than rejecting a payment that happened', () => {
    expect(normalizeMethod('carrier pigeon')).toBe('other');
    expect(normalizeMethod('')).toBe('other');
  });
});

describe('matchStaff', () => {
  it('matches a full name in either order, ignoring case and punctuation', () => {
    expect(matchStaff('Nina Okafor', staff).map((s) => s.id)).toEqual(['s1']);
    expect(matchStaff('okafor, nina', staff).map((s) => s.id)).toEqual(['s1']);
    expect(matchStaff('  NINA   OKAFOR ', staff).map((s) => s.id)).toEqual(['s1']);
  });

  // Two people, nearly the same name, different rates at different homes.
  // Confusing them is a payroll error, so an alias is what tells them apart.
  it('uses aka names to separate two people with near-identical names', () => {
    expect(matchStaff('Dillion Williams', staff).map((s) => s.id)).toEqual(['s3']);
    expect(matchStaff('Snr Williams', staff).map((s) => s.id)).toEqual(['s2']);
  });

  it('returns nothing for a name it does not know, rather than a near miss', () => {
    expect(matchStaff('Nina Okafo', staff)).toEqual([]);
    expect(matchStaff('N. Okafor', staff)).toEqual([]);
    expect(matchStaff('', staff)).toEqual([]);
  });
});

describe('matchLlc', () => {
  it('matches the registered name and the trading name', () => {
    expect(matchLlc('Golden Residence Senior Care LLC', llcs).map((l) => l.llc_id)).toEqual(['LLC-0005']);
    expect(matchLlc('Golden Residence Senior Care', llcs).map((l) => l.llc_id)).toEqual(['LLC-0005']);
  });
  it('tolerates a missing entity suffix on either side', () => {
    expect(matchLlc('Vita Bella Elderly Care', llcs).map((l) => l.llc_id)).toEqual(['LLC-0012']);
  });
  it('returns nothing for an unknown company', () => {
    expect(matchLlc('Some Other Home', llcs)).toEqual([]);
  });
});

describe('candidateGroups', () => {
  // John Conteh's 08/08–08/21 Vita Bella payout legitimately went out as two
  // checks. The amount is a hint about which period a payment settles, never a
  // decision — both stay on offer.
  it('offers the closest-amount period first but keeps every candidate', () => {
    const c = candidateGroups('s4', 'LLC-0012', 640, groups);
    expect(c).toHaveLength(2);
    expect(c[0].period_start).toBe('2026-07-25');
  });
  it('is empty for a worker with nothing unreconciled at that company', () => {
    expect(candidateGroups('s1', 'LLC-0012', 100, groups)).toEqual([]);
  });
});

describe('buildImportPreview', () => {
  const build = (rows) => buildImportPreview({ rows, staffList: staff, llcList: llcs, groups });

  it('matches a clean row against exactly one worker, company and period', () => {
    const [row] = build([{
      pay_date: '2026-08-28', worker_name: 'Nina Okafor',
      llc_name: 'Golden Residence Senior Care', amount: '2,240.00',
      method: 'check', reference: '2185',
    }]);
    expect(row.status).toBe(ROW_STATUS.MATCHED);
    expect(row.staffId).toBe('s1');
    expect(row.llcId).toBe('LLC-0005');
    expect(row.groupKey).toBe(groupKeyOf(groups[0]));
    expect(row.amount).toBe(2240);
    expect(row.payDate).toBe('2026-08-28');
    expect(row.method).toBe('check');
    expect(row.reference).toBe('2185');
  });

  it('asks the operator which period, when a worker has two open at one company', () => {
    const [row] = build([{
      pay_date: '2026-08-28', worker_name: 'John Conteh',
      llc_name: 'Vita Bella Elderly Care', amount: '640', method: 'check', reference: '2185',
    }]);
    expect(row.status).toBe(ROW_STATUS.AMBIGUOUS);
    expect(row.groupChoices).toHaveLength(2);
    expect(row.problem).toMatch(/2 open periods/);
  });

  it('reports an unknown worker instead of picking the nearest one', () => {
    const [row] = build([{
      pay_date: '2026-08-28', worker_name: 'Nina Okafo',
      llc_name: 'Golden Residence Senior Care', amount: '2240', method: 'check', reference: '1',
    }]);
    expect(row.status).toBe(ROW_STATUS.UNMATCHED);
    expect(row.staffId).toBeNull();
    expect(row.problem).toMatch(/no worker matches/);
  });

  it('reports a worker who has nothing unreconciled at that company', () => {
    const [row] = build([{
      pay_date: '2026-08-28', worker_name: 'Nina Okafor',
      llc_name: 'Vita Bella Elderly Care', amount: '2240', method: 'check', reference: '1',
    }]);
    expect(row.status).toBe(ROW_STATUS.UNMATCHED);
    expect(row.problem).toMatch(/no unreconciled paid days/);
  });

  it('reports a bad amount or date rather than importing a zero', () => {
    const [bad] = build([{
      pay_date: 'sometime', worker_name: 'Nina Okafor',
      llc_name: 'Golden Residence Senior Care', amount: 'n/a', method: 'check', reference: '1',
    }]);
    expect(bad.status).toBe(ROW_STATUS.UNMATCHED);
    expect(bad.problem).toMatch(/not a number/);
    expect(bad.problem).toMatch(/not a date/);
  });

  it('numbers rows the way a spreadsheet does, so "row 7" means row 7', () => {
    const rows = build([
      { pay_date: '2026-08-28', worker_name: 'Nina Okafor', llc_name: 'Golden Residence Senior Care', amount: '2240', method: 'check', reference: '1' },
      { pay_date: '2026-08-28', worker_name: 'Nina Okafor', llc_name: 'Golden Residence Senior Care', amount: '2240', method: 'check', reference: '2' },
    ]);
    expect(rows.map((r) => r.lineNumber)).toEqual([2, 3]);
  });
});

describe('resolveRow', () => {
  it('becomes importable once the operator picks the period', () => {
    const [row] = buildImportPreview({
      rows: [{
        pay_date: '2026-08-28', worker_name: 'John Conteh',
        llc_name: 'Vita Bella Elderly Care', amount: '640', method: 'check', reference: '2185',
      }],
      staffList: staff, llcList: llcs, groups,
    });
    expect(row.status).toBe(ROW_STATUS.AMBIGUOUS);
    const picked = resolveRow(row, { groupKey: groupKeyOf(groups[1]) }, groups);
    expect(picked.status).toBe(ROW_STATUS.MATCHED);
    expect(picked.groupKey).toBe(groupKeyOf(groups[1]));
    expect(picked.problem).toBeNull();
  });

  it('drops a period selection that the new company makes impossible', () => {
    const row = {
      staffId: 's1', llcId: 'LLC-0005', amount: 2240,
      groupKey: groupKeyOf(groups[0]), status: ROW_STATUS.MATCHED, groupChoices: [],
    };
    const moved = resolveRow(row, { llcId: 'LLC-0012' }, groups);
    expect(moved.status).toBe(ROW_STATUS.UNMATCHED);
    expect(moved.groupKey).toBeNull();
  });
});

describe('summarize', () => {
  it('counts each bucket for the preview header', () => {
    const rows = [
      { status: ROW_STATUS.MATCHED }, { status: ROW_STATUS.MATCHED },
      { status: ROW_STATUS.AMBIGUOUS }, { status: ROW_STATUS.UNMATCHED },
    ];
    expect(summarize(rows)).toEqual({ matched: 2, ambiguous: 1, unmatched: 1, total: 4 });
  });
});

describe('nameKey', () => {
  it('normalizes the punctuation a statement sprinkles through names', () => {
    expect(nameKey("O'Brien,  Sean ")).toBe('obrien sean');
    expect(nameKey('  Nina   Okafor')).toBe('nina okafor');
  });
});
