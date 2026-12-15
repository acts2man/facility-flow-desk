/**
 * Lead follow-ups: who gets them (PURE — no React / data-layer imports).
 *
 * The database decides who a route reaches (`lead_followup_recipients`,
 * migration 20261215213000). This file only holds the choices the picker shows
 * and how a saved route reads back. `leadFollowupRouting.test.js` fails if the
 * department list here drifts from `lead_followup_department_role()` in SQL.
 *
 * A lead with no saved route uses the placement department (the default).
 */
import { roleDisplayName } from "@/lib/permissions";

export const ROUTE_KINDS = [
  { value: "department", label: "Department" },
  { value: "role", label: "Role" },
  { value: "person", label: "Specific person" },
];

/** Department -> the PRIMARY role whose holders get the task. Twin of the SQL. */
export const DEPARTMENTS = [
  { value: "placement", label: "Placement", role: "placement_agent" },
  { value: "resident_services", label: "Resident Services", role: "resident_services_coordinator" },
  { value: "accounting", label: "Accounting", role: "accounting_manager" },
  { value: "admin", label: "Executives", role: "executive_director" },
];

export const DEFAULT_ROUTE = Object.freeze({ kind: "department", value: "placement" });

/** The lead's saved route, or the placement default. */
export function routeFromLead(lead) {
  const kind = lead?.followup_route_kind;
  const value = lead?.followup_route_value;
  if (kind && value) return { kind, value };
  return { ...DEFAULT_ROUTE };
}

export function isDefaultRoute(route) {
  return !route || (route.kind === "department" && route.value === "placement");
}

/** Plain words for a route, e.g. "Placement department", "Resident Services Coordinator role". */
export function routeLabel(route, people = []) {
  if (!route?.kind || !route?.value) return "Placement department";
  if (route.kind === "department") {
    const d = DEPARTMENTS.find((x) => x.value === route.value);
    return `${d ? d.label : route.value} department`;
  }
  if (route.kind === "role") return `${roleDisplayName(route.value)} role`;
  const p = people.find((x) => String(x.id) === String(route.value));
  return p ? p.name : "a specific person";
}

/** When the kind changes, pick a sensible first value so the route is never half set. */
export function routeForKind(kind, targets) {
  if (kind === "department") return { ...DEFAULT_ROUTE };
  if (kind === "role") {
    const first = (targets?.roles || [])[0];
    return { kind, value: first?.value || "" };
  }
  return { kind: "person", value: "" };
}

/** Why Save must wait, or null. */
export function routeBlocker(route, checkBack) {
  if (!checkBack) return null;
  if (!route?.kind || !route?.value) return "Choose who should get this follow-up.";
  return null;
}
