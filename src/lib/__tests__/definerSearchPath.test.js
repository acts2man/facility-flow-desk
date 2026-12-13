// Pins the temp-table shadowing fix (migration 20261212194720_definer_search_path_pg_temp.sql). Reads files only; the behavioural proof is
// scripts/verify-definer-search-path-sql.sh (throwaway PostgreSQL) and supabase/tests/definer_search_path/live_batch.sql (rolled back on live).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const STAMP = "20261212194720";
const MIG = path.join(ROOT, "supabase/migrations", `${STAMP}_definer_search_path_pg_temp.sql`);
const RB = path.join(ROOT, "supabase/rollbacks", `${STAMP}_rollback_definer_search_path_pg_temp.sql`);
const T = path.join(ROOT, "supabase/tests/definer_search_path");
const mig = readFileSync(MIG, "utf8");
const rb = readFileSync(RB, "utf8");

function groups() {
  const out = []; let cur = null;
  for (const line of readFileSync(path.join(T, "functions.txt"), "utf8").split("\n")) {
    if (line.startsWith("## ")) {
      const parts = line.slice(3).split(" ");
      const kind = parts.shift();
      const last = parts[parts.length - 1];
      const md5 = last && /^[0-9a-f]{32}$/.test(last) ? parts.pop() : null;
      cur = { kind, orig: parts.join(" "), md5, sigs: [] }; out.push(cur);
    } else if (line.startsWith("#") || !line.trim()) continue;
    else cur.sigs.push(line);
  }
  return out;
}
const G = groups();
const D = G.filter((g) => g.kind === "D");
const I = G.filter((g) => g.kind === "I");

describe("inventory read from live 2026-12-13", () => {
  it("definer groups have the counts the PR reports (17 / 4 / 4 / 13 / 478 = 516)", () => {
    const n = (o) => D.find((g) => g.orig === o).sigs.length;
    expect([n("none"), n("empty"), n("pg_catalog, public"), n("public, extensions"), n("public")]).toEqual([17, 4, 4, 13, 478]);
    expect(D.reduce((a, g) => a + g.sigs.length, 0)).toBe(516);
  });
  it("each definer group's md5 equals the md5 read on live", () => {
    const md5 = (s) => createHash("md5").update(s).digest("hex");
    const want = { none: "152143ab26d99e7327f316948005ae30", empty: "a7a1b3d89bf5dd53f35e16e1f604d925", "pg_catalog, public": "b9412c6ef69edb89b8dbcc8289e63b45",
      "public, extensions": "25b583bd602bbc4023155546846fa652", public: "1196a36d1839b2ecbdbdf514e8e1022b" };
    for (const g of D) {
      const sorted = [...g.sigs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      expect(md5(sorted.join("\n"))).toBe(want[g.orig]);
      expect(g.md5).toBe(want[g.orig]);
    }
  });
  it("the 17 functions with no search_path are the ones the PR names", () => {
    const none = D.find((g) => g.orig === "none").sigs.map((s) => s.split("(")[0]).sort();
    expect(none).toEqual(["_has_functional_role", "build_collections_worklist", "create_bed_lease_placement", "get_collections_worklist_groups",
      "log_collections_cadence_change", "match_mastercare_remittance__impl", "reconcile_deposit_to_payment__impl", "reconcile_deposit_to_payments__impl",
      "record_bed_lease_payout", "resolve_promises_to_pay", "roll_forward_bed_lease_obligations", "run_late_fees", "stamp_collection_effort_actor",
      "stop_bed_lease_payouts", "sweep_bed_lease_payout_alerts", "unreconcile_deposit__impl", "wrap_bed_lease_resident"].sort());
  });
  it("sixteen invoker functions are listed, and they are exactly the ones the migration names", () => {
    const inv = I.flatMap((g) => g.sigs).sort();
    expect(inv.length).toBe(16);
    const named = [...mig.matchAll(/'([a-z_0-9]+\([^']*\))'/g)].map((m) => m[1]).sort();
    expect(named).toEqual(inv);
  });
});

