/**
 * Administrator Certificates - data layer (admin_cert_* tables). Pure rules live in src/lib/adminCertificates.js.
 *
 * ACCESS lives in the database: every admin_cert_* table is gated by public.is_admin_cert_access() (five primary
 * functional roles). A login outside them reads zero rows and every write is refused, whatever this module is asked to do.
 * The callers also check canViewAdminCertificates() so a seat that cannot read does not even ask.
 *
 * RULES
 *  1. Every read carries an explicit limit.
 *  2. People and certificates are never deleted (no delete grant): a person is made inactive, a certificate moves stage.
 *  3. The dated updates log is append-only. The author and time are stamped by the database; this module sends neither.
 *  4. No portal passwords or other secrets are read or written anywhere in this feature.
 *  5. Staff are read from staff_directory (no pay columns), the view every seat in the gate may read.
 *  6. Certificate FILES live in the private bucket admin-certificate-files and are opened only through a 60-second signed
 *     link, never a public link. A stored file is never replaced or removed (the bucket has no update or delete policy):
 *     replacing adds a new file and marks the old record replaced. admin_certificate.certificate_file_url (the old
 *     free-text link) is read for display only; nothing here writes it.
 *  7. Other documents (state approval email, exam results, mailing receipt, other) are rows of their own kind; only the
 *     certificate kind is limited to one current file. Removing a document is one call to admin_cert_file_remove(),
 *     which the database allows only for executive_director / app_manager; it hides the row and keeps the stored file.
 *     File rows are read with select("*") and filtered here, so a tab still works on the schema from before kinds.
 */

import { supabase } from "@/lib/supabaseClient";
import { blankToNull } from "@/lib/adminCertificates";
import {
  ADMIN_CERT_FILES_BUCKET, CERT_FILE_SIGNED_URL_SECONDS, buildCertFilePath, certFileType, validateCertFile,
  certFileRecordFailureMessage, currentCertFile, normalizeCertNote, validateCertNote,
  validateRemoveReason,
} from "@/lib/adminCertFiles";

export const ROW_LIMIT = 500;

const unwrap = ({ data, error }) => {
  if (error) {
    const err = new Error(error.message || "Request failed");
    err.code = error.code;
    throw err;
  }
  return data;
};

// ── Reads ────────────────────────────────────────────────────────────────────

export const listPersons = async () =>
  unwrap(await supabase.from("admin_cert_person").select("*").order("legal_name").limit(ROW_LIMIT)) || [];

export const listCertificates = async () =>
  unwrap(await supabase.from("admin_certificate").select("*").order("created_at").limit(ROW_LIMIT)) || [];

export const listHomes = async () =>
  unwrap(await supabase.from("admin_cert_home").select("*").limit(ROW_LIMIT * 2)) || [];

export const listSessions = async () =>
  unwrap(await supabase.from("admin_cert_session").select("*").order("start_at", { ascending: false }).limit(ROW_LIMIT)) || [];

export const listPacketItems = async () =>
  unwrap(await supabase.from("admin_cert_packet_item").select("*").limit(ROW_LIMIT * 4)) || [];

export const listUpdates = async (certificateId) =>
  unwrap(await supabase.from("admin_cert_update").select("*")
    .eq("certificate_id", certificateId).order("created_at", { ascending: false }).limit(ROW_LIMIT)) || [];

export const getSettings = async () =>
  unwrap(await supabase.from("admin_cert_settings").select("*").eq("id", 1).maybeSingle());

/** Homes for pickers and labels. */
export const listFacilities = async () =>
  unwrap(await supabase.from("facility").select("id, name, home_number, status").order("name").limit(ROW_LIMIT)) || [];

/** Staff for the picker: non-pay columns only (staff_directory). */
export const listStaffOptions = async () =>
  unwrap(await supabase.from("staff_directory").select("id, first_name, last_name, contact_email, status, role")
    .order("last_name").limit(ROW_LIMIT * 2)) || [];

/**
 * The login whose email equals `email` (case-insensitive), as a list so the caller can apply its own rules. LIKE
 * wildcards in the address are escaped, and the caller still compares for exact equality.
 */
export async function findLoginsByEmail(email) {
  const value = String(email || "").trim();
  if (!value) return [];
  const escaped = value.replace(/[\\%_]/g, (c) => `\\${c}`);
  return unwrap(await supabase.from("user_profile").select("id, email, first_name, last_name, display_name")
    .ilike("email", escaped).limit(5)) || [];
}

