// Autopay payer binding — the regression guard for the ONE rule.
//
//   An autopay authorization belongs to a BILLING PROFILE. It may only ever be
//   charged for invoices carrying that same billing_profile_id. A profile's
//   saved method is never charged for another profile's invoice, in either
//   direction.
//
// The module under test lives with the edge functions
// (supabase/functions/_shared/autopayBinding.ts) because that is where it runs
// — pay-portal reads it today and the charge job (PR3b) will read it tomorrow.
// It is imported here rather than duplicated, on the same reasoning as
// autopayEnrollment.test.js: a second copy of these rules in src/ is the drift
// the test exists to prevent.
//
// ── WHY THIS TEST IS EXHAUSTIVE RATHER THAN ILLUSTRATIVE ────────────────────
// The cross-payer charge is not a bug you notice. It debits a real card for a
// real balance and the money lands in the right LLC's Stripe account; the only
// evidence is that the wrong person paid. So the assertion below is made over
// EVERY ordered pair of profiles on a resident rather than over one handpicked
// example, and the pairs deliberately include two profiles sitting on the SAME
// payer_alias — a family member and a representative-payee service both paying
// a resident's private balance, which is the case an alias-level check would
// wave straight through.
//
// NOTE what is NOT asserted here: nothing about payer CATEGORY. Every payer
// type enrolls — MasterCare, CalAIM, Kaiser, ILS, ASC, Alta, Sutter, Private
// Pay, Charity. A test that pinned autopay to private payers would be pinning a
// rule that was removed on purpose.

import { describe, it, expect } from 'vitest';
import {
  autopayRowMatchesInvoice,
  invoiceAutopayBinding,
  selectAutopayForInvoice,
} from '../../../supabase/functions/_shared/autopayBinding.ts';

// One resident, five payers. Two of them (PROFILES[2] and PROFILES[3]) share a
// single payer_alias on purpose.
const RESIDENT = 'res-0001';
const ALIAS_MASTERCARE_LT = 'alias-mastercare-lt';
const ALIAS_CALAIM = 'alias-calaim-asc';
const ALIAS_KAISER = 'alias-kaiser';
const ALIAS_PRIVATE_PORTION = 'alias-private-portion';

const PROFILES = [
  { profileId: 'bp-mastercare', aliasId: ALIAS_MASTERCARE_LT, label: 'MasterCare Long-Term' },
  { profileId: 'bp-calaim', aliasId: ALIAS_CALAIM, label: 'CalAIM ASC' },
  // Same alias, different payer. The pair the binding exists for.
  { profileId: 'bp-daughter', aliasId: ALIAS_PRIVATE_PORTION, label: "Private Pay — daughter" },
  { profileId: 'bp-payee-service', aliasId: ALIAS_PRIVATE_PORTION, label: 'Private Pay — payee service' },
  { profileId: 'bp-kaiser', aliasId: ALIAS_KAISER, label: 'Kaiser' },
];

const invoiceFor = (p, residentId = RESIDENT) => ({
  id: `inv-${p.profileId}`,
  resident_id: residentId,
  billing_profile_id: p.profileId,
  payer_alias_id: p.aliasId,
});

const autopayFor = (p, residentId = RESIDENT, status = 'active') => ({
  id: `ra-${p.profileId}`,
  resident_id: residentId,
  billing_profile_id: p.profileId,
  payer_alias_id: p.aliasId,
  status,
  stripe_payment_method_id: `pm_${p.profileId}`,
});

describe('the binding never crosses profiles', () => {
  it('matches an authorization to its OWN profile\'s invoice, for every payer type', () => {
    for (const p of PROFILES) {
      expect(autopayRowMatchesInvoice(autopayFor(p), invoiceFor(p))).toBe(true);
    }
  });

  it('never matches across profiles, for any ordered pair on the same resident', () => {
    for (const a of PROFILES) {
      for (const b of PROFILES) {
        if (a.profileId === b.profileId) continue;
        expect(
          autopayRowMatchesInvoice(autopayFor(a), invoiceFor(b)),
          `${a.label} authorization must not answer for a ${b.label} invoice`,
        ).toBe(false);
      }
    }
  });

  it('never matches two profiles that share one payer_alias', () => {
    const daughter = PROFILES[2];
    const payeeService = PROFILES[3];
    // Guard the fixture itself: if these ever stop sharing an alias, this test
    // silently stops testing the case it was written for.
    expect(daughter.aliasId).toBe(payeeService.aliasId);

    expect(autopayRowMatchesInvoice(autopayFor(daughter), invoiceFor(payeeService))).toBe(false);
    expect(autopayRowMatchesInvoice(autopayFor(payeeService), invoiceFor(daughter))).toBe(false);
  });

  it('picks the one authorization that answers, out of a full set', () => {
    const rows = PROFILES.map((p) => autopayFor(p));
    for (const p of PROFILES) {
      expect(selectAutopayForInvoice(rows, invoiceFor(p))?.id).toBe(`ra-${p.profileId}`);
    }
  });

  it('returns nothing when the invoice\'s payer has no authorization', () => {
    // Every payer enrolled EXCEPT the one being billed. The tempting wrong
    // answer — "there is a saved method on this resident, use it" — is the bug.
    for (const p of PROFILES) {
      const rows = PROFILES.filter((o) => o.profileId !== p.profileId).map((o) => autopayFor(o));
      expect(selectAutopayForInvoice(rows, invoiceFor(p))).toBeNull();
    }
  });
});