describe("migration text", () => {
  it("has the stamp, is unique across the folder, and sorts after the live ledger max read on 2026-12-13 (20261212194700)", () => {
    expect(Number(STAMP)).toBeGreaterThan(20261212194700);
    const same = readdirSync(path.join(ROOT, "supabase/migrations")).filter((f) => f.startsWith(STAMP));
    expect(same).toHaveLength(1);
  });
  it("puts pg_temp LAST and never first", () => {
    expect(mig).toMatch(/array_to_string\(v_tokens, ', '\) \|\| ', pg_temp'/);
    expect(mig).not.toMatch(/'pg_temp, '/);
  });
  it("has the rules: none -> public, empty -> pg_catalog, extensions kept when called unqualified", () => {
    expect(mig).toMatch(/v_tokens := array\['public'\];/);
    expect(mig).toMatch(/v_tokens := array\['pg_catalog'\];/);
    expect(mig).toMatch(/v_tokens := array\['public', 'extensions'\];/);
  });
  it("only alters function search_path: no table, policy, grant, trigger, cron, settings or TEMP revoke", () => {
    const code = mig.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
    for (const bad of [/\bcreate\s+table\b/, /\bdrop\s+/, /\bcreate\s+policy\b/, /\balter\s+policy\b/, /\bgrant\b/, /\brevoke\b/, /\bcron\./, /\balter\s+database\b/, /\balter\s+table\b/, /\binsert\b/, /\bupdate\b/, /\bdelete\b/, /\btruncate\b/])
      expect(code).not.toMatch(bad);
    expect(code).toMatch(/alter %s %s set search_path/);
  });
  it("is all-or-nothing and self-checks", () => {
    expect(mig).toMatch(/raise exception 'search_path: % function\(s\) could not be altered, nothing was changed/);
    expect(mig).toMatch(/search_path self-check failed/);
  });
  it("does not revoke TEMP (decision recorded in the doc)", () => {
    expect(mig.toLowerCase()).not.toMatch(/revoke\s+temp/);
    expect(readFileSync(path.join(ROOT, "docs/security/SEC_H_DEFINER_SEARCH_PATH.md"), "utf8")).toMatch(/TEMP.*not revoked|not revoked.*TEMP/is);
  });
});

describe("rollback", () => {
  it("is generated from functions.txt and in sync (make_rollback.py --check)", () => {
    const r = execFileSync("python3", [path.join(T, "make_rollback.py"), "--check"], { encoding: "utf8" });
    expect(r).toMatch(/in sync/);
  });
  it("restores none by RESET, empty by '' (quoted with %L), the rest verbatim", () => {
    expect(rb).toMatch(/alter function %s reset search_path/);
    expect(rb).toMatch(/set search_path = %L', v, ''\)/);
    expect(rb).toMatch(/set search_path = %s', v, g\.orig/);
  });
  it("is outside supabase/migrations", () => {
    expect(existsSync(path.join(ROOT, "supabase/migrations", path.basename(RB)))).toBe(false);
  });
});

describe("proof wiring", () => {
  it("the proof, fixture, mutation script and live batch exist, and the live batch ends in an unconditional RAISE EXCEPTION", () => {
    for (const f of ["00_fixture.sql", "01_proof.sql", "assemble_live.sh", "live_batch.template.sql", "live_batch.sql", "PROOF_RESULT.txt", "make_rollback.py"])
      expect(existsSync(path.join(T, f))).toBe(true);
    expect(existsSync(path.join(ROOT, "scripts/verify-definer-search-path-sql.sh"))).toBe(true);
    expect(existsSync(path.join(ROOT, "scripts/mutate-definer-search-path-sql.sh"))).toBe(true);
    const live = readFileSync(path.join(T, "live_batch.sql"), "utf8");
    expect(live).toMatch(/raise exception E'LIVE PROOF \(rolled back, nothing persisted\)/);
    expect(live).toContain(mig.trim().split("\n")[0]);   // the embedded migration is this one
  });
  it("the live batch embeds the committed migration byte for byte", () => {
    const live = readFileSync(path.join(T, "live_batch.sql"), "utf8");
    expect(live.includes(mig)).toBe(true);
  });
  it("the fixture's gate bodies are the md5-pinned live ones", () => {
    const proof = readFileSync(path.join(T, "01_proof.sql"), "utf8");
    for (const h of ["89df9c8374026f5cf0fda7a3222867fc", "4285d2d96bb143ce8206fd46422a12a9", "7c7c27b8ee86c59fcc43f4254da75766", "053541bb270d42e1bf2f74d7c63cca92", "63e221cfee9258049ee1de20b19a3cb1"])
      expect(proof).toContain(h);
  });
});
