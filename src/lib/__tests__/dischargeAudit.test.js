// A discharge ends every active billing profile and mints the final invoices,
// and until this module existed it wrote NOTHING to billing_audit_log — the
// table the resident's Billing Audit Trail card renders. (58 discharges in
// audit_log, zero here. Lane Copperton was discharged in error on 08/24/2026 and
// the billing trail showed nothing at the moment of discharge.)
//
// Two things are under test: the rows are the shape the trail renders, and the
// logging is genuinely best-effort — a failure anywhere inside must never
// escape to the caller, because the caller is a discharge that has already
// committed.
import { describe, it, expect, vi, beforeEach } from "vitest";

const created = [];
const state = {
  profileRows: [],
  profileThrows: false,
  invoiceRows: [],
  createThrows: false,
};

vi.mock("@/api/base44Client", () => {
  const base44 = {
    auth: { me: async () => ({ id: "u1", first_name: "Nina", last_name: "Johnson" }) },
    entities: {
      User: { filter: async () => [{ id: "u1", first_name: "Nina", last_name: "Johnson" }] },
      BillingAuditLog: {
        create: async (row) => {
          if (state.createThrows) throw new Error("audit table unreachable");
          created.push(row);
          return { id: `log_${created.length}` };
        },
      },
      BillingProfile: {
        filter: async () => {
          if (state.profileThrows) throw new Error("profile read failed");
          return state.profileRows;
        },
      },
      AccountingInvoice: { filter: async () => state.invoiceRows },
    },
  };
  return { base44, default: base44 };
});

const {
  fetchProfilesForDischargeAudit,
  logDischargeAudit,
  logDischargeReversalAudit,
} = await import("@/lib/dischargeAudit");

const PROFILES = [
  { id: "bp1", payer_name: "MasterCare Long-Term", payer_alias_id: "pa1", status: "active", billing_active: true, end_date: null },
  { id: "bp2", payer_name: "Private Pay (Resident's Portion)", payer_alias_id: "pa2", status: "active", billing_active: true, end_date: null },
];

// The real discharge_resident return value, trimmed to what the audit reads.
const RESULT = {
  success: true,
  status_set: "discharged",
  profiles_deactivated: 2,
  invoices: [
    {
      payer: "MasterCare Long-Term",
      result: {
        created: true,
        invoice_number: "LLC0007-INV-2026-0042",
        amount: 4864.8,
        days: 24,
        period_start: "2026-08-01",
        period_end: "2026-08-24",
        payer_name: "MasterCare Long-Term",
      },
    },
  ],
  skipped: [{ payer: "Private Pay (Resident's Portion)", reason: "calendar_based/prepaid — billed in advance" }],
};

const discharge = (over = {}) =>
  logDischargeAudit({
    residentId: "r1",
    dischargeDate: "2026-08-24",
    dischargeType: "hospital",
    reason: "Sent to ER, not returning",
    previousStatus: "active",
    result: RESULT,
    profilesBefore: PROFILES,
    performedBy: "Nina Johnson",
    ...over,
  });

