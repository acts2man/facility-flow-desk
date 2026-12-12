// Document requirements (migration 20261212190500): safety properties, seed rules, client helpers.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { normalizeMissingDocuments, MISSING_DOCUMENTS_KINDS } from "@/lib/documentRequirements";

const ROOT = path.resolve(__dirname, "../../..");
const dir = path.join(ROOT, "supabase/migrations");
const file = fs.readdirSync(dir).find((f) => f.endsWith("_document_requirements.sql"));
const sql = fs.readFileSync(path.join(dir, file), "utf8").replace(/--[^\n]*/g, "");

describe("document_requirement migration", () => {
  it("is in the stamp lane and sorts after the staff files lock", () => {
    expect(file.slice(0, 14) > "20261212190400").toBe(true);
  });

  it("is secure by default: RLS on, anon/PUBLIC revoked, no delete, per-command policies, no authenticated_all", () => {
    expect(sql).toMatch(/alter table public\.document_requirement enable row level security/);
    expect(sql).toMatch(/revoke all on public\.document_requirement from public, anon, authenticated/);
    expect(sql).toMatch(/grant select, insert, update on public\.document_requirement to authenticated/);
    expect(sql).not.toMatch(/grant[^;]*delete[^;]*to authenticated/i);
    expect(sql).not.toMatch(/authenticated_all|using \(true\)/i);
    for (const cmd of ["select", "insert", "update"]) {
      expect(sql).toMatch(new RegExp(`create policy document_requirement_${cmd} on public\\.document_requirement`));
    }
  });

  it("every function is revoked from public and anon", () => {
    for (const fn of ["can_manage_document_requirements()", "document_requirements_enabled()", "missing_resident_documents(uuid)", "missing_staff_documents(uuid)"]) {
      const esc = fn.replace(/[()]/g, "\\$&");
      expect(sql, fn).toMatch(new RegExp(`revoke all on function public\\.${esc} from public, anon`));
    }
  });

  it("the seed never names the active column, so every row starts INACTIVE", () => {
    const seed = sql.match(/insert into public\.document_requirement \(([^)]*)\) values/)[1];
    expect(seed).not.toMatch(/active/);
    expect(sql).toMatch(/active\s+boolean not null default false/);
    expect(sql).toMatch(/on conflict \(kind, doc_type\) do nothing/);
  });

  it("the switch is seeded false and never overwritten", () => {
    expect(sql).toMatch(/'document_requirements_enabled', 'false'::jsonb/);
    expect(sql).toMatch(/on conflict \(key\) do nothing/);
  });

  it("the seed leaves out PIN-locked and money documents", () => {
    for (const t of ["ach_cc_form", "cheema_packet", "social_security_card", "sba", "w9", "ACH Info", "W-9"]) {
      expect(sql, t).not.toMatch(new RegExp(`'${t}'`));
    }
  });

  it("the staff check reuses the staff-files gate and the resident check refuses overseers", () => {
    expect(sql).toMatch(/function public\.missing_staff_documents[\s\S]*?public\.can_use_staff_files\(\)/);
    expect(sql).toMatch(/function public\.missing_resident_documents[\s\S]*?not public\.overseer_lock_applies\(\)/);
  });

  it("both functions are read-only (STABLE, no writes)", () => {
    for (const fn of ["missing_resident_documents", "missing_staff_documents"]) {
      const body = sql.match(new RegExp(`function public\\.${fn}[\\s\\S]*?\\$\\$;`))[0];
      expect(body).toMatch(/\bstable\b/);
      expect(body).not.toMatch(/\b(insert into|update public|delete from)\b/i);
    }
  });

  it("has a rollback", () => {
    const rb = fs.readFileSync(path.join(ROOT, "supabase/rollbacks/20261212190500_rollback_document_requirements.sql"), "utf8");
    expect(rb).toMatch(/drop table if exists public\.document_requirement/);
  });
});

describe("client helpers", () => {
  it("normalizes, drops junk and orders by sort order then label", () => {
    const out = normalizeMissingDocuments([
      { doc_type: "b", label: "B", sort_order: 20 },
      { doc_type: "a", label: "A", sort_order: 10 },
      { doc_type: "", label: "x" },
      null,
    ]);
    expect(out.map((r) => r.docType)).toEqual(["a", "b"]);
    expect(normalizeMissingDocuments(null)).toEqual([]);
  });

  it("names exactly the two read-only functions", () => {
    expect(Object.values(MISSING_DOCUMENTS_KINDS).map((d) => d.rpc).sort()).toEqual(["missing_resident_documents", "missing_staff_documents"]);
  });
});
