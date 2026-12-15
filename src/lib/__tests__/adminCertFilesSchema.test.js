import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Administrator Certificates: certificate files (database part). The BEHAVIOUR is proven on a throwaway Postgres
// (supabase/tests/admin_cert_files/run_local.sh, mutate_local.sh) and, rolled back, on live (PROOF_RESULT.txt). These tests
// pin what those proofs cannot: the shape of the committed migration text.
const root = path.resolve(__dirname, "../../..");
const migDir = path.join(root, "supabase/migrations");
const migFile = fs.readdirSync(migDir).find((f) => f.endsWith("_admin_certificate_files.sql"));
const sql = fs.readFileSync(path.join(migDir, migFile), "utf8");
const code = sql.replace(/--.*$/gm, ""); // ignore comments
const noStrings = code.replace(/'(?:[^']|'')*'/g, "''");
const BUCKET = "admin-certificate-files";

const tablePolicies = [...code.matchAll(/create policy (\w+) on public\.(\w+)\s+for (\w+) to (\w+)([\s\S]*?);/gi)]
  .map((m) => ({ name: m[1], table: m[2], cmd: m[3].toLowerCase(), role: m[4], body: m[5] }));
const storagePolicies = [...code.matchAll(/create policy "(\w+)" on storage\.objects\s+for (\w+) to (\w+)([\s\S]*?);/gi)]
  .map((m) => ({ name: m[1], cmd: m[2].toLowerCase(), role: m[3], body: m[4] }));

describe("certificate files migration: version and scope", () => {
  it("is later than the live ledger max read on 2026-12-13 (re-check right before merging)", () => {
    expect(migFile.split("_")[0] > "20261212194700").toBe(true);
  });

  it("is later than the migration that created the certificate tables and their gate", () => {
    const base = fs.readdirSync(migDir).find((f) => f.endsWith("_admin_certificates_tables.sql"));
    expect(base).toBeTruthy();
    expect(migFile > base).toBe(true);
    expect(code).toMatch(/to_regclass\('public\.admin_certificate'\) is null or to_regprocedure\('public\.is_admin_cert_access\(\)'\) is null/);
  });

  it("creates exactly one table and alters no existing table", () => {
    expect([...code.matchAll(/create table (?:if not exists )?public\.(\w+)/gi)].map((m) => m[1])).toEqual(["admin_cert_file"]);
    expect([...code.matchAll(/alter table (?:only )?(?:if exists )?public\.(\w+)/gi)].map((m) => m[1])).toEqual(["admin_cert_file"]);
  });

  it("leaves admin_certificate.certificate_file_url alone: no statement names the column or changes admin_certificate", () => {
    expect(code).not.toMatch(/certificate_file_url/);
    expect(noStrings).not.toMatch(/\b(update|insert\s+into|comment\s+on\s+(table|column))\s+public\.admin_certificate\b/i);
    // the only reference to admin_certificate in a statement is the foreign key
    expect([...noStrings.matchAll(/public\.admin_certificate\b(?!_)/gi)].length).toBe(1);
    expect(code).toMatch(/certificate_id\s+uuid not null references public\.admin_certificate\(id\) on delete restrict,/);
  });

  it("does not redefine the gate, and does not touch the public bucket, the PIN files, staff documents or any facility table", () => {
    expect(code).not.toMatch(/create (or replace )?function public\.is_admin_cert_access/i);
    expect(code).not.toMatch(/care-home-files|care_home_file|staff_sensitive_document|staff-sensitive|resident-sensitive|sensitive_doc|pin_/i);
    expect(noStrings).not.toMatch(/\bfacility\b|\bfacility_\w+/i);
    expect(code).not.toMatch(/\bstaff\b/i);
  });

  it("is additive: nothing is dropped, emptied, removed or retyped; no name, user id or email literal", () => {
    expect(code).not.toMatch(/\bdrop\s+(table|schema|column|type|database|policy|function|trigger|index)\b/i);
    expect(code).not.toMatch(/\btruncate\b|\bdelete\s+from\b|alter column[^;]*\btype\b/i);
    expect(sql).not.toMatch(/\bdrop\s+table\b|\bdelete\s+from\b|\btruncate\b/i); // the release gate reads comments too
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
    expect([...code.matchAll(/insert into ([\w.]+)/gi)].map((m) => m[1])).toEqual(["storage.buckets"]);
  });

  it("creates no cron job, view, extension or SECURITY DEFINER function", () => {
    expect(code).not.toMatch(/cron\.schedule|create\s+(or replace\s+)?view|create extension|security definer/i);
  });
});

