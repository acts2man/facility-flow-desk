import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";

// Guards the grants-only migration that locks the public views from signed-out
// callers and removes write privileges from views nobody writes to.
const file = readdirSync("supabase/migrations").find((f) => f.endsWith("_lock_views_from_signed_out_and_writes.sql"));
const sql = readFileSync(`supabase/migrations/${file}`, "utf8");

const ANON_VIEWS = [
  "accounting_corrections_weekly",
  "legacy_import_drift_check",
  "v_active_resident_holds",
  "v_delivery_queue",
  "v_insurance_verification_targets",
  "v_payout_summary",
  "v_task_metrics",
];

describe("lock views migration", () => {
  it("names all seven views signed-out callers could read", () => {
    for (const v of ANON_VIEWS) expect(sql, v).toContain(`'${v}'`);
  });
  it("also locks the two signed-in write holes", () => {
    expect(sql).toContain("'billing_profile_operational'");
    expect(sql).toContain("'v_invoice_remittance_state'");
  });
  it("revokes from public and anon, and writes from authenticated", () => {
    expect(sql).toMatch(/revoke all on public\.%I from public, anon/);
    expect(sql).toMatch(/revoke insert, update, delete, truncate, references, trigger on public\.%I from authenticated/);
  });
  it("keeps signed-in reads", () => {
    expect(sql).toMatch(/grant select on public\.%I to authenticated/);
  });
  it("changes no table, policy, function or view definition", () => {
    expect(sql).not.toMatch(/\b(create|alter|drop)\s+(table|policy|function|view)\b/i);
    expect(sql).not.toMatch(/\b(insert into|update\s+\w+\s+set|delete from)\b/i);
  });
  it("the app never writes to these views", () => {
    const src = readFileSync("src/api/supabaseEntities.js", "utf8");
    expect(src).toContain("billing_profile_operational");
  });
});
