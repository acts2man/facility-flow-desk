// Billing profile statuses and the Delete guard.
//
// The database (billing_profile_status_check) allows four statuses. The
// billing engine (run_recurring_billing / generate_invoices_for_profile) only
// bills a profile whose status is 'active', so inactive, paused and ended all
// stop billing the same way. They differ only in what they tell a person:
//   - inactive: turned off (the old default on this screen)
//   - paused:   expected to be turned back on later (e.g. waiting on a payer)
//   - ended:    over for good, e.g. the payer dropped the resident
//
// Pure module: no client imports, so tests can load it directly.

export const BILLING_PROFILE_STATUSES = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
  { value: "paused", label: "Paused" },
  { value: "ended", label: "Ended" },
];

export const BILLING_PROFILE_STATUS_COLORS = {
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  inactive: "bg-gray-100 text-gray-600 border-gray-200",
  paused: "bg-amber-50 text-amber-700 border-amber-200",
  ended: "bg-slate-100 text-slate-600 border-slate-300",
};

export function billingProfileStatusLabel(status) {
  const hit = BILLING_PROFILE_STATUSES.find((s) => s.value === status);
  if (hit) return hit.label;
  if (!status) return "Active";
  return String(status).charAt(0).toUpperCase() + String(status).slice(1);
}

// Tables that point at a billing profile and keep it from being deleted, that
// a signed-in login can read. accounting_invoice has ON DELETE RESTRICT and
// resident_hold_event NO ACTION (read live 2026-12-23), so the database
// refuses the delete anyway; this list lets the screen say why first.
// resident_autopay and autopay_enroll_link also block a delete (NO ACTION) but
// have no SELECT grant for signed-in logins, so the screen cannot count them;
// the database refusal is turned into plain words by deleteErrorMessage().
export const PROFILE_HISTORY_SOURCES = [
  { table: "accounting_invoice", label: "invoice" },
  { table: "resident_hold_event", label: "hold record" },
];

// Plain message for an error returned by the delete itself.
export function deleteErrorMessage(err) {
  const code = err?.code || err?.details?.code;
  const text = String(err?.message || "");
  if (code === "23503" || /foreign key/i.test(text)) {
    return "This profile is linked to other records (such as an autopay setup), so it can't be deleted. Set its status to Ended or Inactive and add an end date instead.";
  }
  return text || "The profile could not be deleted.";
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

// counts: { [table]: number | null } where null means "could not check".
// Returns { blocked, reason }. Fails closed: if any count could not be read,
// Delete is blocked.
export function profileDeleteBlock(counts) {
  const unknown = PROFILE_HISTORY_SOURCES.filter((s) => counts?.[s.table] == null);
  if (unknown.length) {
    return {
      blocked: true,
      reason:
        "Could not check this profile's history, so it can't be deleted. Set its status to Ended or Inactive instead.",
    };
  }
  const found = PROFILE_HISTORY_SOURCES
    .filter((s) => counts[s.table] > 0)
    .map((s) => plural(counts[s.table], s.label));
  if (found.length) {
    return {
      blocked: true,
      reason: `This profile has history (${found.join(", ")}), so it can't be deleted. Set its status to Ended or Inactive and add an end date instead. The history stays on the resident's account.`,
    };
  }
  return { blocked: false, reason: null };
}
