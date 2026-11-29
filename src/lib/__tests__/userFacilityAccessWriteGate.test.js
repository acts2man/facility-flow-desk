import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAdministerUserAccounts } from "@/lib/permissions";

// user_facility_access: reads open (unchanged), WRITES only for account administrators.
// The behaviour itself is proven on a throwaway Postgres by scripts/verify-user-facility-access-write-gate-sql.sh; these tests pin
// what a Postgres proof cannot see: the migration's shape, that its live dry-run file embeds the same statements, and that
// src/pages/AdminUsers.jsx stays the ONLY writer (so nobody who writes today is silently locked out by the gate).
const root = path.resolve(__dirname, "../../..");
const migDir = path.join(root, "supabase/migrations");
const migFile = fs.readdirSync(migDir).find((f) => f.endsWith("_user_facility_access_write_gate.sql"));
const sql = fs.readFileSync(path.join(migDir, migFile), "utf8");
const code = sql.replace(/--.*$/gm, ""); // ignore comments

const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules" && e.name !== "__tests__") walk(p, out); }
    else if (/\.(js|jsx|ts|tsx|mjs|sql|sh)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
};
const rel = (p) => path.relative(root, p).split(path.sep).join("/");

describe("user_facility_access write gate: the migration", () => {
  it("never touches a row, a privilege or a function", () => {
    expect(code).not.toMatch(/\binsert\s+into\b/i);
    expect(code).not.toMatch(/\bupdate\s+public\./i);
    expect(code).not.toMatch(/\bdelete\s+from\b/i);
    expect(code).not.toMatch(/\btruncate\b/i);
    expect(code).not.toMatch(/\b(grant|revoke)\b/i);
    expect(code).not.toMatch(/create\s+(or\s+replace\s+)?function/i); // can_administer_user_accounts() already exists (20261009030049)
  });

  it("only changes user_facility_access", () => {
    const tables = new Set([...code.matchAll(/\b(?:on|alter table)\s+public\.([a-z_]+)/gi)].map((m) => m[1]));
    expect([...tables]).toEqual(["user_facility_access"]);
  });

  it("leaves reads open and gates all three writes on can_administer_user_accounts()", () => {
    expect(code).toMatch(/create policy user_facility_access_read\s+on public\.user_facility_access\s+for select to authenticated using \(true\)/);
    for (const op of ["insert", "update", "delete"]) {
      expect(code).toMatch(new RegExp(`create policy user_facility_access_${op}\\b[\\s\\S]*?public\\.can_administer_user_accounts\\(\\)`));
    }
    expect(code).toMatch(/drop policy if exists authenticated_all on public\.user_facility_access/);
    const writePolicies = code.split(";").filter((st) => /create policy user_facility_access_(insert|update|delete)\b/.test(st));
    expect(writePolicies).toHaveLength(3);
    for (const st of writePolicies) expect(st).not.toMatch(/\(\s*true\s*\)/i); // no write policy may be open
  });

  it("depends on a function that a committed migration defines", () => {
    const defs = fs.readdirSync(migDir).filter((f) => /function\s+public\.can_administer_user_accounts/i.test(fs.readFileSync(path.join(migDir, f), "utf8")));
    expect(defs.length).toBeGreaterThan(0);
    expect(defs.every((f) => f < migFile)).toBe(true); // defined BEFORE this migration
  });

  it("the live dry-run file embeds exactly the migration's statements", () => {
    const dry = fs.readFileSync(path.join(root, "supabase/tests/user_facility_access_write_gate/02_live_dry_run.sql"), "utf8");
    const embedded = dry.split("execute $mig$")[1].split("$mig$;")[0];
    const norm = (s) => s.replace(/\s+/g, " ").trim();
    expect(norm(embedded)).toBe(norm(code));
    expect(dry).toMatch(/raise exception/i); // always ends in a rollback
  });

  it("has a rollback file OUTSIDE supabase/migrations that restores the single open policy", () => {
    const rbName = fs.readdirSync(path.join(root, "supabase/rollbacks")).find((f) => f.endsWith("_rollback_user_facility_access_write_gate.sql"));
    expect(rbName).toBeTruthy();
    expect(rbName.split("_")[0]).toBe(migFile.split("_")[0]); // same stamp
    const rb = fs.readFileSync(path.join(root, "supabase/rollbacks", rbName), "utf8").replace(/--.*$/gm, "");
    expect(rb).toMatch(/create policy authenticated_all on public\.user_facility_access\s+as permissive for all to authenticated using \(true\) with check \(true\)/);
    expect(fs.existsSync(path.join(migDir, rbName))).toBe(false);
  });
});

