import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Administrator Certificates, part 1 (database only). The BEHAVIOUR is proven on a throwaway Postgres and, rolled back, on live by
// supabase/tests/admin_certificates/. These tests pin what those proofs cannot: the shape of the committed migration text.
const root = path.resolve(__dirname, "../../..");
const migDir = path.join(root, "supabase/migrations");
const migFile = fs.readdirSync(migDir).find((f) => f.endsWith("_admin_certificates_tables.sql"));
const sql = fs.readFileSync(path.join(migDir, migFile), "utf8");
const code = sql.replace(/--.*$/gm, ""); // ignore comments

const TABLES = [
  "admin_cert_person", "admin_certificate", "admin_cert_home", "admin_cert_session",
  "admin_cert_packet_item", "admin_cert_update", "admin_cert_settings",
];
// The five seats that open the Workforce tab (owner decision 2026-12-12): primary functional role only.
const FIVE = ["app_manager", "compliance_manager", "executive_director", "home_director", "office_manager"];

const policies = [...code.matchAll(/create policy (\w+) on public\.(\w+)\s+for (\w+) to (\w+)([\s\S]*?);/gi)]
  .map((m) => ({ name: m[1], table: m[2], cmd: m[3].toLowerCase(), role: m[4], body: m[5] }));

describe("admin certificates migration: locked when created", () => {
  it("is later than the live ledger max read on 2026-12-12 (re-check right before merging)", () => {
    expect(migFile.split("_")[0] > "20261212121000").toBe(true);
  });

  it("creates exactly the seven tables, each with row security ON", () => {
    const created = [...code.matchAll(/create table public\.(\w+)/gi)].map((m) => m[1]).sort();
    expect(created).toEqual([...TABLES].sort());
    for (const t of TABLES) expect(code).toMatch(new RegExp(`alter table public\\.${t}\\s+enable row level security`, "i"));
  });

  it("revokes everything from public, anon and authenticated, then grants only what each table needs", () => {
    const revoke = code.match(/revoke all on ([\s\S]*?)\s+from public, anon, authenticated;/i);
    expect(revoke).toBeTruthy();
    for (const t of TABLES) expect(revoke[1]).toContain(`public.${t}`);
    const grants = Object.fromEntries([...code.matchAll(/grant ([a-z, ]+?)\s+on public\.(admin_\w+)\s+to authenticated;/gi)].map((m) => [m[2], m[1].replace(/\s+/g, "")]));
    expect(grants).toEqual({
      admin_cert_person: "select,insert,update",
      admin_certificate: "select,insert,update",
      admin_cert_home: "select,insert,update,delete",
      admin_cert_session: "select,insert,update,delete",
      admin_cert_packet_item: "select,insert,update,delete",
      admin_cert_update: "select,insert", // append-only log
      admin_cert_settings: "select,update", // one row
    });
    expect(code).not.toMatch(/\bgrant\b[^;]*\bto\s+(anon|public)\b/i);
    expect(code).not.toMatch(/\bgrant\s+[^;]*\b(truncate|references|trigger)\b[^;]*\bon\b/i);
  });

  it("has one policy per command, every one for authenticated and gated by is_admin_cert_access() (never open)", () => {
    expect(policies.length).toBe(22); // person 3, certificate 3, home 4, session 4, packet item 4, update 2, settings 2
    for (const p of policies) {
      expect(p.role).toBe("authenticated");
      expect(p.body).toContain("is_admin_cert_access()");
      expect(p.body).not.toMatch(/using\s*\(\s*true\s*\)|with check\s*\(\s*true\s*\)/i);
      expect(p.name).not.toMatch(/authenticated_all/i);
      expect(p.cmd).not.toBe("all");
    }
    const byTable = (t) => policies.filter((p) => p.table === t).map((p) => p.cmd).sort();
    expect(byTable("admin_cert_person")).toEqual(["insert", "select", "update"]);
    expect(byTable("admin_certificate")).toEqual(["insert", "select", "update"]);
    for (const t of ["admin_cert_home", "admin_cert_session", "admin_cert_packet_item"]) expect(byTable(t)).toEqual(["delete", "insert", "select", "update"]);
    expect(byTable("admin_cert_update")).toEqual(["insert", "select"]);
    expect(byTable("admin_cert_settings")).toEqual(["select", "update"]);
  });

  it("the gate is the five Workforce seats, by PRIMARY role, active logins only", () => {
    const fn = code.match(/create or replace function public\.is_admin_cert_access\(\)[\s\S]*?\$\$;/i)[0];
    const roles = [...fn.match(/assigned_role in \(([\s\S]*?)\)/i)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
    expect(roles).toEqual(FIVE);
    expect(fn).toMatch(/up\.is_active/);
    expect(fn).toMatch(/up\.id = auth\.uid\(\)/);
    expect(fn).toMatch(/security definer/i);
    expect(fn).not.toMatch(/additional_roles|tab_access|\bis_admin\b|role = 'admin'/i);
    expect(code).toMatch(/revoke all on function public\.is_admin_cert_access\(\) from public, anon;/i);
  });

  it("is the same five-role list as the existing is_facility_licensing_access() on main", () => {
    const files = fs.readdirSync(migDir).filter((f) => f < migFile && fs.readFileSync(path.join(migDir, f), "utf8").includes("function public.is_facility_licensing_access"));
    const newest = fs.readFileSync(path.join(migDir, files.sort().at(-1)), "utf8");
    const fn = newest.match(/create or replace function public\.is_facility_licensing_access\(\)[\s\S]*?\$\$;/i)[0];
    const roles = [...fn.match(/assigned_role in \(([\s\S]*?)\)/i)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
    expect(roles).toEqual(FIVE);
  });
});

describe("admin certificates migration: the model", () => {
  it("person: legal_name required, staff / login links nullable, no portal password or PIN column anywhere", () => {
    const person = code.match(/create table public\.admin_cert_person \(([\s\S]*?)\n\);/i)[1];
    expect(person).toMatch(/legal_name\s+text not null/i);
    expect(person).toMatch(/staff_id\s+uuid references public\.staff\(id\)/i);
    expect(person).toMatch(/user_profile_id\s+uuid references public\.user_profile\(id\)/i);
    expect(person).not.toMatch(/staff_id[^\n]*not null/i);
    expect(person).not.toMatch(/user_profile_id[^\n]*not null/i);
    expect(code).not.toMatch(/\b\w*(password|passwd|passcode|secret|pin_code|pin_hash|credential|login_id|username)\w*\s+(text|varchar|bytea|jsonb)/i);
  });

  it("certificate stage is the ten decided values, and nothing else", () => {
    const stage = code.match(/stage\s+text not null default 'not_started'\s+check \(stage in \(([\s\S]*?)\)\),/i)[1];
    expect([...stage.matchAll(/'(\w+)'/g)].map((m) => m[1])).toEqual([
      "not_started", "training", "exam_scheduled", "exam_passed_mailing_docs", "submitted_to_acb",
      "active", "renewal_window", "renewal_submitted", "expired", "blocked",
    ]);
  });

  it("session kinds and statuses are the decided values; start_at is an absolute instant", () => {
    expect(code).toMatch(/kind\s+text not null check \(kind in \('training_class', 'exam_attempt_1', 'exam_attempt_2', 'exam_attempt_3'\)\)/);
    expect(code).toMatch(/status\s+text not null default 'booked' check \(status in \('booked', 'done', 'cancelled', 'moved'\)\)/);
    expect(code).toMatch(/start_at\s+timestamptz not null/);
  });

  it("settings: one row (id = 1) with the decided numbers 180 / 90 / 60 / 30 and a 300.00 late fee", () => {
    const s = code.match(/create table public\.admin_cert_settings \(([\s\S]*?)\n\);/i)[1];
    expect(s).toMatch(/id\s+smallint primary key default 1 check \(id = 1\)/);
    for (const [col, v] of [["heads_up_days", 180], ["window_days", 90], ["due_days", 60], ["escalate_days", 30]]) expect(s).toMatch(new RegExp(`${col}\\s+integer not null default ${v}\\b`));
    expect(s).toMatch(/late_fee_amount\s+numeric\(10, 2\) not null default 300/);
    expect(code).toMatch(/insert into public\.admin_cert_settings \(id\) values \(1\);/);
  });

  it("the update log stamps its author and time in the database", () => {
    expect(code).toMatch(/effective_actor_uuid\(auth\.uid\(\)\)/);
    expect(code).toMatch(/create trigger admin_cert_update_stamp before insert on public\.admin_cert_update/i);
  });

  it("the administrator on record lives on admin_cert_home: is_on_record boolean not null default false, one true row per home", () => {
    const home = code.match(/create table public\.admin_cert_home \(([\s\S]*?)\n\);/i)[1];
    expect(home).toMatch(/is_on_record\s+boolean not null default false/);
    expect(code).toMatch(/create unique index admin_cert_home_one_on_record_per_facility on public\.admin_cert_home \(facility_id\) where is_on_record;/);
    // nothing in the file inserts or flips the flag: every row starts blank (false)
    expect(code).not.toMatch(/is_on_record\s*=\s*true|set\s+is_on_record/i);
  });

  it("does NOT touch facility at all: no ALTER, no column, no policy, trigger, index, grant, insert, update or delete on it", () => {
    // the only mention of facility in any statement is the foreign key column on admin_cert_home
    const noStrings = code.replace(/'(?:[^']|'')*'/g, "''");
    expect(noStrings).not.toMatch(/\balter\s+table\s+(only\s+)?(if\s+exists\s+)?public\.facility\b/i);
    expect(noStrings).not.toMatch(/\bon\s+public\.facility\b/i); // no policy, trigger, index, grant or revoke ON facility
    expect(noStrings).not.toMatch(/\b(update|delete\s+from|insert\s+into|truncate(\s+table)?|comment\s+on\s+(table|column)|drop\s+\w+)\s+public\.facility\b/i);
    expect(noStrings).not.toMatch(/\bpublic\.facility\.\w+/i); // no column reference, e.g. comment on column public.facility.x
    expect(noStrings).not.toMatch(/administrator_on_record|administrator_name|administrator_contact/);
    const refs = [...noStrings.matchAll(/public\.facility\b(?!_)/gi)];
    expect(refs.length).toBe(1);
    expect(code).toMatch(/facility_id\s+uuid not null references public\.facility\(id\) on delete restrict,/);
    // the only existing-schema table anything references is staff / user_profile / facility, and no existing table is altered
    expect([...code.matchAll(/alter table public\.(\w+)/gi)].map((m) => m[1]).filter((t) => !TABLES.includes(t))).toEqual([]);
  });

  it("is create-only: no drop / truncate / delete / retype, no person name, no user id, no email literal", () => {
    expect(code).not.toMatch(/\bdrop\s+(table|schema|column|type|database|policy|function|trigger)\b/i);
    expect(code).not.toMatch(/\btruncate\b|\bdelete\s+from\b|alter column[^;]*\btype\b/i);
    expect(code).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(code).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
    expect([...code.matchAll(/insert into public\.(\w+)/gi)].map((m) => m[1])).toEqual(["admin_cert_settings"]); // the one settings row, no person data
  });

  it("creates no cron job, edge function, storage bucket or view (database tables only)", () => {
    expect(code).not.toMatch(/cron\.schedule|storage\.buckets|create\s+(or replace\s+)?view|create extension/i);
  });
});

describe("admin certificates: the proof files exist and use the committed migration", () => {
  const dir = path.join(root, "supabase/tests/admin_certificates");
  it("ships the fixture model, the rolled-back proof template and the assembler", () => {
    for (const f of ["00_fixture.sql", "01_live_rolled_back_proof.sql.in", "assemble.py"]) expect(fs.existsSync(path.join(dir, f))).toBe(true);
    const tpl = fs.readFileSync(path.join(dir, "01_live_rolled_back_proof.sql.in"), "utf8");
    expect(tpl.match(/-- @@MIGRATION@@/g).length).toBe(1);
    expect(tpl).toMatch(/raise exception E'DRY RUN \(rolled back, nothing persisted\)/);
  });

  it("has a rollback file kept outside supabase/migrations", () => {
    const rb = fs.readdirSync(path.join(root, "supabase/rollbacks")).find((f) => f === `${migFile.split("_")[0]}_rollback_admin_certificates_tables.sql`);
    expect(rb).toBeTruthy();
  });
});
