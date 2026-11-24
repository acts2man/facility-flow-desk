import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { APP_CONFIG_WRITE_ROLES, canWriteAppConfig } from "@/lib/appConfigAccess";

const root = path.resolve(__dirname, "../../..");
const migDir = path.join(root, "supabase/migrations");
const migFile = fs.readdirSync(migDir).find((f) => f.endsWith("_app_config_write_gate.sql"));
const sql = fs.readFileSync(path.join(migDir, migFile), "utf8");
const code = sql.replace(/--.*$/gm, ""); // ignore comments

describe("app_config write gate: client twin", () => {
  it("lists exactly the roles the SQL function allows", () => {
    const m = code.match(/fa\.assigned_role in \(([^)]*)\)/);
    const sqlRoles = m[1].split(",").map((s) => s.trim().replace(/'/g, "")).sort();
    expect([...APP_CONFIG_WRITE_ROLES].sort()).toEqual(sqlRoles);
  });

  it("allows executive_director and app_manager only", () => {
    expect(canWriteAppConfig("executive_director")).toBe(true);
    expect(canWriteAppConfig("app_manager")).toBe(true);
    for (const r of ["office_manager", "compliance_manager", "it_department", "accounting_manager", "home_director", "caregiver", "admin", "", null, undefined]) {
      expect(canWriteAppConfig(r)).toBe(false);
    }
  });
});

describe("app_config write gate: the migration", () => {
  it("never touches a row: no INSERT, UPDATE or DELETE statement against app_config", () => {
    expect(code).not.toMatch(/\binsert\s+into\b/i);
    expect(code).not.toMatch(/\bupdate\s+public\.app_config\b/i);
    expect(code).not.toMatch(/\bdelete\s+from\b/i);
    expect(code).not.toMatch(/\btruncate\s+(table\s+)?public\.app_config\b/i);
  });

  it("only changes app_config and its own function", () => {
    const tables = new Set([...code.matchAll(/\b(?:on|alter table)\s+public\.([a-z_]+)/gi)].map((m) => m[1]));
    expect([...tables].filter((t) => t !== "app_config" && t !== "user_profile" && t !== "functional_assignment")).toEqual([]);
    expect(code).not.toMatch(/alter table public\.(?!app_config)/i);
  });

  it("leaves reads open and gates all three writes on the one function", () => {
    expect(code).toMatch(/create policy app_config_read\s+on public\.app_config for select to authenticated using \(true\)/);
    for (const op of ["insert", "update", "delete"]) {
      expect(code).toMatch(new RegExp(`create policy app_config_${op}\\b[\\s\\S]*?public\\.can_write_app_config\\(\\)`));
    }
    expect(code).toMatch(/drop policy if exists authenticated_all/);
  });

  it("revokes TRUNCATE (RLS cannot stop it) and keeps the definer function away from anon", () => {
    expect(code).toMatch(/revoke truncate, references, trigger on public\.app_config from anon, authenticated/);
    expect(code).toMatch(/revoke all on function public\.can_write_app_config\(\) from public, anon/);
  });
});

describe("app_config write gate: the screen", () => {
  const card = fs.readFileSync(path.join(root, "src/components/tasks/TaskRoutingConfigCard.jsx"), "utf8");
  it("is read-only unless canWriteAppConfig", () => {
    expect(card).toMatch(/canWriteAppConfig\(functionalRole\)/);
    expect(card).toMatch(/disabled=\{!canWrite\}/);
    expect(card).toMatch(/disabled=\{!canWrite \|\| !dirty/);
  });
});

describe("app_config write gate: nobody else writes app_config", () => {
  // The search that justified the policy. If a new writer appears, this fails and the gate must be revisited.
  const walk = (d, out = []) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (["node_modules", "__tests__", ".git"].includes(e.name)) continue;
      const p = path.join(d, e.name);
      e.isDirectory() ? walk(p, out) : /\.(js|jsx|ts|tsx)$/.test(e.name) && out.push(p);
    }
    return out;
  };
  it("only TaskRoutingConfigCard writes app_config from src/ and supabase/functions/", () => {
    const writers = [...walk(path.join(root, "src")), ...walk(path.join(root, "supabase/functions"))].filter((f) => {
      const t = fs.readFileSync(f, "utf8");
      return (
        /from\(\s*["']app_config["']\s*\)\s*\.\s*(insert|update|upsert|delete)/.test(t) ||
        /from\(\s*["']app_config["']\s*\)\s*\n\s*\.(insert|update|upsert|delete)/.test(t) ||
        /AppConfig\s*\.\s*(create|update|delete|bulkCreate|upsert)/.test(t)
      );
    }).map((f) => path.relative(root, f));
    expect(writers).toEqual(["src/components/tasks/TaskRoutingConfigCard.jsx"]);
  });
});
