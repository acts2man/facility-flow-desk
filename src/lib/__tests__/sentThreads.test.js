import { describe, it, expect, vi, beforeEach } from "vitest";

const calls = [];
const outboundByThread = {
  // mimi@cyberfrost.com Billing thread: 3 outbound messages, no inbound.
  "55707ea8-4689-45e7-a746-1cd4c058a45c": 3,
  "t-sent-many": 1500, // forces a second page past the 1,000-row cap
};

vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      CommunicationMessage: {
        filterColumns: async (columns, query, sort, limit, offset) => {
          calls.push({ columns, query, sort, limit, offset });
          const rows = [];
          for (const id of query.thread_id.$in) {
            for (let i = 0; i < (outboundByThread[id] || 0); i++) rows.push({ thread_id: id });
          }
          return rows.slice(offset, offset + limit);
        },
      },
    },
  },
}));

import { fetchSentThreadIds, filterSentThreads } from "../sentThreads.js";

beforeEach(() => { calls.length = 0; });

describe("Sent tab", () => {
  it("asks only for outbound thread_id rows within the visible threads", async () => {
    const ids = ["55707ea8-4689-45e7-a746-1cd4c058a45c", "t-inbound-only"];
    const sent = await fetchSentThreadIds(ids);
    expect([...sent]).toEqual(["55707ea8-4689-45e7-a746-1cd4c058a45c"]);
    expect(calls[0].columns).toBe("thread_id");
    expect(calls[0].query).toEqual({ direction: "outbound", thread_id: { $in: ids } });
  });

  it("does not depend on assigned_to (team threads have assigned_to = null)", async () => {
    const threads = [
      { id: "55707ea8-4689-45e7-a746-1cd4c058a45c", inbox_type: "team", department_key: "billing", assigned_to: null },
      { id: "t-inbound-only", inbox_type: "team", department_key: "billing", assigned_to: null },
    ];
    const sent = await fetchSentThreadIds(threads.map(t => t.id));
    expect(filterSentThreads(threads, sent).map(t => t.id)).toEqual(["55707ea8-4689-45e7-a746-1cd4c058a45c"]);
  });

  it("chunks ids and pages past 1,000 rows", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `x${i}`).concat("t-sent-many");
    const sent = await fetchSentThreadIds(ids);
    expect(sent.has("t-sent-many")).toBe(true);
    expect(Math.max(...calls.map(c => c.query.thread_id.$in.length))).toBeLessThanOrEqual(100);
    expect(calls.some(c => c.offset === 1000)).toBe(true);
  });

  it("returns nothing before ids load", async () => {
    expect((await fetchSentThreadIds([])).size).toBe(0);
    expect(filterSentThreads([{ id: "a" }], undefined)).toEqual([]);
  });
});
