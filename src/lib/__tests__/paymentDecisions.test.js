import { describe, it, expect } from 'vitest';
import {
  LOAN_STATE, classifyLoansForPayment, loanSkipNote, composeNotes,
  adjustmentPeriodRelation, adjustmentPeriodLabel, partitionAdjustments,
  companiesForPeriod, overrideExplanation, overrideMap, homeList,
  nameTokens, comparePayeeName, payeeNotice,
  defaultLedgerMethod, defaultPayoutRunMethod, llcDisplayName, llcNamer,
  DUPLICATE_TONE, duplicateNotice, outstandingDaysFor,
  defaultBankAccount, bankAccountLabel, checkVerifyKey,
} from '../paymentDecisions';

// The live facts these defects were found on, 2026-09-07. Names are real
// because the sentences are the deliverable.
const PS = '2026-08-22';
const PE = '2026-09-04';
const LLCS = [
  { llc_id: 'LLC-0001', name: 'Abounding Peace LLC', dba_name: null },
  { llc_id: 'LLC-0004', name: 'Diana Garcia (Sole Proprietor)', dba_name: 'Golden Legacy Senior Care' },
  { llc_id: 'LLC-0006', name: 'Legacy Lane Senior Living LLC', dba_name: null },
  { llc_id: 'LLC-0007', name: 'Legacy Senior Care LLC', dba_name: null },
  { llc_id: 'LLC-0009', name: 'Loving Legacy Senior Care LLC', dba_name: null },
];
const nameFor = llcNamer(LLCS);

const sera = {
  id: 'loan-sera', staff_id: 'sera', llc_id: 'LLC-0004', status: 'active',
  installment_amount: 500, balance_remaining: 500, first_period_start: null, installments: [], created_at: '2026-08-01',
};
const isikeli = {
  id: 'loan-isi', staff_id: 'isi', llc_id: 'LLC-0006', status: 'active',
  installment_amount: 200, balance_remaining: 400, first_period_start: null, installments: [], created_at: '2026-08-01',
};

describe('checkVerifyKey — drives resetting the "verified against the physical check" checkbox', () => {
  it('is stable when nothing changes', () => {
    const a = checkVerifyKey({ checkNumber: '1401', payeeId: 'staff-1', amount: 500 });
    const b = checkVerifyKey({ checkNumber: '1401', payeeId: 'staff-1', amount: 500 });
    expect(a).toBe(b);
  });

  it('changes when the check number changes', () => {
    const a = checkVerifyKey({ checkNumber: '1401', payeeId: 'staff-1', amount: 500 });
    const b = checkVerifyKey({ checkNumber: '1402', payeeId: 'staff-1', amount: 500 });
    expect(a).not.toBe(b);
  });

  it('changes when the payee changes', () => {
    const a = checkVerifyKey({ checkNumber: '1401', payeeId: 'staff-1', amount: 500 });
    const b = checkVerifyKey({ checkNumber: '1401', payeeId: 'staff-2', amount: 500 });
    expect(a).not.toBe(b);
  });

  it('changes when the amount changes — the #1401 defect (wrong amount, same everything else)', () => {
    const a = checkVerifyKey({ checkNumber: '1401', payeeId: 'staff-1', amount: 500 });
    const b = checkVerifyKey({ checkNumber: '1401', payeeId: 'staff-1', amount: 550 });
    expect(a).not.toBe(b);
  });

  it('trims the check number and normalizes the amount, so cosmetic differences do not force an unnecessary re-verify', () => {
    const a = checkVerifyKey({ checkNumber: ' 1401 ', payeeId: 'staff-1', amount: 500 });
    const b = checkVerifyKey({ checkNumber: '1401', payeeId: 'staff-1', amount: '500.00' });
    expect(a).toBe(b);
  });

  it('tolerates missing inputs without throwing', () => {
    expect(() => checkVerifyKey({})).not.toThrow();
    expect(() => checkVerifyKey()).not.toThrow();
  });
});