describe('the binding never crosses residents', () => {
  it('refuses a row whose resident differs, even on the same profile id', () => {
    const p = PROFILES[0];
    expect(autopayRowMatchesInvoice(autopayFor(p, 'res-9999'), invoiceFor(p, RESIDENT))).toBe(false);
    expect(autopayRowMatchesInvoice(autopayFor(p, RESIDENT), invoiceFor(p, 'res-9999'))).toBe(false);
  });
});

describe('status', () => {
  it('charges only an active authorization', () => {
    const p = PROFILES[0];
    expect(autopayRowMatchesInvoice(autopayFor(p, RESIDENT, 'active'), invoiceFor(p))).toBe(true);
    // 'paused' is a real enrollment whose method is not usable yet (ACH
    // awaiting micro-deposit verification). 'cancelled' and 'failed' are over.
    // Spread rather than the fixture's default argument, so `undefined` really
    // reaches the predicate instead of falling back to 'active'.
    for (const status of ['paused', 'cancelled', 'failed', '', null, undefined]) {
      const row = { ...autopayFor(p), status };
      expect(autopayRowMatchesInvoice(row, invoiceFor(p))).toBe(false);
    }
  });
});

describe('invoiceAutopayBinding', () => {
  it('reads a complete binding off an invoice', () => {
    expect(invoiceAutopayBinding(invoiceFor(PROFILES[0]))).toEqual({
      residentId: RESIDENT,
      billingProfileId: 'bp-mastercare',
      payerAliasId: ALIAS_MASTERCARE_LT,
    });
  });

  it('treats an invoice missing any of the three ids as unbound', () => {
    const complete = invoiceFor(PROFILES[0]);
    for (const key of ['resident_id', 'billing_profile_id', 'payer_alias_id']) {
      expect(invoiceAutopayBinding({ ...complete, [key]: null })).toBeNull();
      expect(invoiceAutopayBinding({ ...complete, [key]: undefined })).toBeNull();
      // Blank and whitespace-only count as absent: upsert_resident_autopay would
      // refuse them, so treating them as present offers something the server
      // cannot honour.
      expect(invoiceAutopayBinding({ ...complete, [key]: '' })).toBeNull();
      expect(invoiceAutopayBinding({ ...complete, [key]: '   ' })).toBeNull();
    }
    expect(invoiceAutopayBinding(null)).toBeNull();
    expect(invoiceAutopayBinding(undefined)).toBeNull();
    expect(invoiceAutopayBinding({})).toBeNull();
  });

  it('makes an unbound invoice unchargeable no matter what rows exist', () => {
    const rows = PROFILES.map((p) => autopayFor(p));
    const unbound = { ...invoiceFor(PROFILES[0]), billing_profile_id: null };
    expect(autopayRowMatchesInvoice(rows[0], unbound)).toBe(false);
    expect(selectAutopayForInvoice(rows, unbound)).toBeNull();
  });
});

describe('selectAutopayForInvoice refuses to guess', () => {
  it('returns null rather than picking one when two rows somehow match', () => {
    // ux_resident_autopay_one_active_per_profile makes this impossible in the
    // database. If it ever happens, two live authorizations exist for one payer
    // and choosing either is choosing a payment method at random.
    const p = PROFILES[0];
    const duplicated = [autopayFor(p), { ...autopayFor(p), id: 'ra-duplicate' }];
    expect(selectAutopayForInvoice(duplicated, invoiceFor(p))).toBeNull();
  });

  it('tolerates a missing or non-array row set', () => {
    expect(selectAutopayForInvoice(null, invoiceFor(PROFILES[0]))).toBeNull();
    expect(selectAutopayForInvoice(undefined, invoiceFor(PROFILES[0]))).toBeNull();
    expect(selectAutopayForInvoice([], invoiceFor(PROFILES[0]))).toBeNull();
  });
});
