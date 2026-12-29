import fs from "fs";
import { describe, it, expect } from "vitest";

const sql = fs.readFileSync("supabase/migrations/20261229031500_hold_change_add_home_overseer.sql", "utf8");
const rb = fs.readFileSync("supabase/rollbacks/20261229031500_rollback_hold_change_add_home_overseer.sql", "utf8");

describe("hold write gate includes the overseer", () => {
  it("adds home_overseer, keeps anon revoked, and the rollback removes it", () => {
    expect(sql).toMatch(/can_change_resident_holds[\s\S]*'home_overseer'/);
    expect(sql).toMatch(/revoke all on function public\.can_change_resident_holds\(\) from public, anon/);
    expect(rb).not.toMatch(/home_overseer/);
  });
});