describe('company names', () => {
  it('names the registered entity and its dba, never a bare code', () => {
    expect(llcDisplayName(LLCS[1])).toBe('Diana Garcia (Sole Proprietor), dba Golden Legacy Senior Care');
    expect(llcDisplayName(LLCS[0])).toBe('Abounding Peace LLC');
    expect(nameFor('LLC-0009')).toBe('Loving Legacy Senior Care LLC');
  });
  it('falls back to the code only when there is no row to name', () => {
    expect(nameFor('LLC-9999')).toBe('LLC-9999');
    expect(llcDisplayName(null, 'LLC-9999')).toBe('LLC-9999');
  });
});

describe('DEFECT 1 — the loan deduction is preselected, and a skipped one explains itself', () => {
  it('a loan that attaches at this company is preselected, capped at the balance, and its final installment says so', () => {
    const { attached, entries } = classifyLoansForPayment({
      loans: [sera],
      attachments: [{ loan_id: 'loan-sera', staff_id: 'sera', attached_llc_id: 'LLC-0004', amount: 500 }],
      llcId: 'LLC-0004', periodStart: PS, periodEnd: PE, llcLabelFor: nameFor,
    });
    expect(attached).not.toBeNull();
    expect(attached.state).toBe(LOAN_STATE.ATTACHES);
    expect(attached.amount).toBe(500);
    expect(attached.isFinal).toBe(true);
    expect(attached.message).toBe('Final installment — $500.00 closes the advance.');
    expect(entries).toHaveLength(1);
  });

  it('a mid-life loan shows the installment against what is still owed', () => {
    const { attached } = classifyLoansForPayment({
      loans: [isikeli],
      attachments: [{ loan_id: 'loan-isi', attached_llc_id: 'LLC-0006', amount: 200 }],
      llcId: 'LLC-0006', periodStart: PS, periodEnd: PE,
    });
    expect(attached.isFinal).toBe(false);
    expect(attached.message).toBe('$200.00 of $400.00 still owed.');
  });

  it('uses the amount get_period_loan_attachment computed, not the raw installment', () => {
    // The last installment of a $1,000 loan at $300 is $100 — the RPC caps it.
    const { attached } = classifyLoansForPayment({
      loans: [{ ...isikeli, installment_amount: 300, balance_remaining: 100 }],
      attachments: [{ loan_id: 'loan-isi', attached_llc_id: 'LLC-0006', amount: 100 }],
      llcId: 'LLC-0006', periodStart: PS, periodEnd: PE,
    });
    expect(attached.amount).toBe(100);
    expect(attached.isFinal).toBe(true);
  });

  it('a PAUSED loan is not preselected and says it is paused, with the reason', () => {
    const { attached, entries } = classifyLoansForPayment({
      loans: [{ ...sera, status: 'paused', paused_at: '2026-09-01T10:00:00Z', pause_reason: 'Owner said hold until October' }],
      attachments: [], llcId: 'LLC-0004', periodStart: PS, periodEnd: PE,
    });
    expect(attached).toBeNull();
    expect(entries[0].state).toBe(LOAN_STATE.PAUSED);
    expect(entries[0].message).toBe(
      'Paused on 09/01/2026 — Owner said hold until October. Nothing comes off until it is resumed on the Advances screen.',
    );
  });

  it('an installment ALREADY TAKEN for the period is not preselected and names the date and amount', () => {
    const { attached, entries } = classifyLoansForPayment({
      loans: [{ ...isikeli, installments: [{ period_start: PS, period_end: PE, taken_on: '2026-09-07', amount: 200 }] }],
      attachments: [], llcId: 'LLC-0006', periodStart: PS, periodEnd: PE,
    });
    expect(attached).toBeNull();
    expect(entries[0].state).toBe(LOAN_STATE.ALREADY_TAKEN);
    expect(entries[0].message).toBe('Already taken for this period — $200.00 on 09/07/2026.');
  });

  it('a loan whose first period is LATER is not preselected and names when repayments start', () => {
    const { attached, entries } = classifyLoansForPayment({
      loans: [{ ...sera, first_period_start: '2026-09-05', first_period_end: '2026-09-18' }],
      attachments: [], llcId: 'LLC-0004', periodStart: PS, periodEnd: PE,
    });
    expect(attached).toBeNull();
    expect(entries[0].state).toBe(LOAN_STATE.BEFORE_FIRST_PERIOD);
    expect(entries[0].message).toBe('Repayments start with the 09/05/2026 – 09/18/2026 period. Nothing is due on this one.');
  });

  it('a loan that attaches at ANOTHER company this period says which company', () => {
    // Pene Rokovada: lent by Legacy Senior Care, days at Legacy Lane and Vita Bella.
    const { attached, entries } = classifyLoansForPayment({
      loans: [{ ...sera, id: 'loan-pene', llc_id: 'LLC-0007' }],
      attachments: [{ loan_id: 'loan-pene', attached_llc_id: 'LLC-0006', amount: 500 }],
      llcId: 'LLC-0012', periodStart: PS, periodEnd: PE, llcLabelFor: nameFor,
    });
    expect(attached).toBeNull();
    expect(entries[0].state).toBe(LOAN_STATE.ATTACHES_ELSEWHERE);
    expect(entries[0].message).toBe(
      'Due this period, but it comes off the Legacy Lane Senior Living LLC payout, not this one.',
    );
  });

  it('a payment with NO period preselects nothing and says why', () => {
    const { attached, entries } = classifyLoansForPayment({
      loans: [sera], attachments: [], llcId: 'LLC-0004', periodStart: null, periodEnd: null,
    });
    expect(attached).toBeNull();
    expect(entries[0].state).toBe(LOAN_STATE.NO_PERIOD);
  });

  it('an active loan the close would not take (no days on the preview) says so rather than nothing', () => {
    const { attached, entries } = classifyLoansForPayment({
      loans: [sera], attachments: [], llcId: 'LLC-0004', periodStart: PS, periodEnd: PE,
    });
    expect(attached).toBeNull();
    expect(entries[0].state).toBe(LOAN_STATE.NOT_ON_PREVIEW);
    expect(entries[0].message).toMatch(/payout close would not take it/);
  });

  it('"no loan" is a different state from "skipped": closed loans produce no entries at all', () => {
    const { attached, entries } = classifyLoansForPayment({
      loans: [{ ...sera, status: 'paid', balance_remaining: 0 }, { ...isikeli, status: 'written_off' }],
      attachments: [], llcId: 'LLC-0004', periodStart: PS, periodEnd: PE,
    });
    expect(attached).toBeNull();
    expect(entries).toEqual([]);
  });

  it('the attaching loan sorts first when the worker has more than one', () => {
    const other = { ...isikeli, id: 'loan-old', created_at: '2026-07-01' };
    const { entries } = classifyLoansForPayment({
      loans: [other, sera],
      attachments: [{ loan_id: 'loan-sera', attached_llc_id: 'LLC-0004', amount: 500 }],
      llcId: 'LLC-0004', periodStart: PS, periodEnd: PE,
    });
    expect(entries.map((e) => e.loan.id)).toEqual(['loan-sera', 'loan-old']);
  });

  it('a skip needs a typed reason and lands on the payment note', () => {
    expect(loanSkipNote('   ')).toBe('');
    expect(loanSkipNote('Owner said take it next period')).toBe('Advance deduction skipped: Owner said take it next period');
    expect(composeNotes('Second check for the period', loanSkipNote('paid cash on 9/6')))
      .toBe('Second check for the period\nAdvance deduction skipped: paid cash on 9/6');
    expect(composeNotes('', '')).toBe('');
  });
});

