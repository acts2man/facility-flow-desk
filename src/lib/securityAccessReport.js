// Access report for access reviews: who can sign in, with what roles, whether they use two-step sign-in,
// and which database roles bypass row security. Data comes from security_access_report() (security seats only;
// migration 20261215235300_security_records_and_logging.sql). This file only shapes it for the screen and CSV.
import { supabase } from "@/lib/supabaseClient";

export async function fetchAccessReport() {
  const { data, error } = await supabase.rpc("security_access_report");
  if (error) throw error;
  return normalizeAccessReport(data);
}

export function normalizeAccessReport(data) {
  const logins = Array.isArray(data?.logins) ? data.logins : [];
  const databaseRoles = Array.isArray(data?.database_roles) ? data.database_roles : [];
  return { generatedAt: data?.generated_at || null, logins, databaseRoles };
}

export function summarizeAccessReport({ logins }) {
  const active = logins.filter((l) => l.is_active);
  const elevated = active.filter((l) => l.elevated);
  return {
    active: active.length,
    elevated: elevated.length,
    activeWithoutTwoStep: active.filter((l) => !l.two_step_enrolled).length,
    inactiveNotBanned: logins.filter((l) => !l.is_active && !(l.banned_until && new Date(l.banned_until) > new Date())).length,
  };
}

function csvCell(v) {
  const s = v == null ? "" : Array.isArray(v) ? v.join("; ") : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const ACCESS_REPORT_COLUMNS = [
  ["email", "Email"], ["name", "Name"], ["is_active", "Active"], ["elevated", "Elevated access"],
  ["functional_role", "Role"], ["additional_roles", "Additional roles"], ["platform_role", "Platform role"],
  ["is_admin", "Admin flag"], ["tab_access", "Tab grants"], ["two_step_enrolled", "Two-step enrolled"],
  ["banned_until", "Locked until"], ["last_sign_in_at", "Last sign-in"], ["created_at", "Created"],
];

export function accessReportCsv(report) {
  const rows = [ACCESS_REPORT_COLUMNS.map(([, h]) => h).join(",")];
  for (const l of report.logins) rows.push(ACCESS_REPORT_COLUMNS.map(([k]) => csvCell(l[k])).join(","));
  rows.push("");
  rows.push("Database role,Superuser,Bypasses row security,Can log in");
  for (const r of report.databaseRoles) {
    rows.push([r.role, r.superuser, r.bypasses_row_security, r.can_login].map(csvCell).join(","));
  }
  return rows.join("\n");
}
