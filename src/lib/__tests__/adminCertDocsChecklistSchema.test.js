import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PACKET_LISTS, packetStorageKey } from "@/lib/adminCertificates";

// Administrator Certificates: more than one document per certificate, removal by an executive, and the editable packet
// checklist (database part). The BEHAVIOUR is proven on a throwaway Postgres (supabase/tests/admin_cert_docs_checklist/
// run_local.sh, mutate_local.sh) and, rolled back, on live (PROOF_RESULT.txt). These tests pin what those proofs cannot:
// the shape of the committed migration text, the seed against the app's own list, and the rollback against the file it undoes.
const root = path.resolve(__dirname, "../../..");
const migDir = path.join(root, "supabase/migrations");
const migFile = fs.readdirSync(migDir).find((f) => f.endsWith("_admin_cert_docs_and_checklist.sql"));
const sql = fs.readFileSync(path.join(migDir, migFile), "utf8");
const code = sql.replace(/--.*$/gm, ""); // ignore comments
const noStrings = code.replace(/'(?:[^']|'')*'/g, "''");
const rbFile = fs.readdirSync(path.join(root, "supabase/rollbacks")).find((f) => f.endsWith("_rollback_admin_cert_docs_and_checklist.sql"));
const rollback = fs.readFileSync(path.join(root, "supabase/rollbacks", rbFile), "utf8");
const filesMigFile = fs.readdirSync(migDir).find((f) => f.endsWith("_admin_certificate_files.sql"));
const filesSql = fs.readFileSync(path.join(migDir, filesMigFile), "utf8");

const policies = [...code.matchAll(/(create|alter) policy (\w+) on public\.(\w+)\s+(?:for (\w+) to (\w+)\s+)?([\s\S]*?);/gi)]
  .map((m) => ({ verb: m[1].toLowerCase(), name: m[2], table: m[3], cmd: (m[4] || "").toLowerCase(), role: m[5], body: m[6] }));

describe("docs and checklist migration: version and scope", () => {
  it("is later than the live ledger max read on 2026-12-13 (re-check right before merging) and than the files migration", () => {
    expect(migFile.split("_")[0] > "20261213063000").toBe(true);
    expect(migFile > filesMigFile).toBe(true);
    expect(code).toMatch(/to_regclass\('public\.admin_cert_file'\) is null/);
    expect(code).toMatch(/to_regprocedure\('public\.is_exec_projects_access\(\)'\) is null/);
  });

  it("creates exactly one table and alters only admin_cert_file", () => {
    expect([...code.matchAll(/create table (?:if not exists )?public\.(\w+)/gi)].map((m) => m[1])).toEqual(["admin_cert_packet_template"]);
    expect([...code.matchAll(/alter table (?:only )?(?:if exists )?public\.(\w+)/gi)].map((m) => m[1]))
      .toEqual(["admin_cert_file", "admin_cert_file", "admin_cert_packet_template"]);
  });

  it("writes exactly one table: the seed rows of the template. No tick, file or other row is touched", () => {
    expect([...code.matchAll(/insert into ([\w.]+)/gi)].map((m) => m[1])).toEqual(["public.admin_cert_packet_template"]);
    expect(noStrings).not.toMatch(/\b(update|delete)\s+(public\.)?admin_cert_(packet_item|file|person|certificate)\b/i);
    expect(noStrings).not.toMatch(/\balter table public\.admin_cert_packet_item\b/i);
    // outside string literals (the dependency check, the error text, the table comment) admin_cert_packet_item is never named
    expect([...noStrings.matchAll(/admin_cert_packet_item/g)].length).toBe(0);
    expect(code).toMatch(/to_regclass\('public\.admin_cert_packet_item'\) is null/);
  });

  it("does not redefine either gate, and does not touch a bucket or a storage policy", () => {
    expect(code).not.toMatch(/create (or replace )?function public\.is_(admin_cert|exec_projects)_access/i);
    expect(code).not.toMatch(/storage\./i);
    expect(code).not.toMatch(/care-home-files|care_home_file|staff_sensitive_document|sensitive_doc|pin_|\bfacility\b/i);
  });

  it("drops one index and nothing else; nothing is emptied or retyped; no name, user id or email literal", () => {
    expect([...code.matchAll(/\bdrop\s+(\w+)/gi)].map((m) => m[1].toLowerCase())).toEqual(["index"]);
    expect(code).toMatch(/drop index public\.admin_cert_file_one_current_per_certificate;/);
    expect(sql).not.toMatch(/\bdrop\s+(table|schema|column|type|database)\b|\bdelete\s+from\b|\btruncate\b|alter column[^;]*\btype\b/i); // the release gate reads comments too
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
    expect(sql).not.toMatch(/troy/i);
  });
});

