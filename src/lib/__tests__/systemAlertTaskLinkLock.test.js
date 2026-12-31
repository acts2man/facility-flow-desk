import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Pins migration 20261215065100_system_alert_task_link_lock.sql: a signed-in login cannot link a system_alert to a task or resolve a
// task-linked alert that is not theirs, because resolve_alert_tasks() cancels the linked task of every resolved alert.
const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const MIG_PATH = "supabase/migrations/20261215065100_system_alert_task_link_lock.sql";
const MIG = read(MIG_PATH);
const SQL = MIG.replace(/--[^\n']*$/gm, ""); // code only: full-line and trailing comments (no string in this file holds "--")

function fnBody(name) {
  const re = new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`, "i");
  const m = SQL.match(re);
  if (!m) throw new Error(`function ${name} not found in migration`);
  return m[0];
}

describe("system_alert task-link lock: migration shape", () => {
  it("is later than the ledger max read on live 2026-12-15 and has a rollback outside migrations/", () => {
    expect(MIG_PATH.match(/(\d{14})_/)[1] > "20261215064000").toBe(true);
    const rb = read("supabase/rollbacks/20261215065100_rollback_system_alert_task_link_lock.sql");
    expect(rb).toMatch(/drop trigger if exists system_alert_task_link_guard on public\.system_alert/);
    expect(rb.indexOf("drop trigger")).toBeLessThan(rb.indexOf("drop function if exists public.system_alert_task_link_guard"));
    expect(rb.indexOf("drop function if exists public.system_alert_task_link_guard")).toBeLessThan(rb.indexOf("drop function if exists public.system_alert_may_resolve_task_alert"));
  });

  it("changes no table, policy or table grant, and does not touch resolve_alert_tasks()", () => {
    expect(SQL).not.toMatch(/create\s+policy|drop\s+policy|alter\s+policy|alter\s+table|create\s+table|grant\s+[^;]*\bon\s+(table\s+)?public\.system_alert\b/i);
    expect(SQL).not.toMatch(/resolve_alert_tasks/);
    expect(SQL).not.toMatch(/\b(delete\s+from|truncate|drop\s+table|drop\s+column)\b/i);
  });

  it("the guard is a SECURITY INVOKER BEFORE INSERT OR UPDATE row trigger that passes through anything but a direct signed-in statement", () => {
    const b = fnBody("system_alert_task_link_guard");
    expect(b).not.toMatch(/security definer/i); // a definer function would hide current_user = 'authenticated'
    expect(b).toMatch(/returns trigger/i);
    expect(b).toMatch(/current_user <> 'authenticated'/);
    expect(b).toMatch(/auth\.uid\(\) is null/);
    expect(b).toMatch(/get diagnostics v_ctx = pg_context/);
    expect(b).toMatch(/position\(E'\\n' in btrim\(v_ctx, E'\\n'\)\) > 0/);
    expect(SQL).toMatch(/create trigger system_alert_task_link_guard\s+before insert or update on public\.system_alert\s+for each row/i);
  });

  it("refuses with 42501 (never a silent skip) for the four rules", () => {
    const b = fnBody("system_alert_task_link_guard");
    expect((b.match(/using errcode = '42501'/g) || []).length).toBe(4);
    expect(b).toMatch(/tg_op = 'INSERT'[\s\S]*new\.task_id is not null/);
    expect(b).toMatch(/new\.task_id is distinct from old\.task_id/);
    expect(b).toMatch(/new\.assigned_role is distinct from old\.assigned_role[\s\S]*new\.notify_roles is distinct from old\.notify_roles[\s\S]*new\.assigned_to_user_id is distinct from old\.assigned_to_user_id/);
    expect(b).toMatch(/old\.task_id is not null/);
    expect(b).toMatch(/new\.resolved_at is not null and new\.resolved_at is distinct from old\.resolved_at/);
    // ownership is judged on the OLD row, so it cannot be changed in the same statement
    expect(b).toMatch(/system_alert_may_resolve_task_alert\(old\.task_id, old\.assigned_role, old\.notify_roles, old\.assigned_to_user_id\)/);
  });

  it("the helper fails closed: coalesce(..., false), the three tests, and no legal / permit / licensing task", () => {
    const h = fnBody("system_alert_may_resolve_task_alert");
    expect(h).toMatch(/security definer/i);
    expect(h).toMatch(/set search_path = public, pg_temp/);
    expect(h).toMatch(/select coalesce\(auth\.uid\(\) is not null/);
    expect(h).toMatch(/\), false\)\s*\$\$/); // an alert addressed to nobody must read "no", never NULL
    expect(h).toMatch(/can_see_task\(t\.assigned_to, t\.assigned_by, t\.reviewer_id, t\.requested_approver_id, t\.escalated_to\)/);
    expect(h).toMatch(/p_assigned_to_user_id = auth\.uid\(\)::text/);
    expect(h).toMatch(/normalize_role\(fa\.assigned_role\) = any \(array\[p_assigned_role\] \|\| coalesce\(p_notify_roles/);
    for (const t of ["legal_case", "permit_item", "licensing_item"]) expect(h).toContain(`'${t}'`);
  });

  it("grants: PUBLIC and anon revoked on both functions; only the helper is executable by authenticated", () => {
    expect(SQL).toMatch(/revoke all on function public\.system_alert_may_resolve_task_alert\(uuid, text, text\[\], text\) from public, anon;/);
    expect(SQL).toMatch(/grant execute on function public\.system_alert_may_resolve_task_alert\(uuid, text, text\[\], text\) to authenticated, service_role;/);
    expect(SQL).toMatch(/revoke all on function public\.system_alert_task_link_guard\(\) from public, anon;/);
    expect(SQL).not.toMatch(/grant execute on function public\.system_alert_task_link_guard/);
  });
});

// ── the writers that must keep working ─────────────────────────────────────────────────────────────────────────────────────
function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) { if (!["node_modules", "__tests__"].includes(e.name)) walk(rel, out); }
    else if (/\.(js|jsx|ts)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(rel);
  }
  return out;
}
function callArgs(src, start) { // text of a call's argument list, by balanced parentheses
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

describe("system_alert task-link lock: no browser writer sends task_id", () => {
  const files = walk("src");
  it("no SystemAlert.create / .update call in src/ carries task_id, assigned_role, notify_roles or assigned_to_user_id changes on an existing alert", () => {
    const offenders = [];
    for (const f of files) {
      const src = read(f);
      for (const m of src.matchAll(/SystemAlert\s*\.\s*(create|update|bulkCreate|upsert)\s*\(/g)) {
        const args = callArgs(src, m.index + m[0].length - 1);
        if (/\btask_id\b/.test(args)) offenders.push(`${f}: task_id in SystemAlert.${m[1]}`);
        if (m[1] === "update" && /\b(assigned_role|notify_roles|assigned_to_user_id)\b/.test(args)) offenders.push(`${f}: re-addresses an alert in SystemAlert.update`);
      }
      for (const m of src.matchAll(/from\(\s*["']system_alert["']\s*\)\s*\.\s*(insert|update|upsert)\s*\(/g)) {
        const args = callArgs(src, m.index + m[0].length - 1);
        if (/\btask_id\b/.test(args)) offenders.push(`${f}: task_id in from("system_alert").${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the writers the migration was checked against are still the writers (a new one must be added to the proof)", () => {
    const writers = files.filter((f) => /SystemAlert\s*\.\s*(create|update)\s*\(|from\(\s*["']system_alert["']\s*\)\s*\.\s*(insert|update)/.test(read(f))).sort();
    expect(writers).toEqual([
      "src/components/alerts/PCPBypassReviewedBanner.jsx",
      "src/components/alerts/RevisedSbaResolveDialog.jsx",
      "src/components/alerts/VerifyNewResidentBanner.jsx",
      "src/components/assessment/PlacementApprovalControls.jsx",
      "src/components/billing/BillingProfileSection.jsx",
      // ResidentEditDialog left this list 2026-12-31: it no longer discharges, and discharge_resident() itself
      // resolves the verify-new-resident alerts (they carry resident_id).
      "src/lib/attendanceAlertEmails.js",
      "src/lib/attendanceAlertsData.js",
      "src/lib/pcpSave.js",
      "src/lib/pcpStatus.js",
      "src/lib/taskAlerts.js",
      "src/lib/taskComments.js",
      "src/pages/ActivationWizard.jsx",
      "src/pages/AlertCenter.jsx",
    ]);
  });

  it("AlertCenter's bulk Clear all counts a refused alert instead of failing the whole clear", () => {
    const src = read("src/pages/AlertCenter.jsx");
    const b = src.slice(src.indexOf("const handleClearAll"), src.indexOf("const handleClearAll") + 3200);
    expect(b).toMatch(/Promise\.allSettled\(toResolve\.map/);
    expect(b).not.toMatch(/Promise\.all\(toResolve/);
    expect(b).toMatch(/left open/);
    expect(b).toMatch(/throw refused\[0\]\.reason/); // nothing cleared: the real error is still shown
  });
});

describe("system_alert task-link lock: the proof files exist and match the migration", () => {
  it("the proof assembler applies THIS migration and the committed proof records a clean result", () => {
    const asm = read("supabase/tests/system_alert_task_link_lock/assemble.py");
    expect(asm).toContain("20261215065100_system_alert_task_link_lock.sql");
    for (const f of ["00_bootstrap.sql", "00_lean.sql", "10_seats_fixtures.sql", "20_probes.sql", "90_final.sql", "95_checks.sql"]) {
      expect(fs.existsSync(path.join(ROOT, "supabase/tests/system_alert_task_link_lock", f))).toBe(true);
    }
    const res = read("supabase/tests/system_alert_task_link_lock/PROOF_RESULT.txt");
    expect(res).toMatch(/245 PASS, 0 FAIL/);
    expect(res).toMatch(/NOT checked/i);
  });
});
