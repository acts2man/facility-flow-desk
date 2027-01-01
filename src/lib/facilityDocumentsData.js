/**
 * Data layer for facility documents (`facility_document` + the private
 * `facility-documents` storage bucket).
 *
 * ONE TABLE, EVERY TAB. A document belongs to a facility and, optionally, to
 * one record inside that facility — an insurance policy, a lease, a licensing
 * visit and so on. `entity_type` says which tab the document was filed from and
 * `entity_id` says which record; `entity_type='general'` is a facility document
 * that is not tied to a specific record (entity_id stays NULL — chk_facdoc_entity
 * enforces exactly that pairing).
 *
 * THE RULES THIS MODULE EXISTS TO ENFORCE
 *
 * 1. THE BUCKET IS PRIVATE. getPublicUrl() returns a URL that 400s here. Every
 *    read of the bytes goes through createSignedUrl(), which expires — which is
 *    why the row stores `storage_path`, never a URL.
 *
 * 2. THE OBJECT GOES FIRST ON DELETE. removeFacilityDocument() deletes the
 *    storage object and only deletes the row once that succeeded. The reverse
 *    order would orphan bytes nobody can find, let alone clean up.
 *
 * 3. EVERY READ CARRIES AN EXPLICIT LIMIT. PostgREST silently caps an unbounded
 *    select at 1000 rows, which reads as "that's all there is".
 *
 * 4. EXPIRY IS COMPARED AGAINST THE PACIFIC CALENDAR DATE. Callers pass
 *    todayLA(); a UTC "today" would flag a document expired up to a day early.
 *
 * Option lists below are transcribed from the table's CHECK constraints.
 */

import { supabase } from "@/lib/supabaseClient";

/** Ceiling on every list read in this module. */
export const ROW_LIMIT = 500;

/** The bucket every facility document lives in. Private — signed URLs only. */
export const FACILITY_DOCUMENTS_BUCKET = "facility-documents";

/** A document is flagged amber this many days before it expires. */
export const EXPIRING_SOON_DAYS = 60;

// ---------------------------------------------------------------------------
// Option lists — transcribed from facility_document's CHECK constraints.
// ---------------------------------------------------------------------------

/** facility_document_entity_type_check */
export const ENTITY_TYPES = [
  "general", "insurance_policy", "lease", "license", "utility_account",
  "association", "service_contract", "maintenance", "licensing_visit", "fire_extinguisher", "tax", "company_filing", "anthem",
];

/** facility_document_document_type_check */
export const DOCUMENT_TYPES = [
  "lease_agreement", "lease_amendment", "insurance_policy", "certificate_of_insurance",
  "admin_certificate", "background_clearance", "lic500", "business_license",
  "ccld_license", "fire_clearance", "inspection_report", "deficiency_notice",
  "plan_of_correction", "civil_penalty", "invoice", "receipt", "warranty",
  "service_agreement", "utility_bill", "photo", "correspondence", "other",
  "meal_plan", "diet_order", "staff_association",
  "tax_return", "tax_payment", "tax_notice",
  "articles_of_organization", "statement_of_information", "ein_letter", "operating_agreement", "cdss_application",
  "payment_proof", "w9", "business_associate_agreement", "anthem_contract",
];

const DOCUMENT_TYPE_LABELS = {
  lease_agreement: "Lease agreement",
  lease_amendment: "Lease amendment",
  insurance_policy: "Insurance policy",
  certificate_of_insurance: "Certificate of insurance (COI)",
  admin_certificate: "Administrator certificate",
  background_clearance: "Background clearance",
  lic500: "LIC 500",
  business_license: "Business license",
  ccld_license: "CCLD license",
  fire_clearance: "Fire clearance",
  inspection_report: "Inspection report",
  deficiency_notice: "Deficiency notice",
  plan_of_correction: "Plan of correction",
  civil_penalty: "Civil penalty",
  invoice: "Invoice",
  payment_proof: "Payment proof (Zelle / check)",
  receipt: "Receipt",
  warranty: "Warranty",
  service_agreement: "Service agreement",
  utility_bill: "Utility bill",
  photo: "Photo",
  correspondence: "Correspondence",
  other: "Other",
  meal_plan: "Meal plan / menu",
  diet_order: "Diet order",
  staff_association: "Staff association",
  tax_return: "Tax return",
  tax_payment: "Tax payment / confirmation",
  tax_notice: "Tax notice",
  articles_of_organization: "Articles of Organization",
  statement_of_information: "Statement of Information",
  ein_letter: "EIN letter",
  operating_agreement: "Operating agreement",
  cdss_application: "CDSS application / submission",
  w9: "W-9",
  business_associate_agreement: "Business associate agreement (BAA)",
  anthem_contract: "Anthem contract",
};

