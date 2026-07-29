import { describe, it, expect } from "vitest";
import {
  activeRateExceptionProfiles,
  exceptionOwnsNotes,
  generalPurposeNote,
  formatApprovalDate,
  formatRateMoney,
  formatRateWithSuffix,
  isRateExceptionFlagged,
  rateExceptionReasonLabel,
  rateExceptionVariance,
  rateSuffix,
  validateRateException,
} from "@/lib/rateException";

describe("isRateExceptionFlagged — the boolean is the ONLY trigger", () => {
  it("true only for rate_exception === true", () => {
    expect(isRateExceptionFlagged({ rate_exception: true })).toBe(true);
    expect(isRateExceptionFlagged({ rate_exception: false })).toBe(false);
    expect(isRateExceptionFlagged({})).toBe(false);
    expect(isRateExceptionFlagged(null)).toBe(false);
  });

  it("never infers the flag from notes, reason, or a rate/standard mismatch", () => {
    // rate_exception_notes doubles as a general-purpose profile notes field.
    expect(isRateExceptionFlagged({ rate_exception_notes: "Discharged/moved out 06/02/26" })).toBe(false);
    expect(isRateExceptionFlagged({ rate_exception_reason: "legacy_qb_rate" })).toBe(false);
    expect(isRateExceptionFlagged({ rate_amount: 3000, rate_exception_standard_rate: 4500 })).toBe(false);
  });
});

describe("activeRateExceptionProfiles", () => {
  const profiles = [
    { id: "a", rate_exception: true, status: "active" },
    { id: "b", rate_exception: true, status: "inactive" },
    { id: "c", rate_exception: false, status: "active" },
    { id: "d", rate_exception: true, status: "active" },
    { id: "e", status: "active", rate_exception_reason: "hardship" },
  ];

  it("keeps only flagged + active profiles, and allows several per resident", () => {
    expect(activeRateExceptionProfiles(profiles).map(p => p.id)).toEqual(["a", "d"]);
  });

  it("tolerates missing input", () => {
    expect(activeRateExceptionProfiles(undefined)).toEqual([]);
  });
});

describe("exceptionOwnsNotes / generalPurposeNote — the shared-column guard", () => {
  // The 9 live unflagged profiles that carry text in rate_exception_notes: no
  // reason, no authorizer, flag false. This text must never be prefilled into
  // the exception form as approval justification.
  const generalNote = {
    rate_exception: false,
    rate_exception_reason: null,
    rate_exception_authorized_by: null,
    rate_exception_notes: "Discharged/moved out 06/02/26",
  };

  it("treats a bare note on an unflagged profile as general, not exception-owned", () => {
    expect(exceptionOwnsNotes(generalNote)).toBe(false);
    expect(generalPurposeNote(generalNote)).toBe("Discharged/moved out 06/02/26");
  });

  it("treats notes as exception-owned once the flag is on", () => {
    const flagged = { ...generalNote, rate_exception: true, rate_exception_authorized_by: "Nina" };
    expect(exceptionOwnsNotes(flagged)).toBe(true);
    expect(generalPurposeNote(flagged)).toBe(null);
  });

  it("treats notes as exception-owned when a reason or authorizer was recorded without the flag", () => {
    expect(exceptionOwnsNotes({ ...generalNote, rate_exception_reason: "legacy_qb_rate" })).toBe(true);
    expect(exceptionOwnsNotes({ ...generalNote, rate_exception_authorized_by: "Mark" })).toBe(true);
    expect(generalPurposeNote({ ...generalNote, rate_exception_reason: "hardship" })).toBe(null);
  });

  it("ignores a whitespace-only authorizer and whitespace-only notes", () => {
    expect(exceptionOwnsNotes({ ...generalNote, rate_exception_authorized_by: "   " })).toBe(false);
    expect(generalPurposeNote({ ...generalNote, rate_exception_notes: "   " })).toBe(null);
  });

  it("returns null for an empty or missing profile", () => {
    expect(exceptionOwnsNotes(null)).toBe(false);
    expect(generalPurposeNote(null)).toBe(null);
    expect(generalPurposeNote({})).toBe(null);
  });
});

describe("rateExceptionReasonLabel", () => {
  it("maps picklist codes to labels", () => {
    expect(rateExceptionReasonLabel("approved_discount")).toBe("Approved discount");
    expect(rateExceptionReasonLabel("bed_lease_arrangement")).toBe("Bed-lease arrangement");
  });

  it("falls back to the raw value for unknown/legacy codes", () => {
    expect(rateExceptionReasonLabel("cm")).toBe("cm");
    expect(rateExceptionReasonLabel(null)).toBe(null);
  });
});

