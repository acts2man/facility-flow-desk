import { describe, it, expect, vi, beforeEach } from "vitest";

const calls = { grouped: [], counts: [] };
const state = { aggregatesEnabled: false };
const LIVE = { "LLC-0012": 1025, "LLC-0010": 937, "LLC-0008": 216 };

vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      BankTransaction: {
        filterColumns: async (columns, query) => {
          calls.grouped.push({ columns, query });
          if (!state.aggregatesEnabled) throw new Error("Use of aggregate functions is not allowed");
          return Object.entries(LIVE).map(([llc_id, count]) => ({ llc_id, count }));
        },
        count: async (query) => {
          calls.counts.push(query);
          return LIVE[query.llc_id] || 0;
        },
      },
    },
  },
}));

const { pendingCountsByLlc, buildLlcCountRows } = await import("@/lib/pendingCountsByLlc");
const BASE = { status: "pending_coding", direction: { $ne: "credit" } };
const CODES = ["LLC-0012", "LLC-0010", "LLC-0008", "LLC-0016"];

beforeEach(() => {
  calls.grouped.length = 0;
  calls.counts.length = 0;
  state.aggregatesEnabled = false;
});

describe("pendingCountsByLlc", () => {
  it("uses ONE grouped request when the server allows aggregates", async () => {
    state.aggregatesEnabled = true;
    const { counts, grouped } = await pendingCountsByLlc(CODES, BASE);
    expect(grouped).toBe(true);
    expect(calls.grouped).toEqual([{ columns: "llc_id,count()", query: BASE }]);
    expect(calls.counts).toHaveLength(0);
    expect(counts.get("LLC-0012")).toBe(1025);
  });

  it("falls back to head-only counts per LLC (same filter) when aggregates are off", async () => {
    const { counts, grouped } = await pendingCountsByLlc(CODES, BASE);
    expect(grouped).toBe(false);
    expect(calls.counts).toHaveLength(4);
    for (const q of calls.counts) {
      expect(q.status).toBe("pending_coding");
      expect(q.direction).toEqual({ $ne: "credit" });
    }
    expect(counts.get("LLC-0012")).toBe(1025);
    expect(counts.get("LLC-0016")).toBe(0);
  });
});

describe("buildLlcCountRows", () => {
  const llcs = CODES.map((c) => ({ id: c.toLowerCase(), llc_id: c, name: c }));

  it("lists LLCs with pending rows, biggest first, and adds up to the header total", () => {
    const counts = new Map(Object.entries(LIVE));
    const { rows, sum, remainder } = buildLlcCountRows(llcs, counts, 2178);
    expect(rows.map((r) => r.code)).toEqual(["LLC-0012", "LLC-0010", "LLC-0008"]);
    expect(sum).toBe(2178);
    expect(remainder).toBe(0);
  });

  it("shows the gap as a remainder so the list total always equals the header", () => {
    const counts = new Map(Object.entries(LIVE));
    const { sum, remainder } = buildLlcCountRows(llcs, counts, 2200);
    expect(sum + remainder).toBe(2200);
    expect(remainder).toBe(22);
  });
});