describe('DEFECT 2 — only THIS period\'s adjustments preselect, and every line names its period', () => {
  // Torika Cowa's two rides, both reading "Lyft/Uber ride".
  const thisRide  = { id: 'a-22', period_start: PS, period_end: PE, llc_id: 'LLC-0009', amount: -22.92, adjustment_type: 'deduction', description: 'Lyft/Uber ride' };
  const laterRide = { id: 'a-20', period_start: '2026-09-05', period_end: '2026-09-18', llc_id: 'LLC-0004', amount: -20.91, adjustment_type: 'deduction', description: 'Lyft/Uber ride' };
  const olderRide = { id: 'a-11', period_start: '2026-07-11', period_end: '2026-07-24', llc_id: 'LLC-0005', amount: -11.95, adjustment_type: 'deduction', description: 'Lyft 7/12' };

  it('preselects the same-period line and leaves the others unchecked', () => {
    const { thisPeriod, otherPeriods, defaultIds } = partitionAdjustments([laterRide, thisRide, olderRide], PS, PE);
    expect(defaultIds).toEqual(['a-22']);
    expect(thisPeriod.map((a) => a.id)).toEqual(['a-22']);
    expect(otherPeriods.map((a) => a.id)).toEqual(['a-20', 'a-11']);
  });

  it('a future period\'s deduction never rides along on a past period\'s payment', () => {
    expect(adjustmentPeriodRelation(laterRide, PS, PE)).toBe('later_period');
    expect(partitionAdjustments([laterRide], PS, PE).defaultIds).toEqual([]);
  });

  it('every line names its own period, and says where it sits', () => {
    expect(adjustmentPeriodLabel(thisRide, PS, PE)).toBe('08/22/2026 – 09/04/2026 · this period');
    expect(adjustmentPeriodLabel(laterRide, PS, PE)).toBe('09/05/2026 – 09/18/2026 · a LATER period — not this payment\'s');
    expect(adjustmentPeriodLabel(olderRide, PS, PE)).toBe('07/11/2026 – 07/24/2026 · an earlier period');
  });

  it('a payment with no period preselects nothing — the operator chooses', () => {
    const { defaultIds, otherPeriods } = partitionAdjustments([thisRide, laterRide], null, null);
    expect(defaultIds).toEqual([]);
    expect(otherPeriods).toHaveLength(2);
    expect(adjustmentPeriodLabel(thisRide, null, null)).toBe('08/22/2026 – 09/04/2026 · this payment has no period');
  });
});