/** Everyone linked to a login, for the picker's "already linked" check (ids only). */
export const listLinkedProfileIds = async () => {
  const rows = unwrap(await supabase.from("admin_cert_person").select("user_profile_id")
    .not("user_profile_id", "is", null).limit(ROW_LIMIT)) || [];
  return rows.map((r) => r.user_profile_id);
};

/** A staff row's linked certificate people with certificates and homes, for the read-only card on the staff page. */
export async function getStaffCertificateSummary(staffId) {
  const people = unwrap(await supabase.from("admin_cert_person").select("id, legal_name, display_name, active")
    .eq("staff_id", staffId).limit(5)) || [];
  if (!people.length) return { people: [], certs: [], homes: [] };
  const certs = unwrap(await supabase.from("admin_certificate")
    .select("id, person_id, stage, expiration_date, cert_number")
    .in("person_id", people.map((p) => p.id)).limit(ROW_LIMIT)) || [];
  const homes = certs.length
    ? unwrap(await supabase.from("admin_cert_home").select("certificate_id, facility_id, is_on_record")
      .in("certificate_id", certs.map((c) => c.id)).limit(ROW_LIMIT)) || []
    : [];
  // Current certificate files, for the read-only "View certificate" link. A failure here (the file table not applied
  // yet, or a seat that cannot read it) leaves the card as it was, with no link.
  let files = [];
  if (certs.length) {
    try { files = await listCurrentCertificateFiles(certs.map((c) => c.id)); } catch { files = []; }
  }
  return { people, certs, homes, files };
}

/** { facility_id: { legal_name, display_name } } for every home that has an administrator on record. Usually a handful of rows. */
export async function listAdministratorsOnRecord() {
  const rows = unwrap(await supabase.from("admin_cert_home")
    .select("facility_id, admin_certificate(person_id, admin_cert_person(legal_name, display_name, active))")
    .eq("is_on_record", true).limit(ROW_LIMIT)) || [];
  const out = {};
  for (const r of rows) {
    const person = r.admin_certificate?.admin_cert_person;
    if (person) out[r.facility_id] = { legal_name: person.legal_name, display_name: person.display_name || null };
  }
  return out;
}

// ── Writes ───────────────────────────────────────────────────────────────────

const PERSON_FIELDS = ["staff_id", "user_profile_id", "legal_name", "display_name", "aka_names", "dob", "contact_email", "active"];
const CERT_FIELDS = [
  "person_id", "cert_number", "stage", "blocked_reason", "issued_date", "expiration_date", "expiration_option",
  "application_submitted_date", "exam_fee_paid", "application_fee_paid", "notes",
];

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));
const nullBlanks = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, Array.isArray(v) ? v : blankToNull(v)]));

export async function createPerson(fields) {
  const row = nullBlanks(pick(fields, PERSON_FIELDS));
  row.legal_name = String(fields.legal_name || "").trim();
  return unwrap(await supabase.from("admin_cert_person").insert(row).select().single());
}

export async function updatePerson(id, fields) {
  const row = nullBlanks(pick(fields, PERSON_FIELDS));
  if ("legal_name" in fields) row.legal_name = String(fields.legal_name || "").trim();
  return unwrap(await supabase.from("admin_cert_person").update(row).eq("id", id).select().single());
}

/** Leadership notes box: its own small write so editing it never touches the other person fields. */
export async function saveLeadershipNotes(personId, text) {
  return unwrap(await supabase.from("admin_cert_person").update({ notes_leadership: blankToNull(text) }).eq("id", personId).select().single());
}

export async function createCertificate(fields) {
  const row = nullBlanks(pick(fields, CERT_FIELDS));
  return unwrap(await supabase.from("admin_certificate").insert(row).select().single());
}

export async function updateCertificate(id, fields) {
  const row = nullBlanks(pick(fields, CERT_FIELDS.filter((k) => k !== "person_id")));
  return unwrap(await supabase.from("admin_certificate").update(row).eq("id", id).select().single());
}

export async function addHome(fields) {
  return unwrap(await supabase.from("admin_cert_home").insert({
    certificate_id: fields.certificate_id,
    facility_id: fields.facility_id,
    role: blankToNull(fields.role),
    since_date: blankToNull(fields.since_date),
    is_on_record: !!fields.is_on_record,
  }).select().single());
}

export async function updateHome(id, fields) {
  return unwrap(await supabase.from("admin_cert_home").update({
    role: blankToNull(fields.role),
    since_date: blankToNull(fields.since_date),
    is_on_record: !!fields.is_on_record,
  }).eq("id", id).select().single());
}

