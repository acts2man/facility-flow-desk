// Every private-bucket flip migration (private-buckets PR B1..B4) does exactly one thing: set ONE bucket private. Pinned from the migration text.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { SIGN_ON_READ_BUCKETS } from "@/lib/storageUrls";

const dir = path.join(process.cwd(), "supabase/migrations");
const rollbacks = path.join(process.cwd(), "supabase/rollbacks");
const flips = fs.readdirSync(dir).filter((f) => /_private_bucket_(discharge_paperwork|communication_attachments|care_home_files|resident_photos)\.sql$/.test(f));

describe("private bucket flip migrations", () => {
  it.each(flips)("%s sets exactly one bucket private, signs it on read, and has a rollback", (f) => {
    const sql = fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    const m = sql.match(/update storage\.buckets\s+set public = false\s+where id = '([a-z-]+)'\s+and public;/);
    expect(m).toBeTruthy();
    expect(sql.match(/update storage\.buckets/g)).toHaveLength(1);
    expect(sql).not.toMatch(/\b(drop|delete|insert|alter|create)\b/i);
    expect(SIGN_ON_READ_BUCKETS.has(m[1])).toBe(true);
    const version = f.split("_")[0];
    const rb = fs.readdirSync(rollbacks).find((r) => r.startsWith(`${version}_rollback_`));
    expect(rb).toBeTruthy();
    const rsql = fs.readFileSync(path.join(rollbacks, rb), "utf8").split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(rsql).toMatch(new RegExp(`set public = true\\s+where id = '${m[1]}'\\s+and not public;`));
  });
  it("at least one flip migration exists on this branch", () => {
    expect(flips.length).toBeGreaterThan(0);
  });
});
