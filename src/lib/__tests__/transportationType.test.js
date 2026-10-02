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