describe("docs and checklist migration: documents (admin_cert_file)", () => {
  it("adds kind (NOT NULL, default certificate, five values), a 200-character note and the three removal columns", () => {
    expect(code).toMatch(/add column kind\s+text not null default 'certificate'/);
    expect(code).toMatch(/check \(kind in \('certificate', 'approval_email', 'exam_results', 'mailing_receipt', 'other'\)\)/);
    expect(code).toMatch(/check \(note is null or length\(btrim\(note\)\) between 1 and 200\)/);
    for (const c of ["note", "removed_at", "removed_by", "removed_reason"]) expect(code).toMatch(new RegExp(`add column ${c}\\s`));
    expect(code).toMatch(/length\(btrim\(removed_reason\)\) between 5 and 200/);
    expect(code).toMatch(/removed_at is null and removed_by is null and removed_reason is null/);
  });

  it("limits the one-current rule to current, certificate-kind, not-removed rows", () => {
    expect(code).toMatch(/create unique index admin_cert_file_one_current_certificate\s+on public\.admin_cert_file \(certificate_id\)\s+where is_current and kind = 'certificate' and removed_at is null;/);
  });

  it("reads: a removed row only for an executive. Changes: never a removed row. removed_reason is the only removal column granted", () => {
    const sel = policies.find((p) => p.name === "admin_cert_file_select");
    expect(sel.verb).toBe("alter");
    expect(sel.body).toMatch(/is_admin_cert_access\(\)\) and \(removed_at is null or \(select public\.is_exec_projects_access\(\)\)\)/);
    const upd = policies.find((p) => p.name === "admin_cert_file_update");
    expect(upd.body).toMatch(/using \(\(select public\.is_admin_cert_access\(\)\) and removed_at is null\)/);
    expect(code).toMatch(/grant update \(removed_reason\) on public\.admin_cert_file to authenticated;/);
    expect(code).not.toMatch(/grant update \([^)]*removed_(at|by)/);
    expect(code).not.toMatch(/grant (delete|all|truncate)[^;]*admin_cert_file/i);
  });

  it("the replace-or-remove trigger: executives only, reason required, removed row frozen, remove and replace never together", () => {
    const fn = code.slice(code.indexOf("function public.admin_cert_file_replace_only"));
    expect(fn).toMatch(/if not \(select public\.is_exec_projects_access\(\)\) then/);
    expect(fn).toMatch(/errcode = '42501'/);
    expect(fn).toMatch(/if old\.removed_at is not null then/);
    expect(fn).toMatch(/new\.removed_at := now\(\);/);
    expect(fn).toMatch(/new\.removed_by := public\.effective_actor_uuid\(auth\.uid\(\)\);/);
    expect(fn).toMatch(/Removing a document does not replace it/);
    // an insert can never arrive already removed
    const stamp = code.slice(code.indexOf("function public.admin_cert_file_stamp"), code.indexOf("function public.admin_cert_file_replace_only"));
    for (const c of ["removed_at", "removed_by", "removed_reason"]) expect(stamp).toMatch(new RegExp(`new\\.${c}\\s+:= null;`));
  });
});

