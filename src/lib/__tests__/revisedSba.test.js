// The rules behind the "Revised SBA needed after transfer" Resolve flow.
//
// These exist because the alert is RE-DERIVED daily by sync_revised_sba_alerts()
// rather than stored. A revised SBA carries the SAME authorization date as the
// original, so no date proves one exists — the function gates on
// `resident.sba_revised_for_move_in`, the move_in_date the on-file revised SBA
// covers:
//   RAISE   COALESCE(sba_revised_for_move_in,'1900-01-01') < MAX(move_in_date)
//   RESOLVE sba_revised_for_move_in >= MAX(move_in_date)
//           OR sba_transfer_waived_at::date >= MAX(move_in_date)
// Every assertion below pins one half of the round-trip that has to line up
// with that SQL, so a "resolved" alert actually stays resolved.

import { describe, it, expect } from "vitest";
import {
  lastMoveInDate,
  formatSbaDate,
  revisedSbaStatus,
  revisedSbaResolveNotes,
  revisedSbaWaiverNotes,
  sortSbaDocuments,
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

describe("revisedSbaStatus", () => {
  const lastMoveIn = "2026-08-19";

  it("says nothing about revisions for a resident who never transferred", () => {
    expect(revisedSbaStatus({ sba_revised_for_move_in: null }, null)).toBe("not_transferred");
  });

  it("is 'needed' when no revised SBA has been linked", () => {
    expect(revisedSbaStatus({ sba_revised_for_move_in: null }, lastMoveIn)).toBe("needed");
  });

  it("is 'needed' when the linked SBA covers an EARLIER transfer", () => {
    expect(revisedSbaStatus({ sba_revised_for_move_in: "2026-03-04" }, lastMoveIn)).toBe("needed");
  });

  // Equality is the resolve case in the SQL (>=), not the raise case (<).
  it("is 'on_file' when the linked SBA covers exactly this transfer", () => {
    expect(revisedSbaStatus({ sba_revised_for_move_in: lastMoveIn }, lastMoveIn)).toBe("on_file");
  });

  it("is 'on_file' when the linked SBA covers a later transfer", () => {
    expect(revisedSbaStatus({ sba_revised_for_move_in: "2026-09-01" }, lastMoveIn)).toBe("on_file");
  });

  it("is 'waived' when the transfer was waived on or after the move-in", () => {
    expect(revisedSbaStatus({}, lastMoveIn, "2026-08-19")).toBe("waived");
    expect(revisedSbaStatus({}, lastMoveIn, "2026-08-25")).toBe("waived");
  });

  it("ignores a waiver that predates the transfer — a new transfer re-raises", () => {
    expect(revisedSbaStatus({}, lastMoveIn, "2026-05-01")).toBe("needed");
  });

  it("prefers a document on file over a waiver", () => {
    expect(revisedSbaStatus({ sba_revised_for_move_in: lastMoveIn }, lastMoveIn, "2026-08-25")).toBe("on_file");
  });

  // sba_received_at is the ORIGINAL authorization date and gates nothing now.
  it("never treats sba_received_at as proof of a revised SBA", () => {
    expect(revisedSbaStatus(
      { sba_received_at: "2026-09-01T12:00:00.000Z", sba_revised_for_move_in: null },
      lastMoveIn,
    )).toBe("needed");
  });
});

describe("revisedSbaResolveNotes", () => {
  it("uses the typed note when there is one", () => {
    expect(revisedSbaResolveNotes("SBA-signed.pdf", "  Faxed by Denise  ")).toBe("Faxed by Denise");
  });

  it("falls back to naming the document when blank, so notes are never null", () => {
    expect(revisedSbaResolveNotes("SBA-signed.pdf", "   ")).toBe("Revised SBA uploaded: SBA-signed.pdf");
    expect(revisedSbaResolveNotes("SBA-signed.pdf", undefined)).toBe("Revised SBA uploaded: SBA-signed.pdf");
  });
});

describe("revisedSbaWaiverNotes", () => {
  it("labels the waiver with the required explanation", () => {
    expect(revisedSbaWaiverNotes("  MasterCare confirmed  "))
      .toBe("No revised SBA needed — MasterCare confirmed");
  });
});

describe("sortSbaDocuments", () => {
  it("orders newest first and falls back to created_date", () => {
    const sorted = sortSbaDocuments([
      { id: "a", uploaded_at: "2026-01-02T00:00:00Z" },
      { id: "b", created_date: "2026-08-19T00:00:00Z" },
      { id: "c", uploaded_at: "2026-05-05T00:00:00Z" },
    ]);
    expect(sorted.map(d => d.id)).toEqual(["b", "c", "a"]);
  });

  it("does not mutate its input", () => {
    const input = [{ id: "a", uploaded_at: "2026-01-02" }, { id: "b", uploaded_at: "2026-08-19" }];
    sortSbaDocuments(input);
    expect(input.map(d => d.id)).toEqual(["a", "b"]);
  });

  it("tolerates an empty or missing list", () => {
    expect(sortSbaDocuments([])).toEqual([]);
    expect(sortSbaDocuments(undefined)).toEqual([]);
  });
});

describe("formatSbaDate", () => {
  it("renders an ISO date human-readably and an empty one as a dash", () => {
    expect(formatSbaDate("2026-08-19")).toBe("Aug 19, 2026");
    expect(formatSbaDate(null)).toBe("—");
  });
});