beforeEach(() => {
  created.length = 0;
  state.profileRows = [];
  state.profileThrows = false;
  state.invoiceRows = [{ id: "inv_1", number: "LLC0007-INV-2026-0042" }];
  state.createThrows = false;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("fetchProfilesForDischargeAudit — the pre-discharge snapshot", () => {
  it("returns the active profiles the discharge is about to close", async () => {
    state.profileRows = PROFILES;
    expect(await fetchProfilesForDischargeAudit("r1")).toEqual(PROFILES);
  });

  it("returns [] rather than throwing when the read fails", async () => {
    state.profileThrows = true;
    await expect(fetchProfilesForDischargeAudit("r1")).resolves.toEqual([]);
  });

  it("returns [] for a missing resident id", async () => {
    expect(await fetchProfilesForDischargeAudit(null)).toEqual([]);
  });
});

describe("logDischargeAudit — rows written for a discharge", () => {
  it("writes one Resident row, one row per profile, one row per invoice", async () => {
    await discharge();
    expect(created).toHaveLength(4);
    expect(created.map(r => `${r.entity_type}:${r.action}`)).toEqual([
      "Resident:discharged",
      "BillingProfile:edited",
      "BillingProfile:edited",
      "Invoice:created",
    ]);
    for (const row of created) {
      expect(row.resident_id).toBe("r1");
      expect(row.performed_by).toBe("Nina Johnson");
      expect(row.performed_at).toBeTruthy();
    }
  });

  it("names the discharge date, type and reason on the Resident row", async () => {
    await discharge();
    const row = created[0];
    expect(row.entity_id).toBe("r1");
    expect(row.notes).toContain("2026-08-24");
    expect(row.notes).toContain("hospital");
    expect(row.notes).toContain("Sent to ER, not returning");
    expect(row.notes).toContain("status active → discharged");
    const fc = JSON.parse(row.field_changes);
    expect(fc.status).toEqual({ old: "active", new: "discharged" });
    expect(fc.discharge_date.new).toBe("2026-08-24");
    expect(fc.discharge_type.new).toBe("hospital");
  });

  it("records payers that were NOT billed, so the silence is explained", async () => {
    await discharge();
    expect(created[0].notes).toContain("Private Pay (Resident's Portion)");
    expect(created[0].notes).toContain("calendar_based/prepaid");
  });

  it("names the payer and the end date applied on each BillingProfile row", async () => {
    await discharge();
    const row = created.find(r => r.entity_id === "bp1");
    expect(row.notes).toContain("MasterCare Long-Term");
    expect(row.notes).toContain("2026-08-24");
    const fc = JSON.parse(row.field_changes);
    expect(fc.status).toEqual({ old: "active", new: "inactive" });
    expect(fc.billing_active).toEqual({ old: true, new: false });
    expect(fc.end_date).toEqual({ old: null, new: "2026-08-24" });
  });

  it("carries invoice number, amount and service period on the Invoice row", async () => {
    await discharge();
    const row = created.find(r => r.entity_type === "Invoice");
    expect(row.entity_id).toBe("inv_1"); // resolved by number — the RPC returns none
    expect(row.notes).toContain("LLC0007-INV-2026-0042");
    expect(row.notes).toContain("$4,864.80");
    expect(row.notes).toContain("2026-08-01 → 2026-08-24");
    const fc = JSON.parse(row.field_changes);
    expect(fc.amount).toBe(4864.8);
    expect(fc.period_start).toBe("2026-08-01");
    expect(fc.period_end).toBe("2026-08-24");
  });

  it("still writes the Invoice row when the id lookup finds nothing", async () => {
    state.invoiceRows = [];
    await discharge();
    const row = created.find(r => r.entity_type === "Invoice");
    expect(row.entity_id).toBeUndefined();
    expect(row.notes).toContain("LLC0007-INV-2026-0042");
  });

  it("writes no Invoice row for a payer the billing loop skipped", async () => {
    await discharge({
      result: { ...RESULT, invoices: [{ payer: "X", result: { created: false, reason: "period already invoiced" } }] },
    });
    expect(created.filter(r => r.entity_type === "Invoice")).toHaveLength(0);
    expect(created[0].notes).toContain("no final invoice generated");
  });

  it("writes the Resident row even when the profile snapshot came back empty", async () => {
    await discharge({ profilesBefore: [] });
    expect(created.filter(r => r.entity_type === "BillingProfile")).toHaveLength(0);
    expect(created[0].action).toBe("discharged");
  });
});

describe("logDischargeAudit — best effort, never fatal", () => {
  it("resolves (does not throw) when every audit write fails", async () => {
    state.createThrows = true;
    await expect(discharge()).resolves.toBeUndefined();
    expect(created).toHaveLength(0);
  });

  it("resolves quietly when there is no resident id", async () => {
    await expect(discharge({ residentId: null })).resolves.toBeUndefined();
    expect(created).toHaveLength(0);
  });

  it("resolves when the RPC result is missing entirely", async () => {
    await expect(discharge({ result: undefined })).resolves.toBeUndefined();
    expect(created[0].action).toBe("discharged");
  });

  it("falls back to the signed-in user when no actor is passed", async () => {
    await discharge({ performedBy: undefined, profilesBefore: [], result: { status_set: "discharged" } });
    expect(created[0].performed_by).toBe("Nina Johnson");
  });
});

describe("logDischargeReversalAudit — an undo is as visible as the discharge", () => {
  const REVERSAL = {
    ok: true,
    stay_number: 2,
    profiles_reactivated: 2,
    profiles_created: 0,
    resident: {
      id: "r1",
      previous_status: "discharged",
      new_status: "active",
      previous_discharge: "2026-08-24",
      previous_move_in: "2025-11-02",
      new_move_in: "2026-08-26",
      facility: "Legacy Lane Senior Living",
    },
  };

  it("writes a Resident / discharge_reversed row naming what was undone", async () => {
    await logDischargeReversalAudit({ residentId: "r1", result: REVERSAL, performedBy: "Nina Johnson" });
    expect(created).toHaveLength(1);
    const row = created[0];
    expect(row.entity_type).toBe("Resident");
    expect(row.action).toBe("discharge_reversed");
    expect(row.entity_id).toBe("r1");
    expect(row.notes).toContain("2026-08-24");   // the discharge being reversed
    expect(row.notes).toContain("2026-08-26");   // the return move-in
    expect(row.notes).toContain("stay #2");
    expect(row.notes).toContain("2 billing profile(s) reactivated");
    const fc = JSON.parse(row.field_changes);
    expect(fc.status).toEqual({ old: "discharged", new: "active" });
    expect(fc.discharge_date).toEqual({ old: "2026-08-24", new: null });
  });

  it("resolves (does not throw) when the audit write fails", async () => {
    state.createThrows = true;
    await expect(
      logDischargeReversalAudit({ residentId: "r1", result: REVERSAL, performedBy: "Nina Johnson" }),
    ).resolves.toBeUndefined();
  });
});
