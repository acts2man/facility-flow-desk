import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";

const rpcCalls = [];
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: async (name, args) => { rpcCalls.push([name, args]); return { data: (args.p_task_ids || []).filter((id) => id.startsWith("r")), error: null }; },
  },
}));

import { kindLabel } from "@/lib/careHomeTasks";
import { isRepairTask, repairTaskIdSet, clearRepairTaskCache } from "@/lib/repairTaskIds";
import { isMaintenanceRequest, repairHomeLabel, jobPhotoKeys, groupJobsByHome, buildBillLines } from "@/lib/vendorRouting";

beforeEach(() => { rpcCalls.length = 0; clearRepairTaskCache(); });

describe("walkthrough repairs vs follow-ups", () => {
  it("labels only Maintenance walkthrough tasks as repairs", () => {
    expect(kindLabel({ task_type: "walkthrough_item", _is_repair: true })).toBe("Walkthrough repairs");
    expect(kindLabel({ task_type: "walkthrough_item", title: "Resident file: LIC 602 (Out of date)" })).toBe("Walkthrough follow-ups");
    expect(kindLabel({ task_type: "maintenance_request" })).toBe("Maintenance requests");
  });

  it("asks the server once for a batch of ids and caches the answers", async () => {
    const [a, b, c] = await Promise.all([isRepairTask("r1"), isRepairTask("f1"), isRepairTask("r2")]);
    expect([a, b, c]).toEqual([true, false, true]);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0][0]).toBe("maintenance_repair_task_ids");
    expect(await isRepairTask("r1")).toBe(true);
    expect(rpcCalls).toHaveLength(1);
    expect([...(await repairTaskIdSet(["r1", "f1", "r3", null]))].sort()).toEqual(["r1", "r3"]);
  });

  it("the Tasks page shows Maintenance chips only on repairs", () => {
    const src = fs.readFileSync("src/pages/Tasks.jsx", "utf8");
    expect(src).toContain("useIsRepairTask(");
    expect(src).not.toMatch(/task\.facility_id && task\.task_type === "walkthrough_item" && \(\s*<LinkChip to=\{maintenanceTabUrl/);
  });

  it("the migration answers repair ids as the caller and never for anon", () => {
    const sql = fs.readFileSync("supabase/migrations/20261221220500_maintenance_request_vendor_routing.sql", "utf8");
    expect(sql).toMatch(/function public\.maintenance_repair_task_ids\(p_task_ids uuid\[\]\)[\s\S]*security invoker/);
    expect(sql).toContain("revoke all on function public.maintenance_repair_task_ids(uuid[]) from public, anon;");
  });
});

describe("Maintenance requests in vendor routing", () => {
  it("helpers", () => {
    expect(isMaintenanceRequest({ kind: "request" })).toBe(true);
    expect(isMaintenanceRequest({ kind: "repair" })).toBe(false);
    expect(repairHomeLabel({ home_number: 16, home_name: "Oak" })).toBe("#16 Oak");
    expect(repairHomeLabel({ home_number: null, home_name: null })).toBe("No home picked");
    expect(jobPhotoKeys({ photo_paths: ["a.jpg"], request_photo_urls: ["https://x/b.jpeg"] })).toEqual(["a.jpg", "https://x/b.jpeg"]);
  });

  it("groups no-home jobs together and bills them on a no-home line", () => {
    const homes = groupJobsByHome([
      { task_id: "1", facility_id: "f9", home_number: 9, home_name: "Oak" },
      { task_id: "2", facility_id: null, home_number: null, home_name: null },
      { task_id: "3", facility_id: null, home_number: null, home_name: null },
    ]);
    expect(homes).toHaveLength(2);
    expect(homes[1].jobs).toHaveLength(2);
    const bill = buildBillLines(homes, { f9: "100", null: "50" });
    expect(bill.lines).toEqual([{ facility_id: "f9", amount: 100 }, { facility_id: null, amount: 50 }]);
    expect(bill.total).toBe(150);
  });
});
