/**
 * Data layer for the executive-only Administrative Personnel directory.
 *
 * TWO RULES THIS MODULE EXISTS TO ENFORCE
 *
 * 1. READS GO THROUGH THE RPC, NEVER THROUGH A SELECT.
 *    admin_personnel has a `SELECT ... USING (false)` policy — a direct select
 *    returns zero rows for everyone, silently, with no error. A plain
 *    `base44.entities.AdminPersonnel.list()` would therefore render an empty
 *    page that looks like "no records exist". get_admin_personnel() is the only
 *    read path; it also strips the encrypted columns and writes the access
 *    record to audit_log.
 *
 * 2. WRITES MUST NOT ASK FOR THE ROW BACK.
 *    The shared entity adapter (src/api/supabaseEntities.js) appends
 *    `.select().single()` to every create/update. Against this table that
 *    returns no rows and throws PGRST116, so the adapter cannot be used here.
 *    We issue bare insert/update calls (PostgREST defaults to
 *    `Prefer: return=minimal` when .select() is absent) and refresh the list
 *    through the RPC afterwards. RLS still restricts both to is_exec().
 *
 * Secrets (SSN / bank account / bank routing) are NEVER read or written here as
 * plaintext columns — they move only through reveal_admin_secret /
 * save_admin_secret, which own the encryption, the PIN check and the audit log.
 * The *_encrypted columns must never be selected or assigned by the UI.
 */

import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { PIN_NOT_SET_MESSAGE } from "@/lib/pinPolicy";

const TABLE = "admin_personnel";

// The five values allowed by admin_personnel_relationship_type_check.
export const RELATIONSHIP_TYPES = [
  { value: "executive",     label: "Executive" },
  { value: "owner",         label: "Owner" },
  { value: "administrator", label: "Administrator" },
  { value: "consultant",    label: "Consultant" },
  { value: "other",         label: "Other" },
];

export function relationshipLabel(value) {
  return RELATIONSHIP_TYPES.find(t => t.value === value)?.label || "—";
}

// The three PIN-gated fields, keyed by the p_field value the RPCs expect.
export const SECRET_FIELDS = {
  ssn:          { field: "ssn",          label: "SSN" },
  bank_account: { field: "bank_account", label: "Bank account number" },
  bank_routing: { field: "bank_routing", label: "Routing number" },
};

/**
 * Every column the plain create/edit form is allowed to write. Deliberately
 * excludes id / created_at / updated_at, the three *_last4 columns (owned by
 * save_admin_secret) and every *_encrypted column.
 */
const WRITABLE_FIELDS = [
  "full_legal_name", "preferred_name", "title", "relationship_type",
  "address", "city", "state", "zip", "contact_email", "contact_phone",
  "bank_name",
  "pay_basis", "pay_amount", "pay_frequency", "comp_notes",
  "vendor_id", "staff_id", "start_date", "end_date",
  "is_active", "notes",
];

// Text inputs hand back "" for "left blank"; Postgres wants NULL there so a
// blank date/numeric/uuid doesn't fail its type cast.
function normalize(field, value) {
  if (value === "" || value === undefined) return null;
  if (field === "pay_amount") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return value;
}

function pickWritable(values = {}) {
  const out = {};
  for (const field of WRITABLE_FIELDS) {
    if (field in values) out[field] = normalize(field, values[field]);
  }
  return out;
}

/**
 * The full directory, without any encrypted value. Each row carries
 * has_ssn / has_bank_account / has_bank_routing so the UI can distinguish
 * "on file but masked" from "nothing on file".
 *
 * @param {string|null} reason  optional access reason, recorded in audit_log
 * @returns {Promise<object[]>}
 */
export async function listAdminPersonnel(reason = null) {
  const res = await base44.functions.invoke("getAdminPersonnel", { reason });
  return Array.isArray(res.data) ? res.data : [];
}

/** Insert one person. Returns nothing — callers refetch through the RPC. */
export async function createAdminPerson(values) {
  const { error } = await supabase.from(TABLE).insert(pickWritable(values));
  if (error) throw error;
}

/** Update one person's non-secret fields. */
export async function updateAdminPerson(id, values) {
  const { error } = await supabase.from(TABLE).update(pickWritable(values)).eq("id", id);
  if (error) throw error;
}

/**
 * Reveal one secret. Resolves to `{ value }` on success, or one of the business
 * error shapes — `{ error: 'PIN_NOT_SET' | 'LOCKED' | 'INVALID_PIN' |
 * 'nothing_on_file' | 'not_authorized' | 'bad_field', attempts_remaining? }`.
 * Never throws for a wrong PIN; only a transport/authorisation failure throws.
 */
export async function revealAdminSecret({ pin, id, field }) {
  const res = await base44.functions.invoke("revealAdminSecret", { pin, id, field });
  return res.data || {};
}

/**
 * Encrypt and store one secret, setting its last-4. Resolves to
 * `{ ok: true, last4 }` or the same error shapes as revealAdminSecret.
 */
export async function saveAdminSecret({ pin, id, field, value }) {
  const res = await base44.functions.invoke("saveAdminSecret", { pin, id, field, value });
  return res.data || {};
}

/**
 * Human-readable copy for a business error returned by either secret RPC.
 * `PIN_NOT_SET` deliberately points at the profile dialog — the one place the
 * app sets a PIN — rather than offering a second way to set one.
 */
export function secretErrorMessage(result) {
  switch (result?.error) {
    case "PIN_NOT_SET":
      return PIN_NOT_SET_MESSAGE;
    case "LOCKED":
      return "Too many attempts — locked for 15 minutes.";
    case "INVALID_PIN":
      return `Incorrect PIN. ${result.attempts_remaining ?? 0} attempts remaining.`;
    case "nothing_on_file":
      return "Not on file";
    case "not_authorized":
      return "You are not authorized to view this.";
    case "bad_field":
      return "That value cannot be updated here.";
    default:
      return result?.error ? String(result.error) : "Something went wrong.";
  }
}
