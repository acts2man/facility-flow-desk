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
 */

import { supabase } from "@/lib/supabaseClient";
import { blankToNull } from "@/lib/adminCertificates";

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
  return { people, certs, homes };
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
  "application_submitted_date", "exam_fee_paid", "application_fee_paid", "certificate_file_url", "notes",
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
