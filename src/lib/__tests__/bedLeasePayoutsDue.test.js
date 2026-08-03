import { describe, it, expect } from "vitest";
import {
  PAYOUT_DUE_ALERT_TYPE,
  payoutDueAlertFilter,
  monthIndexOf,
  formatServiceMonth,
  buildPayoutsDueRows,
} from "@/lib/bedLeasePayoutsDue";

const residentNameFor = (id) => ({ "res-1": "Edward Harrison", "res-2": "Ada Lovelace" }[id] || "—");
const homeNameFor = (id) => ({ "fac-1": "Dorothy Hisatake", "fac-2": "Sunrise Manor" }[id] || "Unknown home");

function alert(over = {}) {
  return {
    id: "alert-1",
    alert_type: PAYOUT_DUE_ALERT_TYPE,
    severity: "critical",
    resident_id: "res-1",
    facility_id: "fac-1",
    source_entity_id: "ob-1",
    title: "Bed-lease payout OVERDUE: Edward Harrison — Jul 2026 ($3000.00) to Dorothy Hisatake",
    resolved_at: null,
    ...over,
  };
}
function obligation(over = {}) {
  return {
    id: "ob-1",
    resident_id: "res-1",
    facility_id: "fac-1",
    service_month: "2026-07-01",
    amount_owed: 3000,
    status: "payable",
    ...over,
  };
}
const opts = { residentNameFor, homeNameFor };

describe("payoutDueAlertFilter", () => {
  it("scopes to open payout-due alerts only", () => {
    expect(payoutDueAlertFilter()).toEqual({
      alert_type: "bed_lease_payout_due",
      resolved_at: null,
    });
  });
});

describe("monthIndexOf / formatServiceMonth", () => {
  it("reads the YYYY-MM prefix without timezone drift", () => {
    expect(monthIndexOf("2026-01-01")).toBe(2026 * 12 + 0);
    expect(monthIndexOf("2026-12-31")).toBe(2026 * 12 + 11);
    // A UTC-parsed date would roll back to Dec 2025 in Pacific time.
    expect(formatServiceMonth(monthIndexOf("2026-01-01"))).toBe("Jan 2026");
  });

  it("returns null / em dash for unparseable input", () => {
    expect(monthIndexOf(null)).toBe(null);
    expect(monthIndexOf("nonsense")).toBe(null);
    expect(formatServiceMonth(null)).toBe("—");
  });
});

describe("buildPayoutsDueRows", () => {
  it("joins the alert to its obligation for resident / month / amount / home", () => {
    const { rows, hasCritical, count } = buildPayoutsDueRows([alert()], [obligation()], opts);
    expect(count).toBe(1);
    expect(hasCritical).toBe(true);
    expect(rows[0]).toMatchObject({
      id: "alert-1",
      obligationId: "ob-1",
      residentName: "Edward Harrison",
      monthLabel: "Jul 2026",
      amount: 3000,
      homeName: "Dorothy Hisatake",
      severity: "critical",
      overdue: true,
      hasObligation: true,
    });
  });

  it("marks 'warning' alerts as due, not overdue", () => {
    const { rows, hasCritical } = buildPayoutsDueRows(
      [alert({ severity: "warning" })], [obligation()], opts,
    );
    expect(rows[0].overdue).toBe(false);
    expect(rows[0].severity).toBe("warning");
    expect(hasCritical).toBe(false);
  });

  it("hides an alert whose obligation is already paid (sweep hasn't resolved it yet)", () => {
    const { rows, count } = buildPayoutsDueRows(
      [alert()], [obligation({ status: "paid" })], opts,
    );
    expect(rows).toEqual([]);
    expect(count).toBe(0);
  });

  it("hides optimistically-paid obligations before the refetch lands", () => {
    const { count } = buildPayoutsDueRows([alert()], [obligation()], {
      ...opts,
      dismissedObligationIds: ["ob-1"],
    });
    expect(count).toBe(0);
  });

  it("skips resolved alerts even if the query returns them", () => {
    const { count } = buildPayoutsDueRows(
      [alert({ resolved_at: "2026-08-03T19:04:17Z" })], [obligation()], opts,
    );
    expect(count).toBe(0);
  });

  it("falls back to the alert title when the obligation isn't loaded", () => {
    const { rows } = buildPayoutsDueRows([alert()], [], opts);
    expect(rows).toHaveLength(1);
    expect(rows[0].hasObligation).toBe(false);
    expect(rows[0].amount).toBe(null);
    expect(rows[0].monthLabel).toBe("—");
    // Still routable: ids come off the alert itself.
    expect(rows[0].facilityId).toBe("fac-1");
    expect(rows[0].residentId).toBe("res-1");
    expect(rows[0].title).toContain("Edward Harrison");
  });

  it("sorts overdue first, then oldest service month, then resident name", () => {
    const alerts = [
      alert({ id: "a-due", severity: "warning", source_entity_id: "ob-due", resident_id: "res-2", facility_id: "fac-2" }),
      alert({ id: "a-new", source_entity_id: "ob-new" }),
      alert({ id: "a-old", source_entity_id: "ob-old" }),
    ];
    const obligations = [
      obligation({ id: "ob-due", resident_id: "res-2", facility_id: "fac-2", service_month: "2026-08-01" }),
      obligation({ id: "ob-new", service_month: "2026-07-01" }),
      obligation({ id: "ob-old", service_month: "2026-05-01" }),
    ];
    const { rows } = buildPayoutsDueRows(alerts, obligations, opts);
    expect(rows.map(r => r.id)).toEqual(["a-old", "a-new", "a-due"]);
  });

  it("emits one row per obligation if the sweep ever double-writes", () => {
    const { count } = buildPayoutsDueRows(
      [alert({ id: "a-1" }), alert({ id: "a-2" })], [obligation()], opts,
    );
    expect(count).toBe(1);
  });

  it("tolerates empty / missing input", () => {
    expect(buildPayoutsDueRows(undefined, undefined)).toEqual({ rows: [], hasCritical: false, count: 0 });
    expect(buildPayoutsDueRows([], [], opts).count).toBe(0);
  });
});
