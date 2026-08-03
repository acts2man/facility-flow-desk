import { describe, it, expect } from "vitest";
import {
  bedLabel,
  buildProfilesPayload,
  classifyRpcError,
  collectWarnings,
  describeAction,
  facilityLabel,
  isDateString,
  lastDayOfMonth,
  requiresCatchUpAck,
  toLocalDateString,
  toTimeString,
  validatePayerRows,
  validatePlacement,
} from "@/lib/reactivation";

describe("date + time serialization for the RPC", () => {
  it("builds YYYY-MM-DD from LOCAL parts, never the UTC day", () => {
    // 11:30pm local on Jul 31. The UTC instant behind this is Aug 1 in Pacific
    // time, which is exactly the roll-forward the UTC-slice pattern causes.
    const d = new Date(2026, 6, 31, 23, 30, 0);
    expect(toLocalDateString(d)).toBe("2026-07-31");
    // Same wall-clock day whatever the runtime's zone, because only local
    // getters are read.
    const utcDay = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 23, 30));
    expect(toLocalDateString(d)).toBe(
      `${utcDay.getUTCFullYear()}-${String(utcDay.getUTCMonth() + 1).padStart(2, "0")}-${String(utcDay.getUTCDate()).padStart(2, "0")}`
    );
  });

  it("pads single-digit month and day", () => {
    expect(toLocalDateString(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("recognizes only well-formed calendar dates", () => {
    expect(isDateString("2026-07-31")).toBe(true);
    expect(isDateString("2026-7-31")).toBe(false);
    expect(isDateString("")).toBe(false);
    expect(isDateString(null)).toBe(false);
  });

  it("normalizes times to plain HH:MM:SS and empty to null", () => {
    expect(toTimeString("14:30")).toBe("14:30:00");
    expect(toTimeString("9:05")).toBe("09:05:00");
    expect(toTimeString("14:30:45")).toBe("14:30:45");
    expect(toTimeString("")).toBeNull();
    expect(toTimeString(null)).toBeNull();
    expect(toTimeString("garbage")).toBeNull();
  });

  it("derives the last day of the month, including leap February", () => {
    expect(lastDayOfMonth("2026-07-15")).toBe("2026-07-31");
    expect(lastDayOfMonth("2026-02-01")).toBe("2026-02-28");
    expect(lastDayOfMonth("2028-02-10")).toBe("2028-02-29");
    expect(lastDayOfMonth("2026-12-31")).toBe("2026-12-31");
    expect(lastDayOfMonth("nonsense")).toBe("");
  });
});

describe("display labels", () => {
  it("renders a home as 'Name (#NN)'", () => {
    expect(facilityLabel({ display_name: "Legacy Lane Senior Living", home_number: "28" }))
      .toBe("Legacy Lane Senior Living (#28)");
  });

  it("tolerates a home_number already carrying a #", () => {
    expect(facilityLabel({ display_name: "Legacy Lane", home_number: "#28" })).toBe("Legacy Lane (#28)");
  });

  it("falls back to name and omits the number when absent", () => {
    expect(facilityLabel({ name: "Oak House" })).toBe("Oak House");
  });

  it("renders a bed as 'Room 1 - Bed A'", () => {
    expect(bedLabel({ room_number: "1", bed_label: "A" })).toBe("Room 1 - Bed A");
  });
});

describe("buildProfilesPayload", () => {
  const existing = {
    key: "r1", kind: "existing", billing_profile_id: "bp-1", payer_alias_id: "pa-1",
    payer_name: "Private Pay", enabled: true, rate_amount: "6500", rate_type: "monthly",
    recurring_enabled: true, recurring_frequency: "monthly", is_primary: true,
    next_invoice_date: "2026-07-31",
  };
  const added = {
    key: "r2", kind: "new", billing_profile_id: null, payer_alias_id: "pa-2",
    payer_name: "MasterCare Long-Term", enabled: true, rate_amount: "4200", rate_type: "daily",
    recurring_enabled: false, recurring_frequency: "semi_monthly", is_primary: false,
    next_invoice_date: "",
  };

  it("shapes an existing profile by billing_profile_id", () => {
    expect(buildProfilesPayload([existing])).toEqual([
      {
        billing_profile_id: "bp-1", rate_amount: 6500, rate_type: "monthly",
        recurring_enabled: true, recurring_frequency: "monthly", is_primary: true,
        next_invoice_date: "2026-07-31",
      },
    ]);
  });

  it("shapes a brand-new payer by payer_alias_id + payer_name", () => {
    expect(buildProfilesPayload([added])).toEqual([
      {
        payer_alias_id: "pa-2", payer_name: "MasterCare Long-Term", rate_amount: 4200,
        rate_type: "daily", recurring_enabled: false, recurring_frequency: "semi_monthly",
        is_primary: false, next_invoice_date: null,
      },
    ]);
  });

  it("omits rows switched off — those profiles stay deactivated", () => {
    expect(buildProfilesPayload([{ ...existing, enabled: false }, added])).toHaveLength(1);
    expect(buildProfilesPayload([{ ...existing, enabled: false }, added])[0].payer_alias_id).toBe("pa-2");
  });

  it("sends rate_amount as a number, not the input's string", () => {
    const [row] = buildProfilesPayload([{ ...existing, rate_amount: "6500.55" }]);
    expect(row.rate_amount).toBe(6500.55);
  });
});

describe("validatePayerRows", () => {
  const base = {
    key: "r1", kind: "existing", billing_profile_id: "bp-1", payer_alias_id: "pa-1",
    payer_name: "Private Pay", enabled: true, rate_amount: "6500", rate_type: "monthly",
    recurring_enabled: true, recurring_frequency: "monthly", is_primary: true,
    next_invoice_date: "2026-07-31",
  };

  it("passes a single, complete, primary row", () => {
    expect(validatePayerRows([base])).toEqual([]);
  });

  it("requires at least one payer switched on", () => {
    expect(validatePayerRows([{ ...base, enabled: false }])[0]).toMatch(/at least one payer/i);
  });

  it("blocks when a rate has not been typed (the requires_manual_entry case)", () => {
    const errs = validatePayerRows([{ ...base, rate_amount: "" }]);
    expect(errs.some((e) => /Enter a rate for "Private Pay"/.test(e))).toBe(true);
  });

  it("rejects a negative rate", () => {
    expect(validatePayerRows([{ ...base, rate_amount: "-5" }]).some((e) => /negative/i.test(e))).toBe(true);
  });

  it("requires a payer alias on a newly added row", () => {
    const errs = validatePayerRows([{ ...base, kind: "new", billing_profile_id: null, payer_alias_id: "" }]);
    expect(errs.some((e) => /Choose a payer/i.test(e))).toBe(true);
  });

  it("requires exactly one primary — zero fails", () => {
    expect(validatePayerRows([{ ...base, is_primary: false }]).some((e) => /exactly one/i.test(e))).toBe(true);
  });

  it("requires exactly one primary — two fails", () => {
    const errs = validatePayerRows([base, { ...base, key: "r2", billing_profile_id: "bp-2" }]);
    expect(errs.some((e) => /Only one payer can be primary/i.test(e))).toBe(true);
  });

  it("ignores rows that are switched off when counting primaries", () => {
    const off = { ...base, key: "r2", billing_profile_id: "bp-2", enabled: false, is_primary: true };
    expect(validatePayerRows([base, off])).toEqual([]);
  });
});

describe("validatePlacement", () => {
  it("requires both a home and a move-in date", () => {
    expect(validatePlacement({ facilityId: "", moveInDate: "" })).toHaveLength(2);
    expect(validatePlacement({ facilityId: "f-1", moveInDate: "2026-07-31" })).toEqual([]);
  });

  it("rejects a malformed move-in date", () => {
    expect(validatePlacement({ facilityId: "f-1", moveInDate: "07/31/2026" })).toHaveLength(1);
  });
});

describe("classifyRpcError", () => {
  it("detects the do-not-readmit block by its message prefix", () => {
    const e = new Error("DO NOT READMIT: Jane Doe is flagged and cannot be reactivated.");
    expect(classifyRpcError(e).kind).toBe("do_not_readmit");
  });

  it("detects the authorization failure", () => {
    const e = new Error("Not authorized: reactivation requires an admin or resident services role.");
    expect(classifyRpcError(e).kind).toBe("not_authorized");
  });

  it("falls through to a generic error", () => {
    expect(classifyRpcError(new Error("Bed 1-A is already occupied.")).kind).toBe("error");
  });

  it("never returns an empty message", () => {
    expect(classifyRpcError(undefined).message).toBeTruthy();
  });
});

describe("preview warnings", () => {
  const preview = {
    actions: [
      { action: "no_bed_assigned", warning: "No bed selected. Resident will show as UNPLACED and will not appear on the census or bed board." },
      { action: "created_profile", warning: "New profile creation may trigger catch-up invoicing." },
      { action: "created_profile", warning: "New profile creation may trigger catch-up invoicing." },
      { action: "reactivated_profile" },
    ],
  };

  it("collects each distinct warning once", () => {
    expect(collectWarnings(preview)).toHaveLength(2);
  });

  it("flags the catch-up-invoicing warning as requiring acknowledgement", () => {
    expect(requiresCatchUpAck(preview)).toBe(true);
  });

  it("does not require acknowledgement when no profile is created", () => {
    expect(requiresCatchUpAck({ actions: [{ action: "reactivated_profile" }] })).toBe(false);
    expect(requiresCatchUpAck(null)).toBe(false);
  });
});

describe("describeAction", () => {
  it("renders the bed assignment with the room/bed labels", () => {
    expect(describeAction({ action: "assigned_bed", bed: { room: "1", bed: "A" } }))
      .toBe("Assign bed Room 1 - Bed A");
  });

  it("renders the unplaced case", () => {
    expect(describeAction({ action: "no_bed_assigned" })).toMatch(/UNPLACED/);
  });

  it("renders the override with its reason", () => {
    expect(describeAction({ action: "do_not_readmit_overridden", reason: "Approved by ED" }))
      .toBe("Clear Do Not Readmit flag — Approved by ED");
  });
});
