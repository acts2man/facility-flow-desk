// The date rules behind the "Revised SBA needed after transfer" Resolve flow.
//
// These exist because the alert is RE-DERIVED daily by sync_revised_sba_alerts()
// rather than stored: it re-raises whenever
//   move_history.move_in_date > resident.sba_received_at::date
// and auto-resolves only when sba_received_at::date > move_in_date. Every
// assertion below pins one half of the round-trip that has to line up with that
// SQL, so a "resolved" alert actually stays resolved.

import { describe, it, expect } from "vitest";
import {
  lastMoveInDate,
  sbaReceivedTimestamp,
  formatSbaDate,
  validateRevisedSbaDate,
  revisedSbaResolveNotes,
} from "@/lib/revisedSba";

describe("lastMoveInDate", () => {
  it("returns the most recent move-in regardless of row order", () => {
    expect(lastMoveInDate([
      { move_in_date: "2026-03-04" },
      { move_in_date: "2026-08-19" },
      { move_in_date: "2025-11-30" },
    ])).toBe("2026-08-19");
  });

  it("ignores rows with no move_in_date", () => {
    expect(lastMoveInDate([{ move_in_date: null }, { move_in_date: "2026-01-02" }])).toBe("2026-01-02");
  });

  it("returns null when there is no history", () => {
    expect(lastMoveInDate([])).toBeNull();
    expect(lastMoveInDate(undefined)).toBeNull();
  });
});

describe("sbaReceivedTimestamp", () => {
  // The whole point of noon UTC: the UTC calendar day (what the SQL compares)
  // and the Pacific calendar day (what the UI shows) are the SAME day. Midnight
  // would put Pacific a day early.
  it("anchors at noon UTC so UTC and Pacific agree on the day", () => {
    const ts = sbaReceivedTimestamp("2026-09-01");
    expect(ts).toBe("2026-09-01T12:00:00.000Z");

    const d = new Date(ts);
    expect(d.toISOString().startsWith("2026-09-01")).toBe(true);
    const pacific = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(d);
    expect(pacific).toBe("2026-09-01");
  });

  it("holds across a DST boundary in both directions", () => {
    for (const day of ["2026-01-15", "2026-07-15", "2026-03-08", "2026-11-01"]) {
      const d = new Date(sbaReceivedTimestamp(day));
      const pacific = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
      }).format(d);
      expect(pacific).toBe(day);
      expect(d.toISOString().startsWith(day)).toBe(true);
    }
  });

  it("returns null for empty or malformed input", () => {
    expect(sbaReceivedTimestamp("")).toBeNull();
    expect(sbaReceivedTimestamp(null)).toBeNull();
    expect(sbaReceivedTimestamp("09/01/2026")).toBeNull();
  });
});

describe("validateRevisedSbaDate", () => {
  const lastMoveIn = "2026-08-19";

  it("rejects an empty date", () => {
    const r = validateRevisedSbaDate({ receivedDate: "", lastMoveIn });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Enter the date/);
  });

  it("rejects a date before the transfer, naming the transfer date", () => {
    const r = validateRevisedSbaDate({ receivedDate: "2026-08-18", lastMoveIn });
    expect(r.ok).toBe(false);
    expect(r.error).toBe("The revised SBA must be dated on or after the transfer date (Aug 19, 2026).");
  });

  it("accepts a date after the transfer", () => {
    expect(validateRevisedSbaDate({ receivedDate: "2026-08-20", lastMoveIn }).ok).toBe(true);
  });

  // Equality is safe: the alert re-raises on move_in_date > sba::date, which is
  // false when the two match, so the alert will not come back.
  it("accepts a date equal to the transfer date", () => {
    expect(validateRevisedSbaDate({ receivedDate: "2026-08-19", lastMoveIn }).ok).toBe(true);
  });

  it("accepts any date when the resident has no move history", () => {
    expect(validateRevisedSbaDate({ receivedDate: "2020-01-01", lastMoveIn: null }).ok).toBe(true);
  });
});

describe("revisedSbaResolveNotes", () => {
  it("uses the typed note when there is one", () => {
    expect(revisedSbaResolveNotes("2026-08-20", "  Faxed by Denise  ")).toBe("Faxed by Denise");
  });

  it("falls back to a self-describing default when blank", () => {
    expect(revisedSbaResolveNotes("2026-08-20", "   ")).toBe("Revised SBA recorded Aug 20, 2026");
    expect(revisedSbaResolveNotes("2026-08-20", undefined)).toBe("Revised SBA recorded Aug 20, 2026");
  });
});

describe("formatSbaDate", () => {
  it("renders an ISO date human-readably and an empty one as a dash", () => {
    expect(formatSbaDate("2026-08-19")).toBe("Aug 19, 2026");
    expect(formatSbaDate(null)).toBe("—");
  });
});
