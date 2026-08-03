// ── Resident Reactivation — pure helpers ────────────────────────────────────
//
// Shared, side-effect-free logic behind the "Reactivate Resident" wizard
// (src/components/residents/ReactivateResidentDialog.jsx). Everything here is
// framework-free so it can be unit tested without React or Supabase.
//
// The wizard drives two live Postgres RPCs — reactivate_resident() and
// suggest_billing_rate(). Neither is defined here: this module only shapes the
// arguments going in and interprets what comes back.
//
// DATE RULE (CLAUDE.md §3.10): every date sent to the RPC is a plain
// 'YYYY-MM-DD' string built from LOCAL date parts. `toISOString()` yields the
// UTC day and rolls forward to "tomorrow" between ~4pm PT and midnight, which
// would stamp the wrong move-in date and the wrong next_invoice_date.

/** Rate types the RPC understands for a billing profile. */
export const RATE_TYPES = [
  { value: "monthly", label: "Monthly" },
  { value: "daily", label: "Daily" },
];

/** Recurring frequencies actually in use on billing_profile. */
export const RECURRING_FREQUENCIES = [
  { value: "monthly", label: "Monthly" },
  { value: "semi_monthly", label: "Semi-monthly" },
];

/**
 * 'YYYY-MM-DD' from a Date's LOCAL parts. Never toISOString().
 * @param {Date} [date]
 */
export function toLocalDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** True for a well-formed 'YYYY-MM-DD' calendar date string. */
export function isDateString(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * Normalize an <input type="time"> value ('HH:MM' or 'HH:MM:SS') to the plain
 * 'HH:MM:SS' string Postgres `time` expects. Empty input → null (the RPC
 * parameter is nullable).
 */
export function toTimeString(value) {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(value).trim());
  if (!m) return null;
  const hh = String(Number(m[1])).padStart(2, "0");
  return `${hh}:${m[2]}:${m[3] || "00"}`;
}

/**
 * Last calendar day of the month containing `dateStr`, as 'YYYY-MM-DD'.
 * Used as the default next_invoice_date for each profile on the new stay.
 * Built from local date parts (Date(y, m, 0) is a local-midnight date).
 */
export function lastDayOfMonth(dateStr) {
  if (!isDateString(dateStr)) return "";
  const [y, m] = dateStr.split("-").map(Number);
  return toLocalDateString(new Date(y, m, 0));
}

/**
 * Display label for a home: "Legacy Lane Senior Living (#28)".
 * Falls back to `name` when display_name is absent, and omits the parenthetical
 * when the facility has no home number.
 */
