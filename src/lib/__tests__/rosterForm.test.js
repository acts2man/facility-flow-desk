import { describe, it, expect } from "vitest";
import { buildRosterRows, chunkRows } from "../rosterForm";
import { maintenanceTabUrl, parseRepairReviewParams } from "../repairReviewLink";

describe("LIC 9020A roster rows", () => {
  it("fills name, room, physician and representative from the CRM and sorts by room", () => {
    const rows = buildRosterRows(
      [
        { id: "a", first_name: "Ann", last_name: "Zed", current_pcp_name: "Dr. Lee", responsible_party_name: "Bo Zed" },
        { id: "b", first_name: "Cy", middle_name: "Q", last_name: "Yu" },
      ],
      new Map([["a", "10"], ["b", "2"]]),
    );
    expect(rows.map((r) => r.room)).toEqual(["2", "10"]);
    expect(rows[1]).toMatchObject({ name: "Zed, Ann", physician: "Dr. Lee", representative: "Bo Zed", language: "", ambulatory: "" });
    expect(rows[0].name).toBe("Yu, Cy Q");
  });
  it("prefills language and ambulatory status from the resident record", () => {
    const rows = buildRosterRows([{ id: "a", first_name: "A", last_name: "B", language_read: "Spanish", ambulatory_status: "bedridden" }], new Map([["a", "1"]]));
    expect(rows[0]).toMatchObject({ language: "Spanish", ambulatory: "bedridden" });
  });
  it("links a task to the home's Maintenance tab and reads it back", () => {
    const url = maintenanceTabUrl("f1");
    expect(url).toBe("/care-home?facility_id=f1&tab=maintenance");
    expect(parseRepairReviewParams(url.split("?")[1] ? "?" + url.split("?")[1] : "").tabId).toBe("maintenance");
  });
  it("splits long rosters into pages and always returns one page", () => {
    expect(chunkRows([])).toEqual([[]]);
    expect(chunkRows(Array.from({ length: 30 }, (_, i) => i)).map((p) => p.length)).toEqual([14, 14, 2]);
  });
});