export async function removeHome(id) {
  unwrap(await supabase.from("admin_cert_home").delete().eq("id", id));
}

export async function createSession(fields) {
  return unwrap(await supabase.from("admin_cert_session").insert({
    certificate_id: fields.certificate_id,
    kind: fields.kind,
    title: blankToNull(fields.title),
    location: blankToNull(fields.location),
    start_at: fields.start_at,
    status: fields.status || "booked",
  }).select().single());
}

export async function updateSession(id, fields) {
  const row = {};
  for (const k of ["kind", "title", "location", "start_at", "status", "certificate_id"]) {
    if (k in fields) row[k] = ["title", "location"].includes(k) ? blankToNull(fields[k]) : fields[k];
  }
  return unwrap(await supabase.from("admin_cert_session").update(row).eq("id", id).select().single());
}

/** Writes the ticked / unticked items that changed. One row per certificate + item_key (upsert on that pair). */
export async function savePacketItems(certificateId, changes) {
  if (!changes.length) return [];
  const rows = changes.map((c) => ({ certificate_id: certificateId, item_key: c.item_key, done: c.done, done_at: c.done_at }));
  return unwrap(await supabase.from("admin_cert_packet_item").upsert(rows, { onConflict: "certificate_id,item_key" }).select()) || [];
}

/** Adds one dated note. Author and time are stamped by the database; a value sent here would be overwritten. */
export async function addUpdate(certificateId, note) {
  return unwrap(await supabase.from("admin_cert_update").insert({ certificate_id: certificateId, note: String(note).trim() }).select().single());
}

export async function saveSettings(fields) {
  const row = {
    heads_up_days: Number(fields.heads_up_days),
    window_days: Number(fields.window_days),
    due_days: Number(fields.due_days),
    escalate_days: Number(fields.escalate_days),
    late_fee_amount: Number(fields.late_fee_amount),
  };
  return unwrap(await supabase.from("admin_cert_settings").update(row).eq("id", 1).select().single());
}

/** The database's wording for "that home already has an administrator on record" (partial unique index). */
export const ON_RECORD_CONFLICT = "23505";

// ── Certificate files ────────────────────────────────────────────────────────

// "*" rather than a column list: before 20261213161200 the kind / note / removed_* columns do not exist, and naming them
// would fail the whole read. A row without kind is a certificate (certDocKind). Row security returns removed rows to the
// two executive seats only.
const FILE_COLUMNS = "*";

/** Every document ever uploaded for one certificate (removed ones only for an executive seat), newest first. */
export const listCertificateFiles = async (certificateId) =>
  unwrap(await supabase.from("admin_cert_file").select(FILE_COLUMNS)
    .eq("certificate_id", certificateId).order("uploaded_at", { ascending: false }).limit(ROW_LIMIT)) || [];

/** The current CERTIFICATE file of each of these certificates (at most one each). Other kinds and removed rows are left out. */
export async function listCurrentCertificateFiles(certificateIds) {
  const rows = unwrap(await supabase.from("admin_cert_file").select(FILE_COLUMNS)
    .in("certificate_id", certificateIds).eq("is_current", true).limit(ROW_LIMIT)) || [];
  return certificateIds.map((id) => currentCertFile(rows.filter((r) => r.certificate_id === id))).filter(Boolean);
}

/**
 * Step 1 of an upload: the bytes. Checks type and size first, then stores the file at
 * `<certificateId>/<timestamp>-<safe file name>`. Never overwrites (upsert false). Returns what the record needs.
 */
export async function uploadCertificateObject(certificateId, file) {
  const problem = validateCertFile(file);
  if (problem) throw new Error(problem);
  const mimeType = certFileType(file);
  const storagePath = buildCertFilePath(certificateId, file.name);
  const { error } = await supabase.storage.from(ADMIN_CERT_FILES_BUCKET)
    .upload(storagePath, file, { upsert: false, contentType: mimeType });
  if (error) throw new Error(`The file did not upload: ${error.message}`);
  return { certificateId, storagePath, fileName: file.name || "file", mimeType, sizeBytes: file.size };
}

/**
 * Step 2 of an upload: the record. Marks the certificate's current file replaced (if it has one), then adds the new
 * file as the current one. The database stamps who and when, and refuses a second current file (23505).
 *
 * These are two writes, not one transaction. If the second fails after the first worked, the certificate has no
 * current file until this is run again; the error thrown says so and carries `storagePath` and `stage`, and the
 * caller can call this function again with the same argument (nothing is uploaded twice).
 */
