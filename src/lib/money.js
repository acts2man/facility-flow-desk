// Exact money handling for the loans screens.
//
// ── WHY THIS IS NOT `Number(v).toFixed(2)` ─────────────────────────────────
// Postgres hands a `numeric` column to supabase-js as a DECIMAL STRING —
// "1000.00", not 1000. Every other screen in this repo turns that into a JS
// number to format it, which is fine for a label and wrong the moment two of
// them are added together: 0.1 + 0.2 is 0.30000000000000004 in IEEE-754, and a
// loan balance that is off by a cent is a loan balance the operator has to
// argue about with a caregiver.
//
// So nothing here converts to a float. Formatting walks the decimal string, and
// addition and comparison go through BigInt cents. The totals the screens show
// are computed in Postgres wherever there is a query to compute them in; these
// helpers are for the places where a client-side total is unavoidable.

/** Split a decimal string into { neg, whole, frac } with the fraction padded to 2. */
function parts(value) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim();
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const neg = m[1] === '-';
  const whole = m[2] === '' ? '0' : m[2];
  const frac = (m[3] || '').slice(0, 2).padEnd(2, '0');
  return { neg, whole, frac };
}

/**
 * A money value as exact integer cents. Digits past the second decimal are
 * TRUNCATED, not rounded — every amount this app stores is already 2dp, and
 * silently rounding a third digit would invent a cent nobody recorded.
 */
export function toCents(value) {
  const p = parts(value);
  if (!p) return null;
  const cents = BigInt(p.whole) * 100n + BigInt(p.frac);
  return p.neg ? -cents : cents;
}

/** Cents back to a decimal string. */
export function fromCents(cents) {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/** Exact sum of decimal strings. Non-numeric entries are ignored, not guessed. */
export function sumMoney(values) {
  let total = 0n;
  for (const v of values || []) {
    const c = toCents(v);
    if (c !== null) total += c;
  }
  return fromCents(total);
}

/** a - b, exactly, as a decimal string. */
export function subtractMoney(a, b) {
  const x = toCents(a);
  const y = toCents(b);
  if (x === null || y === null) return null;
  return fromCents(x - y);
}

/** -1 / 0 / 1, comparing exactly. null when either side is not a number. */
export function compareMoney(a, b) {
  const x = toCents(a);
  const y = toCents(b);
  if (x === null || y === null) return null;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** True when the two amounts are the same to the cent. */
export function moneyEquals(a, b) {
  return compareMoney(a, b) === 0;
}

/**
 * "$1,234.56". No float ever touches the value: the integer part is grouped by
 * walking its digits. A value that is not a number renders as an em dash rather
 * than "$NaN".
 */
export function formatMoney(value, { dash = '—' } = {}) {
  const p = parts(value);
  if (!p) return dash;
  let grouped = '';
  const digits = p.whole.replace(/^0+(?=\d)/, '');
  for (let i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 === 0) grouped += ',';
    grouped += digits[i];
  }
  return `${p.neg ? '-' : ''}$${grouped}.${p.frac}`;
}
