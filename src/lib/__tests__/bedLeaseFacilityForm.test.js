import { describe, it, expect } from "vitest";
import {
  REQUIRED_FIELDS,
  OPTIONAL_FIELDS,
  REQUIRED_ERROR_MESSAGE,
  bedLeaseFacilityFormValues,
  validateBedLeaseFacilityForm,
  bedLeaseFacilityUpdatePayload,
} from "@/lib/bedLeaseFacilityForm";

// A clean, fully-populated home record.
const HOME = {
  id: "blf-1",
  name: "Home Care El Shamah",
  address: "1234 Elm St",
  city: "Sacramento",
  state: "CA",
  zip: "95821",
  phone: "916-555-0100",
  facility_number: "347000123",
  licensee_name: "Marta Shamah",
  contact_person: "Marta",
  contact_email: "marta@example.com",
  notes: "Pay to Home Care El Shamah LLC",
  // Fields the edit form does not own.
  outreach_status: "active_lease",
  capacity: 6,
  languages_spoken: ["English"],
  facility_id: "fac-9",
};

const validForm = (overrides = {}) => ({ ...bedLeaseFacilityFormValues(HOME), ...overrides });

describe("bedLeaseFacilityFormValues", () => {
  it("seeds every editable field from the record", () => {
    const values = bedLeaseFacilityFormValues(HOME);
    expect(values.name).toBe("Home Care El Shamah");
    expect(values.state).toBe("CA");
    expect(values.notes).toBe("Pay to Home Care El Shamah LLC");
  });

  it("uses empty strings for missing columns so inputs stay controlled", () => {
    const values = bedLeaseFacilityFormValues({ name: "Only A Name" });
    for (const field of [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]) {
      expect(typeof values[field]).toBe("string");
    }
    expect(values.notes).toBe("");
    expect(values.contact_email).toBe("");
  });

  it("tolerates a null record", () => {
    expect(bedLeaseFacilityFormValues(null).name).toBe("");
  });

  it("does not carry fields the form has no business writing", () => {
    const values = bedLeaseFacilityFormValues(HOME);
    expect(values).not.toHaveProperty("outreach_status");
    expect(values).not.toHaveProperty("capacity");
    expect(values).not.toHaveProperty("facility_id");
  });
});

describe("validateBedLeaseFacilityForm", () => {
  it("passes a fully-populated form", () => {
    expect(validateBedLeaseFacilityForm(validForm())).toEqual({});
  });

  it.each(REQUIRED_FIELDS)("rejects a blank %s", (field) => {
    const errors = validateBedLeaseFacilityForm(validForm({ [field]: "" }));
    expect(errors[field]).toBe(REQUIRED_ERROR_MESSAGE);
  });

  it.each(REQUIRED_FIELDS)("rejects a whitespace-only %s", (field) => {
    const errors = validateBedLeaseFacilityForm(validForm({ [field]: "   " }));
    expect(errors[field]).toBe(REQUIRED_ERROR_MESSAGE);
  });

  it("flags every blanked required field at once", () => {
    const blank = {};
    for (const field of REQUIRED_FIELDS) blank[field] = "";
    expect(Object.keys(validateBedLeaseFacilityForm(blank)).sort()).toEqual([...REQUIRED_FIELDS].sort());
  });

  it("allows the nullable fields to be cleared", () => {
    const errors = validateBedLeaseFacilityForm(
      validForm({ licensee_name: "", contact_person: "", contact_email: "", notes: "" }),
    );
    expect(errors).toEqual({});
  });

  it("rejects a malformed contact email but accepts a blank one", () => {
    expect(validateBedLeaseFacilityForm(validForm({ contact_email: "not-an-email" })).contact_email)
      .toBeTruthy();
    expect(validateBedLeaseFacilityForm(validForm({ contact_email: "" })).contact_email).toBeUndefined();
  });
});

describe("bedLeaseFacilityUpdatePayload", () => {
  it("trims required values", () => {
    const payload = bedLeaseFacilityUpdatePayload(validForm({ name: "  Sunrise Manor  ", zip: " 95821 " }));
    expect(payload.name).toBe("Sunrise Manor");
    expect(payload.zip).toBe("95821");
  });

  it("writes null — not an empty string — for cleared optional fields", () => {
    const payload = bedLeaseFacilityUpdatePayload(
      validForm({ licensee_name: "", contact_person: "  ", contact_email: "", notes: "" }),
    );
    expect(payload.licensee_name).toBeNull();
    expect(payload.contact_person).toBeNull();
    expect(payload.contact_email).toBeNull();
    expect(payload.notes).toBeNull();
  });

  it("keeps the payout note's interior line breaks, trimming only the ends", () => {
    const note = "Pay to Home Care El Shamah LLC\n\nWells Fargo ****1234\nMail check to the licensee";
    const payload = bedLeaseFacilityUpdatePayload(validForm({ notes: `\n${note}\n  ` }));
    expect(payload.notes).toBe(note);
  });

  it("writes only the fields the form owns", () => {
    const payload = bedLeaseFacilityUpdatePayload(validForm());
    expect(Object.keys(payload).sort()).toEqual([...REQUIRED_FIELDS, ...OPTIONAL_FIELDS].sort());
  });

  it("never emits undefined for a missing field", () => {
    const payload = bedLeaseFacilityUpdatePayload({});
    for (const field of REQUIRED_FIELDS) expect(payload[field]).toBe("");
    for (const field of OPTIONAL_FIELDS) expect(payload[field]).toBeNull();
  });
});