describe("rate formatting", () => {
  it("maps rate_type to a suffix", () => {
    expect(rateSuffix("monthly")).toBe("/mo");
    expect(rateSuffix("daily")).toBe("/day");
    expect(rateSuffix("flat_period")).toBe("/period");
    expect(rateSuffix("weekly")).toBe("");
    expect(rateSuffix(undefined)).toBe("");
  });

  it("formats USD with 2 decimals and thousands separators", () => {
    expect(formatRateMoney(4250)).toBe("$4,250.00");
    expect(formatRateMoney("202.7")).toBe("$202.70");
    expect(formatRateMoney(0)).toBe("$0.00");
  });

  it("returns null for absent / non-numeric amounts", () => {
    expect(formatRateMoney(null)).toBe(null);
    expect(formatRateMoney(undefined)).toBe(null);
    expect(formatRateMoney("")).toBe(null);
    expect(formatRateMoney("abc")).toBe(null);
  });

  it("appends the suffix", () => {
    expect(formatRateWithSuffix(4250, "monthly")).toBe("$4,250.00/mo");
    expect(formatRateWithSuffix(202.7, "daily")).toBe("$202.70/day");
    expect(formatRateWithSuffix(null, "monthly")).toBe(null);
  });
});

describe("formatApprovalDate", () => {
  it("reformats a Postgres date without a UTC round-trip", () => {
    // A `new Date("2026-06-02")` round trip would render 6/1/2026 in Pacific.
    expect(formatApprovalDate("2026-06-02")).toBe("6/2/2026");
    expect(formatApprovalDate("2026-01-01")).toBe("1/1/2026");
    expect(formatApprovalDate("2025-12-31")).toBe("12/31/2025");
  });

  it("returns null when absent and echoes unparseable values", () => {
    expect(formatApprovalDate(null)).toBe(null);
    expect(formatApprovalDate("")).toBe(null);
    expect(formatApprovalDate("not-a-date")).toBe("not-a-date");
  });
});

describe("rateExceptionVariance", () => {
  it("is negative when billing below the standard rate", () => {
    expect(rateExceptionVariance({ rate_amount: 3600, rate_exception_standard_rate: 4500 }))
      .toEqual({ dollars: -900, percent: -20 });
  });

  it("is positive when billing above the standard rate", () => {
    expect(rateExceptionVariance({ rate_amount: 5000, rate_exception_standard_rate: 4000 }))
      .toEqual({ dollars: 1000, percent: 25 });
  });

  it("is null when no standard rate is recorded", () => {
    expect(rateExceptionVariance({ rate_amount: 3600 })).toBe(null);
    expect(rateExceptionVariance({ rate_amount: 3600, rate_exception_standard_rate: null })).toBe(null);
  });

  it("omits the percent (not the dollars) when the standard rate is 0", () => {
    expect(rateExceptionVariance({ rate_amount: 250, rate_exception_standard_rate: 0 }))
      .toEqual({ dollars: 250, percent: null });
  });
});

describe("validateRateException — mirrors the DB check constraint", () => {
  it("passes when the flag is off, whatever else is set", () => {
    expect(validateRateException({ rate_exception: false, rate_exception_notes: "moved out" })).toEqual({});
    expect(validateRateException({})).toEqual({});
  });

  it("requires an authorizer when the flag is on", () => {
    const errors = validateRateException({ rate_exception: true, rate_exception_reason: "hardship" });
    expect(errors.rate_exception_authorized_by).toBeTruthy();
    expect(errors.rate_exception_reason).toBeUndefined();
  });

  it("treats a whitespace-only authorizer as missing", () => {
    const errors = validateRateException({
      rate_exception: true,
      rate_exception_authorized_by: "   ",
      rate_exception_reason: "hardship",
    });
    expect(errors.rate_exception_authorized_by).toBeTruthy();
  });

  it("requires a reason when the flag is on", () => {
    const errors = validateRateException({ rate_exception: true, rate_exception_authorized_by: "Mark" });
    expect(errors.rate_exception_reason).toBeTruthy();
    expect(errors.rate_exception_authorized_by).toBeUndefined();
  });

  it("passes with both an authorizer and a reason", () => {
    expect(validateRateException({
      rate_exception: true,
      rate_exception_authorized_by: "Javier",
      rate_exception_reason: "negotiated_rate",
    })).toEqual({});
  });
});
