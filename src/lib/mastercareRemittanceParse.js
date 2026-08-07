/**
 * MasterCare remittance file parser (Screen 1 of the remittance workflow).
 *
 * MasterCare emails a weekly payment table. The operator either pastes the
 * copied table (tab- or comma-separated) or uploads the same table as
 * .csv/.xlsx. This module turns either shape into `mastercare_remittance`
 * rows. It is PURE — no Supabase, no React — so the quirks below are covered
 * by unit tests (src/lib/__tests__/mastercareRemittanceParse.test.js).
 *
 * The real file's quirks (verified against an actual weekly file):
 *   - 8 columns, ALWAYS read BY POSITION (the resident label sits in the
 *     column position where a date would be expected, so header-name mapping
 *     is not safe):
 *       0 Confirmation no. | 1 Invoice no. ("P26080402 - 4001459")
 *       2 resident label ("A Webb Jul") | 3 Process date (M/D/YYYY)
 *       4 Currency | 5 Amount (may be quoted with commas: "7,200.00")
 *       6 Payment method | 7 Status (Processed | Scheduled)
 *   - Facility section headers appear as single-cell rows ("Abounding Peace").
 *   - The column-header row repeats throughout the file.
 *   - Blank rows are scattered between sections.
 *
 * A row is DATA only when column 1 carries a "P" batch number AND column 5
 * parses to a number. Everything else is skipped with a reason.
 */

import Papa from "papaparse";

// Column positions in the MasterCare table. Read by index, never by header
// name — see the module note above.
export const REMITTANCE_COLUMNS = Object.freeze({
  confirmation: 0,
  invoiceNo: 1,
  residentLabel: 2,
  processDate: 3,
  currency: 4,
  amount: 5,
  paymentMethod: 6,
  status: 7,
});

// Skip reasons surfaced in the preview so the operator can see WHY a line in
// their paste did not become a row.
export const SKIP_REASONS = Object.freeze({
  BLANK: "blank",
  SECTION_HEADER: "section_header",
  COLUMN_HEADER: "column_header",
  NOT_A_DATA_ROW: "not_a_data_row",
  INVALID_AMOUNT: "invalid_amount",
  DUPLICATE_IN_FILE: "duplicate_in_file",
});

function stripBOM(s) {
  if (typeof s !== "string") return s;
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/**
 * Cell -> trimmed string. Excel hands back Date objects and numbers when a
 * sheet is read with cellDates; both normalize here rather than at every
 * call site.
 */
export function cellText(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return isoFromDateParts(value);
  return stripBOM(String(value)).trim();
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

// A Date's LOCAL calendar parts as yyyy-MM-dd. Local (not UTC) because an
// Excel date cell is a wall-clock date with no timezone — reading it in UTC
// shifts it a day west of Greenwich. Never use toISOString() here.
function isoFromDateParts(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Process date -> 'yyyy-MM-dd', or null when unparseable.
 * Accepts M/D/YYYY (the real file), M/D/YY, an already-ISO string, and the
 * Date objects an .xlsx read produces.
 */
export function normalizeProcessDate(raw) {
  if (raw instanceof Date) return isoFromDateParts(raw) || null;
  const s = cellText(raw);
  if (!s) return null;

  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const [, y, m, d] = iso;
    return `${y}-${pad2(Number(m))}-${pad2(Number(d))}`;
  }

  const mdy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (mdy) {
    const month = Number(mdy[1]);
    const day = Number(mdy[2]);
    let year = Number(mdy[3]);
    if (year < 100) year += 2000;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }

  return null;
}

/**
 * Add whole days to a 'yyyy-MM-dd' string and return 'yyyy-MM-dd'.
 *
 * Pure calendar math on UTC parts — no local timezone, no toISOString slice
 * (CLAUDE.md timezone rule / the ESLint guard). Only used for the
 * process_date + 5 expected-arrival window, which is a calendar offset.
 */
export function addDaysISO(iso, days) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() + (Number(days) || 0));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/**
 * Amount -> number, or null. Strips $ / thousands separators / whitespace and
 * reads parens as negative. The paste form quotes thousands ("7,200.00"), and
 * Papa hands the quoted value back with the comma intact.
 */
export function parseAmount(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  let s = cellText(raw);
  if (!s) return null;
  let negParens = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negParens = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$£€,\s]/g, "");
  if (s === "" || s === "-") return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negParens ? -n : n;
}

/**
 * "P26080402 - 4001459" -> { batch_ref: 'P26080402', confirmation_no: '4001459' }.
 * Returns nulls when the cell carries no "P" batch number (which is how
 * section headers and stray text get rejected).
 */
export function splitInvoiceNo(raw) {
  const s = cellText(raw);
  if (!s) return { batch_ref: null, confirmation_no: null };

  // Split on the first dash (ASCII hyphen or a unicode dash Excel may emit).
  const parts = s.split(/[-‐-―]/);
  const left = (parts[0] || "").trim();
  const right = parts.length > 1 ? parts.slice(1).join("-").trim() : "";

  if (!/^P\s*\d+$/i.test(left)) return { batch_ref: null, confirmation_no: null };

  const batch_ref = left.replace(/\s+/g, "");
  const confirmation_no = right.replace(/\D/g, "");
  return { batch_ref, confirmation_no: confirmation_no || null };
}

/** 'Processed' / 'Scheduled' canonical casing; anything else passes through. */
export function normalizeMcStatus(raw) {
  const s = cellText(raw);
  if (!s) return null;
  const low = s.toLowerCase();
  if (low.startsWith("processed")) return "Processed";
  if (low.startsWith("scheduled")) return "Scheduled";
  return s;
}

