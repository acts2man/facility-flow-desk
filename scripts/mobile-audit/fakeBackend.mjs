// Fake Supabase backend for screenshot audits. Answers every Supabase request
// the browser makes with made-up rows shaped from the committed schema baseline
// (docs/agent/context/db-baseline.json). No real data, no network to Supabase.
// Used only by scripts/mobile-audit/shoot.mjs; never shipped in the bundle.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/agent/context/db-baseline.json"), "utf8"));
const TABLES = new Map();
for (const t of [...(baseline.tables || []), ...(baseline.views || [])]) {
  if (t?.name && Array.isArray(t.columns)) TABLES.set(t.name, t.columns);
}

export const PROJECT_REF = "ntkmjjfjlipdqxkykrtw";
export const USER_ID = "00000000-0000-4000-8000-000000000001";
export const USER_EMAIL = "audit.user@example.com";

const FIRST = ["Maria", "James", "Linda", "Robert", "Patricia", "Michael", "Barbara", "David", "Susan", "Joseph", "Dorothy", "Thomas"];
const LAST = ["Alvarez", "Nguyen", "Johnson", "Okafor", "Patel", "Kim", "Fischer", "Brooks", "Santos", "Reyes", "Walker", "Chen"];
const STATUS = {
  resident: ["active", "active", "active", "on_hold"],
  lead: ["lead", "pre_assessment", "full_assessment", "facility_tour", "decision"],
  task: ["pending", "in_progress", "submitted", "pending"],
  accounting_invoice: ["open", "overdue", "paid"],
  support_ticket: ["open", "in_progress", "waiting_on_user"],
  collection_case: ["open"], staff: ["active"], facility: ["active"], bed: ["occupied", "occupied", "vacant"],
  assignment: ["active"], billing_profile: ["active"], system_alert: ["open"], communication_thread: ["open"],
};
const ROLES = ["executive_director", "resident_services_coordinator", "accounting_manager", "office_manager", "placement_agent", "home_director", "compliance_manager", "caregiver"];
const MINE = /^(assigned_to|assignee_id|assigned_to_user_id|user_id|owner_id|reviewer_id|requested_by|reporter_id|created_by)$/;