/**
 * Human label for the tab a document was filed from. Shown as "Source tab" in
 * the Documents tab so a row says where it came from, not just what it is.
 */
const ENTITY_TYPE_LABELS = {
  general: "Uploaded directly",
  insurance_policy: "Insurance",
  lease: "Lease",
  license: "Licenses",
  utility_account: "Utilities",
  association: "Associations",
  service_contract: "Services",
  maintenance: "Maintenance",
  licensing_visit: "Licensing visit",
  fire_extinguisher: "Fire Extinguishers",
  tax: "Taxes",
  company_filing: "Company Filings",
  anthem: "Anthem",
};

/**
 * entity_type → the Operations sub-tab that owns it. `general` has no owning
 * sub-tab (it lives in Documents itself), so it maps to null.
 */
const ENTITY_TYPE_OPERATIONS_TAB = {
  general: null,
  insurance_policy: "insurance",
  lease: "lease",
  license: "licenses",
  utility_account: "utilities",
  association: "associations",
  service_contract: "services",
  maintenance: "maintenance",
  licensing_visit: "licensing",
  fire_extinguisher: "fire_extinguishers",
  tax: null,
  company_filing: null,
  anthem: null,
};

/**
 * The document types worth offering per tab. A narrower list than the full
 * CHECK constraint so the Insurance tab is not asking about utility bills; the
 * shared component takes an explicit `documentTypes` prop to override it.
 */
export const DOCUMENT_TYPES_BY_ENTITY = {
  insurance_policy: ["certificate_of_insurance", "insurance_policy", "correspondence", "invoice", "other"],
  lease: ["lease_agreement", "lease_amendment", "correspondence", "other"],
  license: ["ccld_license", "business_license", "fire_clearance", "inspection_report", "correspondence", "other"],
  utility_account: ["utility_bill", "correspondence", "other"],
  association: ["admin_certificate", "lic500", "background_clearance", "correspondence", "other"],
  service_contract: ["service_agreement", "invoice", "receipt", "correspondence", "other"],
  maintenance: ["invoice", "payment_proof", "receipt", "warranty", "photo", "correspondence", "other"],
  licensing_visit: ["inspection_report", "deficiency_notice", "plan_of_correction", "civil_penalty", "correspondence", "other"],
  fire_extinguisher: ["receipt", "invoice", "service_agreement", "inspection_report", "photo", "correspondence", "other"],
  tax: ["tax_return", "tax_payment", "tax_notice", "correspondence", "other"],
  company_filing: ["articles_of_organization", "statement_of_information", "ein_letter", "operating_agreement", "cdss_application", "w9", "correspondence", "other"],
  anthem: ["business_associate_agreement", "anthem_contract", "service_agreement", "correspondence", "other"],
  general: DOCUMENT_TYPES,
};

/**
 * Files on a paste event's clipboard (a screenshot is an image file there). Pasted images get a dated name because the
 * browser names them "image.png". Returns [] when the clipboard holds only text, so normal text pasting is untouched.
 */
export function filesFromClipboard(event, now = new Date()) {
  const items = Array.from(event?.clipboardData?.items || []);
  const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const out = [];
  items.forEach((item) => {
    if (item.kind !== "file") return;
    const f = item.getAsFile?.();
    if (!f) return;
    const ext = (f.type || "image/png").split("/")[1] || "png";
    const named = !f.name || /^image\.\w+$/i.test(f.name);
    out.push(named ? new File([f], `pasted-${stamp}${out.length ? `-${out.length + 1}` : ""}.${ext}`, { type: f.type }) : f);
  });
  return out;
}

export function documentTypeLabel(value) {
  if (!value) return "Uncategorised";
  return DOCUMENT_TYPE_LABELS[value] || value;
}

export function entityTypeLabel(value) {
  return ENTITY_TYPE_LABELS[value] || value || "—";
}

