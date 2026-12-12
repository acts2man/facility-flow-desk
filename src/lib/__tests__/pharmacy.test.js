// Pharmacy rules (src/lib/pharmacy.js): the Other-vs-listed rule, payloads, access.
import { describe, it, expect } from "vitest";
import {
  OTHER_CHOICE, NO_CHOICE, choiceForResident, otherDraftFromResident, contactDraftFromPharmacy,
  validateChoice, residentPayloadForChoice, pharmacyContactPayload, contactDraftDiffers, otherDraftDiffers,
  pharmacyOptions, pharmacyCardAccess, isPlausibleEmail,
} from "@/lib/pharmacy";

const ID = "11111111-1111-1111-1111-111111111111";

describe("choiceForResident", () => {
  it("listed pharmacy wins", () => expect(choiceForResident({ pharmacy_id: ID })).toBe(ID));
  it("write-in name means Other", () => expect(choiceForResident({ pharmacy_id: null, pharmacy_other_name: "Corner Drug" })).toBe(OTHER_CHOICE));
  it("blank write-in name is not Other", () => expect(choiceForResident({ pharmacy_other_name: "   " })).toBe(NO_CHOICE));
  it("nothing recorded / no row", () => {
    expect(choiceForResident({})).toBe(NO_CHOICE);
    expect(choiceForResident(null)).toBe(NO_CHOICE);
  });
});

describe("residentPayloadForChoice: listed XOR Other (mirrors the database CHECK)", () => {
  const other = { name: "  Corner Drug ", address: " 1 Main St ", phone: "", fax: "  ", email: "a@b.co" };

  it("a listed pharmacy sets pharmacy_id and clears every write-in column", () => {
    expect(residentPayloadForChoice(ID, other)).toEqual({
      pharmacy_id: ID, pharmacy_other_name: null, pharmacy_other_address: null,
      pharmacy_other_phone: null, pharmacy_other_fax: null, pharmacy_other_email: null,
    });
  });

  it("Other clears pharmacy_id and trims; blank boxes save as null", () => {
    expect(residentPayloadForChoice(OTHER_CHOICE, other)).toEqual({
      pharmacy_id: null, pharmacy_other_name: "Corner Drug", pharmacy_other_address: "1 Main St",
      pharmacy_other_phone: null, pharmacy_other_fax: null, pharmacy_other_email: "a@b.co",
    });
  });

  it("not recorded clears all six columns", () => {
    const p = residentPayloadForChoice(NO_CHOICE, other);
    expect(Object.keys(p)).toHaveLength(6);
    expect(Object.values(p).every((v) => v === null)).toBe(true);
  });

  it("every payload satisfies the database rule: write-in name only when no pharmacy_id", () => {
    for (const c of [ID, OTHER_CHOICE, NO_CHOICE]) {
      const p = residentPayloadForChoice(c, other);
      if (p.pharmacy_id) {
        expect(p.pharmacy_other_name).toBeNull();
        expect(p.pharmacy_other_address).toBeNull();
        expect(p.pharmacy_other_phone).toBeNull();
        expect(p.pharmacy_other_fax).toBeNull();
        expect(p.pharmacy_other_email).toBeNull();
      }
    }
  });
});

describe("validateChoice", () => {
  it("Other needs a name", () => {
    expect(validateChoice(OTHER_CHOICE, { name: "  " })).toMatch(/name/i);
    expect(validateChoice(OTHER_CHOICE, { name: "Corner Drug" })).toBeNull();
  });
  it("Other rejects an obviously wrong email, accepts blank", () => {
    expect(validateChoice(OTHER_CHOICE, { name: "X", email: "nope" })).toMatch(/email/i);
    expect(validateChoice(OTHER_CHOICE, { name: "X", email: "" })).toBeNull();
  });
  it("a listed pharmacy or no choice needs nothing", () => {
    expect(validateChoice(ID, {})).toBeNull();
    expect(validateChoice(NO_CHOICE, {})).toBeNull();
  });
  it("isPlausibleEmail", () => {
    expect(isPlausibleEmail("")).toBe(true);
    expect(isPlausibleEmail("rx@kp.org")).toBe(true);
    expect(isPlausibleEmail("rx@")).toBe(false);
  });
});

describe("contact drafts", () => {
  it("empty pharmacy columns come out as editable empty strings, never null/undefined", () => {
    expect(contactDraftFromPharmacy({ address: null, phone: undefined })).toEqual({ address: "", phone: "", fax: "", email: "" });
    expect(contactDraftFromPharmacy(null)).toEqual({ address: "", phone: "", fax: "", email: "" });
    expect(otherDraftFromResident(null)).toEqual({ name: "", address: "", phone: "", fax: "", email: "" });
  });
  it("payload trims and nulls blanks", () => {
    expect(pharmacyContactPayload({ address: " 5 Elm ", phone: "916", fax: "", email: " " })).toEqual({ address: "5 Elm", phone: "916", fax: null, email: null });
  });
  it("differs ignores surrounding spaces and null-vs-empty", () => {
    expect(contactDraftDiffers({ address: "", phone: "", fax: "", email: "" }, { address: null })).toBe(false);
    expect(contactDraftDiffers({ address: " 5 Elm ", phone: "", fax: "", email: "" }, { address: "5 Elm" })).toBe(false);
    expect(contactDraftDiffers({ address: "6 Elm", phone: "", fax: "", email: "" }, { address: "5 Elm" })).toBe(true);
  });
  it("write-in differs", () => {
    expect(otherDraftDiffers({ name: "A", address: "", phone: "", fax: "", email: "" }, { pharmacy_other_name: "A" })).toBe(false);
    expect(otherDraftDiffers({ name: "B", address: "", phone: "", fax: "", email: "" }, { pharmacy_other_name: "A" })).toBe(true);
  });
});

describe("pharmacyOptions", () => {
  const list = [
    { id: "c", name: "Zed", sort_order: 20, is_active: true },
    { id: "a", name: "Alpha", sort_order: 20, is_active: true },
    { id: "b", name: "First", sort_order: 10, is_active: true },
    { id: "r", name: "Retired", sort_order: 5, is_active: false },
  ];
  it("sorts by sort_order then name and hides retired ones", () => {
    expect(pharmacyOptions(list, null).map((p) => p.id)).toEqual(["b", "a", "c"]);
  });
  it("keeps a retired pharmacy visible while a resident is on it", () => {
    expect(pharmacyOptions(list, "r").map((p) => p.id)).toEqual(["r", "b", "a", "c"]);
  });
});

describe("pharmacyCardAccess", () => {
  it("a manager picks and edits the shared contact", () => {
    expect(pharmacyCardAccess({ canManage: true, isOverseer: false, overseerEditEnabled: false }))
      .toEqual({ canPick: true, canEditContact: true, readOnly: false });
  });
  it("a caregiver or placement agent (not a manager) sees it read-only", () => {
    expect(pharmacyCardAccess({ canManage: false, isOverseer: false, overseerEditEnabled: false }))
      .toEqual({ canPick: false, canEditContact: false, readOnly: true });
  });
  it("the overseer is read-only while the MAR edit switch is off", () => {
    expect(pharmacyCardAccess({ canManage: false, isOverseer: true, overseerEditEnabled: false }).readOnly).toBe(true);
  });
  it("if the overseer switch is ever turned on she may pick a resident's pharmacy but never edit the shared list", () => {
    expect(pharmacyCardAccess({ canManage: false, isOverseer: true, overseerEditEnabled: true }))
      .toEqual({ canPick: true, canEditContact: false, readOnly: false });
  });
});