describe("certificate files migration: the private bucket", () => {
  const insert = code.match(/insert into storage\.buckets[\s\S]*?;/i)[0];

  it("creates only the admin-certificate-files bucket: private, 10 MB, PDF / PNG / JPEG", () => {
    expect([...code.matchAll(/insert into storage\.buckets/gi)].length).toBe(1);
    expect(insert).toMatch(/\(id, name, public, file_size_limit, allowed_mime_types\)/);
    expect(insert).toContain(`values ('${BUCKET}', '${BUCKET}', false, 10485760, array['application/pdf', 'image/png', 'image/jpeg'])`);
    expect(10 * 1024 * 1024).toBe(10485760);
  });

  it("stays private even if the bucket row already exists, and never sets public = true", () => {
    expect(insert).toMatch(/on conflict \(id\) do update\s+set public = false,/i);
    expect(code).not.toMatch(/public\s*=\s*true/i);
    expect(code).not.toMatch(/update\s+storage\.buckets/i);
  });

  it("names no other bucket anywhere in a statement", () => {
    const named = [...code.matchAll(/bucket_id\s*=\s*'([^']+)'/gi)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(0);
    expect(new Set(named)).toEqual(new Set([BUCKET]));
  });
});

describe("certificate files migration: storage policies", () => {
  it("has exactly one SELECT and one INSERT policy on storage.objects, and no UPDATE, DELETE or ALL policy", () => {
    expect(storagePolicies.map((p) => p.cmd).sort()).toEqual(["insert", "select"]);
    expect([...code.matchAll(/\bon storage\.objects\b/gi)].length).toBe(2);
  });

  it("both are for authenticated only, permissive, limited to the bucket AND the gate", () => {
    for (const p of storagePolicies) {
      expect(p.role).toBe("authenticated");
      expect(p.body).toMatch(new RegExp(`\\(bucket_id = '${BUCKET}' and \\(select public\\.is_admin_cert_access\\(\\)\\)\\)`));
      expect(p.body).not.toMatch(/\bor\b/i);
      expect(p.body).not.toMatch(/\(\s*true\s*\)/i);
    }
    expect(code).not.toMatch(/as restrictive/i);
    expect(storagePolicies.find((p) => p.cmd === "select").body).toMatch(/^\s*using \(/);
    expect(storagePolicies.find((p) => p.cmd === "insert").body).toMatch(/^\s*with check \(/);
  });

  it("gives anon and PUBLIC nothing on storage or on the table", () => {
    expect(code).not.toMatch(/\bto\s+(anon|public)\b/i);
    expect(code).not.toMatch(/\bgrant\b[^;]*\bon\s+storage\./i);
  });
});

describe("certificate files migration: the history table", () => {
  const table = code.match(/create table public\.admin_cert_file \(([\s\S]*?)\n\);/i)[1];

  it("has the decided columns", () => {
    expect(table).toMatch(/certificate_id\s+uuid not null references public\.admin_certificate\(id\)/);
    expect(table).toMatch(/storage_path\s+text not null,/);
    expect(table).toMatch(/file_name\s+text not null/);
    expect(table).toMatch(/mime_type\s+text not null check \(mime_type in \('application\/pdf', 'image\/png', 'image\/jpeg'\)\)/);
    expect(table).toMatch(/size_bytes\s+bigint not null check \(size_bytes > 0 and size_bytes <= 10485760\)/);
    expect(table).toMatch(/uploaded_by\s+uuid,/);
    expect(table).toMatch(/uploaded_at\s+timestamptz not null default now\(\)/);
    expect(table).toMatch(/is_current\s+boolean not null default true/);
    expect(table).toMatch(/replaced_at\s+timestamptz,/);
    expect(table).not.toMatch(/\b(url|link|password|secret|pin)\w*\s+(text|varchar)/i); // a path is stored, never a link
  });

  it("allows one CURRENT file per certificate (partial unique index) and ties current / replaced together", () => {
    expect(code).toMatch(/create unique index admin_cert_file_one_current_per_certificate on public\.admin_cert_file \(certificate_id\) where is_current;/);
    expect(table).toMatch(/constraint admin_cert_file_current_or_replaced check \(is_current = \(replaced_at is null\)\)/);
  });

  it("keeps a file inside its own certificate's folder and never stores the same object twice", () => {
    expect(table).toMatch(/constraint admin_cert_file_storage_path_uniq unique \(storage_path\)/);
    expect(table).toMatch(/check \(length\(storage_path\) > 37 and left\(storage_path, 37\) = certificate_id::text \|\| '\/'\)/);
    expect("00000000-0000-0000-0000-000000000000/".length).toBe(37);
  });

  it("row security ON; everything revoked; authenticated gets select, insert and a two-column update only", () => {
    expect(code).toMatch(/alter table public\.admin_cert_file enable row level security;/);
    expect(code).toMatch(/revoke all on public\.admin_cert_file from public, anon, authenticated;/);
    const grants = [...code.matchAll(/grant ([^;]+?) on public\.admin_cert_file to (\w+);/gi)].map((m) => [m[1].replace(/\s+/g, " ").trim(), m[2]]);
    expect(grants).toEqual([["select, insert", "authenticated"], ["update (is_current, replaced_at)", "authenticated"]]);
    expect(code).not.toMatch(/\bgrant\s+[^;]*\b(delete|truncate|references|trigger|all)\b[^;]*\bon public\.admin_cert_file/i);
    expect(code).not.toMatch(/\bgrant\s+update\s+on\b/i); // never a whole-row update
  });

  it("has one policy each for select, insert and update, all for authenticated and gated; no delete policy; none open", () => {
    expect(tablePolicies.map((p) => `${p.table}:${p.cmd}`).sort()).toEqual(["admin_cert_file:insert", "admin_cert_file:select", "admin_cert_file:update"]);
    for (const p of tablePolicies) {
      expect(p.role).toBe("authenticated");
      expect(p.body).toContain("(select public.is_admin_cert_access())");
      expect(p.body).not.toMatch(/using\s*\(\s*true\s*\)|with check\s*\(\s*true\s*\)/i);
      expect(p.name).not.toMatch(/authenticated_all/i);
    }
    const upd = tablePolicies.find((p) => p.cmd === "update").body;
    expect(upd).toMatch(/using \(\(select public\.is_admin_cert_access\(\)\)\) with check \(\(select public\.is_admin_cert_access\(\)\)\)/);
  });

  it("stamps the uploader and time in the database and makes a signed-in insert the current file", () => {
    const fn = code.match(/create or replace function public\.admin_cert_file_stamp\(\)[\s\S]*?\$\$;/i)[0];
    expect(fn).toMatch(/if auth\.uid\(\) is not null then/);
    expect(fn).toMatch(/new\.uploaded_by := public\.effective_actor_uuid\(auth\.uid\(\)\);/);
    expect(fn).toMatch(/new\.uploaded_at := now\(\);/);
    expect(fn).toMatch(/new\.is_current\s+:= true;/);
    expect(fn).toMatch(/new\.replaced_at := null;/);
    expect(code).toMatch(/create trigger admin_cert_file_stamp before insert on public\.admin_cert_file\s+for each row execute function public\.admin_cert_file_stamp\(\);/);
    expect(code).toMatch(/revoke all on function public\.admin_cert_file_stamp\(\) from public, anon, authenticated;/);
  });

  it("lets a signed-in login only mark a current file replaced: no other column, no bringing it back, time from the database", () => {
    const fn = code.match(/create or replace function public\.admin_cert_file_replace_only\(\)[\s\S]*?\$\$;/i)[0];
    for (const col of ["id", "certificate_id", "storage_path", "file_name", "mime_type", "size_bytes", "uploaded_by", "uploaded_at"]) {
      expect(fn).toContain(`new.${col}`);
      expect(fn).toContain(`old.${col}`);
    }
    expect(fn).toMatch(/is distinct from/);
    expect(fn).toMatch(/if not old\.is_current or new\.is_current is not false then/);
    expect((fn.match(/errcode = '42501'/g) || []).length).toBe(2);
    expect(fn).toMatch(/new\.replaced_at := now\(\);/);
    expect(code).toMatch(/create trigger admin_cert_file_replace_only before update on public\.admin_cert_file\s+for each row execute function public\.admin_cert_file_replace_only\(\);/);
    expect(code).toMatch(/revoke all on function public\.admin_cert_file_replace_only\(\) from public, anon, authenticated;/);
  });
});

describe("certificate files: proof files and rollback", () => {
  const dir = path.join(root, "supabase/tests/admin_cert_files");

  it("ships the proof template, the assembler, the counts query, the local fixture and the two local scripts", () => {
    for (const f of ["01_live_rolled_back_proof.sql.in", "assemble.py", "counts.sql", "00_fixture_storage.sql", "run_local.sh", "mutate_local.sh"]) {
      expect(fs.existsSync(path.join(dir, f))).toBe(true);
    }
  });

  it("the proof batch is BEGIN ... ROLLBACK around a block that always raises, and never commits", () => {
    const tpl = fs.readFileSync(path.join(dir, "01_live_rolled_back_proof.sql.in"), "utf8");
    const body = tpl.replace(/^--.*$/gm, "");
    expect(tpl.match(/-- @@MIGRATION@@/g).length).toBe(1);
    expect(body.trimStart().startsWith("begin;")).toBe(true);
    expect(body.trimEnd().endsWith("rollback;")).toBe(true);
    expect(body).toMatch(/raise exception E'DRY RUN \(rolled back, nothing persisted\)/);
    // "on commit drop" (temp tables) is the only place the word may appear: there is no COMMIT statement
    expect(body.replace(/\bon commit drop\b/gi, "")).not.toMatch(/\bcommit\b/i);
    expect(tpl).toContain("@@SHA256@@");
  });

  it("the counts query only reads", () => {
    const counts = fs.readFileSync(path.join(dir, "counts.sql"), "utf8").replace(/--.*$/gm, "");
    expect(counts).not.toMatch(/\b(insert|update|delete|create|alter|drop|truncate|grant|revoke|commit|do)\b/i);
    expect(counts.trimStart().toLowerCase().startsWith("select")).toBe(true);
  });

  it("the proof, fixture and scripts carry no user id and no email address", () => {
    for (const f of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(text).not.toMatch(/[a-z0-9._-]+@[a-z0-9-]+\.[a-z]{2,}/i);
    }
  });

  it("has a rollback file kept outside supabase/migrations that removes the policies, the table and the trigger functions only", () => {
    const name = `${migFile.split("_")[0]}_rollback_admin_certificate_files.sql`;
    const file = path.join(root, "supabase/rollbacks", name);
    expect(fs.existsSync(file)).toBe(true);
    const rb = fs.readFileSync(file, "utf8").replace(/--.*$/gm, "");
    expect(rb).toMatch(/drop policy if exists "admin_certificate_files_insert" on storage\.objects;/);
    expect(rb).toMatch(/drop policy if exists "admin_certificate_files_select" on storage\.objects;/);
    expect(rb).toMatch(/drop table if exists public\.admin_cert_file;/);
    expect([...rb.matchAll(/drop table if exists public\.(\w+)/gi)].map((m) => m[1])).toEqual(["admin_cert_file"]);
    expect([...rb.matchAll(/drop function if exists public\.(\w+)/gi)].map((m) => m[1]).sort()).toEqual(["admin_cert_file_replace_only", "admin_cert_file_stamp"]);
    expect(rb).not.toMatch(/is_admin_cert_access|certificate_file_url|storage\.buckets|care-home-files/);
  });
});
