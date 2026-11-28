import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Storage lockdown, stage 3 batch 3 (resident-documents and discharge-paperwork): the migration, its rollback, and the canary files.
const ROOT = path.resolve(__dirname, "../../..");
const BUCKETS = ['discharge-paperwork', 'resident-documents'];
const migDir = path.join(ROOT, "supabase/migrations");
const rbDir = path.join(ROOT, "supabase/rollbacks");
const mig = fs.readdirSync(migDir).find((f) => f.endsWith("_storage_stage3_batch3_private_resident_documents.sql"));
const rb = fs.readdirSync(rbDir).find((f) => f.endsWith("_rollback_storage_stage3_batch3_private_resident_documents.sql"));
const strip = (s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const sql = mig ? strip(fs.readFileSync(path.join(migDir, mig), "utf8")) : "";
const back = rb ? strip(fs.readFileSync(path.join(rbDir, rb), "utf8")) : "";

describe("storage stage 3 batch 3 migration", () => {
  it("both files exist and share one stamp", () => {
    expect(mig).toBeTruthy();
    expect(rb).toBeTruthy();
    expect(rb.split("_")[0]).toBe(mig.split("_")[0]);
  });
  it("is exactly ONE statement: an UPDATE of storage.buckets", () => {
    const stmts = sql.split(";").map((s) => s.trim()).filter(Boolean);
    expect(stmts).toHaveLength(1);
    expect(stmts[0]).toMatch(/^update storage\.buckets\s+set public = false\s+where id in/i);
  });
  it("flips exactly the named bucket(s) to private, and only those", () => {
    const ids = [...sql.matchAll(/where id in \(([^)]*)\)/gi)].map((m) => m[1].replace(/[\s']/g, "").split(",").sort());
    expect(ids).toEqual([BUCKETS]);
    expect(sql).not.toMatch(/public\s*=\s*true/i);
  });
  it("changes no data and no policy: no delete, insert, truncate, function, policy, grant, revoke or table change", () => {
    expect(sql).not.toMatch(/\b(delete\s+from|insert\s+into|truncate|create\s|drop\s|alter\s|grant\b|revoke\b)/i);
    expect([...sql.matchAll(/\bupdate\s+(\S+)/gi)].map((m) => m[1])).toEqual(["storage.buckets"]);
  });
  it("the rollback restores the same bucket(s) and nothing else", () => {
    const stmts = back.split(";").map((s) => s.trim()).filter(Boolean);
    expect(stmts).toHaveLength(1);
    expect(back).toMatch(/set public = true/i);
    const ids = [...back.matchAll(/where id in \(([^)]*)\)/gi)].map((m) => m[1].replace(/[\s']/g, "").split(",").sort());
    expect(ids).toEqual([BUCKETS]);
  });
  it("the rollback is never placed where a merge could apply it", () => {
    expect(fs.readdirSync(migDir).filter((f) => f.includes("rollback_storage_stage3_batch3"))).toEqual([]);
  });
  it("the canary file is one harmless line and the proof folder has its README, proof and dry run", () => {
    const dir = path.join(ROOT, "supabase/tests/storage_stage3_batch3");
    const canary = fs.readFileSync(path.join(dir, "canary/storage-lockdown-canary.txt"), "utf8");
    expect(canary.trim().split("\n")).toHaveLength(1);
    expect(canary.length).toBeLessThan(200);
    for (const f of ["README.md", "01_batch3.sql", "02_live_dry_run.sql"]) expect(fs.existsSync(path.join(dir, f))).toBe(true);
  });
});
