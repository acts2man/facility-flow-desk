/**
 * CSV import utilities for /bank-import. Used by the wizard to parse,
 * normalize, and dedup BankTransaction rows before delegating each one
 * to base44.functions.invoke('importBankTransaction').
 *
 * Sign convention: positive = inflow, negative = outflow (per Phase B
 * locked decision). Two source patterns supported:
 *   1. 'signed' — single Amount column already carries the sign
 *      (Wells Fargo, Chase, most US banks).
 *   2. 'abs_with_type' — Amount column is absolute; a separate Type
 *      column carries direction (some legacy formats).
 */

import Papa from "papaparse";
import { parse as parseDate, isValid as isValidDate, format as formatDate } from "date-fns";

// Built-in templates auto-selected from BankAccount.bank_name on first import.
// User can edit any field after auto-population; the chosen mapping is then
// saved to BankAccount.import_mapping_template for next time.
export const BUILTIN_TEMPLATES = {
  "Wells Fargo": {
    header_row: 1,
    columns: {
      transaction_date: "DATE",
      description: "DESCRIPTION",
      amount: "AMOUNT",
      vendor_name: null,
      external_id: null,
      check_number: "CHECK #",
    },
    date_format: "M/d/yyyy",
    amount_sign_convention: "signed",
    type_column: null,
    debit_credit_values: null,
    status_column: "STATUS",
    skip_status_values: ["Pending"],
  },
  "Chase": {
    header_row: 1,
    columns: {
      transaction_date: "Posting Date",
      description: "Description",
      amount: "Amount",
      vendor_name: null,
      external_id: null,
      check_number: "Check or Slip #",
    },
    date_format: "M/d/yyyy",
    amount_sign_convention: "signed",
    type_column: null,
    debit_credit_values: null,
    status_column: null,
    skip_status_values: [],
  },
};

export const DATE_FORMAT_CHOICES = [
  { value: "M/d/yyyy",   label: "M/D/YYYY (e.g. 1/30/2026)" },
  { value: "MM/dd/yyyy", label: "MM/DD/YYYY (e.g. 01/30/2026)" },
  { value: "yyyy-MM-dd", label: "YYYY-MM-DD (e.g. 2026-01-30)" },
  { value: "dd/MM/yyyy", label: "DD/MM/YYYY (e.g. 30/01/2026)" },
  { value: "M-d-yyyy",   label: "M-D-YYYY (e.g. 1-30-2026)" },
];

const ISO_DATE = "yyyy-MM-dd";

/**
 * Strips a UTF-8 BOM if present.
 */
function stripBOM(s) {
  if (typeof s !== "string") return s;
  return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
}

/**
 * Parse a CSV File using Papaparse. Returns { headers, rows } where rows
 * are objects keyed by header name. Throws on parse failure.
 */
export function parseCsvFile(file) {
  return new Promise((resolve, reject) => {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: "greedy",
      dynamicTyping: false,
      transformHeader: (h) => stripBOM(h).trim(),
      complete: (results) => {
        if (results.errors && results.errors.length > 0) {
          // Some Papa errors are recoverable (e.g. unmatched quotes on a
          // single row). Surface them but don't fail the whole parse.
          console.warn("[csvImport] papaparse warnings", results.errors.slice(0, 10));
        }
        const headers = (results.meta?.fields || []).map(h => stripBOM(h).trim());
        resolve({ headers, rows: results.data || [] });
      },
      error: (err) => reject(err),
    });
  });
}

/**
 * Try every built-in template against the headers; return the first match.
 * Match = every required source column listed in template.columns is
 * present in the file headers (case-sensitive). Returns null if no match.
 */
export function autoDetectTemplate(headers, bankName) {
  // Prefer the bank's own template if its headers fit.
  if (bankName && BUILTIN_TEMPLATES[bankName] && templateMatches(BUILTIN_TEMPLATES[bankName], headers)) {
    return { name: bankName, template: BUILTIN_TEMPLATES[bankName] };
  }
  for (const [name, tpl] of Object.entries(BUILTIN_TEMPLATES)) {
    if (templateMatches(tpl, headers)) return { name, template: tpl };
  }
  return null;
}

function templateMatches(template, headers) {
  const required = ["transaction_date", "description", "amount"];
  return required.every(field => {
    const sourceCol = template.columns?.[field];
    return sourceCol && headers.includes(sourceCol);
  });
}

/**
 * Normalize one parsed CSV row (object keyed by source headers) into the
 * shape importBankTransaction expects: { transaction_date (yyyy-MM-dd),
 * amount (signed number), description, vendor_name, external_id, _skip_reason }.
 *
 * Returns { ok: true, row } on success or { ok: false, reason } on failure.
 * Skipped rows (e.g. STATUS=Pending) return { ok: false, reason: 'skipped:status' }.
 */
