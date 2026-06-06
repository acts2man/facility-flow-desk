/**
 * Department color system used across the Communications UI.
 * Applied to: nav department dots, avatar backgrounds when associated with a
 * department, badge pills on conversation rows, and active-row left borders.
 */

export const DEPARTMENT_COLORS = {
  placement:         { bg: "#5DCAA5", text: "#04342C", label: "Placement" },
  accounting:        { bg: "#C0DD97", text: "#173404", label: "Accounting" },
  resident_services: { bg: "#F0997B", text: "#4A1B0C", label: "Resident Services" },
  billing:           { bg: "#FAC775", text: "#412402", label: "Billing" },
  admin:             { bg: "#AFA9EC", text: "#26215C", label: "Admin" },
};

const DEFAULT = { bg: "#E5E7EB", text: "#374151", label: "General" };

export function getDepartmentColor(key) {
  if (!key) return DEFAULT;
  return DEPARTMENT_COLORS[key] || DEFAULT;
}

export function getDepartmentLabel(key) {
  return DEPARTMENT_COLORS[key]?.label || (key ? key.replace(/_/g, " ") : "General");
}

/**
 * Pick a deterministic department color for a non-department string (avatar fallback).
 * Keeps colors visually consistent for the same string between renders.
 */
export function pickDepartmentColorForString(str = "") {
  const keys = Object.keys(DEPARTMENT_COLORS);
  let n = 0;
  for (const c of str) n += c.charCodeAt(0);
  return DEPARTMENT_COLORS[keys[n % keys.length]];
}
