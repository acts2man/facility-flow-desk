import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const calls = [];
const rpcCalls = [];
const outboundByThread = {
  // mimi@cyberfrost.com Billing thread: 3 outbound messages, no inbound.
  "55707ea8-4689-45e7-a746-1cd4c058a45c": 3,
  "t-sent-many": 1500, // forces a second page past the 1,000-row cap
};
const rpcState = { rows: [], error: null };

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

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: (name, params) => ({
      range: async (from, to) => {
        rpcCalls.push({ name, params, from, to });
        if (rpcState.error) return { data: null, error: rpcState.error };
        return { data: rpcState.rows.slice(from, to + 1), error: null };
      },
    }),
  },
}));

import {
  fetchSentThreadIds, filterSentThreads, buildSentScopes, fetchSentThreads, mergeThreadsById,
  isSystemThread, SYSTEM_INBOX_TYPES,
} from "../sentThreads.js";

beforeEach(() => {
  calls.length = 0;
  rpcCalls.length = 0;
  rpcState.rows = [];
  rpcState.error = null;
});

describe("buildSentScopes mirrors the inbox's own thread queries", () => {
  const user = { id: "u1", email: "billing@x.com" };

  it("supervisor: one unfiltered scope (same as filter({}))", () => {
    expect(buildSentScopes({ isSupervisor: true, user })).toEqual([{ key: "all", params: {} }]);
  });

  it("department login: own personal inbox, own departments, internal; never another department", () => {
    const scopes = buildSentScopes({ isSupervisor: false, user, userDepartments: ["billing"] });
    expect(scopes).toEqual([
      { key: "personal", params: { p_inbox_type: "personal", p_assigned_to: ["u1"] } },
      { key: "team", params: { p_inbox_type: "team", p_department_keys: ["billing"] } },
      { key: "internal", params: { p_source_channel: "internal" } },
    ]);
    const depts = scopes.flatMap(s => s.params.p_department_keys || []);
    expect(depts).not.toContain("placement");
  });

  it("no department: no team scope; workforce only when the page fetches workforce threads", () => {
    expect(buildSentScopes({ isSupervisor: false, user, userDepartments: [] }).map(s => s.key))
      .toEqual(["personal", "internal"]);
    expect(buildSentScopes({ isSupervisor: false, user, userDepartments: [], includeWorkforce: true }).map(s => s.key))
      .toEqual(["personal", "workforce", "internal"]);
  });

  it("personal scope uses id, falling back to email, like the personal query", () => {
    const s = buildSentScopes({ isSupervisor: false, user: { email: "a@x.com" } });
    expect(s[0].params.p_assigned_to).toEqual(["a@x.com"]);
    expect(buildSentScopes({ isSupervisor: false, user: null })).toEqual([]);
  });

  it("the page's thread queries still use the filters these scopes mirror", () => {
    const src = readFileSync(join(__dirname, "../../pages/Communications.jsx"), "utf8");
    expect(src).toContain('{ inbox_type: "personal", assigned_to: user?.id || user?.email }');
    expect(src).toContain('{ inbox_type: "team", department_key: dept }');
    expect(src).toContain('{ inbox_type: "team", department_key: WORKFORCE_DEPARTMENT_KEY }');
    expect(src).toContain('{ source_channel: "internal" }');
    expect(src).toContain('CommunicationThread.filter({}, "-last_message_at", 500)');
    // Sent rows pass the same access filter before reaching any view.
    expect(src).toMatch(/filterThreadsByAccess\(raw, user, functionalRole\)/);
  });
});

describe("fetchSentThreads", () => {
  it("pages the RPC past 1,000 rows and collects ids", async () => {
    rpcState.rows = Array.from({ length: 1395 }, (_, i) => ({ id: `t${i}` }));
    const res = await fetchSentThreads([{ key: "all", params: {} }]);
    expect(res.fallback).toBe(false);
    expect(res.byScope.all).toHaveLength(1395);
    expect(res.ids.size).toBe(1395);
    expect(rpcCalls.map(c => [c.from, c.to])).toEqual([[0, 999], [1000, 1999]]);
    expect(rpcCalls[0].name).toBe("communication_sent_threads");
  });

  it("falls back to loaded-thread lookup while the function is not live", async () => {
    rpcState.error = { code: "PGRST202", message: "Could not find the function" };
    const res = await fetchSentThreads([{ key: "all", params: {} }], () => ["55707ea8-4689-45e7-a746-1cd4c058a45c", "x"]);
    expect(res.fallback).toBe(true);
    expect([...res.ids]).toEqual(["55707ea8-4689-45e7-a746-1cd4c058a45c"]);
  });

  it("rethrows other errors", async () => {
    rpcState.error = { code: "57014", message: "timeout" };
    await expect(fetchSentThreads([{ key: "all", params: {} }])).rejects.toMatchObject({ code: "57014" });
  });
});

