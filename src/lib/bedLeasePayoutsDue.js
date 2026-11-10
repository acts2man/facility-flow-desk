// Bed-lease "Payouts Due" — pure derivation for the on-page alert panel.
//
// The rows come from `system_alert` (alert_type='bed_lease_payout_due',
// resolved_at IS NULL), written by the `sweep_bed_lease_payout_alerts` Postgres
// function. That sweep also RESOLVES an alert once its obligation is paid — but
// only when it next runs (daily). So this module hides an alert as soon as its
// obligation reads back `status='paid'`, which is exactly the sweep's own rule,
// applied a few hours early. `dismissedObligationIds` covers the gap between a
// payout being recorded and the obligation refetch landing.
//
// Everything here is read-only: no writes, no alert resolution from the client.

export const PAYOUT_DUE_ALERT_TYPE = "bed_lease_payout_due";

/** Filter for base44.entities.SystemAlert — open payout-due alerts only. */
export function payoutDueAlertFilter() {
  return { alert_type: PAYOUT_DUE_ALERT_TYPE, resolved_at: null };
}

// Collapse a date to a year*12+month integer, parsed from the YYYY-MM prefix to
// avoid timezone drift. Mirrors the helper on BedLeasePayoutDashboard.
export function monthIndexOf(val) {
  // Guard nullish up front: new Date(null) is the epoch, which would render a
  // missing service_month as "Jan 1970" rather than an em dash.
  if (val == null || val === "") return null;
  const s = String(val);
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (m) return Number(m[1]) * 12 + (Number(m[2]) - 1);
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.getFullYear() * 12 + d.getMonth();
}

export function formatServiceMonth(idx) {
  if (idx == null) return "—";
  return new Date(Math.floor(idx / 12), idx % 12, 1)
    .toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

/**
 * Turn open payout-due alerts into display rows.
 *
 * @param {Array}  alerts      system_alert rows (already scoped to the alert type)
 * @param {Array}  obligations bed_lease_payout_obligation rows — the dashboard's list
 * @param {Object} opts
 * @param {Set|Array} opts.dismissedObligationIds obligations optimistically paid this session
 * @param {(id:string)=>string} opts.residentNameFor
 * @param {(facilityId:string)=>string} opts.homeNameFor
 * @returns {{rows: Array, hasCritical: boolean, count: number}}
 */
export function buildPayoutsDueRows(alerts, obligations, opts = {}) {
  const { residentNameFor, homeNameFor } = opts;
  const dismissed = new Set([...(opts.dismissedObligationIds || [])].map(String));

  const obligationById = new Map();
  for (const o of obligations || []) {
    if (o?.id != null) obligationById.set(String(o.id), o);
  }

  const seenObligations = new Set();
  const rows = [];

  for (const a of alerts || []) {
    if (!a || a.resolved_at) continue;

    const obligationId = a.source_entity_id != null ? String(a.source_entity_id) : null;
    if (obligationId) {
      if (dismissed.has(obligationId)) continue;
      // One row per obligation even if the sweep ever double-writes.
      if (seenObligations.has(obligationId)) continue;
    }

    // The obligation is the source of truth for month/amount/status. When it is
    // missing (not loaded, or deleted) we still show the alert using its title.
    const ob = obligationId ? obligationById.get(obligationId) : null;
    if (ob && (ob.status === "paid" || ob.status === "cancelled")) continue;

    if (obligationId) seenObligations.add(obligationId);

    const residentId = ob?.resident_id || a.resident_id || null;
    const facilityId = ob?.facility_id || a.facility_id || null;
    const monthIdx = ob ? monthIndexOf(ob.service_month) : null;

    rows.push({
      id: a.id,
      obligationId,
      residentId,
      facilityId,
      residentName: residentId && residentNameFor ? residentNameFor(residentId) : "—",
      monthIdx,
      monthLabel: formatServiceMonth(monthIdx),
      amount: ob ? Number(ob.amount_owed) || 0 : null,
      homeName: facilityId && homeNameFor ? homeNameFor(facilityId) : "—",
      severity: a.severity === "critical" ? "critical" : "warning",
      overdue: a.severity === "critical",
      title: a.title || "",
      hasObligation: !!ob,
      obligation: ob || null,
    });
  }

  // Overdue first, then oldest service month, then resident name — the order
  // staff should work the list in.
  rows.sort((x, y) => {
    if (x.overdue !== y.overdue) return x.overdue ? -1 : 1;
    const mx = x.monthIdx ?? Infinity;
    const my = y.monthIdx ?? Infinity;
    if (mx !== my) return mx - my;
    return String(x.residentName).localeCompare(String(y.residentName));
  });

  return {
    rows,
    hasCritical: rows.some(r => r.overdue),
    count: rows.length,
  };
}
