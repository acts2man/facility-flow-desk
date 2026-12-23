import { describe, it, expect } from "vitest";
import {
  UNKNOWN_RESIDENT, isUnpaidObligation, canAdjustObligation, splitCancelled, noteLines, cancelReason,
  reasonError, parseAmount, residentNameMap, residentLabel, chunk,
} from "../bedLeasePayoutActions";
import { buildPayoutQueue } from "../bedLeaseMastercare";
import { buildPayoutsDueRows } from "../bedLeasePayoutsDue";

const UUID = "2ce29bb3-b65b-4e2c-a4b8-756181b9e21a";

describe("bedLeasePayoutActions", () => {
  it("only pending_mc rows can be edited or cancelled", () => {
    expect(canAdjustObligation({ status: "pending_mc" })).toBe(true);
    for (const status of ["paid", "cancelled", "payable"]) expect(canAdjustObligation({ status })).toBe(false);
  });

  it("cancelled is not unpaid", () => {
    expect(isUnpaidObligation({ status: "pending_mc" })).toBe(true);
    expect(isUnpaidObligation({ status: "cancelled" })).toBe(false);
    expect(isUnpaidObligation({ status: "paid" })).toBe(false);
  });

  it("splits cancelled from active without dropping rows", () => {
    const rows = [{ id: 1, status: "paid" }, { id: 2, status: "cancelled" }, { id: 3, status: "pending_mc" }];
    const { active, cancelled } = splitCancelled(rows);
    expect(active.map(o => o.id)).toEqual([1, 3]);
    expect(cancelled.map(o => o.id)).toEqual([2]);
  });

  it("requires a non-blank reason and a positive amount", () => {
    expect(reasonError("   ")).toBe("A reason is required");
    expect(reasonError(undefined)).toBe("A reason is required");
    expect(reasonError("fixed rate")).toBeNull();
    expect(parseAmount("$1,234.567")).toBe(1234.57);
    for (const bad of ["", "0", "-5", "abc", null]) expect(parseAmount(bad)).toBeNull();
  });

  it("reads notes and the cancel reason", () => {
    const notes = "wrap | Edited 11/8/26 — amount $5 → $4. Reason: x | Cancelled 11/8/26 — not owed";
    expect(noteLines(notes)).toHaveLength(3);
    expect(cancelReason(notes)).toBe("Cancelled 11/8/26 — not owed");
    expect(cancelReason(null)).toBe("");
  });

  it("never lets a uuid reach the screen as a name", () => {
    const names = residentNameMap([{ id: UUID, first_name: "Jordan8", last_name: "Res044" }, { id: "x", first_name: "", last_name: "" }]);
    expect(residentLabel(names, UUID)).toBe("Jordan8 Res044");
    expect(residentLabel(names, "x")).toBe(UNKNOWN_RESIDENT);
    expect(residentLabel(names, "2ce29bb3-other")).toBe(UNKNOWN_RESIDENT);
    expect(residentLabel(names, null)).toBe(UNKNOWN_RESIDENT);
    expect(residentLabel(names, "2ce29bb3-other")).not.toMatch(/2ce29bb3/);
  });

  it("chunks id lists", () => {
    expect(chunk(Array.from({ length: 95 }, (_, i) => i), 40).map(c => c.length)).toEqual([40, 40, 15]);
  });
});

describe("cancelled rows stay out of the queues", () => {
  const obligations = [
    { id: "a", resident_id: "r1", facility_id: "f1", service_month: "2026-11-01", amount_owed: 100, status: "pending_mc", notes: "n" },
    { id: "b", resident_id: "r1", facility_id: "f1", service_month: "2026-12-01", amount_owed: 200, status: "cancelled", notes: "Cancelled 11/8/26 — x" },
  ];
  it("Ready to Pay drops cancelled and carries notes/status on live months", () => {
    const q = buildPayoutQueue([], obligations, { homeNameFor: () => "H", residentNameFor: () => "R", isDischarged: () => false });
    expect(q.unpaidTotal).toBe(100);
    const months = q.homes[0].residents[0].months;
    expect(months).toHaveLength(1);
    expect(months[0]).toMatchObject({ obligation_id: "a", status: "pending_mc", notes: "n" });
  });
  it("Payouts Due drops an alert whose obligation is cancelled", () => {
    const alerts = [{ id: "al1", source_entity_id: "b", severity: "critical" }, { id: "al2", source_entity_id: "a", severity: "warning" }];
    const { rows } = buildPayoutsDueRows(alerts, obligations, { residentNameFor: () => "R", homeNameFor: () => "H" });
    expect(rows.map(r => r.obligationId)).toEqual(["a"]);
    expect(rows[0].obligation.id).toBe("a");
  });
});
