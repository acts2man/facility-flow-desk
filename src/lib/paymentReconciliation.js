// Matching a bank statement against the unreconciled-paid backlog.
//
// 158-odd person-periods were marked paid with no payment record behind them.
// Clearing that by hand means opening a dialog per person per period; this
// module is what lets an operator paste the bank statement instead.
//
// EVERYTHING HERE IS PURE. No Supabase, no React — the matching rules are the
// part that must be right, and they are unit-testable in isolation. The dialog
// renders what these functions decide and writes nothing until the operator
// has looked at it.
//
// THE ONE RULE: a row is either an exact match or it is put in front of a
// human. Nothing is guessed. A near-miss on a worker's name is how one
// person's money gets recorded against another person's period, and no amount
// of import convenience is worth that.

import { akaList } from '@/lib/staffAka';

/** Loose text key: lowercase, punctuation dropped, whitespace collapsed. */
export function nameKey(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[.,'`’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The CSV's own column names, in the order the template documents them. */
export const IMPORT_COLUMNS = ['pay_date', 'worker_name', 'llc_name', 'amount', 'method', 'reference'];

export const CSV_TEMPLATE =
  'pay_date,worker_name,llc_name,amount,method,reference\n'
  + '2026-08-28,Nina Okafor,Golden Residence Senior Care,2240.00,check,2185\n';

/**
 * '$2,240.00' / '2240' / '(160.00)' -> 2240 / 2240 / -160. Returns null when
 * the cell is not a number at all, which the preview reports rather than
 * silently importing a zero.
 */
export function parseAmount(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const negative = /^\(.*\)$/.test(s);
  const cleaned = s.replace(/[()$,\s]/g, '');
  if (!/^-?\d*\.?\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return negative ? -Math.abs(n) : n;
}

/**
 * A pay date as the 'YYYY-MM-DD' string the RPC wants.
 *
 * Parsed by hand rather than through `new Date(...)`, deliberately: a Date
 * round-trip reinterprets a bare date in UTC and shifts it a day for anyone
 * west of Greenwich, which is exactly the class of bug CLAUDE.md §3.10 exists
 * to stop. These are calendar dates and they stay strings throughout.
 */
export function parseImportDate(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);

  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);          // M/D/YYYY
  if (m) return isoDate(+m[3], +m[1], +m[2]);

  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/);          // M/D/YY
  if (m) return isoDate(2000 + +m[3], +m[1], +m[2]);

  return null;
}