function isColumnHeaderRow(cells) {
  const first = cellText(cells[REMITTANCE_COLUMNS.confirmation]).toLowerCase();
  if (first.startsWith("confirmation")) return true;
  // Some pastes lose the first cell but keep the rest of the header.
  const second = cellText(cells[REMITTANCE_COLUMNS.invoiceNo]).toLowerCase();
  return second.startsWith("invoice no");
}

function nonEmptyCount(cells) {
  return cells.filter((c) => cellText(c) !== "").length;
}

/**
 * One row of cells -> { ok: true, row } or { ok: false, reason }.
 * `row` is the parsed shape, NOT yet the DB insert (see
 * toRemittanceInsert in mastercareRemittanceImport.js).
 */
export function parseRemittanceRow(cells) {
  const arr = Array.isArray(cells) ? cells : [];
  const filled = nonEmptyCount(arr);

  if (filled === 0) return { ok: false, reason: SKIP_REASONS.BLANK };
  if (filled === 1) return { ok: false, reason: SKIP_REASONS.SECTION_HEADER };
  if (isColumnHeaderRow(arr)) return { ok: false, reason: SKIP_REASONS.COLUMN_HEADER };

  const { batch_ref, confirmation_no } = splitInvoiceNo(arr[REMITTANCE_COLUMNS.invoiceNo]);
  if (!batch_ref) return { ok: false, reason: SKIP_REASONS.NOT_A_DATA_ROW };

  const amount = parseAmount(arr[REMITTANCE_COLUMNS.amount]);
  if (amount === null) return { ok: false, reason: SKIP_REASONS.INVALID_AMOUNT };

  // The confirmation column (0) is the fallback when the invoice cell carries
  // the batch number but no " - NNNN" suffix.
  const confirmFallback = cellText(arr[REMITTANCE_COLUMNS.confirmation]).replace(/\D/g, "");

  const processDateRaw = arr[REMITTANCE_COLUMNS.processDate];
  const process_date = normalizeProcessDate(processDateRaw);

  return {
    ok: true,
    row: {
      batch_ref,
      confirmation_no: confirmation_no || confirmFallback || null,
      invoice_label: cellText(arr[REMITTANCE_COLUMNS.residentLabel]) || null,
      process_date,
      process_date_raw: cellText(processDateRaw) || null,
      amount,
      payment_method: cellText(arr[REMITTANCE_COLUMNS.paymentMethod]) || null,
      mc_status: normalizeMcStatus(arr[REMITTANCE_COLUMNS.status]),
    },
  };
}

function rowKey(row) {
  return `${row.batch_ref}|${row.confirmation_no || ""}`;
}

/**
 * Matrix (array of cell arrays, as produced by a paste or an .xlsx read) ->
 * { rows, skipped, warnings, duplicateInFileCount }.
 *
 * - rows: valid data rows, first occurrence of each (batch_ref, confirmation_no).
 * - skipped: [{ line, reason, preview }] for every rejected line.
 * - warnings: rows that imported but lost something (currently: unreadable
 *   process date, which leaves expected_arrival_date null).
 */
export function parseRemittanceMatrix(matrix) {
  const rows = [];
  const skipped = [];
  const warnings = [];
  const seen = new Set();

  (Array.isArray(matrix) ? matrix : []).forEach((cells, i) => {
    const line = i + 1;
    const result = parseRemittanceRow(cells);
    if (!result.ok) {
      // Blank lines are noise, not something the operator needs to review.
      if (result.reason !== SKIP_REASONS.BLANK) {
        skipped.push({ line, reason: result.reason, preview: previewOf(cells) });
      }
      return;
    }
    const key = rowKey(result.row);
    if (seen.has(key)) {
      skipped.push({ line, reason: SKIP_REASONS.DUPLICATE_IN_FILE, preview: previewOf(cells) });
      return;
    }
    seen.add(key);
    if (!result.row.process_date) {
      warnings.push({
        line,
        message: `Unreadable process date "${result.row.process_date_raw || ""}" — imported without an expected arrival date.`,
      });
    }
    rows.push(result.row);
  });

  return {
    rows,
    skipped,
    warnings,
    duplicateInFileCount: skipped.filter((s) => s.reason === SKIP_REASONS.DUPLICATE_IN_FILE).length,
  };
}

function previewOf(cells) {
  return (Array.isArray(cells) ? cells : [])
    .map(cellText)
    .filter(Boolean)
    .join(" | ")
    .slice(0, 120);
}

/**
 * Pasted text (tab- OR comma-separated) -> parse result. Papa auto-detects the
 * delimiter and handles the quoted "7,200.00" amounts; header:false because the
 * file's header row repeats and is skipped by position rules instead.
 */
export function parseRemittanceText(text) {
  const raw = stripBOM(String(text || ""));
  if (!raw.trim()) return { rows: [], skipped: [], warnings: [], duplicateInFileCount: 0 };
  const result = Papa.parse(raw, {
    header: false,
    skipEmptyLines: false,
    dynamicTyping: false,
  });
  if (result.errors?.length) {
    // Recoverable per-row issues (ragged rows are normal here) — the position
    // rules below decide what actually counts as data.
    console.warn("[mastercareRemittanceParse] papaparse warnings", result.errors.slice(0, 5));
  }
  return parseRemittanceMatrix(result.data || []);
}

/** Total of the parsed rows' amounts. */
export function sumAmounts(rows) {
  return (rows || []).reduce((sum, r) => sum + (Number(r?.amount) || 0), 0);
}