/** Operations sub-tab id for an entity_type, or null when it has none. */
export function operationsTabForEntityType(value) {
  return ENTITY_TYPE_OPERATIONS_TAB[value] ?? null;
}

/** [{value,label}] for a Select, from a list of document_type values. */
export function documentTypeOptions(values = DOCUMENT_TYPES) {
  return values.map(value => ({ value, label: documentTypeLabel(value) }));
}

/** [{value,label}] for the Documents tab's source-tab filter. */
export function entityTypeOptions() {
  return ENTITY_TYPES.map(value => ({ value, label: entityTypeLabel(value) }));
}

// ---------------------------------------------------------------------------
// Expiry.
// ---------------------------------------------------------------------------

/** Whole days from `todayISO` to `dateISO`; negative once the date has passed. */
export function daysUntilDate(dateISO, todayISO) {
  if (!dateISO || !todayISO) return null;
  const a = Date.parse(`${String(dateISO).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(todayISO).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((a - b) / 86400000);
}

/**
 * Expiry standing for one document.
 *
 * @param {string|null} expirationDate 'YYYY-MM-DD'
 * @param {string} todayISO Pacific calendar date from todayLA()
 * @returns {{ status: 'expired'|'expiring'|'ok', days: number }|null} null when
 *   the document has no expiration date at all.
 */
export function documentExpiryStatus(expirationDate, todayISO) {
  const days = daysUntilDate(expirationDate, todayISO);
  if (days === null) return null;
  if (days < 0) return { status: "expired", days };
  if (days <= EXPIRING_SOON_DAYS) return { status: "expiring", days };
  return { status: "ok", days };
}

/**
 * The newer document of the same kind that makes `doc` obsolete, or null. A document is replaced when another document
 * on the same record has the same document_type (and the same worker, when one is linked) and a later expiration date.
 * Only documents with an expiration date can be replaced; the caller decides whether to show it.
 */
export function replacedByNewer(doc, rows) {
  if (!doc?.expiration_date || !doc.document_type) return null;
  let best = null;
  for (const r of rows || []) {
    if (r.id === doc.id || r.is_archived) continue;
    if (r.document_type !== doc.document_type) continue;
    if ((r.entity_id || null) !== (doc.entity_id || null)) continue;
    if ((r.staff_id || null) !== (doc.staff_id || null)) continue;
    if (!r.expiration_date || r.expiration_date <= doc.expiration_date) continue;
    if (!best || r.expiration_date > best.expiration_date) best = r;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Reads.
// ---------------------------------------------------------------------------

const COLUMNS = [
  "id", "facility_id", "entity_type", "entity_id", "document_type", "title",
  "file_name", "storage_bucket", "storage_path", "mime_type", "file_size_bytes",
  "document_date", "expiration_date", "uploaded_by_user_id", "uploaded_by_email",
  "uploaded_at", "is_archived", "notes", "created_at", "updated_at",
].join(", ");

// staff_id (migration 20261221183700) is read when it exists. Until that migration is applied the read retries without it,
// so a frontend that ships first never breaks the document lists.
const COLUMNS_WITH_STAFF = `${COLUMNS}, staff_id`;
const isMissingColumn = (error) => error && (error.code === "42703" || /staff_id/.test(error.message || ""));

/**
 * The React Query key for every documents read in the app.
 *
 * Every caller builds its key from here, so invalidating the two-element prefix
 * `["facility-documents", facilityId]` refreshes the per-record panels, the
 * Documents tab and the Facility Information summary in one call — an upload on
 * the Insurance tab cannot leave the Documents tab showing a stale count.
 */
export function documentsQueryKey(facilityId, extra = []) {
  return ["facility-documents", facilityId, ...extra];
}

/**
 * Documents for one facility, newest upload first.
 *
 * Pass `entityType`/`entityId` to scope to a single record (that is what the
 * shared <FacilityDocuments> component does); omit both to get every document
 * on the facility (what the Documents tab does).
 *
 * Archived rows are excluded unless `includeArchived` is true.
 *
 * @param {string} facilityId
 * @param {{entityType?: string, entityId?: string|null, includeArchived?: boolean}} [opts]
 */
export async function listFacilityDocuments(facilityId, {
  entityType, entityId, includeArchived = false,
} = {}) {
  const run = (columns) => {
    let q = supabase
      .from("facility_document")
      .select(columns)
      .eq("facility_id", facilityId);

    if (entityType) q = q.eq("entity_type", entityType);
    if (entityId) q = q.eq("entity_id", entityId);
    if (!includeArchived) q = q.eq("is_archived", false);

    return q.order("uploaded_at", { ascending: false }).limit(ROW_LIMIT);
  };
  let { data, error } = await run(COLUMNS_WITH_STAFF);
  if (isMissingColumn(error)) ({ data, error } = await run(COLUMNS));
  if (error) throw error;
  return data || [];
}

/**
 * Staff association / LIC 500 documents linked to one worker, across every home, newest first.
 * Returns [] until the staff_id column exists.
 */
export async function listDocumentsForStaff(staffId) {
  if (!staffId) return [];
  const { data, error } = await supabase
    .from("facility_document")
    .select(COLUMNS_WITH_STAFF)
    .eq("staff_id", staffId)
    .eq("is_archived", false)
    .order("uploaded_at", { ascending: false })
    .limit(ROW_LIMIT);
  if (isMissingColumn(error)) return [];
  if (error) throw error;
  return data || [];
}

/** Link (or, with null, unlink) one document to a worker. */
export async function setDocumentStaff(documentId, staffId) {
  const { error } = await supabase
    .from("facility_document")
    .update({ staff_id: staffId || null })
    .eq("id", documentId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Signed URLs. The bucket is private — this is the ONLY way to read the bytes.
// ---------------------------------------------------------------------------

/**
 * A time-limited URL for one document.
 *
 * @param {object} doc a facility_document row
 * @param {{expiresIn?: number, download?: boolean}} [opts] `download: true`
 *   returns a URL that saves the file under its original name instead of
 *   rendering it inline.
 * @returns {Promise<string>}
 */
export async function getDocumentSignedUrl(doc, { expiresIn = 3600, download = false } = {}) {
  if (!doc?.storage_path) throw new Error("This document has no storage path on file.");
  const bucket = doc.storage_bucket || FACILITY_DOCUMENTS_BUCKET;
  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(doc.storage_path, expiresIn, download ? { download: doc.file_name || true } : undefined);
  if (error) throw error;
  if (!data?.signedUrl) throw new Error("Could not sign a URL for this document.");
  return data.signedUrl;
}

/**
 * The storage path inside a legacy `getPublicUrl()` link, or null if the URL
 * does not point at the facility-documents bucket.
 *
 * facility_licensing_visit.document_urls holds public URLs written before the
 * bucket was made private — those 400 as-is. The Licensing tab still reads that
 * column, so it re-signs each URL through here rather than showing a dead link.
 */
export function legacyStoragePathFromUrl(url) {
  const match = String(url || "")
    .match(/\/storage\/v1\/object\/(?:public|sign)\/facility-documents\/(.+?)(?:\?|$)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** Sign a bare storage path in the facility-documents bucket. */
export async function getSignedUrlForPath(storagePath, expiresIn = 3600) {
  const { data, error } = await supabase.storage
    .from(FACILITY_DOCUMENTS_BUCKET)
    .createSignedUrl(storagePath, expiresIn);
  if (error) throw error;
  return data?.signedUrl || "";
}

// ---------------------------------------------------------------------------
// Writes.
// ---------------------------------------------------------------------------

/** Storage keys tolerate very little — everything else becomes an underscore. */
export function sanitizeFileName(name) {
  const safe = String(name || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
  // Keep keys short enough to stay well inside Storage's key length ceiling.
  return safe.length > 120 ? safe.slice(-120) : safe;
}

function randomId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** `{facility_id}/{entity_type}/{uuid}-{sanitized_file_name}` — the convention. */
export function buildStoragePath(facilityId, entityType, fileName) {
  return `${facilityId}/${entityType}/${randomId()}-${sanitizeFileName(fileName)}`;
}

/** The signed-in user, for uploaded_by_user_id / uploaded_by_email. */
async function currentUploader() {
  const { data } = await supabase.auth.getUser();
  return { id: data?.user?.id || null, email: data?.user?.email || null };
}

/**
 * Upload one or more files and insert a facility_document row for each.
 *
 * Each file is uploaded first; only once the object exists is the row written.
 * If the row insert fails the just-uploaded object is removed again so a failed
 * upload never leaves bytes nobody can reach.
 *
 * @param {object} p
 * @param {string}   p.facilityId
 * @param {string}   p.entityType    one of ENTITY_TYPES
 * @param {string?}  p.entityId      required unless entityType === 'general'
 * @param {File[]|FileList} p.files
 * @param {string?}  p.documentType
 * @param {string?}  p.title
 * @param {string?}  p.documentDate  'YYYY-MM-DD'
 * @param {string?}  p.expirationDate 'YYYY-MM-DD'
 * @param {string?}  p.notes
 * @returns {Promise<object[]>} the inserted rows
 */
export async function uploadFacilityDocuments({
  facilityId, entityType = "general", entityId = null, files,
  documentType = null, title = null, documentDate = null, expirationDate = null, notes = null,
  staffId = null,
}) {
  const list = Array.from(files || []);
  if (!list.length) return [];
  if (!facilityId) throw new Error("No facility to attach these documents to.");
  if (entityType !== "general" && entityType !== "tax" && entityType !== "company_filing" && entityType !== "anthem" && !entityId) {
    throw new Error("Save this record before attaching documents to it.");
  }

  const uploader = await currentUploader();
  const inserted = [];

  for (const file of list) {
    const path = buildStoragePath(facilityId, entityType, file.name);
    const { error: uploadError } = await supabase.storage
      .from(FACILITY_DOCUMENTS_BUCKET)
      .upload(path, file, {
        upsert: false,
        contentType: file.type || "application/octet-stream",
      });
    if (uploadError) throw new Error(uploadError.message);

    const { data: row, error: insertError } = await supabase
      .from("facility_document")
      .insert({
        facility_id: facilityId,
        entity_type: entityType,
        entity_id: entityType === "general" || entityType === "tax" || entityType === "company_filing" || entityType === "anthem" ? null : entityId,
        document_type: documentType || null,
        title: title || null,
        file_name: file.name || "file",
        storage_bucket: FACILITY_DOCUMENTS_BUCKET,
        storage_path: path,
        mime_type: file.type || null,
        file_size_bytes: Number.isFinite(file.size) ? file.size : null,
        document_date: documentDate || null,
        expiration_date: expirationDate || null,
        uploaded_by_user_id: uploader.id,
        uploaded_by_email: uploader.email,
        is_archived: false,
        notes: notes || null,
        ...(staffId ? { staff_id: staffId } : {}),
      })
      .select(staffId ? COLUMNS_WITH_STAFF : COLUMNS)
      .single();

    if (insertError) {
      // The bytes are up but no row points at them — take them back down so the
      // bucket does not accumulate objects nothing references.
      await supabase.storage.from(FACILITY_DOCUMENTS_BUCKET).remove([path]);
      throw insertError;
    }
    inserted.push(row);
  }

  return inserted;
}

/**
 * Delete a document: storage object first, row second.
 *
 * If the object cannot be removed the row is LEFT ALONE — a row pointing at
 * bytes is recoverable, bytes with no row are not.
 */
export async function removeFacilityDocument(doc) {
  if (!doc?.id) throw new Error("No document to delete.");
  const bucket = doc.storage_bucket || FACILITY_DOCUMENTS_BUCKET;

  if (doc.storage_path) {
    const { error: storageError } = await supabase.storage.from(bucket).remove([doc.storage_path]);
    if (storageError) {
      throw new Error(`The file could not be removed from storage, so the record was kept: ${storageError.message}`);
    }
  }

  const { error } = await supabase.from("facility_document").delete().eq("id", doc.id);
  if (error) throw error;
}

/** Archive / unarchive. Used instead of delete for general facility documents. */
export async function setDocumentArchived(id, isArchived) {
  const { error } = await supabase
    .from("facility_document")
    .update({ is_archived: !!isArchived, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Formatting helpers shared by the documents UI.
// ---------------------------------------------------------------------------

export function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;

/** 'pdf' | 'image' | 'other' — which preview the modal should render. */
export function previewKind(doc) {
  const mime = String(doc?.mime_type || "").toLowerCase();
  const name = String(doc?.file_name || "");
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (mime.startsWith("image/") || IMAGE_EXTENSIONS.test(name)) return "image";
  return "other";
}
