import { describe, it, expect } from "vitest";
import { latestNavigatorContact, contactTypeLabel, MASTERCARE_NAVIGATOR_TYPE } from "@/lib/residentContactTypes";

describe("latestNavigatorContact", () => {
  it("returns null when there is no navigator contact", () => {
    expect(latestNavigatorContact([{ id: "1", type: "family", created_at: "2026-09-01T00:00:00Z" }])).toBeNull();
    expect(latestNavigatorContact([])).toBeNull();
    expect(latestNavigatorContact(undefined)).toBeNull();
  });

  it("returns the most recently added navigator, ignoring other types", () => {
    const contacts = [
      { id: "old", type: MASTERCARE_NAVIGATOR_TYPE, created_at: "2026-08-01T10:00:00+00:00" },
      { id: "fam", type: "family", created_at: "2026-10-01T10:00:00+00:00" },
      { id: "new", type: MASTERCARE_NAVIGATOR_TYPE, created_at: "2026-09-15T10:00:00+00:00" },
    ];
    expect(latestNavigatorContact(contacts).id).toBe("new");
  });
});

describe("contactTypeLabel", () => {
  it("labels the navigator type and passes unknown types through", () => {
    expect(contactTypeLabel(MASTERCARE_NAVIGATOR_TYPE)).toBe("MasterCare Navigator");
    expect(contactTypeLabel("family")).toBe("Family");
    expect(contactTypeLabel("legacy_value")).toBe("legacy_value");
  });
});
