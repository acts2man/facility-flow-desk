import { describe, it, expect } from "vitest";
import { formState, summarize, latestRecord } from "@/lib/complianceDocsSummary";

const T = "2026-12-17";
describe("complianceDocsSummary", () => {
  it("classifies dates", () => {
    expect(formState({ expiration_date: "2026-12-16" }, T).state).toBe("expired");
    expect(formState({ expiration_date: "2026-12-17" }, T).state).toBe("expiring");
    expect(formState({ expiration_date: "2027-01-16" }, T).state).toBe("expiring");
    expect(formState({ expiration_date: "2027-01-17" }, T).state).toBe("current");
    expect(formState(null, T).state).toBe("missing");
  });
  it("uses the newest record and lists expired residents first", () => {
    const res = [{ id: "a", first_name: "A", last_name: "Z" }, { id: "b", first_name: "B", last_name: "Y" }, { id: "c", first_name: "C", last_name: "X" }];
    const recs = {
      lic602: [
        { resident_id: "a", expiration_date: "2026-01-01", created_at: "2025-01-01" },
        { resident_id: "a", expiration_date: "2028-01-01", created_at: "2026-06-01" },
        { resident_id: "b", expiration_date: "2026-12-30", created_at: "2026-01-01" },
        { resident_id: "c", expiration_date: "2026-11-01", created_at: "2026-01-01" },
      ],
      lic603: [], lic625: [],
    };
    expect(latestRecord(recs.lic602.slice(0, 2)).expiration_date).toBe("2028-01-01");
    const s = summarize(res, recs, T);
    expect(s.flagged.map((r) => r.resident.id)).toEqual(["c", "b", "a"].filter((x) => x !== "a").concat([]));
    expect(s.counts.expired).toBe(1);
  });
});
