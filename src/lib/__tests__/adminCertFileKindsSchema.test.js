import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Administrator Certificates: document kinds and executive-only Remove (database part). The BEHAVIOUR is proven on a
// throwaway Postgres (supabase/tests/admin_cert_file_kinds/run_local.sh, mutate_local.sh) and, rolled back, on live
// (PROOF_RESULT.txt). These tests pin the shape of the committed migration text so a later edit cannot quietly widen it.
const root = path.resolve(__dirname, "../../..");
const migDir = path.join(root, "supabase/migrations");
const migFile = fs.readdirSync(migDir).find((f) => f.endsWith("_admin_cert_file_kinds_and_remove.sql"));
const sql = fs.readFileSync(path.join(migDir, migFile), "utf8");
const code = sql.replace(/--.*$/gm, "");
const noStrings = code.replace(/'(?:[^']|'')*'/g, "''");
const KINDS = ["certificate", "approval_email", "exam_results", "mailing_receipt", "other"];
const fnBody = (name) => {
  const m = code.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`, "i"));
  expect(m, `function ${name} not found`).toBeTruthy();
  return m[1];
};

describe("document kinds migration: version and scope", () => {
  it("is later than the live ledger max read on 2026-12-13 and than the file it builds on", () => {
    expect(migFile.split("_")[0] > "20261213063000").toBe(true);
    const base = fs.readdirSync(migDir).find((f) => f.endsWith("_admin_certificate_files.sql"));
    expect(migFile > base).toBe(true);
  });

  it("refuses to run without the table, both gates and the attribution function", () => {
    for (const s of ["public.admin_cert_file", "public.is_admin_cert_access()", "public.is_exec_projects_access()", "public.effective_actor_uuid(uuid)"]) {
      expect(code).toContain(s);
    }
  });

  it("changes only admin_cert_file: no other table, no storage policy, no bucket, no gate redefinition", () => {
    expect([...code.matchAll(/alter table (?:only )?public\.(\w+)/gi)].map((m) => m[1]).every((t) => t === "admin_cert_file")).toBe(true);
    expect(code).not.toMatch(/create table/i);
    expect(code).not.toMatch(/storage\.objects|storage\.buckets/i);
    expect(code).not.toMatch(/create (or replace )?function public\.(is_admin_cert_access|is_exec_projects_access)/i);
    expect(code).not.toMatch(/cron\.schedule|create\s+(or replace\s+)?view|create extension/i);
  });

  it("destroys nothing (the release gate reads comments too) and carries no user id or email", () => {
    expect(sql).not.toMatch(/\bdrop\s+(table|schema|column|type|database)\b/i);
    expect(sql).not.toMatch(/\btruncate\b|\bdelete\s+from\b|alter column[^;]*\btype\b/i);
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
    expect(code).not.toMatch(/\binsert into\b/i);
  });
});

describe("document kinds migration: columns and the one-current rule", () => {
  it("adds kind NOT NULL default certificate (existing rows backfill to certificate) with the five kinds", () => {
    expect(code).toMatch(/add column kind\s+text not null default 'certificate',/);
    const check = code.match(/admin_cert_file_kind_check\s+check \(kind in \(([^)]*)\)\)/);
    expect(check[1].split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual(KINDS);
  });

  it("adds an optional note of at most 200 characters", () => {
    expect(code).toMatch(/add column note\s+text,/);
    expect(code).toMatch(/check \(note is null or \(length\(note\) <= 200 and length\(btrim\(note\)\) > 0\)\)/);
  });

  it("adds removed_at / removed_by / removed_reason; reason 5 to 200 trimmed; the three go together", () => {
    for (const c of ["removed_at\\s+timestamptz", "removed_by\\s+uuid", "removed_reason text"]) expect(code).toMatch(new RegExp(`add column ${c}`));
    expect(code).toMatch(/length\(removed_reason\) between 5 and 200 and removed_reason = btrim\(removed_reason\)/);
    expect(code).toMatch(/check \(\(removed_at is null\) = \(removed_reason is null\) and \(removed_by is null or removed_at is not null\)\)/);
  });

  it("one current file per certificate applies to kind certificate only, and a removed file is never current", () => {
    expect(code).toMatch(/create unique index admin_cert_file_one_current_per_certificate\s+on public\.admin_cert_file \(certificate_id\) where is_current and kind = 'certificate';/);
    expect(code).toMatch(/check \(is_current = \(replaced_at is null and removed_at is null\)\)/);
  });
});

describe("document kinds migration: who may remove, and no way back", () => {
  it("adds no grant to the browser beyond EXECUTE on the remove function", () => {
    const grants = [...code.matchAll(/^\s*grant [^;]+;/gim)].map((m) => m[0].trim());
    expect(grants).toEqual(["grant execute on function public.admin_cert_file_remove(uuid, text) to authenticated;"]);
    expect(code).not.toMatch(/grant update/i);
  });

  it("the remove function is SECURITY DEFINER, gated on is_exec_projects_access() first, and not callable by anon or PUBLIC", () => {
    const body = fnBody("admin_cert_file_remove");
    expect(code).toMatch(/admin_cert_file_remove\(p_file_id uuid, p_reason text\)\s+returns uuid\s+language plpgsql\s+security definer\s+set search_path = public, pg_temp/);
    expect(body.indexOf("is_exec_projects_access()")).toBeGreaterThan(-1);
    expect(body.indexOf("is_exec_projects_access()")).toBeLessThan(body.indexOf("update public.admin_cert_file"));
    expect(body).toMatch(/length\(v_reason\) < 5 or length\(v_reason\) > 200/);
    expect(body).toMatch(/where id = p_file_id and removed_at is null/);
    expect(code).toMatch(/revoke all on function public\.admin_cert_file_remove\(uuid, text\) from public, anon;/);
    expect(code).not.toMatch(/'(executive_director|app_manager)'/); // no role list of its own; the gate function decides
  });

  it("the edit trigger refuses a change of kind / note, any change to a removed row, and a removal outside the function", () => {
    const body = fnBody("admin_cert_file_replace_only");
    expect(body).toMatch(/new\.kind, new\.note\)\s+is distinct from\s+\(old\.id[^)]*old\.kind, old\.note\)/);
    expect(body).toMatch(/if old\.removed_at is not null then\s+raise exception/);
    expect(body).toMatch(/if current_user = 'authenticated'\s+or coalesce\(current_setting\('app\.admin_cert_file_remove', true\), ''\) <> 'on'\s+or not public\.is_exec_projects_access\(\) then\s+raise exception/);
    expect(body).toMatch(/new\.removed_by\s+:= public\.effective_actor_uuid\(auth\.uid\(\)\);/);
    expect(body).toMatch(/new\.is_current\s+:= false;/);
  });

  it("a signed-in insert can never arrive removed", () => {
    const body = fnBody("admin_cert_file_stamp");
    for (const c of ["removed_at", "removed_by", "removed_reason"]) expect(body).toMatch(new RegExp(`new\\.${c}\\s+:= null;`));
  });

  it("removed rows are readable only by the executive seats; insert and update policies are not touched", () => {
    expect(code).toMatch(/alter policy admin_cert_file_select on public\.admin_cert_file\s+using \(\(select public\.is_admin_cert_access\(\)\) and \(removed_at is null or \(select public\.is_exec_projects_access\(\)\)\)\);/);
    expect(code).not.toMatch(/(create|alter|drop) policy admin_cert_file_(insert|update)/i);
  });
});

describe("document kinds: proof files and rollback", () => {
  const dir = path.join(root, "supabase/tests/admin_cert_file_kinds");

  it("ships the proof template, assembler, counts query, local fixture, local runner, mutation check and result", () => {
    for (const f of ["01_live_rolled_back_proof.sql.in", "assemble.py", "counts.sql", "00_fixture_exec.sql", "run_local.sh", "mutate_local.sh", "PROOF_RESULT.txt"]) {
      expect(fs.existsSync(path.join(dir, f)), f).toBe(true);
    }
  });

  it("the proof batch is BEGIN ... ROLLBACK around a block that always raises, and never commits", () => {
    const tpl = fs.readFileSync(path.join(dir, "01_live_rolled_back_proof.sql.in"), "utf8");
    expect(tpl.trimStart().split("\n").find((l) => !l.startsWith("--"))).toBe("begin;");
    expect(tpl.trimEnd().endsWith("rollback;")).toBe(true);
    expect(tpl).toMatch(/raise exception E'DRY RUN \(rolled back, nothing persisted\)/);
    expect(tpl).not.toMatch(/^\s*commit\s*;/im); // "on commit drop" on temp tables is fine; a COMMIT statement is not
  });

  it("the recorded live result shows the executed text equals the committed file and no check failed", () => {
    const res = fs.readFileSync(path.join(dir, "PROOF_RESULT.txt"), "utf8");
    expect(res).toMatch(/^identical=true$/m);
    expect(res).toMatch(/^checks: \d+ PASS, 0 FAIL$/m);
    expect(res).not.toMatch(/^FAIL /m);
  });

  it("the counts query only reads; no proof file carries a user id or an email address", () => {
    const counts = fs.readFileSync(path.join(dir, "counts.sql"), "utf8").replace(/--.*$/gm, "");
    expect(counts).not.toMatch(/\b(insert|update|delete|alter|create|drop|grant|revoke|truncate)\b/i);
    for (const f of fs.readdirSync(dir)) {
      const t = fs.readFileSync(path.join(dir, f), "utf8");
      expect(t, f).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(t, f).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
    }
  });

  it("has a rollback file outside supabase/migrations that refuses while other kinds or removed rows exist", () => {
    const rb = path.join(root, "supabase/rollbacks", `${migFile.split("_")[0]}_rollback_admin_cert_file_kinds_and_remove.sql`);
    expect(fs.existsSync(rb)).toBe(true);
    const t = fs.readFileSync(rb, "utf8");
    expect(t).toMatch(/where kind <> 'certificate' or removed_at is not null\) then\s+raise exception/);
    expect(t).toMatch(/drop function if exists public\.admin_cert_file_remove\(uuid, text\);/);
    expect(t).toMatch(/create unique index admin_cert_file_one_current_per_certificate on public\.admin_cert_file \(certificate_id\) where is_current;/);
    expect(fs.readdirSync(migDir).some((f) => f.includes("rollback_admin_cert_file_kinds"))).toBe(false);
  });
});
