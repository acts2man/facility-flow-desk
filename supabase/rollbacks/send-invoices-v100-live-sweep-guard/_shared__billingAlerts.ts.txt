// billingAlerts — one shared way to raise an open billing alert for the
// accounting side, used by send-invoices and send-collections-reminders for
// the cases round 4 added (a reminder whose Resend outcome is unknown, and a
// collections reminder claim left stuck). Same shape as the existing
// invoice_no_email / manual_delivery_required alerts: alert_domain "billing",
// severity "warning", notify_roles ["accounting_manager"].
//
// ONE OPEN ROW PER context_key. The caller passes a context_key; this does a
// best-effort "already open?" read first, and the insert is still backstopped
// by the live partial unique index system_alert_open_context_key_uidx
// (context_key WHERE resolved_at IS NULL) — a 23505 means it is already open,
// which is not an error. No individual's name goes in the text; the caller
// builds the title/description with the invoice number only.

export interface BillingAlertInput {
  alertType: string;
  contextKey: string;
  title: string;
  description: string;
  triggeredByAction: string;
  // "open" (default): raise unless an OPEN alert with this context_key exists —
  //   the live partial unique index backstops the insert. Use for alerts that
  //   SHOULD come back after a person resolves them (an incident recurred).
  // "any": treat an alert with this context_key as already raised whether it is
  //   open OR resolved, so a resolved alert never re-raises. The live index only
  //   covers open rows, so this relies on the pre-check select; use for a
  //   one-incident alert keyed to a stable id (e.g. a stuck claim row).
  dedupeScope?: "open" | "any";
  invoice: {
    id: string;
    resident_id?: string | null;
    facility_id?: string | null;
    llc_id?: string | null;
  };
}

// True if an alert with this context_key already exists. scope "open" counts
// only unresolved rows; "any" counts resolved ones too. Best-effort: a lookup
// error returns false (never throws), so the caller can still try to raise.
export async function billingAlertExists(
  supa: any,
  contextKey: string,
  scope: "open" | "any" = "open",
): Promise<boolean> {
  try {
    let q = supa.from("system_alert").select("id").eq("context_key", contextKey);
    if (scope === "open") q = q.is("resolved_at", null);
    const { data, error } = await q.limit(1);
    if (error) { console.error(`[billingAlerts] exists lookup failed for ${contextKey}: ${error.message}`); return false; }
    return Array.isArray(data) && data.length > 0;
  } catch (err) {
    console.error(`[billingAlerts] exists lookup threw for ${contextKey}: ${String(err)}`);
    return false;
  }
}

// Returns "raised" | "already_open" | "error" (never throws).
export async function raiseOpenBillingAlert(
  supa: any,
  a: BillingAlertInput,
): Promise<"raised" | "already_open" | "error"> {
  try {
    if (await billingAlertExists(supa, a.contextKey, a.dedupeScope ?? "open")) return "already_open";

    const { error: insErr } = await supa.from("system_alert").insert({
      alert_type: a.alertType,
      alert_domain: "billing",
      severity: "warning",
      notify_roles: ["accounting_manager"],
      resident_id: a.invoice.resident_id ?? null,
      facility_id: a.invoice.facility_id ?? null,
      llc_id: a.invoice.llc_id ?? null,
      title: a.title.slice(0, 200),
      description: a.description.slice(0, 1000),
      action_url: a.invoice.resident_id ? `/residents/${a.invoice.resident_id}?tab=billing` : null,
      context_key: a.contextKey,
      source_entity_type: "accounting_invoice",
      source_entity_id: a.invoice.id,
      triggered_at: new Date().toISOString(),
      triggered_by_action: a.triggeredByAction,
      escalation_status: "none",
    });
    if (insErr) {
      if (insErr.code === "23505") return "already_open";
      console.error(`[billingAlerts] ALERT NOT RAISED for ${a.contextKey}: ${insErr.message}`);
      return "error";
    }
    return "raised";
  } catch (err) {
    console.error(`[billingAlerts] ALERT NOT RAISED for ${a.contextKey}: ${String(err)}`);
    return "error";
  }
}

// The shared context_key for "a payment reminder for this invoice was sent to
// Resend but the outcome is unknown". Keyed by invoice + Pacific date so both
// functions dedupe to the SAME open alert (at most one per invoice per day),
// whichever one raises it.
export function reminderUnknownContextKey(invoiceId: string, pacificDate: string): string {
  return `reminder_outcome_unknown_${invoiceId}_${pacificDate}`;
}