export async function recordCertificateFile(pending) {
  const { certificateId, storagePath, fileName, mimeType, sizeBytes } = pending;
  const fail = (stage, reason, hadCurrent) => {
    const err = new Error(certFileRecordFailureMessage({ stage, storagePath, reason, hadCurrent }));
    err.storagePath = storagePath;
    err.stage = stage;
    return err;
  };
  let hadCurrent = !!pending.replacedPrevious;
  try {
    // Other kinds are current too, so the certificate's own current file is picked here, not with maybeSingle().
    const current = currentCertFile(unwrap(await supabase.from("admin_cert_file").select(FILE_COLUMNS)
      .eq("certificate_id", certificateId).eq("is_current", true).limit(ROW_LIMIT)) || []);
    if (current?.id) {
      // Only is_current may be sent: every other column is refused, and replaced_at is stamped by the database.
      const marked = unwrap(await supabase.from("admin_cert_file").update({ is_current: false })
        .eq("id", current.id).eq("is_current", true).select("id")) || [];
      if (!marked.length) throw new Error("the earlier file's record did not change");
      hadCurrent = true;
      pending.replacedPrevious = true;
    }
  } catch (e) {
    throw fail("replace", e.message, false);
  }
  try {
    return unwrap(await supabase.from("admin_cert_file").insert({
      certificate_id: certificateId, storage_path: storagePath, file_name: fileName, mime_type: mimeType, size_bytes: sizeBytes,
    }).select(FILE_COLUMNS).single());
  } catch (e) {
    const reason = e.code === "23505" ? "someone else added a file for this certificate at the same moment" : e.message;
    throw fail("record", reason, hadCurrent);
  }
}

/**
 * Step 2 of adding a DOCUMENT that is not the certificate itself (state approval email, exam results, mailing receipt,
 * other). One insert; nothing is marked replaced, because these kinds may have many current files. The database stamps
 * who and when. If it fails, the error carries `storagePath` and the caller may call this again with the same argument.
 */
export async function recordCertificateDocument(pending) {
  const { certificateId, storagePath, fileName, mimeType, sizeBytes, kind, note } = pending;
  if (!kind || kind === "certificate") throw new Error("Use Upload file / Replace file for the certificate itself.");
  const noteProblem = validateCertNote(note);
  if (noteProblem) throw new Error(noteProblem);
  try {
    return unwrap(await supabase.from("admin_cert_file").insert({
      certificate_id: certificateId, storage_path: storagePath, file_name: fileName, mime_type: mimeType, size_bytes: sizeBytes,
      kind, note: normalizeCertNote(note),
    }).select(FILE_COLUMNS).single());
  } catch (e) {
    const err = new Error(certFileRecordFailureMessage({ stage: "record", storagePath, reason: e.message, hadCurrent: false }));
    err.storagePath = storagePath;
    err.stage = "record";
    throw err;
  }
}

/**
 * Removes (hides) one document. The database allows this only for executive_director / app_manager, stamps who and when,
 * keeps the stored file, and offers no way back. Throws with the database's code (42501, P0002, 22023).
 */
export async function removeCertificateFile(fileId, reason) {
  const problem = validateRemoveReason(reason);
  if (problem) { const e = new Error(problem); e.code = "22023"; throw e; }
  return unwrap(await supabase.rpc("admin_cert_file_remove", { p_file_id: fileId, p_reason: String(reason).trim() }));
}

/** A 60-second signed link: the ONLY way a certificate file is opened. */
export async function getCertificateFileSignedUrl(fileRow) {
  if (!fileRow?.storage_path) throw new Error("This record has no file.");
  const { data, error } = await supabase.storage.from(ADMIN_CERT_FILES_BUCKET)
    .createSignedUrl(fileRow.storage_path, CERT_FILE_SIGNED_URL_SECONDS);
  if (error) throw new Error(error.message);
  if (!data?.signedUrl) throw new Error("Could not open this file.");
  return data.signedUrl;
}

/**
 * Opens a certificate file in a new tab. The tab is opened first (so a popup blocker allows it), then pointed at the
 * signed link. Throws when the link cannot be made; the empty tab is closed first.
 */
export async function openCertificateFile(fileRow) {
  const win = typeof window !== "undefined" ? window.open("", "_blank") : null;
  try {
    const url = await getCertificateFileSignedUrl(fileRow);
    if (win) win.location.href = url; else window.location.assign(url);
  } catch (e) {
    if (win) win.close();
    throw e;
  }
}
