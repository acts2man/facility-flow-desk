// The logins the follow-up proofs use, and the ONE place their "can compose email" expectation comes from: the app's own
// canAccess(role, platformRole, '/communications', additionalRoles, tabAccess). The SQL proofs never copy a role list from the
// migration; they read compose_expectations.sql, which `rlsOpsFollowup.test.js` regenerates from this file (and fails if it is stale):
//   UPDATE_COMPOSE_EXPECTATIONS=1 npx vitest run src/lib/__tests__/rlsOpsFollowup.test.js
//
// fields: key, plat (user_profile.role), prim (functional_assignment.assigned_role, null = none), faRow (a functional_assignment row exists
// even though prim is null), addl (additional_roles), depts (user_profile.departments), tabs (user_profile.tab_access), active,
// synthetic (true = the proof creates the login; false = the shape of a REAL active login on live 2026-11-26, matched by shape).
import { canAccess } from "@/lib/permissions";

const P = (key, o) => ({ key, plat: "user", prim: null, faRow: false, addl: [], depts: [], tabs: [], active: true, synthetic: true, ...o });

export const PERSONAS = [
  // --- real active logins on live 2026-11-26, by shape (roles and grants only; matched by shape, never by name) ---
  P("LIVE:accounting_manager", { prim: "accounting_manager", addl: ["resident_services_coordinator", "placement_agent"], tabs: ["Facilities:care-homes", "Facilities:bed-lease", "Facilities:partner-facilities"], synthetic: false }),
  P("LIVE:app_manager", { plat: "admin", prim: "app_manager", synthetic: false }),
  P("LIVE:compliance_manager", { prim: "compliance_manager", tabs: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"], synthetic: false }),
  P("LIVE:executive_director", { plat: "admin", prim: "executive_director", addl: ["operations", "resident_services_coordinator"], synthetic: false }),
  P("LIVE:office_manager", { prim: "office_manager", addl: ["resident_services_coordinator", "placement_agent", "accounting_manager"], tabs: ["Facilities:bed-lease", "Facilities:care-homes", "Facilities:partner-facilities", "Workforce"], synthetic: false }),
  P("LIVE:placement_agent", { prim: "placement_agent", synthetic: false }),
  // --- primary roles ---
  P("ED", { prim: "executive_director" }),
  P("APP", { prim: "app_manager" }),
  P("OFFICE", { prim: "office_manager" }),
  P("TEAMLEAD", { prim: "compliance_manager", tabs: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"] }),
  P("ACCT", { prim: "accounting_manager", depts: ["accounting"], tabs: ["Facilities:bed-lease"] }),
  P("RSC", { prim: "resident_services_coordinator" }),
  P("PLACE", { prim: "placement_agent", depts: ["placement"] }),
  P("IT", { prim: "it_department" }),
  P("HD", { prim: "home_director" }),
  P("CARE", { prim: "caregiver" }),
  P("HADMIN", { prim: "home_admin" }),
  P("PLATADMIN", { plat: "admin" }),
  P("ACCTDEPT", { prim: "home_director", depts: ["accounting"] }),
  P("TL_ACCT_ROLE", { prim: "compliance_manager", addl: ["accounting_manager"] }),
  P("INACT_ED", { prim: "executive_director", active: false }),
  // --- tab grants ---
  P("HD_COMMS_TAB", { prim: "home_director", tabs: ["Communications"] }),
  P("HD_OTHER_TAB", { prim: "home_director", tabs: ["Residents", "Documents"] }),
  // --- ADDITIONAL roles: only the four allow-list roles count; the four blanket roles give nothing ---
  P("CARE_PLACE_ADDL", { prim: "caregiver", addl: ["placement_agent"] }),
  P("CARE_IT_ADDL", { prim: "caregiver", addl: ["it_department"] }),
  P("HD_ADDL_APP", { prim: "home_director", addl: ["app_manager"] }),
  P("HD_ADDL_ED", { prim: "home_director", addl: ["executive_director"] }),
  P("HD_ADDL_OM", { prim: "home_director", addl: ["office_manager"] }),
  P("HD_ADDL_CM", { prim: "home_director", addl: ["compliance_manager"] }),
  P("HD_ADDL_OPS", { prim: "home_director", addl: ["operations"] }),
  P("HD_ADDL_ALL_BLANKET", { prim: "home_director", addl: ["app_manager", "executive_director", "office_manager", "compliance_manager"] }),
  // --- NO functional role: nothing from additional roles or tab grants (platform admin is the only way in) ---
  P("NOROLE_TAB", { tabs: ["Communications"] }),
  P("NOROLE_ROW_ADDL_TAB", { faRow: true, addl: ["placement_agent", "it_department"], tabs: ["Communications"] }),
  P("NOROLE_USER", {}),
];

export const canComposeFor = (p) => canAccess(p.prim, p.plat, "/communications", p.addl, p.tabs);

const q = (s) => (s === null ? "null" : `'${String(s).replace(/'/g, "''")}'`);
const j = (a) => `'${JSON.stringify(a)}'`;

export function composeExpectationsSql() {
  const rows = PERSONAS.map((p) =>
    `  (${q(p.key)}, ${q(p.plat)}, ${q(p.prim)}, ${p.faRow}, ${j(p.addl)}, ${j(p.depts)}, ${j(p.tabs)}, ${p.active}, ${p.synthetic}, ${canComposeFor(p)})`);
  return `-- GENERATED from the app's canAccess(role, platformRole, '/communications', additionalRoles, tabAccess) by
-- src/lib/__tests__/rlsOpsFollowup.test.js (source: composePersonas.js). DO NOT EDIT BY HAND; regenerate with
--   UPDATE_COMPOSE_EXPECTATIONS=1 npx vitest run src/lib/__tests__/rlsOpsFollowup.test.js
-- The proofs read can_compose from here; nothing in the proofs copies the migration's role list.
create temp table zz_gen(key text primary key, plat text, prim text, fa_row boolean, addl jsonb, depts jsonb, tabs jsonb,
                         active boolean, synthetic boolean, can_compose boolean);
insert into zz_gen values
${rows.join(",\n")};
`;
}