function isoDate(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${y}-${pad(mo)}-${pad(d)}`;
}

/**
 * Bank vocabulary -> the ledger's method values. 'live check', 'Direct
 * Deposit' and 'DD' all name things this system already has a word for;
 * anything genuinely unrecognised becomes 'other' rather than being rejected,
 * because the method is a label on a payment that demonstrably happened.
 */
export function normalizeMethod(raw) {
  const k = nameKey(raw).replace(/[^a-z ]/g, '');
  if (!k) return 'other';
  if (/(^|\b)(ach|direct deposit|dd|eft|wire|transfer)(\b|$)/.test(k)) return 'ach';
  if (/check|cheque|live check/.test(k)) return 'check';
  if (/zelle/.test(k)) return 'zelle';
  if (/cash/.test(k)) return 'cash';
  return 'other';
}

/** Every name this person is known by: real name, reversed, and each alias. */
export function staffKeys(staff) {
  const first = String(staff.first_name ?? '').trim();
  const last = String(staff.last_name ?? '').trim();
  const keys = [`${first} ${last}`, `${last} ${first}`, `${last}, ${first}`];
  akaList(staff).forEach((a) => {
    keys.push(a);
    // An alias is usually just the given name ("Dillion"), so it only
    // identifies somebody when paired with their surname.
    if (last) keys.push(`${a} ${last}`);
  });
  return keys.map(nameKey).filter(Boolean);
}

/**
 * Resolve one name against the staff list. Returns every staff record whose
 * known names contain an EXACT normalized hit. One = matched; more than one =
 * the operator picks; none = unmatched.
 */
export function matchStaff(workerName, staffList) {
  const key = nameKey(workerName);
  if (!key) return [];
  return staffList.filter((s) => staffKeys(s).includes(key));
}

/** Same rule for the paying company, against name and dba_name. */
export function matchLlc(llcName, llcList) {
  const key = nameKey(llcName);
  if (!key) return [];
  const hits = llcList.filter((l) => [l.name, l.dba_name].filter(Boolean).map(nameKey).includes(key));
  if (hits.length) return hits;
  // A company is routinely written without its trailing entity type — "Golden
  // Residence Senior Care" for "Golden Residence Senior Care LLC". Stripping it
  // from BOTH sides is still an exact match, not a fuzzy one.
  const strip = (v) => nameKey(v).replace(/\s+(llc|inc|corp|co)$/, '');
  const bare = strip(llcName);
  return llcList.filter((l) => [l.name, l.dba_name].filter(Boolean).map(strip).includes(bare));
}

/**
 * The unreconciled groups this payment could be settling: the worker's unbacked
 * person-periods at that company. The CSV carries no pay period — a bank
 * statement does not have one — so the period comes from the backlog itself.
 *
 * Sorted by how close the group's estimate is to the amount paid, so when a
 * worker has several open periods at one company the likeliest is offered
 * first. It is offered, never chosen: more than one candidate is an ambiguity
 * the operator resolves.
 */
export function candidateGroups(staffId, llcId, amount, groups) {
  return groups
    .filter((g) => g.staff_id === staffId && g.llc_id === llcId)
    .sort((a, b) => {
      const da = Math.abs((Number(a.estimated) || 0) - (Number(amount) || 0));
      const db = Math.abs((Number(b.estimated) || 0) - (Number(amount) || 0));
      if (da !== db) return da - db;
      return String(a.period_start).localeCompare(String(b.period_start));
    });
}

export const ROW_STATUS = {
  MATCHED: 'matched',
  AMBIGUOUS: 'ambiguous',
  UNMATCHED: 'unmatched',
};

/**
 * Turn parsed CSV rows into the preview table.
 *
 * Every row lands in exactly one bucket:
 *   matched     one worker, one company, one open period, a readable amount
 *               and date. Ready to write.
 *   ambiguous   everything resolvable but more than one candidate somewhere.
 *               Carries the choices for the dropdown.
 *   unmatched   a name, company, amount or date that cannot be resolved, or a
 *               person with no unreconciled days at that company at all.
 *               REPORTED, never guessed at.
 */
export function buildImportPreview({ rows, staffList, llcList, groups }) {
  return rows.map((raw, i) => {
    const workerName = String(raw.worker_name ?? '').trim();
    const llcName = String(raw.llc_name ?? '').trim();
    const amount = parseAmount(raw.amount);
    const payDate = parseImportDate(raw.pay_date);
    const method = normalizeMethod(raw.method);
    const reference = String(raw.reference ?? '').trim() || null;

    const row = {
      lineNumber: i + 2,          // +1 for 0-index, +1 for the header row
      workerName, llcName, amount, payDate, method, reference,
      staffId: null, llcId: null, groupKey: null,
      staffChoices: [], llcChoices: [], groupChoices: [],
      status: ROW_STATUS.UNMATCHED,
      problem: null,
    };

    const problems = [];
    if (!workerName) problems.push('no worker name');
    if (!llcName) problems.push('no company');
    if (amount == null) problems.push(`amount "${raw.amount ?? ''}" is not a number`);
    else if (amount <= 0) problems.push('amount must be positive');
    if (!payDate) problems.push(`pay date "${raw.pay_date ?? ''}" is not a date`);
    if (problems.length) {
      row.problem = problems.join('; ');
      return row;
    }

    const staffHits = matchStaff(workerName, staffList);
    const llcHits = matchLlc(llcName, llcList);
    if (staffHits.length === 0) {
      row.problem = `no worker matches "${workerName}"`;
      return row;
    }
    if (llcHits.length === 0) {
      row.problem = `no company matches "${llcName}"`;
      return row;
    }

    row.staffChoices = staffHits;
    row.llcChoices = llcHits;
    if (staffHits.length === 1) row.staffId = staffHits[0].id;
    if (llcHits.length === 1) row.llcId = llcHits[0].llc_id;

    if (!row.staffId || !row.llcId) {
      row.status = ROW_STATUS.AMBIGUOUS;
      row.problem = !row.staffId
        ? `${staffHits.length} workers are known by "${workerName}"`
        : `${llcHits.length} companies match "${llcName}"`;
      return row;
    }

    const cands = candidateGroups(row.staffId, row.llcId, amount, groups);
    row.groupChoices = cands;
    if (cands.length === 0) {
      row.problem = `${workerName} has no unreconciled paid days at ${llcHits[0].name}`;
      return row;
    }
    if (cands.length > 1) {
      row.status = ROW_STATUS.AMBIGUOUS;
      row.groupKey = groupKeyOf(cands[0]);   // the closest, as a suggestion only
      row.problem = `${cands.length} open periods — pick the one this paid`;
      return row;
    }

    row.groupKey = groupKeyOf(cands[0]);
    row.status = ROW_STATUS.MATCHED;
    return row;
  });
}

/** A group's identity: worker + paying company + period. */
export function groupKeyOf(g) {
  return `${g.staff_id}|${g.llc_id}|${g.period_start}`;
}

/**
 * Re-run the buckets after the operator has picked from a dropdown. A row
 * becomes importable the moment its worker, company and period are all
 * singular — the same test the initial pass applies.
 */
export function resolveRow(row, patch, groups) {
  const next = { ...row, ...patch };
  if (next.staffId && next.llcId) {
    const cands = candidateGroups(next.staffId, next.llcId, next.amount, groups);
    next.groupChoices = cands;
    if (!cands.some((g) => groupKeyOf(g) === next.groupKey)) {
      next.groupKey = cands.length === 1 ? groupKeyOf(cands[0]) : null;
    }
    if (cands.length === 0) {
      next.status = ROW_STATUS.UNMATCHED;
      next.problem = 'no unreconciled paid days for this worker at this company';
      return next;
    }
  }
  if (next.staffId && next.llcId && next.groupKey) {
    next.status = ROW_STATUS.MATCHED;
    next.problem = null;
  } else {
    next.status = ROW_STATUS.AMBIGUOUS;
  }
  return next;
}

/** Preview counts, for the "12 matched · 3 to resolve · 1 unmatched" line. */
export function summarize(previewRows) {
  return {
    matched: previewRows.filter((r) => r.status === ROW_STATUS.MATCHED).length,
    ambiguous: previewRows.filter((r) => r.status === ROW_STATUS.AMBIGUOUS).length,
    unmatched: previewRows.filter((r) => r.status === ROW_STATUS.UNMATCHED).length,
    total: previewRows.length,
  };
}
