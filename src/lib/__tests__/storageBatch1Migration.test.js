import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Storage lockdown, batch 1 (database half): the migration and its rollback. The screens are a separate pull request.
const ROOT = path.resolve(__dirname, "../../..");
const BUCKETS = ["facility-images", "ivr-audio", "kb-images", "user-profile-photos"];
const migDir = path.join(ROOT, "supabase/migrations");
const rbDir = path.join(ROOT, "supabase/rollbacks");
const mig = fs.readdirSync(migDir).find((f) => f.endsWith("_storage_stage3_batch1_private_small_buckets.sql"));
const rb = fs.readdirSync(rbDir).find((f) => f.endsWith("_rollback_storage_stage3_batch1_private_small_buckets.sql"));
const strip = (s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const sql = mig ? strip(fs.readFileSync(path.join(migDir, mig), "utf8")) : "";
const back = rb ? strip(fs.readFileSync(path.join(rbDir, rb), "utf8")) : "";

describe("storage stage 3 batch 1 migration", () => {
  it("both files exist and share one stamp", () => {
    expect(mig).toBeTruthy();
    expect(rb).toBeTruthy();
    expect(rb.split("_")[0]).toBe(mig.split("_")[0]);
  });
  it("flips exactly the four named buckets to private, and only those", () => {
    const ids = [...sql.matchAll(/where id in \(([^)]*)\)/gi)].map((m) => m[1].replace(/[\s']/g, "").split(",").sort().join(","));
    expect(ids).toEqual([BUCKETS.join(",")]);
    expect(sql).toMatch(/set public = false/i);
    expect(sql).not.toMatch(/public\s*=\s*true/i);
  });
  it("changes no data: no delete, no insert, no other update, no truncate, no function, no grant", () => {
    expect(sql).not.toMatch(/\b(delete\s+from|insert\s+into|truncate|create\s+(or\s+replace\s+)?function|alter\s+table|grant\b|revoke\b)/i);
    expect([...sql.matchAll(/\bupdate\s+(\S+)/gi)].map((m) => m[1])).toEqual(["storage.buckets"]);
  });
  it("replaces only the signed-out kb-images read policy, with a signed-in-only one", () => {
    expect([...sql.matchAll(/drop policy if exists (\w+) on/gi)].map((m) => m[1]).sort()).toEqual(["kb_images_authenticated_read", "kb_images_public_read"]);
    expect(sql).toMatch(/create policy kb_images_authenticated_read on storage\.objects\s+for select to authenticated\s+using \(bucket_id = 'kb-images'\)/i);
    expect(sql).not.toMatch(/to public|to anon/i);
  });
  it("the rollback restores the four buckets and the old policy", () => {
    expect(back).toMatch(/set public = true/i);
    expect(back).toMatch(/create policy kb_images_public_read on storage\.objects\s+for select to public\s+using \(bucket_id = 'kb-images'\)/i);
    expect(back).toMatch(/drop policy if exists kb_images_authenticated_read/i);
  });
  it("the rollback is never placed where a merge could apply it", () => {
    expect(fs.readdirSync(migDir).filter((f) => f.includes("rollback_storage_stage3"))).toEqual([]);
  });
});
