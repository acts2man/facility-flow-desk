// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

// A fake Supabase client shared by the real data layer and the folder API: whatever path the folder
// reads take, they hit this. Today's bug: the entity layer does not know these tables and returns [].
const tables = {
  communication_shared_folder: [{ id: "f1", department_key: "billing", name: "Wells Fargo", parent_id: null }],
  communication_shared_thread_folder: [{ thread_id: "t1", folder_id: "f1" }],
  communication_folder_rule: [{ id: "r1", folder_id: "f1" }],
};
const orders = {};
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    from: (table) => {
      const q = {
        select: () => q,
        order: (col) => { orders[table] = col; return q; },
        range: () => q,
        eq: () => q, in: () => q, limit: () => q, is: () => q, or: () => q, gte: () => q, lte: () => q, neq: () => q,
        then: (res) => res({ data: tables[table] || [], error: null }),
      };
      return q;
    },
    auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    rpc: async () => ({ data: null, error: null }),
  },
}));

import { fetchSharedFolders, fetchSharedFilings, fetchFolderRules } from "@/lib/sharedFoldersApi";

describe("shared folder reads go through the real data path", () => {
  beforeEach(() => { for (const k of Object.keys(orders)) delete orders[k]; });
  it("returns the saved folders, filings and rules (not an empty list)", async () => {
    expect(await fetchSharedFolders()).toHaveLength(1);
    expect(await fetchSharedFilings()).toHaveLength(1);
    expect(await fetchFolderRules()).toHaveLength(1);
  });
  it("orders filings by thread_id because that table has no id column", async () => {
    await fetchSharedFilings();
    expect(orders.communication_shared_thread_folder).toBe("thread_id");
  });
});
