import { describe, it, expect } from "vitest";
import { personNameMapByEmail, personLabel } from "@/lib/personLabel";
import { OWNER_ACCOUNT_EMAIL, OWNER_DISPLAY_LABEL } from "@/lib/userVisibility";

const rows = [
  { email: "Pat.Example@example.com", display_name: "Pat Example" },
  { email: "lee@example.com", display_name: null, first_name: "Lee", last_name: "Sample" },
  { email: "blank@example.com", display_name: "", first_name: "", last_name: "" },
  { email: OWNER_ACCOUNT_EMAIL, display_name: "Some Owner Name" },
];
const map = personNameMapByEmail(rows);

describe("personLabel", () => {
  it("turns a login email into the person's name, ignoring case and spaces", () => {
    expect(personLabel(" PAT.example@example.com ", map)).toBe("Pat Example");
    expect(personLabel("lee@example.com", map)).toBe("Lee Sample");
  });
  it("shows the owner as the neutral label, never a name", () => {
    expect(personLabel(OWNER_ACCOUNT_EMAIL, map)).toBe(OWNER_DISPLAY_LABEL);
    expect(personLabel(OWNER_ACCOUNT_EMAIL.toUpperCase(), map)).toBe(OWNER_DISPLAY_LABEL);
    expect(personLabel(OWNER_ACCOUNT_EMAIL, new Map())).toBe(OWNER_DISPLAY_LABEL);
  });
  it("leaves names, unknown addresses, users without a name and empty values as stored", () => {
    expect(personLabel("Jo Caller", map)).toBe("Jo Caller");
    expect(personLabel("stranger@example.com", map)).toBe("stranger@example.com");
    expect(personLabel("blank@example.com", map)).toBe("blank@example.com");
    expect(personLabel("", map)).toBe("");
    expect(personLabel(null, map)).toBe("");
  });
});
