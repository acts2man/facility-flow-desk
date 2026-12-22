// withServerAnswers: the server's saved answers come back under this phone's (Home #28, 2026-12-22).
import { describe, it, expect } from "vitest";
import { withServerAnswers, answersToArray, visibleRows } from "@/lib/walkthroughAnswers";

describe("withServerAnswers", () => {
  it("fills an empty phone with every server answer, person rows as saved named rows", () => {
    const m = withServerAnswers([
      { id: "a1", item_id: "i1", status: "met", note: "", urgent: false, photo_paths: [] },
      { id: "a2", item_id: "r1", status: "not_met", note: "rash", urgent: false, photo_paths: ["p.jpg"], resident_label: "Room 2", maintenance_route: null },
      { id: "a3", item_id: "r1", status: "met", photo_paths: null, resident_label: "Room 3" },
    ], {});
    expect(m.i1.status).toBe("met");
    const rows = visibleRows(m, "r1");
    expect(rows.map((x) => x.resident_label).sort()).toEqual(["Room 2", "Room 3"]);
    expect(rows.every((x) => x.saved && x.named)).toBe(true);
    expect(rows.find((x) => x.resident_label === "Room 3").photo_paths).toEqual([]);
    // Sent again only if changed: the hook does not queue them; the wire shape stays valid if it ever is.
    expect(answersToArray(m)).toHaveLength(3);
  });
  it("keeps this phone's answer when both have one", () => {
    const local = { i1: { item_id: "i1", status: "not_met", note: "phone" }, "r1#x": { item_id: "r1", row_id: "x", resident_label: "room 2", status: "met", named: true } };
    const m = withServerAnswers([
      { item_id: "i1", status: "met" },
      { item_id: "r1", status: "not_met", resident_label: "Room 2" },
    ], local);
    expect(m.i1.status).toBe("not_met");
    expect(visibleRows(m, "r1")).toHaveLength(1);
    expect(visibleRows(m, "r1")[0].status).toBe("met");
  });
  it("ignores answers with no item or no status", () => {
    expect(withServerAnswers([{ status: "met" }, { item_id: "i1" }, null], {})).toEqual({});
  });
});
