// Intercompany Transfers list helpers: company filter and column sort.
// Pure, so the page and tests share one rule. No data access here.

export const ALL = "all";

/** Keep transfers whose From (and To) company match the chosen filters. */
export function filterByCompany(rows, { from = ALL, to = ALL } = {}) {
  return (rows || []).filter(t =>
    (from === ALL || t.from_llc_id === from) && (to === ALL || t.to_llc_id === to));
}

/** The companies that appear on the From side and on the To side, for the pickers. */
export function companyOptions(rows, llcName) {
  const from = new Set();
  const to = new Set();
  for (const t of rows || []) {
    if (t.from_llc_id) from.add(t.from_llc_id);
    if (t.to_llc_id) to.add(t.to_llc_id);
  }
  const named = (s) => [...s].map(id => ({ id, name: llcName(id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { from: named(from), to: named(to) };
}

const NUMERIC = new Set(["amount"]);

/**
 * Sort transfers by one column. `value(t, key)` returns the text or date string
 * shown for that column; amount sorts as a number. Blank values always go last.
 * Ties keep the incoming order (newest first), so the sort is stable.
 */
export function sortTransfers(rows, sort, value) {
  if (!sort?.key) return rows || [];
  const dir = sort.dir === "desc" ? -1 : 1;
  const keyed = (rows || []).map((t, i) => ({ t, i, v: value(t, sort.key) }));
  const blank = (v) => v === null || v === undefined || v === "" || v === "—";
  keyed.sort((a, b) => {
    const ab = blank(a.v), bb = blank(b.v);
    if (ab && bb) return a.i - b.i;
    if (ab) return 1;
    if (bb) return -1;
    let c;
    if (NUMERIC.has(sort.key)) c = Number(a.v) - Number(b.v);
    else c = String(a.v).localeCompare(String(b.v), undefined, { numeric: true, sensitivity: "base" });
    return c === 0 ? a.i - b.i : c * dir;
  });
  return keyed.map(k => k.t);
}

/** Click a heading: first click ascending (amount and confirmed or canceled time descending), second click flips. */
export function nextSort(current, key) {
  if (current?.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  const descFirst = ["amount", "confirmed_at", "canceled_at"].includes(key);
  return { key, dir: descFirst ? "desc" : "asc" };
}

// ── Split into several deposits (a bank caps one transfer, e.g. $5,000 a day) ──
export const DAILY_BANK_LIMIT = 5000;

const cents = (v) => Math.round(Number(v || 0) * 100);

/** Starting parts for a total: chunks of the daily limit, one day apart from the first date. */
export function defaultSplitParts(total, firstDate, limit = DAILY_BANK_LIMIT) {
  const parts = [];
  let left = cents(total);
  const step = cents(limit);
  let i = 0;
  while (left > 0 && i < 20) {
    const amt = Math.min(left, step);
    parts.push({ amount: (amt / 100).toFixed(2), expected: addDays(firstDate, i) });
    left -= amt;
    i += 1;
  }
  return parts.length ? parts : [{ amount: (cents(total) / 100).toFixed(2), expected: firstDate || "" }];
}

function addDays(iso, n) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/** Why the parts cannot be saved yet, or null when they can. */
export function splitProblem(total, parts) {
  if (!parts || parts.length < 2) return "Add at least two deposits.";
  for (const p of parts) {
    if (!(cents(p.amount) > 0)) return "Every deposit needs an amount above $0.";
    if (!p.expected) return "Every deposit needs an expected date.";
  }
  const sum = parts.reduce((a, p) => a + cents(p.amount), 0);
  if (sum !== cents(total)) {
    return `The deposits add up to $${(sum / 100).toFixed(2)}; they must add up to $${(cents(total) / 100).toFixed(2)}.`;
  }
  return null;
}

/** Reference text for part i of n, e.g. "ICT ... (deposit 1 of 2)". */
export function partReference(reference, i, n) {
  const base = String(reference || "").replace(/\s*\(deposit \d+ of \d+\)$/, "");
  return `${base}${base ? " " : ""}(deposit ${i} of ${n})`;
}