describe("user_facility_access write gate: the proof asks the question that was asked", () => {
  const proof = fs.readFileSync(path.join(root, "supabase/tests/user_facility_access_write_gate/01_write_gate.sql"), "utf8");
  it("a limited login inserting its own access row is refused with 42501, for all four limited seats", () => {
    for (const seat of ["home_admin", "caregiver", "care_home_staff", "care_home_admin"]) {
      expect(proof).toContain(`'${seat}'`);
    }
    expect(proof).toMatch(/inserting its own access row is refused with 42501/);
    expect(proof).toMatch(/pg_temp\.try_op\('insert', r\.own::uuid\) = 'refused 42501'/);
  });
  it("covers the rollback", () => {
    expect(proof).toMatch(/\\i :rb/);
    expect(proof).toMatch(/RE-APPLY after rollback/);
  });
});

describe("user_facility_access write gate: AdminUsers.jsx is the only writer", () => {
  const WRITE = [
    /UserFacilityAccess\s*\.\s*(create|update|delete|bulkCreate|upsert|remove)\b/,
    /from\(\s*["'`]user_facility_access["'`]\s*\)\s*\.\s*(insert|update|upsert|delete)\b/,
    /\b(insert\s+into|update|delete\s+from)\s+(public\.)?user_facility_access\b/i,
    /\/rest\/v1\/user_facility_access/,
  ];
  const hits = (dirs) => dirs.flatMap((d) => walk(path.join(root, d)))
    .filter((p) => WRITE.some((re) => re.test(fs.readFileSync(p, "utf8"))));

  it("no other file in src/, supabase/functions/ or scripts/ writes the table", () => {
    expect(hits(["src", "supabase/functions", "scripts"]).map(rel)).toEqual(["src/pages/AdminUsers.jsx"]);
  });

  it("no committed migration other than this gate writes a row (the live functions were scanned separately, 2026-11-27)", () => {
    const writers = fs.readdirSync(migDir)
      .filter((f) => f !== migFile)
      .filter((f) => /\b(insert\s+into|update|delete\s+from)\s+(public\.)?user_facility_access\b/i.test(fs.readFileSync(path.join(migDir, f), "utf8").replace(/--.*$/gm, "")));
    expect(writers).toEqual([]);
  });

  it("inside AdminUsers.jsx the writes live in handleFacilityAccessSave only", () => {
    const src = fs.readFileSync(path.join(root, "src/pages/AdminUsers.jsx"), "utf8");
    const start = src.indexOf("const handleFacilityAccessSave");
    const end = src.indexOf("\n  };", start);
    const fn = src.slice(start, end);
    expect(fn).toMatch(/UserFacilityAccess\.delete/);
    expect(fn).toMatch(/UserFacilityAccess\.create/);
    const outside = src.slice(0, start) + src.slice(end);
    expect(outside).not.toMatch(/UserFacilityAccess\s*\.\s*(create|update|delete|bulkCreate|upsert)/);
  });

  it("the page's own gate is exactly the database gate: platform admin or primary app_manager", () => {
    const src = fs.readFileSync(path.join(root, "src/pages/AdminUsers.jsx"), "utf8");
    expect(src).toMatch(/const isAppManager = userAssignment\?\.assigned_role === "app_manager" \|\| user\?\.role === "admin";/);
    expect(canAdministerUserAccounts("admin", null)).toBe(true);
    expect(canAdministerUserAccounts("user", "app_manager")).toBe(true);
    for (const r of ["executive_director", "office_manager", "compliance_manager", "it_department", "home_director", "home_admin", "caregiver"]) {
      expect(canAdministerUserAccounts("user", r), r).toBe(false);
    }
  });
});