export function normalizeRow(rawRow, mapping) {
  const cols = mapping.columns || {};
  const dateRaw = cols.transaction_date ? rawRow[cols.transaction_date] : null;
  const descRaw = cols.description ? rawRow[cols.description] : null;
  const amountRaw = cols.amount ? rawRow[cols.amount] : null;
  const vendorRaw = cols.vendor_name ? rawRow[cols.vendor_name] : null;
  const externalRaw = cols.external_id ? rawRow[cols.external_id] : null;
  const checkNumRaw = cols.check_number ? rawRow[cols.check_number] : null;

  // Status / skip filter
  if (mapping.status_column && Array.isArray(mapping.skip_status_values) && mapping.skip_status_values.length > 0) {
    const statusVal = (rawRow[mapping.status_column] || "").toString().trim().toLowerCase();
    if (statusVal && mapping.skip_status_values.some(v => v.toLowerCase() === statusVal)) {
      return { ok: false, reason: `skipped:status=${statusVal}` };
    }
  }

  if (!dateRaw || !descRaw || amountRaw === undefined || amountRaw === null || amountRaw === "") {
    return { ok: false, reason: "missing_required_field" };
  }

  // Date
  const parsed = parseDate(String(dateRaw).trim(), mapping.date_format || "M/d/yyyy", new Date());
  if (!isValidDate(parsed)) {
    return { ok: false, reason: `invalid_date:${dateRaw}` };
  }
  const transaction_date = formatDate(parsed, ISO_DATE);

  // Amount
  let amountNumber = parseAmount(amountRaw);
  if (amountNumber === null || !Number.isFinite(amountNumber)) {
    return { ok: false, reason: `invalid_amount:${amountRaw}` };
  }
  if (mapping.amount_sign_convention === "abs_with_type") {
    const typeVal = mapping.type_column ? (rawRow[mapping.type_column] || "").toString().trim() : "";
    const debitMatch = mapping.debit_credit_values?.debit;
    const creditMatch = mapping.debit_credit_values?.credit;
    const abs = Math.abs(amountNumber);
    if (debitMatch && typeVal && typeVal.toLowerCase() === debitMatch.toLowerCase()) {
      amountNumber = -abs; // outflow
    } else if (creditMatch && typeVal && typeVal.toLowerCase() === creditMatch.toLowerCase()) {
      amountNumber = abs; // inflow
    } else {
      return { ok: false, reason: `unknown_type_value:${typeVal}` };
    }
  }
  // signed: leave as-is.

  return {
    ok: true,
    row: {
      transaction_date,
      amount: amountNumber,
      description: String(descRaw).trim(),
      vendor_name: vendorRaw ? String(vendorRaw).trim() : null,
      external_id: externalRaw ? String(externalRaw).trim() : null,
      check_number: checkNumRaw != null && String(checkNumRaw).trim() !== "" ? String(checkNumRaw).trim() : null,
    },
  };
}

/**
 * Strip currency symbols, thousands separators, parens-for-negative.
 */
function parseAmount(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (!s) return null;
  // Parens-for-negative: "(123.45)" -> "-123.45"
  let negParens = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negParens = true;
    s = s.slice(1, -1);
  }
  // Strip $ and thousands separators
  s = s.replace(/[$£€,\s]/g, "");
  if (s === "" || s === "-") return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negParens ? -n : n;
}

/**
 * Absolute, cents-rounded amount used in every dedup/ordinal key. Stored
 * BankTransaction rows keep amount POSITIVE with a separate direction, and the
 * server RPC dedups on abs(amount). The CSV-normalized amount is SIGNED
 * (debits negative). Keying on the signed value meant incoming debits (e.g.
 * -170.75) never matched their stored positive counterpart (170.75) — so every
 * debit looked new on re-import. Normalizing to abs here aligns the client
 * fingerprint with both the stored rows and the server's abs-based dedup.
 */
function amountKey(amount) {
  return Math.abs(Number(amount) || 0).toFixed(2);
}

/**
 * Identity fingerprint used to group rows that share the same dedup key. Uses
 * the SAME fields buildDedupMap matches on — (date + absolute amount) plus
 * external_id, falling back to normalized description — so an incoming row's
 * occurrence ordinal lines up with the dup count buildDedupMap derives.
 */