describe("docs and checklist migration: checklist template", () => {
  it("one policy per command; read = the five seats; insert and change = executives only; no delete anywhere", () => {
    const own = policies.filter((p) => p.table === "admin_cert_packet_template");
    expect(own.map((p) => p.cmd).sort()).toEqual(["insert", "select", "update"]);
    expect(own.every((p) => p.role === "authenticated")).toBe(true);
    expect(own.find((p) => p.cmd === "select").body).toMatch(/using \(\(select public\.is_admin_cert_access\(\)\)\)/);
    expect(own.find((p) => p.cmd === "insert").body).toMatch(/with check \(\(select public\.is_exec_projects_access\(\)\)\)/);
    const upd = own.find((p) => p.cmd === "update").body;
    expect(upd).toMatch(/using \(\(select public\.is_admin_cert_access\(\)\)\)/);
    expect(upd).toMatch(/with check \(\(select public\.is_exec_projects_access\(\)\)\)/);
    expect(code).not.toMatch(/using \(true\)|with check \(true\)/);
    expect(code).not.toMatch(/grant [^;]*\bdelete\b[^;]*admin_cert_packet_template/i);
    expect(code).not.toMatch(/\bto (anon|public)\b/i);
  });

  it("row security is on and the grants are exactly select, insert and update of label / sort_order / hidden", () => {
    expect(code).toMatch(/alter table public\.admin_cert_packet_template enable row level security;/);
    expect(code).toMatch(/revoke all on public\.admin_cert_packet_template from public, anon, authenticated;/);
    expect([...code.matchAll(/grant ([^;]+?) on public\.admin_cert_packet_template to (\w+);/gi)].map((m) => `${m[1]} -> ${m[2]}`))
      .toEqual(["select, insert -> authenticated", "update (label, sort_order, hidden) -> authenticated"]);
  });

  it("item_key is generated by the database, immutable, and never shown: unique per list, shape-checked", () => {
    expect(code).toMatch(/check \(item_key ~ '\^\[a-z0-9_\]\{1,60\}\$'\)/);
    expect(code).toMatch(/constraint admin_cert_packet_template_one_key_per_kind unique \(kind, item_key\)/);
    expect(code).toMatch(/check \(kind in \('new_certificate', 'renewal'\)\)/);
    expect(code).toMatch(/new\.item_key\s+:= v_key;/);
    expect(code).toMatch(/\(new\.id, new\.kind, new\.item_key, new\.created_at\) is distinct from \(old\.id, old\.kind, old\.item_key, old\.created_at\)/);
  });

  it("the trigger functions are SECURITY INVOKER with no grants", () => {
    expect(code).not.toMatch(/security definer/i);
    for (const f of ["admin_cert_file_stamp", "admin_cert_file_replace_only", "admin_cert_packet_template_stamp"]) {
      expect(code).toMatch(new RegExp(`revoke all on function public\\.${f}\\(\\) from public, anon, authenticated;`));
    }
  });
});

describe("docs and checklist migration: the seed is the app's own list", () => {
  const KIND = { new: "new_certificate", renewal: "renewal" };
  const seedBlock = code.slice(code.indexOf("insert into public.admin_cert_packet_template"), code.indexOf("on conflict"));
  const seed = [...seedBlock.matchAll(/\('(\w+)', '(\w+)', '((?:[^']|'')*)', (\d+)\)/g)]
    .map((m) => ({ kind: m[1], key: m[2], label: m[3].replace(/''/g, "'"), order: Number(m[4]) }));

  it("has exactly the items of PACKET_LISTS: same list, key, label and order (10, 20, 30 ...)", () => {
    const expected = Object.entries(PACKET_LISTS).flatMap(([list, def]) =>
      def.items.map((i, idx) => ({ kind: KIND[list], key: i.key, label: i.label, order: (idx + 1) * 10 })));
    expect(seed).toEqual(expected);
    expect(seed.length).toBe(12);
  });

  it("keeps the stored tick keys valid: '<list>:<key>' for every seeded item points at the same item", () => {
    for (const s of seed) {
      const list = Object.keys(KIND).find((k) => KIND[k] === s.kind);
      expect(packetStorageKey(list, s.key)).toBe(`${list}:${s.key}`);
    }
    expect(seed.filter((s) => s.key === "fee_check").map((s) => s.kind).sort()).toEqual(["new_certificate", "renewal"]);
  });

  it("is idempotent: on conflict do nothing", () => {
    expect(code).toMatch(/on conflict \(kind, item_key\) do nothing;/);
  });
});

describe("rollback file", () => {
  it("lives outside supabase/migrations and stops while a non-certificate or removed document exists", () => {
    expect(fs.existsSync(path.join(migDir, rbFile))).toBe(false);
    expect(rollback).toMatch(/kind <> 'certificate' or removed_at is not null/);
    expect(rollback).toMatch(/raise exception/);
  });

  it("restores the two trigger functions exactly as the files migration created them", () => {
    const body = (text, name) => {
      const start = text.indexOf(`create or replace function public.${name}()`);
      const end = text.indexOf("$$;", start) + 3;
      return text.slice(start, end).replace(/\s+/g, " ").trim();
    };
    for (const f of ["admin_cert_file_stamp", "admin_cert_file_replace_only"]) {
      expect(body(rollback, f)).toBe(body(filesSql, f));
    }
  });

  it("restores the policies and the one-current index, then drops the new columns and the template", () => {
    expect(rollback).toMatch(/alter policy admin_cert_file_select on public\.admin_cert_file\s+using \(\(select public\.is_admin_cert_access\(\)\)\);/);
    expect(rollback).toMatch(/create unique index admin_cert_file_one_current_per_certificate on public\.admin_cert_file \(certificate_id\) where is_current;/);
    expect(rollback).toMatch(/drop table if exists public\.admin_cert_packet_template;/);
    expect(rollback.indexOf("alter policy admin_cert_file_select")).toBeLessThan(rollback.indexOf("drop column if exists removed_at"));
  });
});
