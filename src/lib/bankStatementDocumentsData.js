/**
 * Data layer for bank statement PDFs (`bank_statement_document` + the private
 * `bank-statements` storage bucket).
 *
 * Mirrors src/lib/facilityDocumentsData.js's private-bucket pattern:
 *
 * 0. VIEW/UPLOAD REQUIRE FINANCE ACCESS. RLS on both the table and the
 *    `bank-statements` bucket requires has_finance_access() — the calls
 *    below will 42501/permission-denied for a non-finance seat, not just
 *    render an empty list. This is enforced in Postgres, not merely by the
 *    app's tab_access / nav gate (see the finance-only route gate in
 *    src/lib/permissions.js for the client-side mirror).
 *
 * 1. THE BUCKET IS PRIVATE. getPublicUrl() 400s here. Every read of the bytes
 *    goes through createSignedUrl(), which expires — which is why the row
 *    stores `storage_path`, never a URL.
 *
 * 2. NEVER HARD-DELETE. There is no `remove` function here that deletes a
 *    row. `softDeleteStatement()` sets deleted_at/deleted_by/delete_reason;
 *    the row and its storage object are kept permanently. The newest
 *    non-deleted row per (bank_account_id, statement_month) is "current";
 *    older non-deleted rows are prior versions.
 *
 * 3. STATEMENT MONTH IS PACIFIC, NEVER A UTC SLICE. Callers pass the
 *    reconciliation screen's own 'YYYY-MM' month key (itself sourced from
 *    todayLA()/the month picker, never `.toISOString().slice(0,10)`);
 *    `monthKeyToStatementMonthDate()` turns that into the first-of-month
 *    DATE the column expects without ever touching a JS Date object.
 *
 * 4. EVERY READ CARRIES AN EXPLICIT LIMIT — PostgREST silently caps an
 *    unbounded select at 1000 rows.
 */

import { supabase } from "@/lib/supabaseClient";

/** Ceiling on every list read in this module. */
export const ROW_LIMIT = 1000;

/** The bucket every bank statement PDF lives in. Private — signed URLs only. */
export const BANK_STATEMENTS_BUCKET = "bank-statements";

/** Hard cap enforced client-side ahead of the storage bucket's own limit. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB

/** Leadership tier allowed to soft-delete a statement (CLAUDE.md sec 10). */
export const STATEMENT_DELETE_ROLES = new Set([
  "app_manager",
  "executive_director",
  "office_manager",
]);

const COLUMNS = [
  "id", "bank_account_id", "llc_id", "statement_month", "storage_path",
  "file_name", "file_size", "uploaded_by", "uploaded_at", "notes",
  "deleted_at", "deleted_by", "delete_reason", "created_at", "updated_at",
].join(", ");

/** 'YYYY-MM' (reconciliation month key) -> first-of-month 'YYYY-MM-DD'. Pure string op — never a Date/UTC slice. */
export function monthKeyToStatementMonthDate(monthKey) {
  if (!/^\d{4}-\d{2}$/.test(monthKey || "")) return null;
  return `${monthKey}-01`;
}

/** first-of-month 'YYYY-MM-DD' -> 'YYYY-MM' reconciliation month key. */
export function statementMonthDateToMonthKey(dateStr) {
  return (dateStr || "").slice(0, 7) || null;
}

// ---------------------------------------------------------------------------
// Reads.
// ---------------------------------------------------------------------------

/**
 * All non-deleted statement rows for one bank account, newest upload first —
 * enough to derive "current" (rows[0] per month) and "prior versions"
 * (rows[1..]) client-side without a second round trip per month.
 *
 * @param {string} bankAccountId
 */
export async function listBankStatementDocuments(bankAccountId) {
  if (!bankAccountId) return [];
  const { data, error } = await supabase
    .from("bank_statement_document")
    .select(COLUMNS)
    .eq("bank_account_id", bankAccountId)
    .is("deleted_at", null)
    .order("uploaded_at", { ascending: false })
    .limit(ROW_LIMIT);
  if (error) throw error;
  return data || [];
}

/**
 * Group a flat list (from listBankStatementDocuments) by statement_month
 * ('YYYY-MM' key), newest upload first within each month, so the caller can
 * read `group.current` (rows[0]) and `group.priorVersions` (rows.slice(1))
 * directly.
 *
 * @param {Array} rows
 * @returns {Map<string, Array>} monthKey -> rows (newest first)
 */
export function groupStatementsByMonth(rows) {
  const byMonth = new Map();
  for (const r of rows || []) {
    const key = statementMonthDateToMonthKey(r.statement_month);
    if (!key) continue;
    const list = byMonth.get(key) || [];
    list.push(r);
    byMonth.set(key, list);
  }
  return byMonth;
}

// ---------------------------------------------------------------------------
// Signed URLs. The bucket is private — this is the ONLY way to read the bytes.
// ---------------------------------------------------------------------------