describe('DEFECT 3 — a worker owed by two companies never reads as settled after one payment', () => {
  const outstanding = [
    { staff_id: 'torika', llc_id: 'LLC-0009', llc_name: 'Loving Legacy Senior Care', period_start: PS, period_end: PE, days: 6, est_net: 937.08 },
    { staff_id: 'torika', llc_id: 'LLC-0009', llc_name: 'Loving Legacy Senior Care', period_start: '2026-09-05', period_end: '2026-09-18', days: 2, est_net: 320 },
    { staff_id: 'someone', llc_id: 'LLC-0004', llc_name: 'Golden Legacy Elderly Care', period_start: PS, period_end: PE, days: 3, est_net: 600 },
  ];
  const payments = [
    { id: 'p1', staff_id: 'torika', llc_id: 'LLC-0004', llc_name: 'Golden Legacy Elderly Care', period_start: PS, period_end: PE, pay_date: '2026-09-07', method: 'ach', reference: 'WF-090726-DG', net_amount: 939.09, status: 'recorded' },
    { id: 'p0', staff_id: 'torika', llc_id: 'LLC-0004', llc_name: 'Golden Legacy Elderly Care', period_start: PS, period_end: PE, pay_date: '2026-09-06', method: 'ach', reference: 'VOID', net_amount: 1, status: 'voided' },
  ];

  it('shows both companies: the recorded half AND the half still owed', () => {
    const r = companiesForPeriod({ outstanding, payments, staffId: 'torika', periodStart: PS, periodEnd: PE, currentLlcId: 'LLC-0009' });
    expect(r.multi).toBe(true);
    expect(r.companies.map((c) => c.name)).toEqual(['Golden Legacy Elderly Care', 'Loving Legacy Senior Care']);
    const golden = r.companies[0];
    expect(golden.owing).toBe(false);
    expect(golden.recorded).toHaveLength(1);
    expect(golden.recorded[0].reference).toBe('WF-090726-DG');
    const loving = r.companies[1];
    expect(loving.owing).toBe(true);
    expect(loving.days).toBe(6);
    expect(loving.isCurrent).toBe(true);
    expect(r.others.map((c) => c.llcId)).toEqual(['LLC-0004']);
  });

  it('ignores other workers, other periods and voided payments', () => {
    const r = companiesForPeriod({ outstanding, payments, staffId: 'torika', periodStart: '2026-09-05', periodEnd: '2026-09-18' });
    expect(r.multi).toBe(false);
    expect(r.companies.map((c) => c.llcId)).toEqual(['LLC-0009']);
  });

  it('is silent without a period', () => {
    expect(companiesForPeriod({ outstanding, payments, staffId: 'torika', periodStart: null, periodEnd: null }).companies).toEqual([]);
  });
});

