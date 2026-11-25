import { describe, expect, it } from "vitest";
import { ticketBatchCounts, ticketBatchItems, ticketBatchNeedsAttention } from "../aiDeveloperTicketBatch";

describe("AI Developer run eligible tickets summary", () => {
  it("reports assessment and implementation dispatch separately, not finished fixes", () => {
    const result = {
      assess: { dispatched: 2, results: [{ ticket: "TKT-01069", outcome: "dispatched", issue_number: 1200 }] },
      implement: { dispatched: 1, results: [{ ticket: "TKT-01070", outcome: "dispatched", issue_number: 1201 }] },
    };
    expect(ticketBatchCounts(result)).toEqual({ assessments: 2, implementations: 1, total: 3 });
    expect(ticketBatchItems(result).map(x => x.stage)).toEqual(["Assessment", "Implementation"]);
    expect(ticketBatchNeedsAttention(result)).toEqual([]);
  });
  it("surfaces blocked and failed dispatches without counting them as engineering fixes", () => {
    const result = {
      assess: { dispatched: 0, results: [{ ticket: "TKT-01069", outcome: "blocked", reason: "sensitive text" }] },
      implement: { dispatched: 0, results: [{ ticket: "TKT-01068", outcome: "failed", reason: "GitHub unavailable" }] },
    };
    expect(ticketBatchCounts(result).total).toBe(0);
    expect(ticketBatchNeedsAttention(result)).toHaveLength(2);
  });
  it("handles no available tickets and rejects corrupt counters", () => {
    expect(ticketBatchCounts(null)).toEqual({ assessments: 0, implementations: 0, total: 0 });
    expect(ticketBatchCounts({ assess: { dispatched: -4 }, implement: { dispatched: "success" } }).total).toBe(0);
    expect(ticketBatchItems({ assess: { reason: "daily limit" } })).toEqual([]);
  });
});