/**
 * A time-limited URL to view/download one statement PDF.
 *
 * @param {object} doc a bank_statement_document row
 * @param {{expiresIn?: number, download?: boolean}} [opts]
 * @returns {Promise<string>}
 */
export async function getStatementSignedUrl(doc, { expiresIn = 3600, download = false } = {}) {
  if (!doc?.storage_path) throw new Error("This statement has no storage path on file.");
  const { data, error } = await supabase.storage
    .from(BANK_STATEMENTS_BUCKET)
    .createSignedUrl(doc.storage_path, expiresIn, download ? { download: doc.file_name || true } : undefined);
  if (error) throw error;
  if (!data?.signedUrl) throw new Error("Could not sign a URL for this statement.");
  return data.signedUrl;
}

// ---------------------------------------------------------------------------
// Writes.
// ---------------------------------------------------------------------------

/** Storage keys tolerate very little — everything else becomes an underscore. */
function sanitizeFileName(name) {
  const safe = String(name || "statement.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
  return safe.length > 120 ? safe.slice(-120) : safe;
}

function randomId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** `{llc_id}/{bank_account_id}/{YYYY-MM}/{uuid}.pdf` — the convention. */
export function buildStatementStoragePath(llcId, bankAccountId, monthKey) {
  return `${llcId || "unassigned"}/${bankAccountId}/${monthKey}/${randomId()}.pdf`;
}

/** The signed-in user, for uploaded_by. */
async function currentUploaderEmail() {
  const { data } = await supabase.auth.getUser();
  return data?.user?.email || data?.user?.id || null;
}

/**
 * Upload one statement PDF and insert its bank_statement_document row.
 * Uploaded first; the row is written only once the object exists. If the row
 * insert fails, the just-uploaded object is removed so a failed upload never
 * leaves bytes nobody can reach — same ordering as uploadFacilityDocuments().
 *
 * @param {object} p
 * @param {string} p.bankAccountId
 * @param {string?} p.llcId   canonical LLC-NNNN code, derived by the caller
 *   from the bank account (never hardcoded — CLAUDE.md sec 3.3).
 * @param {string} p.monthKey 'YYYY-MM' — the reconciliation screen's own
 *   month key (Pacific-derived; never a UTC slice).
 * @param {File} p.file
 * @param {string?} p.notes
 * @returns {Promise<object>} the inserted row
 */
export async function uploadBankStatementDocument({ bankAccountId, llcId, monthKey, file, notes = null }) {
  if (!bankAccountId) throw new Error("No bank account to attach this statement to.");
  if (!monthKey) throw new Error("No statement month selected.");
  if (!file) throw new Error("No file selected.");
  if ((file.type && file.type !== "application/pdf") && !/\.pdf$/i.test(file.name || "")) {
    throw new Error("Only PDF files are accepted for bank statements.");
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Max is 25 MB.`);
  }

  const statementMonth = monthKeyToStatementMonthDate(monthKey);
  if (!statementMonth) throw new Error("Invalid statement month.");

  const path = buildStatementStoragePath(llcId, bankAccountId, monthKey);
  const { error: uploadError } = await supabase.storage
    .from(BANK_STATEMENTS_BUCKET)
    .upload(path, file, { upsert: false, contentType: "application/pdf" });
  if (uploadError) throw new Error(uploadError.message);

  const uploadedBy = await currentUploaderEmail();

  const { data: row, error: insertError } = await supabase
    .from("bank_statement_document")
    .insert({
      bank_account_id: bankAccountId,
      llc_id: llcId || null,
      statement_month: statementMonth,
      storage_path: path,
      file_name: file.name || sanitizeFileName(file.name),
      file_size: Number.isFinite(file.size) ? file.size : null,
      uploaded_by: uploadedBy,
      notes: notes || null,
    })
    .select(COLUMNS)
    .single();

  if (insertError) {
    // Bytes are up but no row points at them — take them back down.
    await supabase.storage.from(BANK_STATEMENTS_BUCKET).remove([path]);
    throw insertError;
  }
  return row;
}

/**
 * Soft-delete a statement row. Never removes the row or the storage object —
 * only sets deleted_at/deleted_by/delete_reason. RLS additionally restricts
 * this UPDATE to the Leadership tier (app_manager, executive_director,
 * office_manager); a caller outside that tier gets a Postgres permission
 * error via the update-policy mismatch, not a client-side-only refusal.
 *
 * @param {string} id
 * @param {{deletedBy: string, reason?: string}} p
 */
export async function softDeleteStatement(id, { deletedBy, reason = null } = {}) {
  if (!id) throw new Error("No statement to delete.");
  const { error } = await supabase
    .from("bank_statement_document")
    .update({
      deleted_at: new Date().toISOString(),
      deleted_by: deletedBy || null,
      delete_reason: reason || null,
    })
    .eq("id", id);
  if (error) throw error;
}

export function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