describe('DEFECT 4 — the paying-company override is said in place, and only for overridden workers', () => {
  it('names the company, its dba and the homes, with no pronoun to get wrong', () => {
    expect(overrideExplanation({
      workerName: 'Sera Nakalevu', overrideLlcId: 'LLC-0004', llcLabelFor: nameFor, homes: 'Abounding Peace',
    })).toBe(
      'Sera Nakalevu is always paid by Diana Garcia (Sole Proprietor), dba Golden Legacy Senior Care, '
      + 'whichever home the work was at. This period\'s days were at Abounding Peace.',
    );
  });
  it('lists several homes in one sentence', () => {
    expect(overrideExplanation({
      workerName: 'Sera Nakalevu', overrideLlcId: 'LLC-0004', llcLabelFor: nameFor,
      homes: 'Vita Bella Elderly Care, Vita Bella Elderly Care III',
    })).toMatch(/at Vita Bella Elderly Care and Vita Bella Elderly Care III\.$/);
  });
  it('is absent for everyone else', () => {
    expect(overrideExplanation({ workerName: 'Torika Cowa', overrideLlcId: null, llcLabelFor: nameFor })).toBeNull();
    expect(overrideMap([{ id: 'a', payout_llc_override: 'LLC-0004' }, { id: 'b', payout_llc_override: null }]))
      .toEqual(new Map([['a', 'LLC-0004']]));
  });
  it('splits and dedupes worked_at', () => {
    expect(homeList('Home A, Home B, Home A')).toEqual(['Home A', 'Home B']);
    expect(homeList(null)).toEqual([]);
  });
});

