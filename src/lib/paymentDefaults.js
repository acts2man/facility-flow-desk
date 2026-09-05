// The two defaults RecordPaymentDialog's ledger form fills in for the operator:
// which METHOD a worker is normally paid by, and a suggested REFERENCE for a
// payment that has no number to copy yet.
//
// Kept pure and import-free so vitest can exercise it without a Supabase client
// — see src/lib/__tests__/paymentDefaults.test.js.
//
// ── WHY A SUGGESTED REFERENCE ───────────────────────────────────────────────
// record_contractor_payment REQUIRES a reference for ACH, and it is right to:
// the reference is the only thread between a ledger row and a line on the bank
// statement, and 158 historical payments are unreconcilable precisely because
// they have none. But Wells Fargo Direct Pay issues no trace number at
// scheduling time, so there is genuinely nothing to copy — which left the
// operator inventing a code by hand on every payment.
//
// So the field is prefilled, not relaxed. The suggestion is built from facts
// already on the screen (which bank, which day, which company) and stays a
// plain editable input: the moment the bank does hand over a real trace number,
// the operator types it over the top.
//
// A CHECK is deliberately excluded. A check number is a real fact printed on a
// real check, and a generated stand-in for one would be a lie in the register.

/** Words that describe the line of business rather than name the entity. */
const GENERIC_WORDS = new Set([
  'senior', 'seniors', 'elderly', 'care', 'cares', 'caring', 'living', 'life',
  'home', 'homes', 'house', 'houses', 'residential', 'residence', 'residences',
  'health', 'healthcare', 'hospice', 'assisted', 'facility', 'facilities',
  'services', 'service', 'management', 'mgmt', 'group', 'holdings', 'partners',
  'enterprises', 'ventures', 'properties', 'llc', 'llp', 'inc', 'incorporated',
  'corp', 'corporation', 'co', 'company', 'of', 'the', 'and',
]);

/** Joiner words inside a bank's name — never part of its initials. */
const BANK_JOINERS = new Set(['of', 'the', 'and', 'na', 'n.a.', 'n.a']);

/** Split on anything that is not a letter or a digit. */
function words(value) {
  return String(value || '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

/**
 * The bank's short token: 'Wells Fargo' → 'WF', 'Chase' → 'CH'.
 *
 * Initials of the named words, or — for a one-word bank — its first two
 * letters, because a single 'C' identifies nothing on a statement.
 *
 * Falls back to 'ACH' when no bank account is selected. That is the honest
 * answer: the payment went out by ACH from an account the operator has not
 * named here, and a token invented from nothing would read as a real bank.
 *
 * @param {string|null|undefined} bankName
 * @returns {string}
 */
export function bankToken(bankName) {
  const parts = words(bankName).filter((w) => !BANK_JOINERS.has(w.toLowerCase()));
  if (parts.length === 0) return 'ACH';
  if (parts.length === 1) {
    const one = parts[0].replace(/[^A-Za-z]/g, '');
    return (one.slice(0, 2) || 'ACH').toUpperCase();
  }
  const initials = parts
    .map((w) => w.replace(/[^A-Za-z]/g, '').charAt(0))
    .filter(Boolean)
    .join('');
  return (initials.slice(0, 2) || 'ACH').toUpperCase();
}

/**
 * The company's initials: 'Golden Heritage Senior Care' → 'GH',
 * 'Vita Bella Elderly Care III' → 'VB'.
 *
 * Only the words that NAME the entity count. Every company here is a senior
 * care company, so 'Senior', 'Care' and 'LLC' separate nothing — reading the
 * name up to the first of them is what leaves the part a person would use out
 * loud. Capped at three letters, and if a name is nothing but generic words
 * (there is no distinctive part to find) its own initials are used instead.
 *
 * @param {string|null|undefined} llcName
 * @returns {string}
 */
export function llcInitials(llcName) {
  const all = words(llcName).filter((w) => /[A-Za-z]/.test(w));
  if (all.length === 0) return '';
  const cut = all.findIndex((w) => GENERIC_WORDS.has(w.toLowerCase()));
  const named = cut === 0 ? all : all.slice(0, cut === -1 ? all.length : cut);
  return named
    .map((w) => w.replace(/[^A-Za-z]/g, '').charAt(0))
    .filter(Boolean)
    .join('')
    .slice(0, 3)
    .toUpperCase();
}

/**
 * 'YYYY-MM-DD' → 'MMDDYY'.
 *
 * Sliced off the string Postgres and the date input both already speak. Never
 * round-tripped through a JS Date, which would reinterpret a calendar date in
 * UTC and shift the day (CLAUDE.md §3.10) — and a reference naming the wrong
 * day is a reference that matches the wrong statement line.
 *
 * @param {string|null|undefined} isoDate
 * @returns {string} '' when the date is missing or not a calendar date
 */
export function mmddyy(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  if (!m) return '';
  const [, y, mo, d] = m;
  return `${mo}${d}${y.slice(2)}`;
}

/** The methods a reference is suggested for. A check is not one of them. */
const SUGGESTED_FOR = new Set(['ach', 'zelle', 'cash', 'other']);

/**
 * The reference to prefill: `{BANK}-{MMDDYY}-{LLC}` — 'WF-090426-GH'.
 *
 * Returns '' when there is nothing sensible to suggest: no method chosen, a
 * check (see the header), or no pay date. '' is meaningful — the caller clears
 * the field with it, so switching a still-untouched field to Check does not
 * leave an invented ACH code sitting in the check-number box.
 *
 * @param {object} args
 * @param {string|null} args.method   ledger vocabulary: 'ach' | 'check' | …
 * @param {string|null} args.payDate  'YYYY-MM-DD'
 * @param {string|null} args.bankName bank_account.bank_name, when one is picked
 * @param {string|null} args.llcName  the paying company's display name
 * @returns {string}
 */
export function defaultPaymentReference({ method, payDate, bankName, llcName } = {}) {
  if (!SUGGESTED_FOR.has(String(method || ''))) return '';
  const day = mmddyy(payDate);
  if (!day) return '';
  return [bankToken(bankName), day, llcInitials(llcName)].filter(Boolean).join('-');
}

/**
 * The worker's standing method, translated into the LEDGER's vocabulary.
 *
 * staff.payment_method is the scheduling vocabulary ('live_check'); the ledger
 * and record_contractor_payment say 'check'. Returns '' for a worker with
 * nothing on file, because guessing that no method means ACH is how a live
 * check gets recorded as a direct deposit that never happened.
 *
 * Always overridable — a direct-deposit worker is sometimes handed a check.
 *
 * @param {string|null|undefined} staffMethod
 * @returns {string} 'ach' | 'check' | 'zelle' | 'cash' | 'other' | ''
 */
export function ledgerMethodForStaff(staffMethod) {
  switch (String(staffMethod || '').trim()) {
    case 'live_check':
    case 'check':
      return 'check';
    case 'direct_deposit':
    case 'ach':
      return 'ach';
    case 'zelle':
      return 'zelle';
    case 'cash':
      return 'cash';
    case 'other':
      return 'other';
    default:
      return '';
  }
}
