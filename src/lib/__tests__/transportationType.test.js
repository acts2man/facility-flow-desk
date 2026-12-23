import { describe, it, expect } from "vitest";
import {
  transportType,
  isPrivateAppointment,
  isMotiveCareAppointment,
  privateCompanyName,
  PRIVATE_COMPANIES,
} from "@/lib/transportationType";

describe("transportType", () => {
  it("treats a missing or null transport_type as motivecare (pre-migration rows)", () => {
    expect(transportType({})).toBe("motivecare");
    expect(transportType({ transport_type: null })).toBe("motivecare");
    expect(transportType(undefined)).toBe("motivecare");
    expect(transportType({ transport_type: "motivecare" })).toBe("motivecare");
  });

  it("recognises private rows", () => {
    expect(transportType({ transport_type: "private" })).toBe("private");
    expect(isPrivateAppointment({ transport_type: "private" })).toBe(true);
    expect(isMotiveCareAppointment({ transport_type: "private" })).toBe(false);
  });

  it("counts null/missing/motivecare rows as MotiveCare for the report", () => {
    expect(isMotiveCareAppointment({})).toBe(true);
    expect(isMotiveCareAppointment({ transport_type: null })).toBe(true);
    expect(isMotiveCareAppointment({ transport_type: "motivecare" })).toBe(true);
    expect(isPrivateAppointment({})).toBe(false);
  });
});

describe("privateCompanyName", () => {
  it("returns the catalogue label for a known company", () => {
    expect(privateCompanyName({ transport_type: "private", private_company: "compass" })).toBe("Compass");
    expect(privateCompanyName({ transport_type: "private", private_company: "gina_walker" })).toBe("Gina Walker");
    expect(privateCompanyName({ transport_type: "private", private_company: "gabriela_enriquez" })).toBe("Gabriela Enriquez");
  });

  it("uses the typed name for Other, falling back to the word Other", () => {
    expect(privateCompanyName({ transport_type: "private", private_company: "other", private_company_other: " Ace Rides " })).toBe("Ace Rides");
    expect(privateCompanyName({ transport_type: "private", private_company: "other", private_company_other: "" })).toBe("Other");
    expect(privateCompanyName({ transport_type: "private", private_company: "other" })).toBe("Other");
  });

  it("is empty for MotiveCare rows and echoes unknown codes", () => {
    expect(privateCompanyName({ transport_type: "motivecare", private_company: "compass" })).toBe("");
    expect(privateCompanyName({ transport_type: "private", private_company: "zzz" })).toBe("zzz");
  });

  it("ships the four required choices in order", () => {
    expect(PRIVATE_COMPANIES.map(c => c.label)).toEqual(["Compass", "Gina Walker", "Gabriela Enriquez", "Other"]);
  });
});

import { businessDaysBetween, needsModivcareNoticeWarning, isFamilyAppointment, transportType as tType } from "../transportationType";
describe("Modivcare 6-business-day soft warning", () => {
  it("counts Mon-Fri only", () => {
    // 2026-12-23 is a Wednesday.
    expect(businessDaysBetween("2026-12-23", "2026-12-24")).toBe(1);
    expect(businessDaysBetween("2026-12-23", "2026-12-28")).toBe(3); // Thu, Fri, Mon
    expect(businessDaysBetween("2026-12-23", "2026-12-31")).toBe(6);
    expect(businessDaysBetween("2026-12-23", "2026-12-23")).toBe(0);
    expect(businessDaysBetween("", "2026-12-23")).toBeNull();
  });
  it("warns under 6 business days, not at 6", () => {
    expect(needsModivcareNoticeWarning("2026-12-30", "2026-12-23")).toBe(true);
    expect(needsModivcareNoticeWarning("2026-12-31", "2026-12-23")).toBe(false);
    expect(needsModivcareNoticeWarning("", "2026-12-23")).toBe(false);
  });
  it("family is its own type", () => {
    expect(tType({ transport_type: "family" })).toBe("family");
    expect(isFamilyAppointment({ transport_type: "family" })).toBe(true);
    expect(isFamilyAppointment({})).toBe(false);
  });
});

import { preschedulingRecorded } from "../transportationPrescheduling";
describe("pre-scheduling is only rated where it was asked", () => {
  it("old rows keep their answer; new rows with no answer are not rated", () => {
    expect(preschedulingRecorded({ created_at: "2026-12-01T10:00:00Z", prescheduled_6_days: false })).toBe(true);
    expect(preschedulingRecorded({ created_at: "2026-12-24T10:00:00Z", prescheduled_6_days: false })).toBe(false);
    expect(preschedulingRecorded({ created_at: "2026-12-24T10:00:00Z", scheduled_on: "2026-12-20" })).toBe(true);
  });
});