describe('DEFECT 5 — the bank payee is not always the worker', () => {
  it('surname-first and punctuation are the same person', () => {
    expect(nameTokens('Dokonivalu, Alifereti')).toEqual(['alifereti', 'dokonivalu']);
    expect(comparePayeeName('Alifereti Dokonivalu', 'Dokonivalu, Alifereti')).toBe('match');
    expect(comparePayeeName('Rupeni Nakauciri', 'NAKAUCIRI, RUPENI')).toBe('match');
    expect(comparePayeeName("Mary O'Brien", 'MARY OBRIEN')).toBe('match');
    expect(comparePayeeName('Torika Cowa', 'Torika A. Cowa')).toBe('match');
  });
  it('a spouse on the account is a DIFFERENT person, even with the worker\'s first name in the note', () => {
    expect(comparePayeeName('Ratu Peceli Bainitabua', 'ALITI WAQALALA (spouse) - Ratu is NOT on this account')).toBe('different');
    expect(comparePayeeName('Ratu Peceli Bainitabua', 'Aliti Waqalala')).toBe('different');
  });
  it('a first name alone is not a match; a known alias is', () => {
    expect(comparePayeeName('Torika Cowa', 'Torika')).toBe('different');
    expect(comparePayeeName('Donnovan Williams', 'Donovan Williams', ['Donovan Williams'])).toBe('match');
    expect(comparePayeeName('Torika Cowa', '')).toBe('blank');
  });
  it('a transposition at the bank is DIFFERENT, not silently accepted', () => {
    // "Peti, Ateilaite" is what Sacramento Senior Living's payee list shows
    // for Atelaite Peti. The statement will carry it as stored.
    expect(comparePayeeName('Atelaite Peti', 'Peti, Ateilaite')).toBe('different');
    expect(comparePayeeName('Atelaite Peti', 'Peti, Atelaite')).toBe('match');
  });

  const ratu = { status: 'active', payee_name_at_bank: 'ALITI WAQALALA (spouse) - Ratu is NOT on this account', account_last4: '4765' };
  it('a different-person payee is PROMINENT and tells the operator exactly what to send', () => {
    const n = payeeNotice({ enrolment: ratu, workerName: 'Ratu Peceli Bainitabua', companyName: 'Abounding Peace LLC' });
    expect(n.state).toBe('different');
    expect(n.tone).toBe('prominent');
    expect(n.title).toBe('Send to: ALITI WAQALALA (spouse) - Ratu is NOT on this account · ..4765 · enrolment active at Abounding Peace LLC');
    expect(n.detail).toMatch(/^Bank payee reads "ALITI WAQALALA \(spouse\) - Ratu is NOT on this account" for Ratu Peceli Bainitabua\. Confirm this is the right account\./);
    expect(n.detail).toMatch(/exactly as written/);
    expect(n.needsName).toBeUndefined();
  });
  it('a stored name that does not read as the worker says what the bank reads, not "not recorded"', () => {
    const n = payeeNotice({
      enrolment: { status: 'active', payee_name_at_bank: 'Peti, Ateilaite', account_last4: '2210' },
      workerName: 'Atelaite Peti', companyName: 'Sacramento Senior Living',
    });
    expect(n.state).toBe('different');
    expect(n.tone).toBe('prominent');
    expect(n.title).toBe('Send to: Peti, Ateilaite · ..2210 · enrolment active at Sacramento Senior Living');
    expect(n.detail).toMatch(/^Bank payee reads "Peti, Ateilaite" for Atelaite Peti\. Confirm this is the right account\./);
    expect(n.detail).not.toMatch(/not recorded/i);
    expect(n.needsName).toBeUndefined();
  });
  it('a matching payee is a quiet confirmation', () => {
    const n = payeeNotice({
      enrolment: { status: 'active', payee_name_at_bank: 'Dokonivalu, Alifereti', account_last4: '8538' },
      workerName: 'Alifereti Dokonivalu', companyName: 'Sacramento Senior Living',
    });
    expect(n.state).toBe('match');
    expect(n.tone).toBe('quiet');
    expect(n.title).toBe('Send to: Dokonivalu, Alifereti · ..8538 · enrolment active at Sacramento Senior Living');
    expect(n.detail).toBeNull();
    expect(n.needsName).toBeUndefined();
  });
  it('PENDING never reads as active', () => {
    const n = payeeNotice({
      enrolment: { status: 'pending', payee_name_at_bank: 'Nakauciri, Rupeni', account_last4: '6405', submitted_on: '2026-08-27' },
      workerName: 'Rupeni Nakauciri', companyName: 'Legacy Senior Care LLC',
    });
    expect(n.state).toBe('pending');
    expect(n.tone).toBe('warn');
    expect(n.title).toBe('Send to: Nakauciri, Rupeni · ..6405 · enrolment PENDING at Legacy Senior Care LLC');
    expect(n.detail).toMatch(/Submitted 08\/27\/2026.*pending is not active/);
    expect(n.title).not.toMatch(/active/);
  });
  it('no enrolment says so, and never invents a payee name', () => {
    const n = payeeNotice({ enrolment: null, workerName: 'Torika Cowa', companyName: 'Legacy Senior Care LLC' });
    expect(n.state).toBe('none');
    expect(n.tone).toBe('warn');
    expect(n.title).toBe('No ACH payee on file for Torika Cowa at Legacy Senior Care LLC.');
    expect(n.title).not.toMatch(/Send to/);
  });
  it('an active enrolment with no payee name recorded asks for a check rather than asserting a match', () => {
    const n = payeeNotice({ enrolment: { status: 'active', account_last4: '5886' }, workerName: 'Torika Cowa', companyName: 'Loving Legacy Senior Care LLC' });
    expect(n.tone).toBe('quiet');
    expect(n.title).toBe('Payee name not recorded · ..5886 · enrolment active at Loving Legacy Senior Care LLC');
    expect(n.detail).toMatch(/Confirm it is Torika Cowa's/);
    // The screen offers "Record it now" on exactly this notice and no other.
    expect(n.needsName).toBe(true);
  });
  it('only the blank-name notice asks to record a name', () => {
    expect(payeeNotice({ enrolment: null, workerName: 'Torika Cowa', companyName: 'X' }).needsName).toBeUndefined();
    expect(payeeNotice({ enrolment: { status: 'pending' }, workerName: 'Torika Cowa', companyName: 'X' }).needsName).toBeUndefined();
    expect(payeeNotice({ enrolment: { status: 'inactive' }, workerName: 'Torika Cowa', companyName: 'X' }).needsName).toBeUndefined();
  });
});

describe('DEFECT 6 — the method default reads the enrolment for the selected company first', () => {
  it('an active enrolment at this company defaults to ACH whatever the file says', () => {
    expect(defaultLedgerMethod({ enrolment: { status: 'active' }, staffMethod: 'live_check' }))
      .toEqual({ method: 'ach', source: 'enrolment' });
  });
  it('anything less than active falls back to staff.payment_method', () => {
    expect(defaultLedgerMethod({ enrolment: { status: 'pending' }, staffMethod: 'live_check' }))
      .toEqual({ method: 'check', source: 'staff' });
    expect(defaultLedgerMethod({ enrolment: null, staffMethod: 'direct_deposit' }))
      .toEqual({ method: 'ach', source: 'staff' });
    expect(defaultLedgerMethod({ enrolment: null, staffMethod: null }))
      .toEqual({ method: '', source: null });
  });
  it('the payout run speaks its own vocabulary', () => {
    expect(defaultPayoutRunMethod({ enrolment: { status: 'active' }, entryMethod: 'live_check' }))
      .toEqual({ method: 'direct_deposit', source: 'enrolment' });
    expect(defaultPayoutRunMethod({ enrolment: { status: 'pending' }, entryMethod: 'live_check' }))
      .toEqual({ method: 'live_check', source: 'staff' });
  });
});

// ── The duplicate notice ────────────────────────────────────────────────────
// 2026-09-08. Rupeni Nakauciri, Loving Legacy, 08/22–09/04: $960 at 18:53:09
// settled four days; his row stayed on screen; $320 went in 29 seconds later
// and settled none. The existing amber "split payouts are normal" note was
// showing at the moment it happened.

describe('duplicateNotice', () => {
  const first = { id: 'p1', method: 'ach', reference: 'LL-0908', net_amount: 960, pay_date: '2026-09-08', days: 4 };
  const adjustmentOnly = { id: 'p0', method: 'zelle', reference: null, net_amount: 45, pay_date: '2026-09-01', days: null };

  it('says nothing when nothing is recorded for the worker, company and period', () => {
    expect(duplicateNotice({ existing: [], wouldSettleDays: 0 }).tone).toBe(DUPLICATE_TONE.NONE);
    expect(duplicateNotice({}).tone).toBe(DUPLICATE_TONE.NONE);
  });

  it("Rupeni's shape is a RE-ENTRY: the first payment settled days, this one would settle none", () => {
    const n = duplicateNotice({ existing: [first], wouldSettleDays: 0 });
    expect(n.tone).toBe(DUPLICATE_TONE.REENTRY);
    expect(n.title).toBe('A payment for this worker, company and period already settled all their days.');
    expect(n.body).toBe('This payment would settle no days at all. If you are recording a second real check, '
      + 'continue — otherwise cancel.');
  });

  it('a second check that still settles days is a split payout — amber, as before', () => {
    const n = duplicateNotice({ existing: [first], wouldSettleDays: 3 });
    expect(n.tone).toBe(DUPLICATE_TONE.SPLIT);
    expect(n.title).toBe('A payment for this worker, company and period already exists');
    expect(n.body).toMatch(/Split payouts are normal/);
  });

  it('an earlier adjustment-only payment plus a zero-day one is NOT a re-entry (nothing was settled before)', () => {
    expect(duplicateNotice({ existing: [adjustmentOnly], wouldSettleDays: 0 }).tone).toBe(DUPLICATE_TONE.SPLIT);
  });

  it('never turns red on a guess: unknown settle count stays amber', () => {
    expect(duplicateNotice({ existing: [first], wouldSettleDays: null }).tone).toBe(DUPLICATE_TONE.SPLIT);
    expect(duplicateNotice({ existing: [first] }).tone).toBe(DUPLICATE_TONE.SPLIT);
    expect(duplicateNotice({ existing: [first], wouldSettleDays: 'n/a' }).tone).toBe(DUPLICATE_TONE.SPLIT);
  });

  it('reads settled days off any of the existing rows, as numbers or strings', () => {
    expect(duplicateNotice({ existing: [adjustmentOnly, { ...first, days: '4' }], wouldSettleDays: '0' }).tone)
      .toBe(DUPLICATE_TONE.REENTRY);
  });
});

describe('outstandingDaysFor — the pre-dry-run estimate of what a payment would settle', () => {
  const row = { staff_id: 'rupeni', llc_id: 'LLC-0009', period_start: PS, period_end: PE, days: 4 };
  const scope = { staffId: 'rupeni', llcId: 'LLC-0009', periodStart: PS, periodEnd: PE };

  it('is null while the outstanding list has not been read — no red notice on nothing', () => {
    expect(outstandingDaysFor({ outstanding: undefined, fetched: false, ...scope })).toBeNull();
    expect(outstandingDaysFor({ outstanding: [row], fetched: false, ...scope })).toBeNull();
  });
  it('is null without a full worker/company/period to look up', () => {
    expect(outstandingDaysFor({ outstanding: [row], ...scope, periodEnd: '' })).toBeNull();
  });
  it('is the row\'s days when the worker is still owed for that company and period', () => {
    expect(outstandingDaysFor({ outstanding: [row], ...scope })).toBe(4);
  });
  it('is ZERO once the list has been read and has no such row — nothing left to settle', () => {
    expect(outstandingDaysFor({ outstanding: [], ...scope })).toBe(0);
    expect(outstandingDaysFor({ outstanding: [{ ...row, llc_id: 'LLC-0004' }], ...scope })).toBe(0);
  });
});

describe('the bank account default', () => {
  const wells = { id: 'ba-1', account_name: 'Operating', bank_name: 'Wells Fargo', last_four: '7959' };
  const chase = { id: 'ba-2', account_name: 'Chase Checking', bank_name: 'Chase', last_four: '1234' };
  it('preselects the only active account — what payout_default_bank_account() resolves', () => {
    expect(defaultBankAccount([wells])).toEqual({ account: wells, single: true });
  });
  it('preselects nothing when the company has two: the operator picks', () => {
    expect(defaultBankAccount([wells, chase])).toEqual({ account: null, single: false });
  });
  it('preselects nothing when the company has none, or the list has not loaded', () => {
    expect(defaultBankAccount([])).toEqual({ account: null, single: false });
    expect(defaultBankAccount(undefined)).toEqual({ account: null, single: false });
    expect(defaultBankAccount(null)).toEqual({ account: null, single: false });
  });
  it('names the account with its bank and last four, without saying the bank twice', () => {
    expect(bankAccountLabel(wells)).toBe('Operating · Wells Fargo ····7959');
    expect(bankAccountLabel(chase)).toBe('Chase Checking ····1234');
    expect(bankAccountLabel({ id: 'x', account_name: 'Payroll' })).toBe('Payroll');
    expect(bankAccountLabel(null)).toBe('');
  });
  it('uses a payout-run entry label as SQL built it', () => {
    expect(bankAccountLabel({ id: 'ba-1', label: 'Operating ••7959' })).toBe('Operating ••7959');
  });
});
