// ============================================================================
// Deposit into another person's account — staff.payout_deposit_*.
//
// A worker whose pay is deposited into somebody else's account (Ratu Peceli
// Bainitabua → his wife Aliti Waqalala's account) had no sign of it on any
// payout screen; it lived in staff.notes. The bank payee reads as Aliti, which
// looks like a mis-payment. These tests pin:
//   • the sentence the payout screens show, word for word;
//   • the note and badge components (server-rendered, no DOM);
//   • the two Export CSV columns and that every CSV row stays the same width;
//   • the edit form's validation and "write only what changed" rule;
//   • the read fails soft, so the screens survive the columns not being live;
//   • nothing in this change touches 1099 attribution.
// The database half is proven in supabase/tests/payout_deposit_holder.
// ============================================================================
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

// PaymentContextNotes imports ui/input, whose utils read `window` at load.
vi.hoisted(() => {
  if (typeof globalThis.window === 'undefined') {
    const win = {};
    win.self = win; win.top = win;
    globalThis.window = win;
  }
});

const sb = vi.hoisted(() => ({ calls: [], results: [] }));
vi.mock('@/lib/supabaseClient', () => {
  // A chainable stub: every builder method returns the builder; awaiting it
  // yields the next queued result.
  const builder = () => {
    const b = {};
    for (const m of ['select', 'not', 'eq', 'in', 'order']) {
      b[m] = (...args) => { sb.calls.push([m, ...args]); return b; };
    }
    b.then = (res, rej) => Promise.resolve(sb.results.shift() || { data: [], error: null }).then(res, rej);
    return b;
  };
  return { supabase: { from: (t) => { sb.calls.push(['from', t]); return builder(); } } };
});

import {
  depositHolderExplanation, depositHolderMap, depositHolderCsvCells, DEPOSIT_CSV_HEADERS,
} from '@/lib/paymentDecisions';
import { DepositHolderNote, DepositHolderBadge } from '@/components/payments/PaymentContextNotes';
import { getStaffDepositHolders } from '@/lib/paymentsData';
import { depositFormFrom, depositFormError, depositFieldsPatch } from '@/lib/staffDepositHolder';
import { PAY_RATE_STRIP_COLUMNS } from '@/lib/payRateVisibility';

const RATU = '9551b24d-2049-4183-9e54-69e2eede6577';
const ALITI = 'adde6b48-9e35-4e8e-8a3b-41646a7855fb';
const read = (p) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
const code = (src) => src.replace(/^\s*(--|\/\/).*$/gm, '');

describe('the sentence on the payout screens', () => {
  it('says whose account, the last 4, the note, the payee, and that 1099 stays the worker\'s', () => {
    expect(depositHolderExplanation({
      workerName: 'Ratu Peceli Bainitabua', holderName: 'Aliti Waqalala', last4: '0932', note: 'owner-approved',
    })).toBe(
      "Pay into Aliti Waqalala's account ending 0932 (owner-approved). The bank payee will read Aliti Waqalala. "
      + "This is not a mis-payment. 1099 income stays Ratu's.",
    );
  });

  it('is null when there is no holder — everyone else has nothing to explain', () => {
    expect(depositHolderExplanation({ workerName: 'Ana Worker' })).toBeNull();
    expect(depositHolderExplanation({ workerName: 'Ana Worker', holderName: '  ', last4: '0932' })).toBeNull();
  });

  it('leaves out a missing note, and never prints a last 4 that is not 4 digits', () => {
    const s = depositHolderExplanation({ workerName: 'Ratu P', holderName: 'Aliti Waqalala', last4: '12345' });
    expect(s).toBe("Pay into Aliti Waqalala's account. The bank payee will read Aliti Waqalala. This is not a mis-payment. 1099 income stays Ratu's.");
    expect(s).not.toMatch(/12345|\(\)/);
  });
});