function uuidFor(seed) {
  const h = crypto.createHash("md5").update(String(seed)).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function daysAgo(n) {
  const d = new Date(Date.UTC(2026, 11, 14, 17, 0, 0) - n * 86400000);
  return d;
}

function fakeValue(table, col, i) {
  const n = col.name;
  const t = (col.type || "").toLowerCase();
  const first = FIRST[i % FIRST.length];
  const last = LAST[(i * 5) % LAST.length];
  if (n === "id") return t === "uuid" ? uuidFor(`${table}:${i}`) : i + 1;
  if (MINE.test(n) && i % 2 === 0) return t === "uuid" ? USER_ID : USER_EMAIL;
  if (/_email$/.test(n) && /assigned|user|owner/.test(n) && i % 2 === 0) return USER_EMAIL;
  if (n === "assigned_role") return ROLES[i % ROLES.length];
  if (/due_date|due_at/.test(n)) return daysAgo(4 - i).toISOString().slice(0, t === "date" ? 10 : 24);
  if (t.endsWith("[]") || t.startsWith("_") || t === "array") return [];
  if (t === "boolean" || t === "bool") return /^is_active$|enabled|active$/.test(n) ? true : false;
  if (t === "uuid") return uuidFor(`${n}:${i % 6}`);
  if (t === "date") return daysAgo((i * 3) % 40).toISOString().slice(0, 10);
  if (t.startsWith("timestamp")) return daysAgo((i * 2) % 30).toISOString();
  if (t === "time" || t.startsWith("time ")) return "09:30:00";
  if (t === "jsonb" || t === "json") return null;
  if (t === "numeric" || t.startsWith("numeric") || t === "real" || t.startsWith("double")) {
    if (/rate|amount|total|balance|price|fee|cost|paid|due|gross|net/.test(n)) return Math.round((850 + i * 437.5) % 6200 * 100) / 100;
    return (i % 9) + 1;
  }
  if (t === "integer" || t === "bigint" || t === "smallint") return (i % 9) + 1;
  // text
  if (n === "first_name" || n === "resident_first_name") return first;
  if (n === "last_name" || n === "resident_last_name") return last;
  if (/full_name|^name$|display_name|resident_name|contact_name|staff_name|payer_name|vendor_name|legal_name/.test(n)) {
    if (table === "facility" || table === "care_home") return `#${(i % 30) + 1} ${["Oak Grove", "Maple House", "Willow Creek", "Sunrise Manor", "Cedar Court"][i % 5]}`;
    if (table === "llc") return `${LAST[i % LAST.length]} Care Homes LLC`;
    return `${first} ${last}`;
  }
  if (n === "status") { const opts = STATUS[table] || ["active"]; return opts[i % opts.length]; }
  if (n === "role" && table === "user_profile") return "staff";
  if (/email/.test(n)) return `${first.toLowerCase()}.${last.toLowerCase()}@example.com`;
  if (/phone|fax/.test(n)) return `(916) 555-01${String(10 + (i % 80)).padStart(2, "0")}`;
  if (/address|street/.test(n)) return `${120 + i} Elm Street`;
  if (n === "city") return "Sacramento";
  if (n === "state") return "CA";
  if (/zip/.test(n)) return "95814";
  if (/title|subject/.test(n)) return ["Follow up with family about care plan", "Collect signed admission agreement", "Review October invoice balance", "Schedule PCP appointment", "Confirm MasterCare authorization"][i % 5];
  if (/description|notes?$|body|message|summary|content|reason/.test(n)) return "Spoke with the family this morning. They will send the paperwork by Friday and asked for a call back.";
  if (/number|_no$|code/.test(n)) return `INV-2026-${String(1000 + i)}`;
  if (/url/.test(n)) return null;
  if (n === "priority") return ["high", "normal", "low", "urgent"][i % 4];
  if (/type|category|kind|source|method|stage/.test(n)) return null;
  if (n === "home_number") return String((i % 30) + 1);
  return `Sample ${n.replace(/_/g, " ")}`;
}

function makeRows(table, count, fixed) {
  const cols = TABLES.get(table);
  const rows = [];
  for (let i = 0; i < count; i++) {
    const row = {};
    if (cols) for (const c of cols) row[c.name] = fakeValue(table, c, i);
    else { row.id = uuidFor(`${table}:${i}`); row.name = `Sample ${table} ${i + 1}`; }
    Object.assign(row, fixed);
    rows.push(row);
  }
  return rows;
}

function parseFilters(url) {
  const fixed = {};
  let byId = null;
  for (const [k, v] of url.searchParams) {
    if (["select", "order", "limit", "offset", "or", "and"].includes(k)) continue;
    const m = /^eq\.(.*)$/.exec(v);
    if (m) {
      const val = m[1] === "true" ? true : m[1] === "false" ? false : decodeURIComponent(m[1]);
      fixed[k] = val;
      if (k === "id") byId = val;
    }
  }
  return { fixed, byId };
}

export function profileRow(role) {
  return {
    id: USER_ID, email: USER_EMAIL, first_name: "Avery", last_name: "Morgan", full_name: "Avery Morgan",
    role: ["app_manager", "executive_director"].includes(role) ? "admin" : "staff",
    is_active: true, approval_status: "approved", tab_access: [], departments: ["placement", "accounting", "resident_services", "billing", "admin"],
    mfa_required: false, theme: "light",
  };
}

function b64url(obj) { return Buffer.from(JSON.stringify(obj)).toString("base64url"); }
export function fakeSession() {
  const exp = Math.floor(Date.now() / 1000) + 3600 * 24;
  const access_token = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: USER_ID, email: USER_EMAIL, role: "authenticated", aal: "aal2", amr: [{ method: "totp", timestamp: exp - 100 }], exp, session_id: "audit" })}.c2ln`;
  const user = { id: USER_ID, aud: "authenticated", role: "authenticated", email: USER_EMAIL, app_metadata: {}, user_metadata: {}, factors: [], created_at: "2026-01-01T00:00:00Z" };
  return { access_token, token_type: "bearer", expires_in: 86400, expires_at: exp, refresh_token: "audit-refresh", user };
}

export async function installFakeBackend(page, role, { rows = 8 } = {}) {
  const session = fakeSession();
  await page.addInitScript(([key, value]) => {
    try { localStorage.setItem(key, value); localStorage.setItem("pwa-install-dismissed", String(Date.now())); } catch { /* noop */ }
  }, [`sb-${PROJECT_REF}-auth-token`, JSON.stringify(session)]);

  await page.route(`https://${PROJECT_REF}.supabase.co/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const json = (body, headers = {}) => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*", ...headers }, body: JSON.stringify(body) });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    if (p.startsWith("/auth/v1/user")) return json(session.user);
    if (p.startsWith("/auth/v1/factors")) return json({ all: [], totp: [] });
    if (p.startsWith("/auth/v1/")) return json({});
    if (p.startsWith("/storage/v1/")) return json([]);
    if (p.startsWith("/functions/v1/")) return json({ ok: true, items: [], rows: [] });
    if (p.startsWith("/rest/v1/rpc/")) return json([]);
    if (p.startsWith("/rest/v1/")) {
      const table = p.slice("/rest/v1/".length);
      if (req.method() !== "GET" && req.method() !== "HEAD") return json([]);
      const { fixed, byId } = parseFilters(url);
      const single = (req.headers()["accept"] || "").includes("vnd.pgrst.object");
      let list;
      if (table === "user_profile" && (fixed.id === USER_ID || fixed.email === USER_EMAIL)) list = [profileRow(role)];
      else if (table === "functional_assignment" && fixed.user_email === USER_EMAIL) list = [{ id: uuidFor("fa"), user_email: USER_EMAIL, assigned_role: role, additional_roles: [], is_active: true }];
      else if (table === "user_facility_access" && fixed.user_email === USER_EMAIL) list = makeRows(table, 3, { user_email: USER_EMAIL });
      else list = makeRows(table, byId ? 1 : rows, fixed);
      const limit = Number(url.searchParams.get("limit") || 0);
      if (limit) list = list.slice(0, limit);
      const headers = { "content-range": `0-${Math.max(list.length - 1, 0)}/${list.length}` };
      if (single) return json(list[0] ?? null, headers);
      return json(list, headers);
    }
    return json({});
  });
  // Realtime websocket: let it fail quietly.
}