describe("fallback lookup (fetchSentThreadIds)", () => {
  it("asks only for outbound thread_id rows within the given threads", async () => {
    const ids = ["55707ea8-4689-45e7-a746-1cd4c058a45c", "t-inbound-only"];
    const sent = await fetchSentThreadIds(ids);
    expect([...sent]).toEqual(["55707ea8-4689-45e7-a746-1cd4c058a45c"]);
    expect(calls[0].columns).toBe("thread_id");
    expect(calls[0].query).toEqual({ direction: "outbound", thread_id: { $in: ids } });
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

  it("hides task, unavailability, timecard and attendance threads; keeps Billing and workforce", () => {
    const threads = [
      { id: "55707ea8-4689-45e7-a746-1cd4c058a45c", inbox_type: "team", department_key: "billing", subject: "Welcome Duyen Vo!" },
      { id: "w1", inbox_type: "team", department_key: "workforce" },
      { id: "p1", inbox_type: "personal", department_key: "personal" },
      { id: "s-task", inbox_type: "task" },
      { id: "s-unav", inbox_type: "unavailability" },
      { id: "s-tc", inbox_type: "timecard" },
      { id: "s-att", inbox_type: "attendance" },
    ];
    const allSent = new Set(threads.map(t => t.id));
    expect(filterSentThreads(threads, allSent).map(t => t.id))
      .toEqual(["55707ea8-4689-45e7-a746-1cd4c058a45c", "w1", "p1"]);
  });

  it("system types are exactly the four non-inbox types", () => {
    expect([...SYSTEM_INBOX_TYPES].sort()).toEqual(["attendance", "task", "timecard", "unavailability"]);
    expect(isSystemThread({ inbox_type: "team", department_key: "workforce" })).toBe(false);
    expect(isSystemThread(null)).toBe(false);
  });
});

describe("system emails on the communication_sent_threads path", () => {
  it("supervisor Emails view: RPC returns system threads, Sent still drops the four types", async () => {
    const rows = [
      { id: "55707ea8-4689-45e7-a746-1cd4c058a45c", inbox_type: "team", department_key: "billing", subject: "Welcome Duyen Vo!" },
      { id: "w1", inbox_type: "team", department_key: "workforce" },
      { id: "s-task", inbox_type: "task" },
      { id: "s-unav", inbox_type: "unavailability" },
      { id: "s-tc", inbox_type: "timecard" },
      { id: "s-att", inbox_type: "attendance" },
    ];
    rpcState.rows = rows;
    const scopes = buildSentScopes({ isSupervisor: true, user: { id: "sup" } });
    const { ids, fallback, byScope } = await fetchSentThreads(scopes);
    expect(fallback).toBe(false);
    expect(rpcCalls[0].name).toBe("communication_sent_threads");
    expect(ids.size).toBe(6); // the RPC itself is unchanged: it returns every sent thread
    expect(filterSentThreads(byScope.all, ids).map(t => t.id))
      .toEqual(["55707ea8-4689-45e7-a746-1cd4c058a45c", "w1"]);
  });
});

describe("helpers", () => {
  it("filterSentThreads does not depend on assigned_to", () => {
    const threads = [
      { id: "a", inbox_type: "team", department_key: "billing", assigned_to: null },
      { id: "b", inbox_type: "team", department_key: "billing", assigned_to: null },
    ];
    expect(filterSentThreads(threads, new Set(["a"])).map(t => t.id)).toEqual(["a"]);
  });

  it("mergeThreadsById keeps the first copy and drops duplicates", () => {
    const merged = mergeThreadsById([{ id: "a", v: 1 }], [{ id: "a", v: 2 }, { id: "b" }], undefined);
    expect(merged).toEqual([{ id: "a", v: 1 }, { id: "b" }]);
  });
});

describe("migration", () => {
  const dir = join(__dirname, "../../../supabase/migrations");
  const file = readdirSync(dir).find(f => f.endsWith("_communication_sent_threads.sql"));
  const sql = readFileSync(join(dir, file), "utf8");

  it("is SECURITY INVOKER, revokes anon, grants authenticated", () => {
    expect(sql).toMatch(/security invoker/i);
    expect(sql).not.toMatch(/security definer/i);
    expect(sql).toMatch(/revoke all on function public\.communication_sent_threads\(text, text\[\], text\[\], text\) from public, anon/i);
    expect(sql).toMatch(/grant execute on function public\.communication_sent_threads\(text, text\[\], text\[\], text\) to authenticated/i);
  });

  it("reads thread rows only and never message bodies", () => {
    expect(sql).not.toMatch(/body_text|body_html|raw_payload/i);
    expect(sql).toMatch(/m\.direction = 'outbound'/);
  });
});