export function facilityLabel(facility) {
  if (!facility) return "";
  const name = facility.display_name || facility.name || "Unnamed home";
  const num = facility.home_number == null ? "" : String(facility.home_number).replace(/^#/, "").trim();
  return num ? `${name} (#${num})` : name;
}

/** Display label for a bed: "Room 1 - Bed A". */
export function bedLabel(bed) {
  if (!bed) return "";
  const room = bed.room_number ? `Room ${bed.room_number}` : "Room —";
  const label = bed.bed_label ? `Bed ${bed.bed_label}` : "Bed —";
  return `${room} - ${label}`;
}

/**
 * Build the p_profiles jsonb array from the wizard's payer rows.
 *
 * Only rows switched ON ("Use on return") are sent. Existing profiles are
 * addressed by billing_profile_id; brand-new payers by payer_alias_id +
 * payer_name. Rows switched OFF are simply omitted — the RPC leaves them
 * deactivated, so they will not bill on the new stay.
 *
 * @param {Array<object>} rows
 * @returns {Array<object>}
 */
export function buildProfilesPayload(rows = []) {
  return rows
    .filter((r) => r && r.enabled)
    .map((r) => {
      const common = {
        rate_amount: Number(r.rate_amount),
        rate_type: r.rate_type || "monthly",
        recurring_enabled: r.recurring_enabled !== false,
        recurring_frequency: r.recurring_frequency || "monthly",
        is_primary: !!r.is_primary,
        next_invoice_date: isDateString(r.next_invoice_date) ? r.next_invoice_date : null,
      };
      return r.kind === "existing"
        ? { billing_profile_id: r.billing_profile_id, ...common }
        : { payer_alias_id: r.payer_alias_id, payer_name: r.payer_name || "", ...common };
    });
}

/**
 * Validate the payer step. Returns a list of human-readable problems; an empty
 * list means Next/Preview may proceed.
 *
 * Enforced here (and only here) so the rules stay testable:
 *   - at least one payer switched on
 *   - every enabled row carries a numeric rate (this is what blocks Next when
 *     suggest_billing_rate came back requires_manual_entry and nothing has been
 *     typed yet)
 *   - every enabled NEW row names a payer alias
 *   - exactly one enabled row is primary
 */
export function validatePayerRows(rows = []) {
  const errors = [];
  const enabled = rows.filter((r) => r && r.enabled);

  if (enabled.length === 0) {
    errors.push("Switch on at least one payer for the return stay.");
    return errors;
  }

  enabled.forEach((r, idx) => {
    const label = r.payer_name || r.payer_alias_name || `Payer #${idx + 1}`;
    if (r.kind === "new" && !r.payer_alias_id) {
      errors.push(`Choose a payer for new payer #${idx + 1}.`);
    }
    const raw = r.rate_amount;
    const num = Number(raw);
    if (raw === "" || raw == null || !Number.isFinite(num)) {
      errors.push(`Enter a rate for "${label}".`);
    } else if (num < 0) {
      errors.push(`Rate for "${label}" cannot be negative.`);
    }
    if (r.next_invoice_date && !isDateString(r.next_invoice_date)) {
      errors.push(`Next invoice date for "${label}" must be a valid date.`);
    }
  });

  const primaries = enabled.filter((r) => r.is_primary);
  if (primaries.length === 0) errors.push("Mark exactly one payer as primary.");
  if (primaries.length > 1) errors.push("Only one payer can be primary.");

  return errors;
}

/** Validate the placement step (home + move-in date are the RPC's hard requirements). */
export function validatePlacement({ facilityId, moveInDate } = {}) {
  const errors = [];
  if (!facilityId) errors.push("Choose the home the resident is moving back into.");
  if (!isDateString(moveInDate)) errors.push("Enter a move-in date.");
  return errors;
}

export const DNR_ERROR_PREFIX = "DO NOT READMIT:";

/**
 * Classify an error thrown by reactivate_resident so the UI can respond with a
 * panel instead of a raw stack trace.
 *
 * @returns {{kind: 'do_not_readmit'|'not_authorized'|'error', message: string}}
 */
export function classifyRpcError(error) {
  const message = String(error?.message || error || "Reactivation failed.").trim();
  if (message.startsWith(DNR_ERROR_PREFIX)) return { kind: "do_not_readmit", message };
  if (/^not authorized/i.test(message)) return { kind: "not_authorized", message };
  return { kind: "error", message };
}

/** The catch-up-invoicing warning the RPC attaches to every created profile. */
export const CATCH_UP_WARNING = "New profile creation may trigger catch-up invoicing.";

/** Every `warning` string attached to the preview's actions[], de-duplicated. */
export function collectWarnings(preview) {
  const actions = Array.isArray(preview?.actions) ? preview.actions : [];
  const seen = new Set();
  const out = [];
  for (const a of actions) {
    const w = a && typeof a.warning === "string" ? a.warning.trim() : "";
    if (!w || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

/**
 * True when the preview contains the billing-safety warning that must be
 * acknowledged (checkbox) before the commit button is enabled.
 */
export function requiresCatchUpAck(preview) {
  return collectWarnings(preview).some((w) => /catch-up invoicing/i.test(w));
}

/** Humanize an action entry from the preview's actions[] for display. */
export function describeAction(action) {
  if (!action) return "";
  const key = action.action || action.type || "";
  switch (key) {
    case "assigned_bed":
      return action.bed
        ? `Assign bed ${bedLabel({ room_number: action.bed.room, bed_label: action.bed.bed })}`
        : "Assign bed";
    case "no_bed_assigned":
      return "No bed assigned — resident will show as UNPLACED";
    case "reactivated_profile":
      return "Reactivate existing billing profile";
    case "created_profile":
      return "Create new billing profile";
    case "do_not_readmit_overridden":
      return `Clear Do Not Readmit flag${action.reason ? ` — ${action.reason}` : ""}`;
    default:
      return String(key || "").replace(/_/g, " ") || "Action";
  }
}
