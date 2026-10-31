import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Records every RPC / read the helpers make, so the tests can prove they never
// send an empty or null id list (= the whole-table sweep that timed out).
const calls = { invoke: [], vendorRules: [], filterColumns: [] };
const state = { failChunk: null };

vi.mock("@/api/base44Client", () => ({
  base44: {
    functions: {
      invoke: async (name, payload) => {
        calls.invoke.push({ name, payload });
        if (state.failChunk === calls.invoke.length) throw new Error("canceling statement due to statement timeout");
        const n = payload.bank_transaction_ids.length;
        return {
          data: {
            scanned: n,
            by_state: { confident: 1, needs_review: 2, unmatched: n - 3 },
            excluded: { total: 0 },
            committed: [{ transaction_id: payload.bank_transaction_ids[0] }],
            partial_failures: [],
          },
        };
      },
    },
    entities: {
      BankTransaction: {
        filterColumns: async (columns, query, sort, limit, offset) => {
          calls.filterColumns.push({ columns, query, sort, limit, offset });
          if (query.import_batch_id) return offset ? [] : query.import_batch_id.$in.map((b) => ({ id: `tx-${b}` }));
          return offset ? [] : [{ id: "a" }, { id: "b" }];
        },
      },
    },
  },
}));
vi.mock("@/lib/vendorRules", () => ({
  applyVendorRules: async ({ transactionIds, dryRun }) => {
    calls.vendorRules.push({ transactionIds, dryRun });
    return { dryRun, examined: transactionIds.length, vendorFilled: 1, fullyCoded: 1, needsFacility: 0, ranAt: null };
  },
}));

const lib = await import("@/lib/postImportMatching");
const { monthDateRange } = await import("@/lib/paginatedFetch");

const ids = (n) => Array.from({ length: n }, (_, i) => `id-${i}`);

beforeEach(() => {
  calls.invoke.length = 0;
  calls.vendorRules.length = 0;
  calls.filterColumns.length = 0;
  state.failChunk = null;
});

describe("chunk", () => {
  it("splits into CHUNK_SIZE pieces and never yields an empty piece", () => {
    expect(lib.chunk(ids(250)).map((c) => c.length)).toEqual([100, 100, 50]);
    expect(lib.chunk([])).toEqual([]);
    expect(lib.chunk(null)).toEqual([]);
  });
});

describe("runPayeeAutoMatchChunked", () => {
  it("sends only the given ids, 100 per call, as a real (non-dry) run", async () => {
    const res = await lib.runPayeeAutoMatchChunked(ids(486));
    expect(calls.invoke).toHaveLength(5);
    for (const c of calls.invoke) {
      expect(c.name).toBe("runPayeeAutoMatch");
      expect(c.payload.dry_run).toBe(false);
      expect(Array.isArray(c.payload.bank_transaction_ids)).toBe(true);
      expect(c.payload.bank_transaction_ids.length).toBeGreaterThan(0);
      expect(c.payload.bank_transaction_ids.length).toBeLessThanOrEqual(100);
    }
    expect(calls.invoke.flatMap((c) => c.payload.bank_transaction_ids)).toEqual(ids(486));
    expect(res.scanned).toBe(486);
    expect(res.committed).toHaveLength(5);
    expect(res.chunkErrors).toEqual([]);
  });

  it("makes NO call for an empty list (an empty list must never become a whole-table sweep)", async () => {
    const res = await lib.runPayeeAutoMatchChunked([]);
    expect(calls.invoke).toHaveLength(0);
    expect(res.scanned).toBe(0);
  });

  it("keeps going after a failed chunk and reports it", async () => {
    state.failChunk = 2;
    const res = await lib.runPayeeAutoMatchChunked(ids(300));
    expect(calls.invoke).toHaveLength(3);
    expect(res.chunkErrors).toEqual([{ chunk: 2, rows: 100, error: "canceling statement due to statement timeout" }]);
    expect(res.scanned).toBe(200);
    expect(lib.describePayeeRun(res)).toMatch(/1 of 3 batches failed \(100 rows not checked\)/);
  });
});

describe("applyVendorRulesChunked", () => {
  it("passes explicit ids in chunks and sums the counts", async () => {
    const res = await lib.applyVendorRulesChunked(ids(150));
    expect(calls.vendorRules.map((c) => c.transactionIds.length)).toEqual([100, 50]);
    expect(calls.vendorRules.every((c) => c.dryRun === false)).toBe(true);
    expect(res.examined).toBe(150);
    expect(res.vendorFilled).toBe(2);
  });
  it("makes no call for an empty list", async () => {
    await lib.applyVendorRulesChunked([]);
    expect(calls.vendorRules).toHaveLength(0);
  });
});

describe("row lookups (read-only, ids only)", () => {
  it("resolves import batch ids to the created rows", async () => {
    const out = await lib.idsForImportBatches(["b1", "b2", "b1", null]);
    expect(out).toEqual(["tx-b1", "tx-b2"]);
    expect(calls.filterColumns[0].columns).toBe("id");
  });
  it("finds one LLC's eligible rows with the RPC's own predicate", async () => {
    const out = await lib.eligiblePayeeMatchIdsForLlc("LLC-0017");
    expect(out).toEqual(["a", "b"]);
    expect(calls.filterColumns[0].query).toEqual({
      status: "pending_coding", direction: "debit", payee_vendor_id: null, llc_id: "LLC-0017",
    });
  });
  it("returns nothing (and reads nothing) without an LLC", async () => {
    expect(await lib.eligiblePayeeMatchIdsForLlc("")).toEqual([]);
    expect(calls.filterColumns).toHaveLength(0);
  });
});

describe("monthDateRange", () => {
  it("gives the first and last day of the month", () => {
    expect(monthDateRange("2026-10")).toEqual({ start: "2026-10-01", end: "2026-10-31" });
    expect(monthDateRange("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(monthDateRange("2026-02")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
  });
  it("rejects anything that isn't yyyy-MM", () => {
    expect(monthDateRange("all")).toBeNull();
    expect(monthDateRange("2026-13")).toBeNull();
    expect(monthDateRange(null)).toBeNull();
  });
});

describe("Bank import never sweeps the whole queue", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../pages/BankImport.jsx"), "utf8");
  it("no longer calls the RPCs without ids", () => {
    expect(src).not.toMatch(/applyVendorRules\(\{\s*dryRun:\s*false\s*\}\)/);
    expect(src).not.toMatch(/invoke\("runPayeeAutoMatch",\s*\{\s*dry_run:\s*false\s*\}\)/);
    expect(src).toMatch(/runPayeeAutoMatchChunked\(importedIds\)/);
    expect(src).toMatch(/applyVendorRulesChunked\(importedIds\)/);
  });
});
