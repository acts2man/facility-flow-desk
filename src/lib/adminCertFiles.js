/**
 * Administrator Certificates - certificate FILES: the pure rules (no network, no React).
 *
 * The file itself lives in the PRIVATE bucket "admin-certificate-files" and is opened only through a short signed
 * link. admin_cert_file keeps the history: one current CERTIFICATE file per certificate, plus any number of other
 * documents (state approval email, exam results, mailing receipt, other). An executive may remove (hide) a document;
 * the stored file is kept and the row is never deleted. The database and the bucket enforce the
 * same limits; the checks here exist so a person hears "too big" before waiting for an upload.
 *
 * The data calls are in src/lib/adminCertificatesData.js.
 */

export const ADMIN_CERT_FILES_BUCKET = "admin-certificate-files";
export const MAX_CERT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB, the bucket's limit and the table's CHECK
export const CERT_FILE_TYPES = ["application/pdf", "image/png", "image/jpeg"];
export const CERT_FILE_ACCEPT = ".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg";
export const CERT_FILE_SIGNED_URL_SECONDS = 60;
export const CERT_FILE_HELP = "PDF, PNG or JPEG, up to 10 MB.";

const TYPE_BY_EXTENSION = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };

/**
 * The file's type as one of the three allowed values, or null. The browser's own type wins; when the browser gives
 * none (some do for a file dragged from a phone or a scanner), the extension decides.
 */
export function certFileType(file) {
  const given = String(file?.type || "").toLowerCase();
  if (given) return CERT_FILE_TYPES.includes(given) ? given : null;
  const ext = String(file?.name || "").toLowerCase().split(".").pop();
  return TYPE_BY_EXTENSION[ext] || null;
}

/** A sentence saying why this file cannot be uploaded, or null when it can. */
export function validateCertFile(file) {
  if (!file) return "Choose a file first.";
  if (!certFileType(file)) return "This file type is not allowed. Use a PDF, PNG or JPEG.";
  if (!Number.isFinite(file.size) || file.size <= 0) return "This file is empty.";
  if (file.size > MAX_CERT_FILE_BYTES) return `This file is ${formatFileSize(file.size)}. The limit is 10 MB.`;
  return null;
}

/** Letters, digits, dot, dash and underscore only; at most 120 characters, keeping the end (the extension). */
export function safeCertFileName(name) {
  const safe = String(name || "").replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "_");
  const trimmed = safe.length > 120 ? safe.slice(-120) : safe;
  return trimmed || "file";
}

/** `<certificateId>/<timestamp>-<safe file name>`: the certificate's own folder, which the database requires. */
export function buildCertFilePath(certificateId, fileName, nowMs = Date.now()) {
  if (!certificateId) throw new Error("A certificate is needed before a file can be uploaded.");
  return `${certificateId}/${nowMs}-${safeCertFileName(fileName)}`;
}

export function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Document kinds (database: admin_cert_file.kind, CHECK in 20261213161200_admin_cert_file_kinds_and_remove) ──
// Only "certificate" is limited to one current file per certificate; every other kind may have many.
export const CERT_DOC_KINDS = [
  { value: "certificate", label: "Certificate" },
  { value: "approval_email", label: "State approval email" },
  { value: "exam_results", label: "Exam results" },
  { value: "mailing_receipt", label: "Mailing receipt" },
  { value: "other", label: "Other" },
];
/** The kinds offered by "Add document". The certificate itself goes through Upload / Replace, which keeps one current. */
export const ADD_DOCUMENT_KINDS = CERT_DOC_KINDS.filter((k) => k.value !== "certificate");
export const CERT_NOTE_MAX = 200;
export const REMOVE_REASON_MIN = 5;
export const REMOVE_REASON_MAX = 200;

/** A row saved before kinds existed has no kind: it is a certificate. */
export const certDocKind = (row) => row?.kind || "certificate";
export const certDocKindLabel = (kind) => CERT_DOC_KINDS.find((k) => k.value === kind)?.label || "Other";
export const isRemovedCertDoc = (row) => !!row?.removed_at;

/** The trimmed note, or null for a blank one (the database saves blank as NULL too). */
export const normalizeCertNote = (text) => {
  const t = String(text ?? "").trim();
  return t ? t : null;
};
export function validateCertNote(text) {
  const t = String(text ?? "").trim();
  return t.length > CERT_NOTE_MAX ? `The note is ${t.length} characters. The limit is ${CERT_NOTE_MAX}.` : null;
}
/** Why this removal reason will be refused, or null. The same limits as the database (after trimming). */
export function validateRemoveReason(text) {
  const t = String(text ?? "").trim();
  if (t.length < REMOVE_REASON_MIN) return `Say why in at least ${REMOVE_REASON_MIN} characters.`;
  if (t.length > REMOVE_REASON_MAX) return `The reason is ${t.length} characters. The limit is ${REMOVE_REASON_MAX}.`;
  return null;
}

/** The one current CERTIFICATE file among a certificate's rows (not another kind, not removed), or null. */
export const currentCertFile = (rows) =>
  (rows || []).find((r) => r.is_current && certDocKind(r) === "certificate" && !isRemovedCertDoc(r)) || null;

/** Newest first, the current file on top. */
export function sortCertFiles(rows) {
  return [...(rows || [])].sort((a, b) => {
    if (!!a.is_current !== !!b.is_current) return a.is_current ? -1 : 1;
    return String(b.uploaded_at || "").localeCompare(String(a.uploaded_at || ""));
  });
}

/**
 * The history for the screen: documents that are not removed, grouped by kind in CERT_DOC_KINDS order (empty groups
 * left out, each group current first then newest), and the removed documents separately, newest removal first.
 */
export function groupCertDocs(rows) {
  const visible = (rows || []).filter((r) => !isRemovedCertDoc(r));
  const groups = CERT_DOC_KINDS
    .map((k) => ({ kind: k.value, label: k.label, rows: sortCertFiles(visible.filter((r) => certDocKind(r) === k.value)) }))
    .filter((g) => g.rows.length > 0);
  const removed = (rows || []).filter(isRemovedCertDoc)
    .sort((a, b) => String(b.removed_at || "").localeCompare(String(a.removed_at || "")));
  return { groups, removed };
}

/** The database's refusal of a removal, said plainly. */
export function explainRemoveError(err) {
  const code = err?.code;
  if (code === "42501") return "Only an Executive Director or App Manager can remove a document.";
  if (code === "P0002") return "This document was already removed, or it is no longer there. The list has been refreshed.";
  if (code === "22023") return `Say why in ${REMOVE_REASON_MIN} to ${REMOVE_REASON_MAX} characters.`;
  return `The document was not removed${err?.message ? ` (${err.message})` : ""}.`;
}

/**
 * What to tell the person when the upload reached storage but its record did not save. `stage` says how far it got:
 *   "replace" - the old file could not be marked replaced (nothing changed in the list);
 *   "record"  - the old file (if any) was marked replaced, but the new file's record was not saved.
 */
export function certFileRecordFailureMessage({ stage, storagePath, reason, hadCurrent }) {
  const why = reason ? ` (${reason})` : "";
  const left = `The uploaded file is in storage at "${storagePath}" with no record pointing to it.`;
  if (stage === "replace") {
    return `The file uploaded, but the earlier file could not be marked replaced${why}, so the new file was not added to the list. ${left} Press "Try saving the record again".`;
  }
  const old = hadCurrent ? " The earlier file is already marked replaced, so this certificate shows no current file until the record is saved." : "";
  return `The file uploaded, but its record was not saved${why}.${old} ${left} Press "Try saving the record again".`;
}
