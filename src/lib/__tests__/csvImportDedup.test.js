import { describe, it, expect } from "vitest";
import { fingerprintCounts, assignOccurrenceOrdinals, buildDedupMap } from "@/lib/csvImport";

// Three legitimately-distinct same-day, same-amount MasterCare ACHs, two of
// which are already in the CRM (a partial earlier import). This is the exact
// shape Amendment 1a's "Import anyway" override has to get right.
const norm = (rows) => rows.map((row) => ({ ok: true, row }));

const incoming = norm([
  { transaction_date: "2026-06-01", amount: -500, description: "MASTERCARE ACH", external_id: null },
  { transaction_date: "2026-06-01", amount: -500, description: "MASTERCARE ACH", external_id: null },
  { transaction_date: "2026-06-01", amount: -500, description: "MASTERCARE ACH", external_id: null },
]);

// Stored rows keep amount POSITIVE with a separate direction; dedup keys on abs.
const existing = [
  { id: "e1", transaction_date: "2026-06-01", amount: 500, description: "MasterCare  ACH", external_id: null },
  { id: "e2", transaction_date: "2026-06-01", amount: 500, description: "MasterCare  ACH", external_id: null },
];

describe("import dedup — normal path", () => {
  it("flags the two already-present occurrences and leaves the third importable", () => {
    const dedup = buildDedupMap(existing, incoming);
    expect(dedup.size).toBe(2); // rows 0 and 1 matched to e1/e2
    expect(dedup.has(2)).toBe(false); // the genuinely-new third is not flagged
  });

  it("assigns 0-based occurrence ordinals within the fingerprint", () => {
    const ord = assignOccurrenceOrdinals(incoming);
    expect([ord.get(0), ord.get(1), ord.get(2)]).toEqual([0, 1, 2]);
  });
});

describe("import dedup — Import anyway override", () => {
  it("bumps forced rows past the copies already stored so they don't collide", () => {
    const counts = fingerprintCounts(existing); // fingerprint -> 2
    const bumped = assignOccurrenceOrdinals(incoming, counts);
    // Existing occurrences are seq 0,1 → forced rows must start at 2.
    expect([bumped.get(0), bumped.get(1), bumped.get(2)]).toEqual([2, 3, 4]);
  });

  it("counts nothing to bump when the account has no matching rows", () => {
    const counts = fingerprintCounts([]);
    const bumped = assignOccurrenceOrdinals(incoming, counts);
    expect([bumped.get(0), bumped.get(1), bumped.get(2)]).toEqual([0, 1, 2]);
  });
});