describe('depositHolderMap', () => {
  it('keeps only workers with a holder, keyed by worker id', () => {
    const m = depositHolderMap([
      { id: RATU, payout_deposit_holder_staff_id: ALITI, payout_deposit_account_last4: '0932', payout_deposit_note: 'owner-approved', holder_name: 'Aliti Waqalala' },
      { id: 'x', payout_deposit_holder_staff_id: null, payout_deposit_account_last4: '1111' },
    ]);
    expect([...m.keys()]).toEqual([RATU]);
    expect(m.get(RATU)).toEqual({ holderId: ALITI, holderName: 'Aliti Waqalala', last4: '0932', note: 'owner-approved' });
  });

  it('never falls silent when the holder\'s name could not be read', () => {
    const m = depositHolderMap([{ id: RATU, payout_deposit_holder_staff_id: ALITI }]);
    expect(m.get(RATU).holderName).toBe('another person (name not found)');
    expect(depositHolderExplanation({ workerName: 'Ratu', holderName: m.get(RATU).holderName })).toMatch(/^Pay into another person/);
  });
});

describe('Payout Preview note and badge', () => {
  const info = { holderId: ALITI, holderName: 'Aliti Waqalala', last4: '0932', note: 'owner-approved' };
  const text = depositHolderExplanation({ workerName: 'Ratu Peceli Bainitabua', ...info });

  it('renders the blue note with its heading and the full sentence', () => {
    const html = renderToStaticMarkup(<DepositHolderNote compact text={text} />);
    expect(html).toContain('data-deposit-holder-note');
    expect(html).toContain('text-sky-900');
    expect(html).toContain('Deposit into another person&#x27;s account.');
    expect(html).toContain('Pay into Aliti Waqalala&#x27;s account ending 0932 (owner-approved).');
    expect(html).toContain('1099 income stays Ratu&#x27;s.');
  });

  it('renders nothing for a worker without a holder', () => {
    expect(renderToStaticMarkup(<DepositHolderNote text={null} />)).toBe('');
    expect(renderToStaticMarkup(<DepositHolderBadge info={null} />)).toBe('');
  });

  it('badges the row with the last 4', () => {
    const html = renderToStaticMarkup(<DepositHolderBadge info={info} />);
    expect(html).toContain('data-deposit-holder-badge');
    expect(html).toContain('··0932');
    expect(html).toContain('Deposited into Aliti Waqalala&#x27;s account ending 0932');
  });

  it('the preview renders the note under the worker name and the badge beside it', () => {
    const src = read('src/components/scheduling/PayoutPreviewPanel.jsx');
    const nameCell = src.slice(src.indexOf('<span className="font-medium">{r.worker}</span>'), src.indexOf('{r.rate_missing && ('));
    expect(nameCell).toContain('<DepositHolderBadge info={deposit} />');
    expect(nameCell).toContain('<DepositHolderNote compact text={depositHolderExplanation(');
  });

  it('carries the note to Payout Runs, the Payments Outstanding tab, the statement card and both Record payment forms', () => {
    for (const f of [
      'src/components/payroll/PayoutRunDetail.jsx',
      'src/components/payroll/StaffPayoutRunsCard.jsx',
      'src/pages/Payments.jsx',
    ]) {
      const src = read(f);
      expect(src, f).toContain('getStaffDepositHolders');
      expect(src, f).toContain('<DepositHolderNote');
    }
    const dlg = read('src/components/payments/RecordPaymentDialog.jsx');
    // Ledger form + payout-run (Wells Fargo direct deposit / check) form, and
    // the payout-run confirm step next to the payee box.
    expect(dlg.match(/<DepositHolderNote /g)).toHaveLength(3);
    expect(dlg.match(/getStaffDepositHolders\(/g)).toHaveLength(2);
  });
});

describe('Export CSV', () => {
  it('adds holder name and last 4 as two named columns', () => {
    expect(DEPOSIT_CSV_HEADERS).toEqual(['Deposit Account Holder', 'Deposit Account Last 4']);
    expect(depositHolderCsvCells({ holderId: ALITI, holderName: 'Aliti Waqalala', last4: '0932' })).toEqual(['Aliti Waqalala', '0932']);
    expect(depositHolderCsvCells(undefined)).toEqual(['', '']);
    expect(depositHolderCsvCells({ holderId: ALITI, holderName: 'Aliti Waqalala', last4: null })).toEqual(['Aliti Waqalala', '']);
  });

  it('the preview export appends them to the header and to every row, keeping all rows the same width', () => {
    const src = read('src/components/scheduling/PayoutPreviewPanel.jsx');
    const exp = src.slice(src.indexOf('const handleExport'), src.indexOf('exportCSV({'));
    const headerList = exp.slice(exp.indexOf('const headers = ['), exp.indexOf('];', exp.indexOf('const headers = [')));
    const named = headerList.replace(/\/\/.*$/gm, '').match(/"[^"]+"/g);
    expect(headerList).toContain('...DEPOSIT_CSV_HEADERS');
    const width = named.length + DEPOSIT_CSV_HEADERS.length;
    expect(exp).toContain('...depositHolderCsvCells(depositHolders.get(r.out_staff_id || r.staff_id))');
    // Subtotal and grand-total rows: count the cells in the literal arrays.
    for (const marker of ['out.push([`${g.label} subtotal`', 'out.push(["GRAND TOTAL"']) {
      const at = exp.indexOf(marker);
      const lit = exp.slice(at + 'out.push(['.length, exp.indexOf(']);', at));
      expect(lit.split(',').length, marker).toBe(width);
    }
  });

  it('never exports a full account number — only the 4-digit last4 column exists', () => {
    const src = read('src/components/scheduling/PayoutPreviewPanel.jsx');
    expect(src).not.toMatch(/account_number|accountNumber/);
  });
});

describe('the staff edit form', () => {
  it('validates last 4: exactly 4 digits or empty', () => {
    expect(depositFormError({ holderId: ALITI, last4: '0932', note: '' }, RATU)).toBeNull();
    expect(depositFormError({ holderId: ALITI, last4: '', note: '' }, RATU)).toBeNull();
    expect(depositFormError({ holderId: ALITI, last4: '093', note: '' }, RATU)).toMatch(/exactly 4 digits/);
    expect(depositFormError({ holderId: ALITI, last4: '09321', note: '' }, RATU)).toMatch(/exactly 4 digits/);
    expect(depositFormError({ holderId: ALITI, last4: 'abcd', note: '' }, RATU)).toMatch(/exactly 4 digits/);
  });

  it('refuses the worker as their own holder, and a last 4 / note with no holder', () => {
    expect(depositFormError({ holderId: RATU, last4: '', note: '' }, RATU)).toMatch(/own deposit/);
    expect(depositFormError({ holderId: '', last4: '0932', note: '' }, RATU)).toMatch(/Choose whose account/);
    expect(depositFormError({ holderId: '', last4: '', note: 'x' }, RATU)).toMatch(/Choose whose account/);
    expect(depositFormError({ holderId: '', last4: '', note: '' }, RATU)).toBeNull();
  });

  it('writes nothing when nothing changed — so a save never blanks or names these columns', () => {
    const staff = { id: RATU, payout_deposit_holder_staff_id: ALITI, payout_deposit_account_last4: '0932', payout_deposit_note: 'owner-approved' };
    expect(depositFieldsPatch(staff, depositFormFrom(staff))).toEqual({});
    expect(depositFieldsPatch({ id: RATU }, depositFormFrom({ id: RATU }))).toEqual({});
    // A row read by a non-payroll viewer has the columns stripped: still nothing.
    expect(depositFieldsPatch(undefined, depositFormFrom(undefined))).toEqual({});
  });

  it('writes only the changed fields, empty as NULL', () => {
    expect(depositFieldsPatch({ id: RATU }, { holderId: ALITI, last4: '0932', note: ' owner-approved ' })).toEqual({
      payout_deposit_holder_staff_id: ALITI, payout_deposit_account_last4: '0932', payout_deposit_note: 'owner-approved',
    });
    const staff = { id: RATU, payout_deposit_holder_staff_id: ALITI, payout_deposit_account_last4: '0932', payout_deposit_note: 'n' };
    expect(depositFieldsPatch(staff, { holderId: ALITI, last4: '0932', note: '' })).toEqual({ payout_deposit_note: null });
    expect(depositFieldsPatch(staff, { holderId: '', last4: '', note: '' })).toEqual({
      payout_deposit_holder_staff_id: null, payout_deposit_account_last4: null, payout_deposit_note: null,
    });
  });

  it('the fields are payroll-only, warn about the bank payee, and block Save on an error', () => {
    const src = read('src/components/workforce/StaffFormDialog.jsx');
    const block = src.slice(src.indexOf('data-deposit-holder-fields') - 400, src.indexOf('Also add as Vendor — payroll-restricted'));
    expect(block).toContain('{showPayroll && (');
    expect(block).toContain('must match the payee set up at the bank');
    expect(src).toContain('const depositError = showPayroll ? depositFormError(');
    expect(src).toContain('!!depositError ||');
    expect(src).toMatch(/if \(showPayroll\) \{[\s\S]*?depositFieldsPatch\(staff, deposit\)/);
  });

  it('the three columns are stripped from staff reads for non-payroll viewers', () => {
    for (const c of ['payout_deposit_holder_staff_id', 'payout_deposit_account_last4', 'payout_deposit_note']) {
      expect(PAY_RATE_STRIP_COLUMNS.staff).toContain(c);
    }
  });
});

describe('getStaffDepositHolders', () => {
  beforeEach(() => { sb.calls.length = 0; sb.results.length = 0; });

  it('joins in the holder\'s name with a second read', async () => {
    sb.results.push(
      { data: [{ id: RATU, payout_deposit_holder_staff_id: ALITI, payout_deposit_account_last4: '0932', payout_deposit_note: 'owner-approved' }], error: null },
      { data: [{ id: ALITI, first_name: 'Aliti', last_name: 'Waqalala' }], error: null },
    );
    const rows = await getStaffDepositHolders(RATU);
    expect(rows).toEqual([{
      id: RATU, payout_deposit_holder_staff_id: ALITI, payout_deposit_account_last4: '0932',
      payout_deposit_note: 'owner-approved', holder_name: 'Aliti Waqalala',
    }]);
    expect(sb.calls).toContainEqual(['eq', 'id', RATU]);
    expect(sb.calls).toContainEqual(['in', 'id', [ALITI]]);
  });

  it('fails soft — a missing column (migration not live yet) reads as nobody', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sb.results.push({ data: null, error: { code: '42703', message: 'column staff.payout_deposit_holder_staff_id does not exist' } });
    await expect(getStaffDepositHolders()).resolves.toEqual([]);
    warn.mockRestore();
  });

  it('the existing payout reads do NOT name the new columns (they would break before the migration lands)', () => {
    const src = read('src/lib/paymentsData.js');
    const facts = src.slice(src.indexOf('export async function getStaffPayoutFacts'), src.indexOf('export async function getStaffOverrides'));
    expect(facts).not.toContain('payout_deposit');
    expect(read('src/lib/schedulingData.js')).not.toContain('payout_deposit');
  });
});

describe('1099 attribution is untouched', () => {
  const MIG = read('supabase/migrations/20261006204454_staff_payout_deposit_holder.sql');

  it('the migration only alters staff — no 1099 report, ledger, register or vendor change', () => {
    const c = code(MIG).toLowerCase();
    expect(c).not.toMatch(/get_form_1099_report|contractor_payment|check_register|alter table public\.vendor|create or replace function/);
    expect(c.match(/alter table public\.(\w+)/g).every((m) => m === 'alter table public.staff')).toBe(true);
    expect(c).not.toMatch(/\bupdate public\./);
  });

  it('the column comments say it changes where money is deposited, never 1099 attribution', () => {
    const comments = MIG.match(/comment on column[\s\S]*?;/g);
    expect(comments).toHaveLength(3);
    for (const cm of comments) expect(cm).toMatch(/WHERE money is deposited[\s\S]*1099 attribution/);
  });

  it('the CHECK allows exactly 4 digits or NULL', () => {
    expect(MIG).toContain("payout_deposit_account_last4 is null or payout_deposit_account_last4 ~ '^[0-9]{4}$'");
  });
});
