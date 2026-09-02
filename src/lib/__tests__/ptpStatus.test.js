import { describe, it, expect } from "vitest";
import {
  PTP_STATUSES,
  PTP_STATUS_LABEL,
  PTP_STATUS_BADGE,
  ptpStatusLabel,
  ptpStatusBadgeClass,
  isPromise,
  isSettled,
} from "@/lib/ptpStatus";
import { computePTPStatus } from "@/lib/reportLogic";

describe("every status the column can hold renders", () => {
  it("covers all six values", () => {
    expect(PTP_STATUSES).toEqual([
      "pending",
      "kept",
      "kept_late",
      "partial",
      "broken",
      "recorded",
    ]);
  });

  it("has a label and a badge for each — no value falls through blank", () => {
    for (const status of PTP_STATUSES) {
      expect(PTP_STATUS_LABEL[status], status).toBeTruthy();
      expect(PTP_STATUS_BADGE[status], status).toBeTruthy();
    }
  });

  it("labels a remittance record as a payment, never as a promise", () => {
    expect(ptpStatusLabel("recorded")).toBe("Payment recorded");
    expect(ptpStatusLabel("kept_late")).toBe("Kept late");
  });

  it("styles `recorded` neutrally — not the green of kept, not the red of broken", () => {
    const recorded = ptpStatusBadgeClass("recorded");
    expect(recorded).toContain("slate");
    expect(recorded).not.toContain("emerald");
    expect(recorded).not.toContain("red");
    expect(ptpStatusBadgeClass("kept")).toContain("emerald");
    expect(ptpStatusBadgeClass("broken")).toContain("red");
  });

  it("echoes an unknown status rather than passing it off as pending", () => {
    // A value this build has not met should look odd on screen, not silently
    // render as something an operator would act on.
    expect(ptpStatusLabel("renegotiated")).toBe("renegotiated");
    expect(ptpStatusBadgeClass("renegotiated")).toBe(PTP_STATUS_BADGE.recorded);
  });

  it("defaults a missing status to pending, which is what a fresh row is", () => {
    expect(ptpStatusLabel(null)).toBe("Pending");
    expect(ptpStatusLabel(undefined)).toBe("Pending");
  });
});

describe("isPromise — the guard against reading a remittance line as a commitment", () => {
  it("is false only for `recorded`", () => {
    expect(isPromise("recorded")).toBe(false);
    for (const status of PTP_STATUSES.filter((s) => s !== "recorded")) {
      expect(isPromise(status), status).toBe(true);
    }
  });

  it("takes a row as well as a bare status", () => {
    expect(isPromise({ id: "p1", status: "recorded" })).toBe(false);
    expect(isPromise({ id: "p2", status: "broken" })).toBe(true);
  });
});

describe("isSettled", () => {
  it("is true where money arrived, in full or in part", () => {
    expect(isSettled("kept")).toBe(true);
    expect(isSettled("kept_late")).toBe(true);
    expect(isSettled("partial")).toBe(true);
    expect(isSettled("pending")).toBe(false);
    expect(isSettled("broken")).toBe(false);
    expect(isSettled("recorded")).toBe(false);
  });
});

describe("computePTPStatus with the new statuses", () => {
  const ASOF = "2026-09-02";
  const ptp = (over = {}) => ({
    id: "ptp-1",
    amount: 2400,
    promise_date: "2026-08-14",
    status: "pending",
    ...over,
  });
  const payment = (over = {}) => ({
    amount: 2400,
    payment_date: "2026-08-10",
    status: "completed",
    ...over,
  });

  it("returns `recorded` verbatim — a remittance line is not a promise", () => {
    // Without this, the date-passed rule below would call it broken and put a
    // resident who never committed to anything onto the collections list.
    expect(computePTPStatus(ptp({ status: "recorded" }), [], ASOF)).toBe("recorded");
    expect(computePTPStatus(ptp({ status: "recorded" }), [payment()], ASOF)).toBe("recorded");
  });

  it("still computes `kept` from a real qualifying payment", () => {
    expect(computePTPStatus(ptp(), [payment()], ASOF)).toBe("kept");
  });

  it("still refuses to trust a stored `kept` with no payment behind it", () => {
    expect(computePTPStatus(ptp({ status: "kept" }), [], ASOF)).toBe("broken");
  });

  it("honors a stored `kept_late` — money the on-time test cannot see", () => {
    // Paid on the 20th against a promise for the 14th: no qualifying payment
    // exists on or before the date, so the computation alone would say broken.
    expect(computePTPStatus(ptp({ status: "kept_late" }), [], ASOF)).toBe("kept_late");
  });

  it("honors a stored `partial`", () => {
    expect(computePTPStatus(ptp({ status: "partial" }), [], ASOF)).toBe("partial");
  });

  it("honors a collector's early `broken` mark before the date arrives", () => {
    expect(computePTPStatus(ptp({ status: "broken", promise_date: "2026-09-20" }), [], ASOF)).toBe(
      "broken"
    );
  });

  it("is pending while the date is still ahead", () => {
    expect(computePTPStatus(ptp({ promise_date: "2026-09-20" }), [], ASOF)).toBe("pending");
  });

  it("is broken once the date passes with nothing against it", () => {
    expect(computePTPStatus(ptp(), [], ASOF)).toBe("broken");
  });
});