function occurrenceFingerprint(row) {
  const base = `${row.transaction_date}|${amountKey(row.amount)}`;
  return row.external_id
    ? `${base}|ext:${row.external_id}`
    : `${base}|desc:${normalizeDescriptionLocal(row.description)}`;
}

/**
 * Count how many EXISTING (already-in-CRM) rows fall under each occurrence
 * fingerprint. Same fingerprint shape assignOccurrenceOrdinals uses, so the two
 * line up. Used by the "Import anyway" override to start the occurrence counter
 * ABOVE the copies already stored, so a forced row lands as a genuinely new
 * occurrence rather than colliding with (and being dropped by) the server's
 * import_seq-in-key dedup.
 *
 * @returns {Map<string, number>} fingerprint -> existing count
 */
export function fingerprintCounts(existingTxns) {
  const out = new Map();
  for (const t of existingTxns || []) {
    const fp = occurrenceFingerprint({
      transaction_date: t.transaction_date,
      amount: t.amount,
      external_id: t.external_id,
      description: t.description,
    });
    out.set(fp, (out.get(fp) || 0) + 1);
  }
  return out;
}

/**
 * Walk the normalized rows in file order and assign each a 0-based occurrence
 * ordinal WITHIN its fingerprint group (import_seq). MasterCare frequently pays
 * several residents the same rate, same day, with an identical description —
 * those rows are legitimately distinct, so the first gets seq 0, the second
 * seq 1, and so on. The ordinal is global-within-fingerprint and stable across
 * files (it only depends on the rows present and their order), which is what
 * lets the server's import_seq-in-key dedup catch accidental re-imports without
 * dropping genuine same-day duplicates.
 *
 * `baseCounts` (optional) seeds each fingerprint's counter — pass
 * fingerprintCounts(existingTxns) so the first forced occurrence starts one
 * past the copies already stored. Omit it (default) for the normal path where
 * seq counts from 0 and the server catches the overlap.
 *
 * Returns a Map: rowIndex -> import_seq. Skipped/invalid rows are omitted.
 */
export function assignOccurrenceOrdinals(normalizedRows, baseCounts = null) {
  const out = new Map();
  if (!normalizedRows?.length) return out;
  const counters = new Map();
  normalizedRows.forEach((r, i) => {
    if (!r?.ok) return;
    const fp = occurrenceFingerprint(r.row);
    const seq = counters.has(fp) ? counters.get(fp) : (baseCounts?.get(fp) || 0);
    out.set(i, seq);
    counters.set(fp, seq + 1);
  });
  return out;
}

/**
 * Quick client-side dedup pre-check for the preview screen. Loads existing
 * BankTransactions for the bank account in the date range covered by the
 * normalized rows, then matches each row by (date, amount, normalized
 * description) — same fingerprint shape as the server-side dedup in
 * importBankTransaction. Returns a Map: rowIndex -> existing transaction id.
 *
 * Count-aware: each existing CRM row is "claimed" by at most one incoming row,
 * so N identical incoming rows against M existing copies pre-drop only the
 * first M and let the remaining N-M import. Without this, all N were wrongly
 * flagged as already-in-CRM whenever a single match existed.
 *
 * This is a UX hint only. The server is the authority.
 */
export function buildDedupMap(existingTxns, normalizedRows) {
  const out = new Map();
  if (!existingTxns?.length || !normalizedRows?.length) return out;

  const byKey = new Map();
  for (const t of existingTxns) {
    const key = `${t.transaction_date}|${amountKey(t.amount)}`;
    const list = byKey.get(key) || [];
    list.push(t);
    byKey.set(key, list);
  }

  // Existing rows already matched to an earlier incoming occurrence. Ensures a
  // single CRM row can't dedup more than one incoming row of the same shape.
  const claimed = new Set();

  normalizedRows.forEach((r, i) => {
    if (!r.ok) return;
    const key = `${r.row.transaction_date}|${amountKey(r.row.amount)}`;
    const candidates = byKey.get(key) || [];
    if (!candidates.length) return;
    const inputDesc = normalizeDescriptionLocal(r.row.description);
    // External-id-first match (unclaimed), then normalized-description match.
    let match = null;
    if (r.row.external_id) {
      match = candidates.find(c => !claimed.has(c.id) && c.external_id && c.external_id === r.row.external_id);
    }
    if (!match) {
      match = candidates.find(c => !claimed.has(c.id) && normalizeDescriptionLocal(c.description || "") === inputDesc);
    }
    if (match) {
      claimed.add(match.id);
      out.set(i, match.id);
    }
  });

  return out;
}

function normalizeDescriptionLocal(s) {
  return (s || "").toString().toLowerCase().replace(/\s+/g, " ").trim();
}
